'use strict';
// Async Postgres port of server/world.js: shared helpers, milestones, world
// views and all HTTP routes. The SQLite module stays in server/ until
// server/index.js switches to this layer.
const { get, all, run, transaction, seed, getChar, addItem, log, now } = require('./db');
const WD = require('../worlddata');
const CL = require('../classes');

const STAMINA_MAX = 120;
const STAMINA_COST = 10;
const STAMINA_TICK = 60000;
const MAP_COST = 300;
const MAP_MS = 7 * 86400000;
const EVENT_MS = 30 * 60000;
const TREASURE_ITEMS = ['orb_basic', 'rare_star_sand', 'rare_moon_silk', 'rare_dragon_amber', 'rare_void_pearl'];
function treasureItemForTier(tier) {
  const t = Math.max(1, Math.min(TREASURE_ITEMS.length, Number(tier) || 1));
  return TREASURE_ITEMS[t - 1];
}
function rewardItemId(id) {
  return id && seed.ITEMS[id] ? id : 'orb_basic';
}
const HOUSING_STYLES = ['Timber Cottage', 'Stone Manor', 'Garden Villa', 'Watch Tower'];
const CROPS = [
  { key: 'herb', name: 'Meadow Herb' }, { key: 'bloom', name: 'Moon Bloom' },
  { key: 'gourd', name: 'Sun Gourd' }, { key: 'lotus', name: 'Mist Lotus' },
];

const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const parse = (json, fallback) => { try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; } };
const clampInt = (v, min, max, fallback = min) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const itemName = (id) => (seed.ITEMS[id] && seed.ITEMS[id].name) || id;
const fmt = (n) => Number(n || 0).toLocaleString('en-GB');
const game = () => require('./game');

async function ensureProfile(userId) {
  let p = await get('SELECT * FROM world_profiles WHERE user_id = $1', [userId]);
  if (!p) {
    const t = now();
    await run(`INSERT INTO world_profiles (user_id, stamina, stamina_at, updated) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id) DO NOTHING`, [userId, STAMINA_MAX, t, t]);
    p = await get('SELECT * FROM world_profiles WHERE user_id = $1', [userId]);
  }
  if (!p.stamina_at) {
    const t = now();
    await run('UPDATE world_profiles SET stamina_at = $1 WHERE user_id = $2', [t, userId]);
    p.stamina_at = t;
  }
  return p;
}

async function regenProfile(userId) {
  let p = await ensureProfile(userId);
  if (p.stamina < STAMINA_MAX) {
    const gain = Math.floor((now() - p.stamina_at) / STAMINA_TICK);
    if (gain > 0) {
      const value = Math.min(STAMINA_MAX, p.stamina + gain);
      const at = p.stamina_at + gain * STAMINA_TICK;
      await run('UPDATE world_profiles SET stamina = $1, stamina_at = $2 WHERE user_id = $3', [value, at, userId]);
      p = await get('SELECT * FROM world_profiles WHERE user_id = $1', [userId]);
    }
  }
  return p;
}

async function spendStamina(userId, cost) {
  const p = await regenProfile(userId);
  if (p.stamina < cost) return { error: `You need ${cost} travel stamina. You have ${p.stamina}. Wait for it to recover.` };
  const t = now();
  const at = p.stamina >= STAMINA_MAX ? t : p.stamina_at;
  await run('UPDATE world_profiles SET stamina = stamina - $1, stamina_at = $2 WHERE user_id = $3', [cost, at, userId]);
  return { ok: true };
}

function staminaInfo(p) {
  const value = Math.max(0, Math.min(STAMINA_MAX, p.stamina));
  const nextInSec = value >= STAMINA_MAX ? 0 : Math.max(0, Math.ceil((p.stamina_at + STAMINA_TICK - now()) / 1000));
  return { value, max: STAMINA_MAX, nextInSec };
}

async function bump(userId, stat, n = 1) {
  await run(`INSERT INTO world_stats (user_id, stat, value) VALUES ($1, $2, $3)
    ON CONFLICT (user_id, stat) DO UPDATE SET value = world_stats.value + EXCLUDED.value`,
  [userId, stat, Number(n) || 0]);
  try { await checkMilestones(userId); } catch { /* milestones optional */ }
}

async function grant(userId, gains = {}) {
  const char = await getChar(userId);
  if (!char) return { gold: 0, exp: 0, jade: 0, frags: 0 };
  const gold = Math.max(0, Math.round(Number(gains.gold) || 0));
  const jade = Math.max(0, Math.round(Number(gains.jade) || 0));
  const frags = Math.max(0, Math.round(Number(gains.frags) || 0));
  const exp = Math.max(0, Math.round(Number(gains.exp) || 0));
  if (gold || jade || frags) {
    await run('UPDATE chars SET gold = gold + $1, jade = jade + $2, frags = frags + $3 WHERE user_id = $4',
      [gold, jade, frags, userId]);
  }
  if (exp > 0) {
    const fresh = await getChar(userId);
    if (fresh) await game().addExp(fresh, exp);
  }
  return { gold, exp, jade, frags };
}

async function countOf(sql, args = []) {
  try {
    const row = await get(sql, args);
    return (row && row.c) || 0;
  } catch { return 0; }
}

async function metricMap(userId) {
  const rows = await all('SELECT stat, value FROM world_stats WHERE user_id = $1', [userId]);
  return Object.fromEntries(rows.map(r => [r.stat, r.value]));
}

async function metricsFor(userId) {
  const char = await getChar(userId);
  const st = await metricMap(userId);
  const n = (k) => Number(st[k]) || 0;
  const tower = await get('SELECT * FROM world_tower WHERE user_id = $1', [userId]) || { best: 0, floor: 1 };
  const sites = await countOf('SELECT COUNT(*)::int AS c FROM world_explore WHERE user_id = $1', [userId]);
  const lore = await countOf('SELECT COUNT(*)::int AS c FROM world_lore WHERE user_id = $1', [userId]);
  const friends = Math.max(n('friends'), await countOf("SELECT COUNT(*)::int AS c FROM friends WHERE status = 'accepted' AND (requester = $1 OR recipient = $1)", [userId]));
  const mentees = Math.max(n('mentees'), await countOf("SELECT COUNT(*)::int AS c FROM mentor_links WHERE status = 'accepted' AND mentor = $1", [userId]));
  const hosted = Math.max(n('events_hosted'), await countOf("SELECT COUNT(*)::int AS c FROM community_events WHERE host = $1 AND status = 'completed'", [userId]));
  return {
    kills: char ? char.kills : 0,
    wins: n('wins'),
    crafts: n('crafts'),
    level: char ? char.level : 1,
    tower_best: tower.best || 0,
    sites,
    lore,
    explore_pct: Math.round((sites / Math.max(1, WD.SITES_TOTAL)) * 100),
    wardrobe: await countOf('SELECT COUNT(*)::int AS c FROM user_wardrobe WHERE user_id = $1', [userId]),
    commissions: n('commissions'),
    shops_sold: n('shops_sold'),
    market_trades: n('market_trades'),
    rare_gathers: n('rare_gathers'),
    masterworks: n('masterworks'),
    friends,
    mentees,
    mentor_sessions: n('mentor_sessions'),
    events_hosted: hosted,
    events_attended: n('events_attended'),
    guild_points: n('guild_points'),
    casino_tournaments: n('casino_tournaments'),
    quests: char ? (char.quests_done || 0) : 0,
    dungeons: await countOf("SELECT value::int AS c FROM title_counters WHERE user_id = $1 AND stat = 'dungeons_cleared'", [userId]),
    bosses: await countOf("SELECT value::int AS c FROM title_counters WHERE user_id = $1 AND stat = 'bosses_killed'", [userId]),
    fates: await countOf("SELECT value::int AS c FROM title_counters WHERE user_id = $1 AND stat = 'fates_cleared'", [userId]),
    mounts: await countOf("SELECT COUNT(DISTINCT item_id)::int AS c FROM items WHERE owner = $1 AND item_id LIKE 'mount_%'", [userId]),
    pets: await countOf('SELECT COUNT(*)::int AS c FROM user_pets WHERE user_id = $1', [userId]),
  };
}

async function visibleAchievements(userId) {
  let keeper = false;
  try { keeper = await require('./mounts').isKeeper(userId); } catch { /* none */ }
  return WD.ACHIEVEMENTS.filter(def => keeper || !def.secret);
}

const EVENT_TEMPLATES = [
  { key: 'warband', name: 'Warband at the Old Road', desc: 'A roaming warband camps near a trade road. Scouts ask for help before dusk.', rewardText: 'Crowns, experience and a chance at a treasure map.' },
  { key: 'caravan', name: 'Merchant Caravan', desc: 'A caravan needs guards for a short crossing. The pay is good and the road is busy.', rewardText: 'Crowns, experience and Spiritstone.' },
  { key: 'meteor', name: 'Meteor Shower', desc: 'Bright stones fall beyond the hills. Gatherers race to claim the fragments.', rewardText: 'Crowns, experience and a chance at a treasure map.' },
  { key: 'spirit', name: 'Spiritstone Surge', desc: 'The ley lines swell and Spiritstone dust drifts across the fields.', rewardText: 'Spiritstone, Crowns and experience.' },
  { key: 'storm', name: 'Storm Hunt', desc: 'A great beast hunts under the storm clouds. Track it with the local hunters.', rewardText: 'Crowns, experience and a chance at a treasure map.' },
  { key: 'banners', name: 'Festival of Banners', desc: 'Villagers raise banners and share food with every traveler who stops.', rewardText: 'Crowns, experience and Spiritstone.' },
];

function activeEvents() {
  const slot = Math.floor(now() / EVENT_MS);
  const ends = (slot + 1) * EVENT_MS;
  return WD.CONTINENTS.map((c, i) => {
    const tpl = EVENT_TEMPLATES[(slot + i * 2) % EVENT_TEMPLATES.length];
    return {
      continentId: c.id, continentName: c.name, key: `${c.id}:${slot}`,
      name: `${c.name}: ${tpl.name}`, desc: tpl.desc, ends, rewardText: tpl.rewardText,
    };
  });
}

function eventForContinent(continentId) {
  return activeEvents().find(e => e.continentId === continentId) || null;
}

function mapTierFor() {
  return 1 + Math.floor(Math.pow(Math.random(), 1.7) * 5);
}

async function makeTreasureMap(userId, continentId, region, tierOverride) {
  const tier = Math.max(1, Math.min(5, tierOverride || mapTierFor()));
  const site = region.sites[Math.floor(Math.random() * region.sites.length)];
  const itemId = treasureItemForTier(tier);
  const reward = {
    gold: tier * 400 + rand(0, 200), exp: tier * 180 + rand(0, 80),
    jade: tier + rand(0, 1), itemId,
  };
  const clue = `Travel to ${region.name} and look for the ${site.name}. ${site.desc}`;
  const info = await run('INSERT INTO treasure_maps (user_id, continent_id, region_id, tier, clue, reward_json, created) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [userId, continentId, region.id, tier, clue, JSON.stringify(reward), now()]);
  return { id: info.lastInsertRowid, continentId, regionId: region.id, regionName: region.name, tier, clue, reward, dug: 0 };
}

async function mapView(row) {
  const region = WD.REGION_INDEX[row.region_id];
  const reward = parse(row.reward_json, {});
  const itemId = rewardItemId(reward.itemId);
  const guard = await get('SELECT * FROM treasure_guardians WHERE map_id = $1', [row.id]);
  return {
    id: row.id, continentId: row.continent_id, regionId: row.region_id,
    regionName: region ? region.name : row.region_id, tier: row.tier, clue: row.clue,
    created: row.created, dug: !!row.dug,
    reward: { ...reward, itemId, itemName: itemName(itemId) },
    guardian: guardianView(guard),
  };
}

const GUARDIAN_NAMES = ['Dustbound Sentinel', 'Mossgrown Warden', 'Tide Golem', 'Ember Colossus', 'Frost Revenant', 'Void Keeper'];
const GUARDIAN_CHANCE = process.env.TREASURE_GUARDIAN_CHANCE !== undefined ? Number(process.env.TREASURE_GUARDIAN_CHANCE) : 0.25;

function guardianView(row) {
  if (!row) return null;
  return { id: row.id, mapId: row.map_id, name: row.name, hp: row.hp, maxHp: row.max_hp, waiting: !row.defeated, defeated: !!row.defeated };
}

async function spawnGuardian(userId, mapRow) {
  const char = await getChar(userId);
  if (!char) return null;
  const stats = await game().statsFor(char);
  const tier = Math.max(1, Number(mapRow.tier) || 1);
  const name = GUARDIAN_NAMES[(tier - 1 + (mapRow.id % 3)) % GUARDIAN_NAMES.length];
  const hp = Math.max(20, Math.round(stats.power * 5 + stats.defence * 2));
  const itemPool = ['gem', 'jade', 'orb_basic', 'rare_star_sand', 'rare_moon_silk', 'rare_dragon_amber'];
  const itemId = itemPool[Math.min(itemPool.length - 1, tier - 1)] || 'gem';
  const reward = { gold: tier * 350 + rand(0, 180), exp: tier * 160 + rand(0, 60), jade: tier, itemId };
  const info = await run('INSERT INTO treasure_guardians (map_id, user_id, name, hp, max_hp, status, reward_json, created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
    [mapRow.id, userId, name, hp, hp, 'waiting', JSON.stringify(reward), now()]);
  return { id: info.lastInsertRowid, mapId: mapRow.id, name, waiting: true, defeated: false };
}

async function grantDroppedMap(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const level = Math.max(1, Number(char.level) || 1);
  const near = [...WD.REGIONS].sort((a, b) => Math.abs(a.level - level) - Math.abs(b.level - level)).slice(0, 6);
  const region = near[rand(0, near.length - 1)] || WD.REGIONS[0];
  const continent = WD.CONTINENT_BY_ID[region.continentId];
  const tier = Math.max(1, Math.min(5, 1 + Math.floor(level / 60)));
  return makeTreasureMap(userId, continent ? continent.id : region.continentId, region, tier);
}

function normalGarden(json) {
  const base = [{}, {}, {}, {}];
  const arr = parse(json, []);
  if (Array.isArray(arr)) arr.slice(0, 4).forEach((p, i) => { if (p && p.crop) base[i] = p; });
  return base;
}

function housingView(row, ownerName) {
  if (!row) return null;
  const continent = WD.CONTINENT_BY_ID[row.continent_id];
  const region = WD.REGION_INDEX[row.region_id];
  return {
    userId: row.user_id, ownerName: ownerName || null, name: row.name, style: row.style,
    continentId: row.continent_id, continentName: continent ? continent.name : row.continent_id,
    regionId: row.region_id, regionName: region ? region.name : row.region_id,
    level: row.level, visitors: row.visitors,
    garden: normalGarden(row.garden_json), created: row.created, updated: row.updated,
  };
}

async function discoveredSets(userId) {
  const sites = await all('SELECT site_id FROM world_explore WHERE user_id = $1', [userId]);
  const lore = await all('SELECT lore_id FROM world_lore WHERE user_id = $1', [userId]);
  return { siteSet: new Set(sites.map(r => r.site_id)), loreSet: new Set(lore.map(r => r.lore_id)) };
}

async function continentViews(userId) {
  const { siteSet, loreSet } = await discoveredSets(userId);
  const char = await getChar(userId);
  const charLevel = char ? char.level : 1;
  return WD.CONTINENTS.map(c => {
    let cSites = 0, cLore = 0, cRegionsDone = 0;
    let previousRegion = null;
    let previousSitesDone = true;
    const regions = c.regions.map(r => {
      let sitesFound = 0, loreFound = 0;
      const levelLocked = charLevel < r.level;
      const regionLocked = !previousSitesDone;
      let priorSiteFound = true;
      const sites = r.sites.map(s => {
        const found = siteSet.has(s.id);
        if (found) sitesFound++;
        const orderLocked = !found && !priorSiteFound;
        const locked = !found && (levelLocked || regionLocked || orderLocked);
        const lockedReason = found ? ''
          : levelLocked ? `Requires character level ${r.level}.`
            : regionLocked ? `Discover all sites in ${previousRegion.name} first.`
              : orderLocked ? 'Survey the earlier site in this region first.' : '';
        priorSiteFound = priorSiteFound && found;
        return {
          id: s.id, name: found ? s.name : 'Undiscovered Site',
          kind: found ? s.kind : 'Unknown',
          desc: found ? s.desc : (locked ? lockedReason : 'Survey this site to reveal what it holds.'),
          found, locked, lockedReason,
        };
      });
      const lore = r.lore.map(l => {
        const found = loreSet.has(l.id);
        if (found) loreFound++;
        return { id: l.id, title: l.title, text: found ? l.text : null, found };
      });
      const explorePct = Math.round((sitesFound / r.sites.length) * 100);
      const sitesComplete = sitesFound === r.sites.length;
      const complete = sitesComplete && loreFound === r.lore.length;
      if (complete) cRegionsDone++;
      cSites += sitesFound; cLore += loreFound;
      const locked = levelLocked || regionLocked;
      const lockedReason = levelLocked ? `Requires character level ${r.level}.`
        : regionLocked ? `Discover all sites in ${previousRegion.name} first.` : '';
      const view = {
        id: r.id, name: r.name, desc: r.desc, level: r.level, x: r.x, y: r.y,
        explorePct, loreFound, loreTotal: r.lore.length, complete,
        sitesFound, sitesTotal: r.sites.length, sitesComplete, locked, lockedReason, sites, lore,
      };
      previousRegion = r;
      previousSitesDone = sitesComplete;
      return view;
    });
    const sitesTotal = c.regions.reduce((n, r) => n + r.sites.length, 0);
    const loreTotal = c.regions.reduce((n, r) => n + r.lore.length, 0);
    return {
      id: c.id, name: c.name, epithet: c.epithet, color: c.color, accent: c.accent,
      mapX: c.mapX, mapY: c.mapY, lore: c.lore,
      regions, explorePct: Math.round((cSites / sitesTotal) * 100),
      loreFound: cLore, loreTotal, regionsComplete: cRegionsDone, regionsTotal: regions.length,
    };
  });
}

async function worldView(userId) {
  const profile = await regenProfile(userId);
  const continents = await continentViews(userId);
  const selected = profile.continent_id || null;
  const tower = await get('SELECT * FROM world_tower WHERE user_id = $1', [userId]) || { floor: 1, best: 0, cleared: 0 };
  const housing = await get('SELECT * FROM world_housing WHERE user_id = $1', [userId]);
  const mapsCount = (await get('SELECT COUNT(*)::int AS c FROM treasure_maps WHERE user_id = $1 AND dug = 0', [userId])).c;
  const { loreSet } = await discoveredSets(userId);
  const loreEntries = [...loreSet].map(id => {
    const hit = WD.LORE_INDEX[id];
    return hit ? { id: hit.entry.id, continentId: hit.entry.continentId, regionId: hit.entry.regionId, title: hit.entry.title, text: hit.entry.text, found: true } : null;
  }).filter(Boolean);
  const metrics = await metricsFor(userId);
  const visible = await visibleAchievements(userId);
  const visibleKeys = new Set(visible.map(d => d.key));
  const claimedRows = await all('SELECT key FROM user_achievements WHERE user_id = $1 AND claimed = 1', [userId]);
  const claimedDefs = claimedRows.map(r => WD.ACHIEVEMENT_BY_KEY[r.key]).filter(d => d && visibleKeys.has(d.key));
  const milestoneCount = (await get('SELECT COUNT(*)::int AS c FROM user_milestones WHERE user_id = $1', [userId])).c;
  return {
    selected, stamina: staminaInfo(profile),
    continents,
    activeEvents: activeEvents(),
    tower: { floor: tower.floor || 1, best: tower.best || 0, cleared: tower.cleared || 0 },
    metrics,
    housingCount: housing ? 1 : 0,
    housing: housing ? housingView(housing) : null,
    mapsCount,
    lore: { found: loreEntries.length, total: WD.LORE_TOTAL, entries: loreEntries },
    achievements: {
      points: claimedDefs.reduce((n, d) => n + (d.points || 0), 0),
      claimed: claimedDefs.length, total: visible.length,
      milestones: milestoneCount, milestoneTotal: WD.MILESTONES.length,
    },
  };
}

async function profileCard(userId) {
  const profile = await get('SELECT * FROM world_profiles WHERE user_id = $1', [userId]) || {};
  const metrics = await metricsFor(userId);
  const claimedRows = await all('SELECT key FROM user_achievements WHERE user_id = $1 AND claimed = 1', [userId]);
  const claimedDefs = claimedRows.map(r => WD.ACHIEVEMENT_BY_KEY[r.key]).filter(d => d && !d.secret);
  const showcaseKeys = parse(profile.showcase, []);
  const showcase = (Array.isArray(showcaseKeys) ? showcaseKeys : [])
    .map(k => WD.ACHIEVEMENT_BY_KEY[k]).filter(d => d && !d.secret).slice(0, 4);
  const topRow = await get(`SELECT continent_id, COUNT(*)::int AS c FROM world_explore WHERE user_id = $1
    GROUP BY continent_id ORDER BY c DESC LIMIT 1`, [userId]);
  const top = topRow ? WD.CONTINENT_BY_ID[topRow.continent_id] : null;
  const housing = await get('SELECT * FROM world_housing WHERE user_id = $1', [userId]);
  return {
    bio: profile.bio || '', favorite: profile.favorite || profile.continent_id || '',
    showcase, explorePct: metrics.explore_pct, loreFound: metrics.lore, loreTotal: WD.LORE_TOTAL,
    towerBest: metrics.tower_best, achievementsPoints: claimedDefs.reduce((n, d) => n + (d.points || 0), 0),
    achievementsClaimed: claimedDefs.length, friendsCount: metrics.friends,
    housing: housing ? housingView(housing) : null, topContinent: top ? top.name : null,
  };
}

async function towerView(userId) {
  const row = await get('SELECT * FROM world_tower WHERE user_id = $1', [userId]) || { floor: 1, best: 0, cleared: 0 };
  const floor = Math.max(1, row.floor || 1);
  const board = await all(`SELECT u.username, c.level, w.best, w.cleared
    FROM world_tower w JOIN users u ON u.id = w.user_id JOIN chars c ON c.user_id = w.user_id
    WHERE u.npc = 0 ORDER BY w.best DESC, w.cleared DESC LIMIT 20`);
  return {
    floor, best: row.best || 0, cleared: row.cleared || 0, next: WD.towerFloor(floor),
    leaderboard: board.map(r => ({ username: r.username, level: r.level, best: r.best, cleared: r.cleared })),
    milestones: WD.TOWER_MILESTONES,
  };
}

async function profileContinent(userId) {
  const p = await get('SELECT continent_id FROM world_profiles WHERE user_id = $1', [userId]);
  return p && p.continent_id ? p.continent_id : 'valenmark';
}

async function climbTower(userId) {
  const char = await getChar(userId);
  const row = await get('SELECT * FROM world_tower WHERE user_id = $1', [userId]) || { floor: 1, best: 0, cleared: 0 };
  const floor = Math.max(1, row.floor || 1);
  const boss = WD.towerFloor(floor);
  const stats = await game().statsFor(char);
  let php = stats.health;
  let bhp = boss.hp;
  let round = 0;
  let result = 'timeout';
  const lines = [];
  const playerHitChance = Math.max(0.4, Math.min(0.97, 0.82 + ((stats.accuracy - boss.evasion) / Math.max(1, stats.accuracy + boss.evasion)) * 0.3));
  const bossHitChance = Math.max(0.3, Math.min(0.96, 0.8 + ((boss.accuracy - stats.evasion) / Math.max(1, boss.accuracy + stats.evasion)) * 0.28));
  for (round = 1; round <= 40; round++) {
    if (Math.random() < playerHitChance) {
      let dmg = Math.max(1, Math.round(stats.power * (0.9 + Math.random() * 0.2) - boss.def * 0.4));
      const crit = Math.random() < (stats.critChance || 0.08);
      if (crit) dmg = Math.round(dmg * 1.8);
      bhp = Math.max(0, bhp - dmg);
      lines.push(crit ? `Critical hit! You strike ${boss.name} for ${fmt(dmg)} damage.` : `You strike ${boss.name} for ${fmt(dmg)} damage.`);
      if (bhp <= 0) { result = 'win'; break; }
    } else {
      lines.push(`${boss.name} avoids your attack.`);
    }
    if (Math.random() < bossHitChance) {
      const dmg = Math.max(1, Math.round((boss.atk * (0.85 + Math.random() * 0.3) - stats.defence * 0.45) * (stats.takenMult || 1) * (stats.role === 'Tank' ? 0.9 : 1)));
      php = Math.max(0, php - dmg);
      lines.push(`${boss.name} hits you for ${fmt(dmg)} damage.`);
      if (php <= 0) { result = 'loss'; break; }
    } else {
      lines.push(`${boss.name} attacks and misses.`);
    }
  }
  if (result === 'timeout') result = 'loss';
  const won = result === 'win';
  const reward = won ? { ...boss.reward } : { gold: 0, exp: 0, jade: 0 };
  let map = null;
  if (won) {
    const newFloor = floor + 1;
    const best = Math.max(row.best || 0, newFloor);
    const cleared = (row.cleared || 0) + 1;
    await run(`INSERT INTO world_tower (user_id, floor, best, cleared, updated) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (user_id) DO UPDATE SET floor = excluded.floor, best = excluded.best, cleared = excluded.cleared, updated = excluded.updated`,
    [userId, newFloor, best, cleared, now()]);
    await grant(userId, reward);
    await bump(userId, 'tower_clears', 1);
    if (floor % 5 === 0) {
      const continent = WD.CONTINENT_BY_ID[await profileContinent(userId)] || WD.CONTINENTS[0];
      const region = continent.regions[rand(0, continent.regions.length - 1)];
      map = await makeTreasureMap(userId, continent.id, region, Math.min(5, 1 + Math.floor(floor / 15)));
      await log(userId, `Tower floor ${floor} cleared. Treasure map found.`);
    } else {
      await log(userId, `Tower floor ${floor} cleared.`);
    }
    lines.push(`Floor ${floor} cleared! Reward: ${fmt(reward.gold)} Crowns, ${fmt(reward.exp)} exp and ${reward.jade} Spiritstone.${map ? ' A treasure map drops!' : ''}`);
  } else {
    lines.push(`The ${boss.name} defeats you on floor ${floor}. Your floor is safe.`);
  }
  const nextFloor = won ? floor + 1 : floor;
  return {
    won, rounds: round, lines: lines.slice(-30), reward, map,
    text: won ? `You clear floor ${floor}: ${boss.name}.` : `The ${boss.name} defeats you on floor ${floor}.`,
    next: WD.towerFloor(nextFloor), floor: nextFloor,
  };
}

async function classStoryView(userId) {
  const char = await getChar(userId);
  const name = char.class || CL.DEFAULT_CLASS;
  const claimedRow = await get('SELECT claimed FROM world_class_story WHERE user_id = $1 AND class = $2', [userId, name]);
  const claimed = claimedRow ? claimedRow.claimed : 0;
  const metrics = await metricsFor(userId);
  const defs = WD.classStory(name);
  const chapters = defs.map(def => {
    const progress = {};
    let allDone = true;
    for (const o of def.objectives) {
      const have = Number(metrics[o.key]) || 0;
      progress[o.key] = have;
      if (have < o.need) allDone = false;
    }
    const isClaimed = def.n <= claimed;
    const next = def.n === claimed + 1;
    const unlocked = isClaimed || (next && char.level >= def.levelReq);
    const ready = next && char.level >= def.levelReq && allDone;
    return { ...def, progress, done: allDone, unlocked, claimed: isClaimed, ready };
  });
  return {
    className: name, chapters, claimedCount: claimed, total: defs.length,
    complete: claimed >= defs.length, level: char.level,
  };
}

async function classStorySummary(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const name = char.class || CL.DEFAULT_CLASS;
  const claimedRow = await get('SELECT claimed FROM world_class_story WHERE user_id = $1 AND class = $2', [userId, name]);
  const claimed = claimedRow ? claimedRow.claimed : 0;
  const defs = WD.classStory(name);
  const total = defs.length;
  if (claimed >= total) return { className: name, claimedCount: claimed, total, complete: true, chapter: null };
  const def = defs[claimed];
  const metrics = await metricsFor(userId);
  const objectives = def.objectives.map(o => {
    const have = Number(metrics[o.key]) || 0;
    return { key: o.key, label: o.label, need: o.need, have: Math.min(o.need, have) };
  });
  const done = objectives.every(o => o.have >= o.need);
  const unlocked = char.level >= def.levelReq;
  return {
    className: name, claimedCount: claimed, total, complete: false,
    chapter: { n: def.n, title: def.title, text: def.text, levelReq: def.levelReq, objectives, done, unlocked, ready: unlocked && done },
  };
}

async function updateProfile(userId, body = {}) {
  await ensureProfile(userId);
  const bio = String(body.bio ?? '').trim().slice(0, 300);
  const favorite = body.favorite ? String(body.favorite) : '';
  if (favorite && !WD.CONTINENT_BY_ID[favorite]) return { error: 'Pick one of the three continents.' };
  let showcase = [];
  if (Array.isArray(body.showcase)) {
    showcase = [...new Set(body.showcase.map(String).filter(k => {
      const def = WD.ACHIEVEMENT_BY_KEY[k];
      return def && !def.secret;
    }))].slice(0, 4);
  }
  await run('UPDATE world_profiles SET bio = $1, favorite = $2, showcase = $3, updated = $4 WHERE user_id = $5',
    [bio, favorite, JSON.stringify(showcase), now(), userId]);
  return { ok: true, bio, favorite, showcase };
}

function milestoneText(def, username) {
  return String(def.message || `${username} reached ${def.need} ${def.metric}.`)
    .replace(/\{name\}/g, username)
    .replace(/\{need\}/g, Number(def.need).toLocaleString('en-GB'));
}

function milestoneRewardText(gains = {}) {
  const parts = [];
  if (gains.gold) parts.push(`${fmt(gains.gold)} Crowns`);
  if (gains.jade) parts.push(`${fmt(gains.jade)} Spiritstone`);
  if (gains.item) parts.push(itemName(gains.item));
  return parts.join(' and ');
}

async function grantMilestoneReward(userId, reward = {}) {
  const gold = Math.max(0, Math.round(Number(reward.gold) || 0));
  const jade = Math.max(0, Math.round(Number(reward.jade) || 0));
  if (gold || jade) {
    await run('UPDATE chars SET gold = gold + $1, jade = jade + $2 WHERE user_id = $3', [gold, jade, userId]);
  }
  if (reward.item) await addItem(userId, reward.item, 1);
}

async function checkMilestones(userId, opts = {}) {
  const char = await getChar(userId);
  const user = await get('SELECT username, npc FROM users WHERE id = $1', [userId]);
  if (!char || !user || user.npc) return [];
  const metrics = await metricsFor(userId);
  const seen = new Set((await all('SELECT key FROM user_milestones WHERE user_id = $1', [userId])).map(r => r.key));
  const newly = [];
  await transaction(async () => {
    const t = now();
    for (const def of WD.MILESTONES) {
      if (seen.has(def.key)) continue;
      if ((Number(metrics[def.metric]) || 0) < def.need) continue;
      const info = await run('INSERT INTO user_milestones (user_id, key, created) VALUES ($1,$2,$3) ON CONFLICT (user_id, key) DO NOTHING',
        [userId, def.key, t]);
      if (!info.changes) continue;
      newly.push(def);
      if (opts.announce !== false) {
        const rewardLine = milestoneRewardText(def.reward);
        if (def.reward) await grantMilestoneReward(userId, def.reward);
        const line = `Milestone: ${milestoneText(def, user.username)}${rewardLine ? ` Reward: ${rewardLine}.` : ''}`;
        await run(`INSERT INTO chat (user_id, username, channel, message, created, mount, area_id, target, system, milestone)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [0, 'Realm Watch', 'global', line, t, '', 0, null, 1, 1]);
        await log(userId, line);
      }
    }
    if (newly.length && opts.announce !== false) {
      await run('DELETE FROM chat WHERE id < (SELECT MAX(id) - 400 FROM chat)');
    }
  });
  return newly;
}

// ---- HTTP routes ---------------------------------------------------------
function register(app, helpers) {
  const { auth, bad, stateFor } = helpers;
  const clean = helpers.clean || ((s, max = 80) => String(s ?? '').trim().slice(0, max));
  const preview = (g) => [
    g.gold ? `${fmt(g.gold)} Crowns` : '', g.jade ? `${fmt(g.jade)} Spiritstone` : '', g.exp ? `${fmt(g.exp)} exp` : '',
  ].filter(Boolean).join(', ');
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('World route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  const keeperOf = async (userId) => {
    try { return await require('./mounts').isKeeper(userId); } catch { return false; }
  };

  app.get('/api/world', auth, safe(async (req, res) => res.json(await worldView(req.userId))));

  app.post('/api/world/continent', auth, safe(async (req, res) => {
    const id = String(req.body.continentId || '');
    if (!WD.CONTINENT_BY_ID[id]) return bad(res, 'Pick one of the three continents.');
    await ensureProfile(req.userId);
    await run("UPDATE world_profiles SET continent_id = $1, favorite = CASE WHEN favorite = '' THEN $2 ELSE favorite END, updated = $3 WHERE user_id = $4",
      [id, id, now(), req.userId]);
    res.json({ ok: true, text: `You now explore ${WD.CONTINENT_BY_ID[id].name}.`, continentId: id, world: await worldView(req.userId), state: await stateFor(req.userId) });
  }));

  app.post('/api/world/explore', auth, safe(async (req, res) => {
    await transaction(async () => {
      const siteId = String(req.body.siteId || '');
      const hit = WD.SITE_INDEX[siteId];
      if (!hit) return bad(res, 'No such site.');
      const profile = await ensureProfile(req.userId);
      if (profile.continent_id && profile.continent_id !== hit.site.continentId) {
        return bad(res, `That site is in ${hit.continent.name}. Select that continent first.`);
      }
      if (!profile.continent_id) {
        await run('UPDATE world_profiles SET continent_id = $1, updated = $2 WHERE user_id = $3', [hit.site.continentId, now(), req.userId]);
      }
      const seen = await get('SELECT 1 AS x FROM world_explore WHERE user_id = $1 AND site_id = $2', [req.userId, siteId]);
      if (seen) return bad(res, 'You already discovered that site.');
      const char = await getChar(req.userId);
      if (!char) return bad(res, 'No character found.');
      if (char.level < hit.region.level) {
        return bad(res, `You need character level ${hit.region.level} to survey ${hit.region.name}.`);
      }
      const regionIdx = hit.continent.regions.findIndex(r => r.id === hit.region.id);
      if (regionIdx > 0) {
        const prev = hit.continent.regions[regionIdx - 1];
        const prevFound = (await get('SELECT COUNT(*)::int AS c FROM world_explore WHERE user_id = $1 AND region_id = $2', [req.userId, prev.id])).c;
        if (prevFound < prev.sites.length) {
          return bad(res, `Discover all ${prev.sites.length} sites in ${prev.name} before you survey ${hit.region.name}.`);
        }
      }
      const siteIdx = hit.region.sites.findIndex(s => s.id === siteId);
      if (siteIdx > 0) {
        const prevSite = hit.region.sites[siteIdx - 1];
        const prevSeen = await get('SELECT 1 AS x FROM world_explore WHERE user_id = $1 AND site_id = $2', [req.userId, prevSite.id]);
        if (!prevSeen) return bad(res, `Survey the earlier site in ${hit.region.name} first.`);
      }
      const spent = await spendStamina(req.userId, STAMINA_COST);
      if (spent.error) return bad(res, spent.error);
      const t = now();
      await run('INSERT INTO world_explore (user_id, site_id, continent_id, region_id, created) VALUES ($1,$2,$3,$4,$5)',
        [req.userId, siteId, hit.site.continentId, hit.region.id, t]);
      const gains = await grant(req.userId, { gold: 80 + char.level * 8, exp: 40 + char.level * 6, jade: rand(1, 2) });
      await bump(req.userId, 'sites', 1);
      const count = (await get('SELECT COUNT(*)::int AS c FROM world_explore WHERE user_id = $1', [req.userId])).c;
      let lore = null;
      if (count % 2 === 0) {
        const found = new Set((await all('SELECT lore_id FROM world_lore WHERE user_id = $1', [req.userId])).map(r => r.lore_id));
        const next = hit.region.lore.find(l => !found.has(l.id));
        if (next) {
          await run('INSERT INTO world_lore (user_id, lore_id, continent_id, region_id, created) VALUES ($1,$2,$3,$4,$5)',
            [req.userId, next.id, hit.site.continentId, hit.region.id, t]);
          lore = { id: next.id, title: next.title, text: next.text };
          await bump(req.userId, 'lore', 1);
        } else {
          gains.jade += 2;
          await run('UPDATE chars SET jade = jade + 2 WHERE user_id = $1', [req.userId]);
        }
      }
      let map = null;
      if (Math.random() < 0.3) {
        map = await makeTreasureMap(req.userId, hit.site.continentId, hit.region);
      }
      let text = `Discovered ${hit.site.name} in ${hit.region.name}. You gain ${preview(gains)}.`;
      if (lore) text += ` Lore recovered: ${lore.title}.`;
      if (map) text += ' You find a treasure map.';
      await log(req.userId, `Discovered ${hit.site.name} in ${hit.region.name}.`);
      res.json({ ok: true, text, gains, lore, map, regionName: hit.region.name, site: hit.site, world: await worldView(req.userId), state: await stateFor(req.userId) });
    });
  }));

  app.get('/api/world/lore', auth, safe(async (req, res) => {
    const rows = await all('SELECT lore_id, continent_id, region_id, created FROM world_lore WHERE user_id = $1 ORDER BY created DESC, lore_id', [req.userId]);
    const entries = rows.map(r => {
      const hit = WD.LORE_INDEX[r.lore_id];
      if (!hit) return null;
      return {
        id: hit.entry.id, continentId: hit.entry.continentId, regionId: hit.entry.regionId,
        continentName: hit.continent.name, regionName: hit.region.name,
        title: hit.entry.title, text: hit.entry.text, found: true, created: r.created,
      };
    }).filter(Boolean);
    res.json({ found: entries.length, total: WD.LORE_TOTAL, entries });
  }));

  app.get('/api/world/treasure', auth, safe(async (req, res) => {
    const rows = await all('SELECT * FROM treasure_maps WHERE user_id = $1 ORDER BY dug ASC, id DESC LIMIT 60', [req.userId]);
    const maps = [];
    for (const row of rows) maps.push(await mapView(row));
    res.json({ maps, cost: MAP_COST });
  }));

  app.post('/api/world/treasure/buy', auth, safe(async (req, res) => {
    await transaction(async () => {
      const profile = await ensureProfile(req.userId);
      const cid = profile.continent_id || 'valenmark';
      const continent = WD.CONTINENT_BY_ID[cid];
      const char = await getChar(req.userId);
      if (char.gold < MAP_COST) return bad(res, `A treasure map costs ${MAP_COST} Crowns.`);
      await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [MAP_COST, req.userId]);
      const region = continent.regions[rand(0, continent.regions.length - 1)];
      const map = await makeTreasureMap(req.userId, cid, region);
      await log(req.userId, `Bought a treasure map for ${region.name}.`);
      res.json({ ok: true, text: `You buy a map for ${region.name}. ${map.clue}`, map, state: await stateFor(req.userId) });
    });
  }));

  app.post('/api/world/treasure/dig', auth, safe(async (req, res) => {
    await transaction(async () => {
      const id = parseInt(req.body.id, 10) || 0;
      const row = await get('SELECT * FROM treasure_maps WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.userId]);
      if (!row) return bad(res, 'No such treasure map.');
      if (row.dug) return bad(res, 'You already dug up that treasure.');
      const reward = parse(row.reward_json, {});
      const itemId = rewardItemId(reward.itemId);
      const gains = await grant(req.userId, { gold: reward.gold || 0, exp: reward.exp || 0, jade: reward.jade || 0 });
      await addItem(req.userId, itemId, 1);
      await run('UPDATE treasure_maps SET dug = 1 WHERE id = $1', [id]);
      const region = WD.REGION_INDEX[row.region_id];
      let guardian = null;
      if (Math.random() < GUARDIAN_CHANCE) guardian = await spawnGuardian(req.userId, row);
      let text = `You dig at ${region ? region.name : 'the marked spot'} and find ${preview(gains)} and ${itemName(itemId)}.`;
      if (guardian) text += ` A guardian wakes: ${guardian.name} guards a bonus chamber on this map.`;
      await log(req.userId, `Treasure map dug in ${region ? region.name : 'the wilds'}.`);
      const guardRow = guardian ? await get('SELECT * FROM treasure_guardians WHERE id = $1', [guardian.id]) : null;
      res.json({ ok: true, text, gains, item: { id: itemId, name: itemName(itemId) }, guardian: guardianView(guardRow), state: await stateFor(req.userId) });
    });
  }));

  app.post('/api/world/treasure/guardian/fight', auth, safe(async (req, res) => {
    await transaction(async () => {
      const id = parseInt(req.body.id, 10) || 0;
      const g = await get('SELECT * FROM treasure_guardians WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.userId]);
      if (!g) return bad(res, 'No such bonus chamber.');
      if (g.defeated) return bad(res, 'This bonus chamber is already cleared.');
      const char = await getChar(req.userId);
      const stats = await game().statsFor(char);
      const mapRow = await get('SELECT * FROM treasure_maps WHERE id = $1', [g.map_id]) || { tier: 1 };
      const tier = Math.max(1, Number(mapRow.tier) || 1);
      let ghp = g.hp > 0 ? g.hp : g.max_hp, php = stats.health, rounds = 0;
      const lines = [];
      while (ghp > 0 && php > 0 && rounds < 30) {
        rounds++;
        const pd = Math.max(1, Math.round(stats.power * (0.9 + Math.random() * 0.25)));
        ghp = Math.max(0, ghp - pd);
        lines.push(`Round ${rounds}: You strike ${g.name} for ${fmt(pd)} damage.`);
        if (ghp <= 0) break;
        const bd = Math.max(1, Math.round((stats.health * 0.035 + tier * 3) * (0.85 + Math.random() * 0.3)));
        php = Math.max(0, php - bd);
        lines.push(`${g.name} strikes back for ${fmt(bd)} damage.`);
      }
      const won = ghp <= 0;
      if (won) {
        const reward = parse(g.reward_json, {});
        const gains = await grant(req.userId, { gold: reward.gold || 0, exp: reward.exp || 0, jade: reward.jade || 0 });
        const itemId = rewardItemId(reward.itemId);
        await addItem(req.userId, itemId, 1);
        await run("UPDATE treasure_guardians SET hp = 0, defeated = 1, status = 'defeated' WHERE id = $1", [g.id]);
        const text = `You defeat ${g.name} in ${rounds} round${rounds === 1 ? '' : 's'}! The bonus chamber gives ${preview(gains)} and ${itemName(itemId)}.`;
        await log(req.userId, `Cleared a treasure map bonus chamber guarded by ${g.name}.`);
        const fresh = await get('SELECT * FROM treasure_guardians WHERE id = $1', [g.id]);
        res.json({ ok: true, won, rounds, lines, text, reward: { ...gains, item: { id: itemId, name: itemName(itemId) } }, mapId: g.map_id, guardian: guardianView(fresh), state: await stateFor(req.userId) });
        return;
      }
      await run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [Math.max(1, php), now(), req.userId]);
      await run('UPDATE treasure_guardians SET hp = $1 WHERE id = $2', [ghp, g.id]);
      const text = `${g.name} wins after ${rounds} round${rounds === 1 ? '' : 's'}. You left it with ${fmt(ghp)} / ${fmt(g.max_hp)} health. Rest and try the chamber again.`;
      await log(req.userId, `Lost to the bonus chamber guardian ${g.name}.`);
      const fresh = await get('SELECT * FROM treasure_guardians WHERE id = $1', [g.id]);
      res.json({ ok: true, won, rounds, lines, text, reward: null, mapId: g.map_id, guardian: guardianView(fresh), state: await stateFor(req.userId) });
    });
  }));

  app.post('/api/world/event/join', auth, safe(async (req, res) => {
    await transaction(async () => {
      const cid = String(req.body.continentId || '');
      if (!WD.CONTINENT_BY_ID[cid]) return bad(res, 'Pick one of the three continents.');
      const ev = eventForContinent(cid);
      if (!ev) return bad(res, 'No world event is active there.');
      const seen = await get('SELECT 1 AS x FROM world_event_claims WHERE user_id = $1 AND event_key = $2', [req.userId, ev.key]);
      if (seen) return bad(res, 'You already took part in this event. A new event comes soon.');
      await run('INSERT INTO world_event_claims (user_id, event_key, created) VALUES ($1,$2,$3)', [req.userId, ev.key, now()]);
      const gains = await grant(req.userId, { gold: 500 + rand(0, 1000), exp: 300 + rand(0, 700), jade: rand(2, 4) });
      await bump(req.userId, 'events_attended', 1);
      let map = null;
      if (Math.random() < 0.5) {
        const continent = WD.CONTINENT_BY_ID[cid];
        map = await makeTreasureMap(req.userId, cid, continent.regions[rand(0, continent.regions.length - 1)]);
      }
      const text = `You join ${ev.name} and gain ${preview(gains)}.${map ? ' You also find a treasure map.' : ''}`;
      await log(req.userId, `Took part in ${ev.name}.`);
      res.json({ ok: true, text, gains, map, state: await stateFor(req.userId) });
    });
  }));

  // ---- housing ----
  app.get('/api/world/housing', auth, safe(async (req, res) => {
    const row = await get('SELECT * FROM world_housing WHERE user_id = $1', [req.userId]);
    res.json({
      mine: row ? housingView(row) : null,
      styles: HOUSING_STYLES, crops: CROPS,
      regions: WD.REGIONS.map(r => ({ id: r.id, name: r.name, continentId: r.continentId, continentName: WD.CONTINENT_BY_ID[r.continentId].name })),
      cost: 50000, plantCost: 100, growSeconds: 60,
    });
  }));

  app.post('/api/world/housing/buy', auth, safe(async (req, res) => {
    await transaction(async () => {
      if (await get('SELECT 1 AS x FROM world_housing WHERE user_id = $1', [req.userId])) return bad(res, 'You already own a home.');
      const cid = String(req.body.continentId || '');
      const rid = String(req.body.regionId || '');
      const region = WD.REGION_INDEX[rid];
      if (!WD.CONTINENT_BY_ID[cid] || !region || region.continentId !== cid) return bad(res, 'Pick a region on that continent.');
      const name = clean(req.body.name, 28);
      if (name.length < 2) return bad(res, 'Give your home a name of 2 to 28 characters.');
      const style = HOUSING_STYLES.includes(req.body.style) ? req.body.style : HOUSING_STYLES[0];
      const char = await getChar(req.userId);
      if (char.gold < 50000) return bad(res, 'A home costs 50,000 Crowns.');
      await run('UPDATE chars SET gold = gold - 50000 WHERE user_id = $1', [req.userId]);
      const t = now();
      await run('INSERT INTO world_housing (user_id, continent_id, region_id, name, style, level, garden_json, visitors, created, updated) VALUES ($1,$2,$3,$4,$5,1,$6,0,$7,$8)',
        [req.userId, cid, rid, name, style, JSON.stringify(normalGarden('[]')), t, t]);
      await log(req.userId, `Bought a home named ${name} in ${region.name}.`);
      const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [req.userId]);
      res.json({ ok: true, text: `${name} is now your home in ${region.name}.`, home: housingView(home), state: await stateFor(req.userId) });
    });
  }));

  app.post('/api/world/housing/update', auth, safe(async (req, res) => {
    await transaction(async () => {
      const row = await get('SELECT * FROM world_housing WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!row) return bad(res, 'You do not own a home yet.');
      const name = req.body.name !== undefined ? clean(req.body.name, 28) : row.name;
      if (name.length < 2) return bad(res, 'Give your home a name of 2 to 28 characters.');
      const style = HOUSING_STYLES.includes(req.body.style) ? req.body.style : row.style;
      const visitors = req.body.visitors !== undefined ? (req.body.visitors ? 1 : 0) : 1;
      await run('UPDATE world_housing SET name = $1, style = $2, visitors = $3, updated = $4 WHERE user_id = $5',
        [name, style, visitors, now(), req.userId]);
      const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [req.userId]);
      res.json({ ok: true, text: 'Home saved.', home: housingView(home) });
    });
  }));

  app.post('/api/world/housing/plant', auth, safe(async (req, res) => {
    await transaction(async () => {
      const row = await get('SELECT * FROM world_housing WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!row) return bad(res, 'You do not own a home yet.');
      const index = clampInt(req.body.index, 0, 3, 0);
      const crop = CROPS.some(c => c.key === req.body.crop) ? req.body.crop : CROPS[0].key;
      const garden = normalGarden(row.garden_json);
      if (garden[index] && garden[index].crop) return bad(res, 'That plot already has a plant.');
      const char = await getChar(req.userId);
      if (char.gold < 100) return bad(res, 'Seeds cost 100 Crowns.');
      await run('UPDATE chars SET gold = gold - 100 WHERE user_id = $1', [req.userId]);
      const t = now();
      garden[index] = { crop, plantedAt: t, readyAt: t + 60000 };
      await run('UPDATE world_housing SET garden_json = $1, updated = $2 WHERE user_id = $3', [JSON.stringify(garden), t, req.userId]);
      const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [req.userId]);
      res.json({ ok: true, text: 'You plant a seed. It will be ready in one minute.', home: housingView(home), state: await stateFor(req.userId) });
    });
  }));

  app.post('/api/world/housing/harvest', auth, safe(async (req, res) => {
    await transaction(async () => {
      const row = await get('SELECT * FROM world_housing WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!row) return bad(res, 'You do not own a home yet.');
      const index = clampInt(req.body.index, 0, 3, 0);
      const garden = normalGarden(row.garden_json);
      const plot = garden[index];
      if (!plot || !plot.crop) return bad(res, 'Nothing is planted there.');
      if (plot.readyAt > now()) {
        const wait = Math.ceil((plot.readyAt - now()) / 1000);
        return bad(res, `That plant is not ready. Wait ${wait} seconds.`);
      }
      const char = await getChar(req.userId);
      const tier = Math.max(0, Math.min(9, Math.floor((char.level - 1) / 30)));
      const itemId = `herb_${tier}`;
      const qty = rand(2, 4);
      await addItem(req.userId, itemId, qty);
      const gains = await grant(req.userId, { exp: 25 + tier * 10 });
      garden[index] = {};
      await run('UPDATE world_housing SET garden_json = $1, updated = $2 WHERE user_id = $3', [JSON.stringify(garden), now(), req.userId]);
      const crop = CROPS.find(c => c.key === plot.crop);
      const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [req.userId]);
      res.json({ ok: true, text: `You harvest ${qty} x ${itemName(itemId)} from your ${crop ? crop.name : 'garden'}.`, item: { id: itemId, name: itemName(itemId), qty }, gains, home: housingView(home), state: await stateFor(req.userId) });
    });
  }));

  app.post('/api/world/housing/visit', auth, safe(async (req, res) => {
    await transaction(async () => {
      const name = clean(req.body.username, 25).toLowerCase();
      if (!name) return bad(res, 'Enter a player name.');
      const target = await get('SELECT id, username FROM users WHERE username_lc = $1', [name]);
      if (!target) return bad(res, 'No player has that name.');
      if (target.id === req.userId) return bad(res, 'That is your own home. Open it from your house panel.');
      const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [target.id]);
      if (!home) return bad(res, `${target.username} does not own a home yet.`);
      await run('UPDATE world_housing SET visitors = visitors + 1 WHERE user_id = $1', [target.id]);
      const fresh = await get('SELECT * FROM world_housing WHERE user_id = $1', [target.id]);
      const tchar = await getChar(target.id);
      const cls = CL.classInfo(tchar.class);
      const text = `You visit ${fresh.name} in ${housingView(fresh).regionName}.`;
      res.json({ ok: true, text, home: housingView(fresh, target.username), owner: { username: target.username, level: tchar.level, className: cls.name }, state: await stateFor(req.userId) });
    });
  }));

  // ---- endless tower ----
  app.get('/api/world/tower', auth, safe(async (req, res) => res.json(await towerView(req.userId))));
  app.post('/api/world/tower/climb', auth, safe(async (req, res) => {
    const r = await transaction(async () => climbTower(req.userId));
    res.json({ ok: true, ...r, tower: await towerView(req.userId), state: await stateFor(req.userId) });
  }));

  // ---- class saga ----
  app.get('/api/world/classstory', auth, safe(async (req, res) => res.json(await classStoryView(req.userId))));
  app.post('/api/world/classstory/claim', auth, safe(async (req, res) => {
    await transaction(async () => {
      const char = await getChar(req.userId);
      const cls = char.class || CL.DEFAULT_CLASS;
      const claimedRow = await get('SELECT claimed FROM world_class_story WHERE user_id = $1 AND class = $2', [req.userId, cls]);
      const claimed = claimedRow ? claimedRow.claimed : 0;
      const defs = WD.classStory(cls);
      if (claimed >= defs.length) return bad(res, `You finished the ${cls} saga.`);
      const def = defs[claimed];
      if (char.level < def.levelReq) return bad(res, `Chapter ${def.n} needs character level ${def.levelReq}. You are level ${char.level}.`);
      const metrics = await metricsFor(req.userId);
      const missing = def.objectives.filter(o => (Number(metrics[o.key]) || 0) < o.need);
      if (missing.length) return bad(res, `Chapter ${def.n} is not complete. ${missing.map(o => `${o.label}: ${Math.min(Number(metrics[o.key]) || 0, o.need)}/${o.need}`).join(', ')}.`);
      await grant(req.userId, def.reward);
      await run(`INSERT INTO world_class_story (user_id, class, claimed, updated) VALUES ($1,$2,$3,$4)
        ON CONFLICT (user_id, class) DO UPDATE SET claimed = EXCLUDED.claimed, updated = EXCLUDED.updated`,
      [req.userId, cls, def.n, now()]);
      let extra = '';
      if (def.n === defs.length) {
        await addItem(req.userId, 'orb_basic', 1);
        extra = ` You also receive a Craftsman's Orb for finishing the ${cls} saga.`;
      }
      const text = `Chapter ${def.n} of the ${cls} saga complete: ${def.title}. Reward: ${preview(def.reward)}.${extra}`;
      await log(req.userId, `Completed ${cls} saga chapter ${def.n}.`);
      res.json({ ok: true, text, chapter: def.n, reward: def.reward, saga: await classStoryView(req.userId), state: await stateFor(req.userId) });
    });
  }));

  // ---- achievements ----
  app.get('/api/world/achievements', auth, safe(async (req, res) => {
    const keeper = await keeperOf(req.userId);
    const metrics = await metricsFor(req.userId);
    const claimed = new Set((await all('SELECT key FROM user_achievements WHERE user_id = $1 AND claimed = 1', [req.userId])).map(r => r.key));
    const defs = WD.ACHIEVEMENTS.filter(def => keeper || !def.secret);
    const list = defs.map(def => {
      const have = Number(metrics[def.metric]) || 0;
      return { ...def, have, done: have >= def.need, claimed: claimed.has(def.key), label: WD.METRIC_LABELS[def.metric] || def.metric, kind: 'achievement' };
    });
    const claimedDefs = list.filter(d => d.claimed);
    const unlocked = new Map((await all('SELECT key, created FROM user_milestones WHERE user_id = $1', [req.userId])).map(r => [r.key, r.created]));
    const milestones = WD.MILESTONES.map(def => {
      const have = Number(metrics[def.metric]) || 0;
      return { ...def, have, done: have >= def.need, unlocked: unlocked.has(def.key), unlockedAt: unlocked.get(def.key) || null, label: WD.METRIC_LABELS[def.metric] || def.metric };
    });
    res.json({
      list, total: list.length, claimedCount: claimedDefs.length, keeper,
      points: claimedDefs.reduce((n, d) => n + (d.points || 0), 0),
      maxPoints: list.reduce((n, d) => n + (d.points || 0), 0),
      milestones, milestoneTotal: milestones.length, milestoneCount: milestones.filter(m => m.done).length,
    });
  }));

  app.post('/api/world/achievements/claim', auth, safe(async (req, res) => {
    await transaction(async () => {
      const key = String(req.body.key || '');
      const def = WD.ACHIEVEMENT_BY_KEY[key];
      if (!def || (def.secret && !await keeperOf(req.userId))) return bad(res, 'No such achievement.');
      const seen = await get('SELECT claimed FROM user_achievements WHERE user_id = $1 AND key = $2', [req.userId, key]);
      if (seen && seen.claimed) return bad(res, 'You already claimed that achievement.');
      const metrics = await metricsFor(req.userId);
      if ((Number(metrics[def.metric]) || 0) < def.need) return bad(res, 'That achievement is not complete yet.');
      await run(`INSERT INTO user_achievements (user_id, key, claimed, created) VALUES ($1,$2,1,$3)
        ON CONFLICT (user_id, key) DO UPDATE SET claimed = 1`, [req.userId, key, now()]);
      await grant(req.userId, def.reward);
      if (def.reward.item) await addItem(req.userId, def.reward.item, 1);
      const text = `Achievement claimed: ${def.name}. Reward: ${preview(def.reward)}${def.reward.item ? `, ${itemName(def.reward.item)}` : ''}.`;
      await log(req.userId, `Achievement unlocked: ${def.name}.`);
      res.json({ ok: true, text, reward: def.reward, state: await stateFor(req.userId) });
    });
  }));

  // ---- profile card ----
  app.post('/api/world/profile', auth, safe(async (req, res) => {
    const r = await transaction(async () => updateProfile(req.userId, req.body || {}));
    if (r.error) return bad(res, r.error);
    res.json({ ok: true, text: 'Adventure card saved.', card: await profileCard(req.userId), state: await stateFor(req.userId) });
  }));
}

module.exports = {
  register, bump, metricsFor, grant, profileCard, classStorySummary,
  checkMilestones, milestoneText, visibleAchievements,
  worldView, towerView, towerFloor: WD.towerFloor, activeEvents, ensureProfile, grantDroppedMap,
  STAMINA_MAX, STAMINA_COST, MAP_COST,
  makeTreasureMap, mapView, grantMilestoneReward, spawnGuardian, guardianView,
  normalGarden, housingView, continentViews, updateProfile, climbTower, classStoryView,
  eventForContinent, spendStamina, staminaInfo, regenProfile, metricMap,
};
