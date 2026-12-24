'use strict';
// Core world systems: three continents, exploration, lore codex, treasure maps,
// dynamic events, housing, the Endless Tower, class sagas and achievements.
const { db, getChar, addItem, log, now, seed } = require('./db');
const G = require('./game');
const WD = require('./worlddata');
const CL = require('./classes');
const { isKeeper } = require('./mounts');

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

db.exec(`
CREATE TABLE IF NOT EXISTS world_profiles (
  user_id INTEGER PRIMARY KEY,
  continent_id TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  favorite TEXT NOT NULL DEFAULT '',
  showcase TEXT NOT NULL DEFAULT '[]',
  stamina INTEGER NOT NULL DEFAULT 120,
  stamina_at INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS world_explore (
  user_id INTEGER NOT NULL,
  site_id TEXT NOT NULL,
  continent_id TEXT NOT NULL,
  region_id TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, site_id)
);
CREATE TABLE IF NOT EXISTS world_lore (
  user_id INTEGER NOT NULL,
  lore_id TEXT NOT NULL,
  continent_id TEXT NOT NULL,
  region_id TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, lore_id)
);
CREATE TABLE IF NOT EXISTS treasure_maps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  continent_id TEXT NOT NULL,
  region_id TEXT NOT NULL,
  tier INTEGER NOT NULL DEFAULT 1,
  clue TEXT NOT NULL,
  reward_json TEXT NOT NULL DEFAULT '{}',
  created INTEGER NOT NULL,
  dug INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS treasure_maps_user ON treasure_maps (user_id, dug, id DESC);
CREATE TABLE IF NOT EXISTS world_event_claims (
  user_id INTEGER NOT NULL,
  event_key TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_key)
);
CREATE TABLE IF NOT EXISTS world_housing (
  user_id INTEGER PRIMARY KEY,
  continent_id TEXT NOT NULL,
  region_id TEXT NOT NULL,
  name TEXT NOT NULL,
  style TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  garden_json TEXT NOT NULL DEFAULT '[]',
  visitors INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS world_tower (
  user_id INTEGER PRIMARY KEY,
  floor INTEGER NOT NULL DEFAULT 1,
  best INTEGER NOT NULL DEFAULT 0,
  cleared INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS world_stats (
  user_id INTEGER NOT NULL,
  stat TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, stat)
);
CREATE TABLE IF NOT EXISTS world_class_story (
  user_id INTEGER NOT NULL,
  class TEXT NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, class)
);
CREATE TABLE IF NOT EXISTS user_achievements (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS user_milestones (
  user_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
`);

const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const parse = (json, fallback) => { try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; } };
const clampInt = (v, min, max, fallback = min) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const itemName = (id) => (seed.ITEMS[id] && seed.ITEMS[id].name) || id;


// ---- shared helpers ------------------------------------------------------
function ensureProfile(userId) {
  let p = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId);
  if (!p) {
    const t = now();
    db.prepare('INSERT OR IGNORE INTO world_profiles (user_id, stamina, stamina_at, updated) VALUES (?,?,?,?)')
      .run(userId, STAMINA_MAX, t, t);
    p = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId);
  }
  if (!p.stamina_at) {
    const t = now();
    db.prepare('UPDATE world_profiles SET stamina_at = ? WHERE user_id = ?').run(t, userId);
    p.stamina_at = t;
  }
  return p;
}

function regenProfile(userId) {
  let p = ensureProfile(userId);
  if (p.stamina < STAMINA_MAX) {
    const gain = Math.floor((now() - p.stamina_at) / STAMINA_TICK);
    if (gain > 0) {
      const value = Math.min(STAMINA_MAX, p.stamina + gain);
      const at = p.stamina_at + gain * STAMINA_TICK;
      db.prepare('UPDATE world_profiles SET stamina = ?, stamina_at = ? WHERE user_id = ?').run(value, at, userId);
      p = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId);
    }
  }
  return p;
}

function spendStamina(userId, cost) {
  const p = regenProfile(userId);
  if (p.stamina < cost) return { error: `You need ${cost} travel stamina. You have ${p.stamina}. Wait for it to recover.` };
  const t = now();
  const at = p.stamina >= STAMINA_MAX ? t : p.stamina_at;
  db.prepare('UPDATE world_profiles SET stamina = stamina - ?, stamina_at = ? WHERE user_id = ?').run(cost, at, userId);
  return { ok: true };
}

function staminaInfo(p) {
  const value = Math.max(0, Math.min(STAMINA_MAX, p.stamina));
  const nextInSec = value >= STAMINA_MAX ? 0 : Math.max(0, Math.ceil((p.stamina_at + STAMINA_TICK - now()) / 1000));
  return { value, max: STAMINA_MAX, nextInSec };
}

function bump(userId, stat, n = 1) {
  db.prepare(`INSERT INTO world_stats (user_id, stat, value) VALUES (?,?,?)
    ON CONFLICT(user_id, stat) DO UPDATE SET value = value + excluded.value`).run(userId, stat, Number(n) || 0);
  try { checkMilestones(userId); } catch { /* milestones optional */ }
}

function grant(userId, gains = {}) {
  const char = getChar(userId);
  if (!char) return { gold: 0, exp: 0, jade: 0, frags: 0 };
  const gold = Math.max(0, Math.round(Number(gains.gold) || 0));
  const jade = Math.max(0, Math.round(Number(gains.jade) || 0));
  const frags = Math.max(0, Math.round(Number(gains.frags) || 0));
  const exp = Math.max(0, Math.round(Number(gains.exp) || 0));
  if (gold || jade || frags) {
    db.prepare('UPDATE chars SET gold = gold + ?, jade = jade + ?, frags = frags + ? WHERE user_id = ?')
      .run(gold, jade, frags, userId);
  }
  if (exp > 0) {
    const fresh = getChar(userId);
    G.addExp(fresh, exp);
  }
  return { gold, exp, jade, frags };
}

function safeCount(sql, args = []) {
  try {
    const row = db.prepare(sql).get(...args);
    return (row && row.c) || 0;
  } catch { return 0; }
}

function metricMap(userId) {
  const rows = db.prepare('SELECT stat, value FROM world_stats WHERE user_id = ?').all(userId);
  return Object.fromEntries(rows.map(r => [r.stat, r.value]));
}

function metricsFor(userId) {
  const char = getChar(userId);
  const st = metricMap(userId);
  const n = (k) => Number(st[k]) || 0;
  const tower = db.prepare('SELECT * FROM world_tower WHERE user_id = ?').get(userId) || { best: 0, floor: 1 };
  const sites = safeCount('SELECT COUNT(*) c FROM world_explore WHERE user_id = ?', [userId]);
  const lore = safeCount('SELECT COUNT(*) c FROM world_lore WHERE user_id = ?', [userId]);
  const friends = Math.max(n('friends'), safeCount("SELECT COUNT(*) c FROM friends WHERE status = 'accepted' AND (requester = ? OR recipient = ?)", [userId, userId]));
  const mentees = Math.max(n('mentees'), safeCount("SELECT COUNT(*) c FROM mentor_links WHERE status = 'accepted' AND mentor = ?", [userId]));
  const hosted = Math.max(n('events_hosted'), safeCount("SELECT COUNT(*) c FROM community_events WHERE host = ? AND status = 'completed'", [userId]));
  return {
    kills: char ? char.kills : 0,
    wins: n('wins'),
    crafts: n('crafts'),
    level: char ? char.level : 1,
    tower_best: tower.best || 0,
    sites,
    lore,
    explore_pct: Math.round((sites / Math.max(1, WD.SITES_TOTAL)) * 100),
    wardrobe: safeCount('SELECT COUNT(*) c FROM user_wardrobe WHERE user_id = ?', [userId]),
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
    dungeons: safeCount("SELECT value c FROM title_counters WHERE user_id = ? AND stat = 'dungeons_cleared'", [userId]),
    bosses: safeCount("SELECT value c FROM title_counters WHERE user_id = ? AND stat = 'bosses_killed'", [userId]),
    fates: safeCount("SELECT value c FROM title_counters WHERE user_id = ? AND stat = 'fates_cleared'", [userId]),
    mounts: safeCount("SELECT COUNT(DISTINCT item_id) c FROM items WHERE owner = ? AND item_id LIKE 'mount_%'", [userId]),
    pets: safeCount('SELECT COUNT(*) c FROM user_pets WHERE user_id = ?', [userId]),
  };
}

function visibleAchievements(userId) {
  const keeper = isKeeper(userId);
  return WD.ACHIEVEMENTS.filter(def => keeper || !def.secret);
}

// ---- dynamic events ------------------------------------------------------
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

// ---- treasure maps -------------------------------------------------------
function mapTierFor() {
  return 1 + Math.floor(Math.pow(Math.random(), 1.7) * 5);
}

function makeTreasureMap(userId, continentId, region, tierOverride) {
  const tier = Math.max(1, Math.min(5, tierOverride || mapTierFor()));
  const site = region.sites[Math.floor(Math.random() * region.sites.length)];
  const itemId = treasureItemForTier(tier);
  const reward = {
    gold: tier * 400 + rand(0, 200), exp: tier * 180 + rand(0, 80),
    jade: tier + rand(0, 1), itemId,
  };
  const clue = `Travel to ${region.name} and look for the ${site.name}. ${site.desc}`;
  const info = db.prepare('INSERT INTO treasure_maps (user_id, continent_id, region_id, tier, clue, reward_json, created) VALUES (?,?,?,?,?,?,?)')
    .run(userId, continentId, region.id, tier, clue, JSON.stringify(reward), now());
  return { id: info.lastInsertRowid, continentId, regionId: region.id, regionName: region.name, tier, clue, reward, dug: 0 };
}

function mapView(row) {
  const region = WD.REGION_INDEX[row.region_id];
  const reward = parse(row.reward_json, {});
  const itemId = rewardItemId(reward.itemId);
  return {
    id: row.id, continentId: row.continent_id, regionId: row.region_id,
    regionName: region ? region.name : row.region_id, tier: row.tier, clue: row.clue,
    created: row.created, dug: !!row.dug,
    reward: { ...reward, itemId, itemName: itemName(itemId) },
    guardian: guardianView(db.prepare('SELECT * FROM treasure_guardians WHERE map_id = ?').get(row.id)),
  };
}

// ---- treasure map bonus chambers ----------------------------------------
const GUARDIAN_NAMES = ['Dustbound Sentinel', 'Mossgrown Warden', 'Tide Golem', 'Ember Colossus', 'Frost Revenant', 'Void Keeper'];
const GUARDIAN_CHANCE = process.env.TREASURE_GUARDIAN_CHANCE !== undefined ? Number(process.env.TREASURE_GUARDIAN_CHANCE) : 0.25;
db.exec(`CREATE TABLE IF NOT EXISTS treasure_guardians (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  map_id INTEGER NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  hp INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  reward_json TEXT NOT NULL DEFAULT '{}',
  created INTEGER NOT NULL,
  defeated INTEGER NOT NULL DEFAULT 0
)`);
db.exec('CREATE INDEX IF NOT EXISTS treasure_guardians_user ON treasure_guardians (user_id, defeated)');

function guardianView(row) {
  if (!row) return null;
  return { id: row.id, mapId: row.map_id, name: row.name, hp: row.hp, maxHp: row.max_hp, waiting: !row.defeated, defeated: !!row.defeated };
}

function spawnGuardian(userId, mapRow) {
  const char = getChar(userId);
  if (!char) return null;
  const stats = G.statsFor(char);
  const tier = Math.max(1, Number(mapRow.tier) || 1);
  const name = GUARDIAN_NAMES[(tier - 1 + (mapRow.id % 3)) % GUARDIAN_NAMES.length];
  const hp = Math.max(20, Math.round(stats.power * 5 + stats.defence * 2));
  const itemPool = ['gem', 'jade', 'orb_basic', 'rare_star_sand', 'rare_moon_silk', 'rare_dragon_amber'];
  const itemId = itemPool[Math.min(itemPool.length - 1, tier - 1)] || 'gem';
  const reward = { gold: tier * 350 + rand(0, 180), exp: tier * 160 + rand(0, 60), jade: tier, itemId };
  const info = db.prepare('INSERT INTO treasure_guardians (map_id, user_id, name, hp, max_hp, status, reward_json, created) VALUES (?,?,?,?,?,?,?,?)')
    .run(mapRow.id, userId, name, hp, hp, 'waiting', JSON.stringify(reward), now());
  return { id: info.lastInsertRowid, mapId: mapRow.id, name, waiting: true, defeated: false };
}

// A world treasure map dropped by a monster. The region fits the character's level.
function grantDroppedMap(userId) {
  const char = getChar(userId);
  if (!char) return null;
  const level = Math.max(1, Number(char.level) || 1);
  const near = [...WD.REGIONS].sort((a, b) => Math.abs(a.level - level) - Math.abs(b.level - level)).slice(0, 6);
  const region = near[rand(0, near.length - 1)] || WD.REGIONS[0];
  const continent = WD.CONTINENT_BY_ID[region.continentId];
  const tier = Math.max(1, Math.min(5, 1 + Math.floor(level / 60)));
  return makeTreasureMap(userId, continent ? continent.id : region.continentId, region, tier);
}

// ---- housing views -------------------------------------------------------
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

// ---- world view ----------------------------------------------------------
function discoveredSets(userId) {
  const sites = db.prepare('SELECT site_id FROM world_explore WHERE user_id = ?').all(userId);
  const lore = db.prepare('SELECT lore_id FROM world_lore WHERE user_id = ?').all(userId);
  return { siteSet: new Set(sites.map(r => r.site_id)), loreSet: new Set(lore.map(r => r.lore_id)) };
}

function continentViews(userId) {
  const { siteSet, loreSet } = discoveredSets(userId);
  const char = getChar(userId);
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
          id: s.id,
          name: found ? s.name : 'Undiscovered Site',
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

function worldView(userId) {
  const profile = regenProfile(userId);
  const continents = continentViews(userId);
  const selected = profile.continent_id || null;
  const tower = db.prepare('SELECT * FROM world_tower WHERE user_id = ?').get(userId) || { floor: 1, best: 0, cleared: 0 };
  const housing = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(userId);
  const mapsCount = db.prepare('SELECT COUNT(*) c FROM treasure_maps WHERE user_id = ? AND dug = 0').get(userId).c;
  const { loreSet } = discoveredSets(userId);
  const loreEntries = [...loreSet].map(id => {
    const hit = WD.LORE_INDEX[id];
    return hit ? { id: hit.entry.id, continentId: hit.entry.continentId, regionId: hit.entry.regionId, title: hit.entry.title, text: hit.entry.text, found: true } : null;
  }).filter(Boolean);
  const metrics = metricsFor(userId);
  const visible = visibleAchievements(userId);
  const visibleKeys = new Set(visible.map(d => d.key));
  const claimedRows = db.prepare('SELECT key FROM user_achievements WHERE user_id = ? AND claimed = 1').all(userId);
  const claimedDefs = claimedRows.map(r => WD.ACHIEVEMENT_BY_KEY[r.key]).filter(d => d && visibleKeys.has(d.key));
  const milestoneCount = db.prepare('SELECT COUNT(*) c FROM user_milestones WHERE user_id = ?').get(userId).c;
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

function profileCard(userId) {
  const profile = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId) || {};
  const metrics = metricsFor(userId);
  const claimedRows = db.prepare('SELECT key FROM user_achievements WHERE user_id = ? AND claimed = 1').all(userId);
  const claimedDefs = claimedRows.map(r => WD.ACHIEVEMENT_BY_KEY[r.key]).filter(d => d && !d.secret);
  const showcaseKeys = parse(profile.showcase, []);
  const showcase = (Array.isArray(showcaseKeys) ? showcaseKeys : [])
    .map(k => WD.ACHIEVEMENT_BY_KEY[k]).filter(d => d && !d.secret).slice(0, 4);
  const topRow = db.prepare(`SELECT continent_id, COUNT(*) c FROM world_explore WHERE user_id = ?
    GROUP BY continent_id ORDER BY c DESC LIMIT 1`).get(userId);
  const top = topRow ? WD.CONTINENT_BY_ID[topRow.continent_id] : null;
  const housing = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(userId);
  return {
    bio: profile.bio || '', favorite: profile.favorite || profile.continent_id || '',
    showcase, explorePct: metrics.explore_pct, loreFound: metrics.lore, loreTotal: WD.LORE_TOTAL,
    towerBest: metrics.tower_best, achievementsPoints: claimedDefs.reduce((n, d) => n + (d.points || 0), 0),
    achievementsClaimed: claimedDefs.length, friendsCount: metrics.friends,
    housing: housing ? housingView(housing) : null, topContinent: top ? top.name : null,
  };
}

// ---- tower fight ---------------------------------------------------------
function towerView(userId) {
  const row = db.prepare('SELECT * FROM world_tower WHERE user_id = ?').get(userId) || { floor: 1, best: 0, cleared: 0 };
  const floor = Math.max(1, row.floor || 1);
  const board = db.prepare(`SELECT u.username, c.level, w.best, w.cleared
    FROM world_tower w JOIN users u ON u.id = w.user_id JOIN chars c ON c.user_id = w.user_id
    WHERE u.npc = 0 ORDER BY w.best DESC, w.cleared DESC LIMIT 20`).all();
  return {
    floor, best: row.best || 0, cleared: row.cleared || 0, next: WD.towerFloor(floor),
    leaderboard: board.map(r => ({ username: r.username, level: r.level, best: r.best, cleared: r.cleared })),
    milestones: WD.TOWER_MILESTONES,
  };
}

function climbTower(userId) {
  const char = getChar(userId);
  const row = db.prepare('SELECT * FROM world_tower WHERE user_id = ?').get(userId) || { floor: 1, best: 0, cleared: 0 };
  const floor = Math.max(1, row.floor || 1);
  const boss = WD.towerFloor(floor);
  const stats = G.statsFor(char);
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
      lines.push(crit ? `Critical hit! You strike ${boss.name} for ${G.fmt(dmg)} damage.` : `You strike ${boss.name} for ${G.fmt(dmg)} damage.`);
      if (bhp <= 0) { result = 'win'; break; }
    } else {
      lines.push(`${boss.name} avoids your attack.`);
    }
    if (Math.random() < bossHitChance) {
      let dmg = Math.max(1, Math.round((boss.atk * (0.85 + Math.random() * 0.3) - stats.defence * 0.45) * (stats.takenMult || 1) * (stats.role === 'Tank' ? 0.9 : 1)));
      php = Math.max(0, php - dmg);
      lines.push(`${boss.name} hits you for ${G.fmt(dmg)} damage.`);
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
    db.prepare(`INSERT INTO world_tower (user_id, floor, best, cleared, updated) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET floor = excluded.floor, best = excluded.best, cleared = excluded.cleared, updated = excluded.updated`)
      .run(userId, newFloor, best, cleared, now());
    grant(userId, reward);
    bump(userId, 'tower_clears', 1);
    if (floor % 5 === 0) {
      const continent = WD.CONTINENT_BY_ID[profileContinent(userId)] || WD.CONTINENTS[0];
      const region = continent.regions[rand(0, continent.regions.length - 1)];
      map = makeTreasureMap(userId, continent.id, region, Math.min(5, 1 + Math.floor(floor / 15)));
      log(userId, `Tower floor ${floor} cleared. Treasure map found.`);
    } else {
      log(userId, `Tower floor ${floor} cleared.`);
    }
    lines.push(`Floor ${floor} cleared! Reward: ${G.fmt(reward.gold)} Crowns, ${G.fmt(reward.exp)} exp and ${reward.jade} Spiritstone.${map ? ' A treasure map drops!' : ''}`);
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

function profileContinent(userId) {
  const p = db.prepare('SELECT continent_id FROM world_profiles WHERE user_id = ?').get(userId);
  return p && p.continent_id ? p.continent_id : 'valenmark';
}

// ---- class saga ----------------------------------------------------------
function classStoryView(userId) {
  const char = getChar(userId);
  const name = char.class || CL.DEFAULT_CLASS;
  const claimedRow = db.prepare('SELECT claimed FROM world_class_story WHERE user_id = ? AND class = ?').get(userId, name);
  const claimed = claimedRow ? claimedRow.claimed : 0;
  const metrics = metricsFor(userId);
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

// Short class saga summary for the left sidebar.
function classStorySummary(userId) {
  const char = getChar(userId);
  if (!char) return null;
  const name = char.class || CL.DEFAULT_CLASS;
  const claimedRow = db.prepare('SELECT claimed FROM world_class_story WHERE user_id = ? AND class = ?').get(userId, name);
  const claimed = claimedRow ? claimedRow.claimed : 0;
  const defs = WD.classStory(name);
  const total = defs.length;
  if (claimed >= total) return { className: name, claimedCount: claimed, total, complete: true, chapter: null };
  const def = defs[claimed];
  const metrics = metricsFor(userId);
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

// ---- profile update ------------------------------------------------------
function updateProfile(userId, body = {}) {
  ensureProfile(userId);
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
  db.prepare('UPDATE world_profiles SET bio = ?, favorite = ?, showcase = ?, updated = ? WHERE user_id = ?')
    .run(bio, favorite, JSON.stringify(showcase), now(), userId);
  return { ok: true, bio, favorite, showcase };
}

// ---- milestones ----------------------------------------------------------
function milestoneText(def, username) {
  return String(def.message || `${username} reached ${def.need} ${def.metric}.`)
    .replace(/\{name\}/g, username)
    .replace(/\{need\}/g, Number(def.need).toLocaleString('en-GB'));
}

function milestoneRewardText(gains = {}) {
  const parts = [];
  if (gains.gold) parts.push(`${G.fmt(gains.gold)} Crowns`);
  if (gains.jade) parts.push(`${G.fmt(gains.jade)} Spiritstone`);
  if (gains.item) parts.push(itemName(gains.item));
  return parts.join(' and ');
}

function grantMilestoneReward(userId, reward = {}) {
  const gold = Math.max(0, Math.round(Number(reward.gold) || 0));
  const jade = Math.max(0, Math.round(Number(reward.jade) || 0));
  if (gold || jade) {
    db.prepare('UPDATE chars SET gold = gold + ?, jade = jade + ? WHERE user_id = ?').run(gold, jade, userId);
  }
  if (reward.item) addItem(userId, reward.item, 1);
}

// Unlock milestones the player has reached. Each milestone posts one green
// global chat message with its reward the first time it is reached.
function checkMilestones(userId, opts = {}) {
  const char = getChar(userId);
  const user = db.prepare('SELECT username, npc FROM users WHERE id = ?').get(userId);
  if (!char || !user || user.npc) return [];
  const metrics = metricsFor(userId);
  const seen = new Set(db.prepare('SELECT key FROM user_milestones WHERE user_id = ?').all(userId).map(r => r.key));
  const newly = [];
  db.transaction(() => {
    const t = now();
    for (const def of WD.MILESTONES) {
      if (seen.has(def.key)) continue;
      if ((Number(metrics[def.metric]) || 0) < def.need) continue;
      const info = db.prepare('INSERT OR IGNORE INTO user_milestones (user_id, key, created) VALUES (?,?,?)').run(userId, def.key, t);
      if (!info.changes) continue;
      newly.push(def);
      if (opts.announce !== false) {
        const rewardLine = milestoneRewardText(def.reward);
        if (def.reward) grantMilestoneReward(userId, def.reward);
        const line = `Milestone: ${milestoneText(def, user.username)}${rewardLine ? ` Reward: ${rewardLine}.` : ''}`;
        db.prepare(`INSERT INTO chat (user_id, username, channel, message, created, mount, area_id, target, system, milestone)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(0, 'Realm Watch', 'global', line, t, '', 0, null, 1, 1);
        log(userId, line);
      }
    }
    if (newly.length && opts.announce !== false) {
      db.prepare('DELETE FROM chat WHERE id < (SELECT MAX(id) - 400 FROM chat)').run();
    }
  })();
  return newly;
}

// ---- HTTP routes ---------------------------------------------------------
function register(app, helpers) {
  const { auth, bad, stateFor, clean } = helpers;
  const preview = (g) => [
    g.gold ? `${G.fmt(g.gold)} Crowns` : '', g.jade ? `${G.fmt(g.jade)} Spiritstone` : '', g.exp ? `${G.fmt(g.exp)} exp` : '',
  ].filter(Boolean).join(', ');

  app.get('/api/world', auth, (req, res) => res.json(worldView(req.userId)));

  app.post('/api/world/continent', auth, (req, res) => {
    const id = String(req.body.continentId || '');
    if (!WD.CONTINENT_BY_ID[id]) return bad(res, 'Pick one of the three continents.');
    ensureProfile(req.userId);
    db.prepare('UPDATE world_profiles SET continent_id = ?, favorite = CASE WHEN favorite = \'\' THEN ? ELSE favorite END, updated = ? WHERE user_id = ?')
      .run(id, id, now(), req.userId);
    res.json({ ok: true, text: `You now explore ${WD.CONTINENT_BY_ID[id].name}.`, continentId: id, world: worldView(req.userId), state: stateFor(req.userId) });
  });

  app.post('/api/world/explore', auth, (req, res) => {
    const siteId = String(req.body.siteId || '');
    const hit = WD.SITE_INDEX[siteId];
    if (!hit) return bad(res, 'No such site.');
    const profile = ensureProfile(req.userId);
    if (profile.continent_id && profile.continent_id !== hit.site.continentId) {
      return bad(res, `That site is in ${hit.continent.name}. Select that continent first.`);
    }
    if (!profile.continent_id) {
      db.prepare('UPDATE world_profiles SET continent_id = ?, updated = ? WHERE user_id = ?').run(hit.site.continentId, now(), req.userId);
    }
    const seen = db.prepare('SELECT 1 FROM world_explore WHERE user_id = ? AND site_id = ?').get(req.userId, siteId);
    if (seen) return bad(res, 'You already discovered that site.');
    const char = getChar(req.userId);
    if (!char) return bad(res, 'No character found.');
    if (char.level < hit.region.level) {
      return bad(res, `You need character level ${hit.region.level} to survey ${hit.region.name}.`);
    }
    const regionIdx = hit.continent.regions.findIndex(r => r.id === hit.region.id);
    if (regionIdx > 0) {
      const prev = hit.continent.regions[regionIdx - 1];
      const prevFound = db.prepare('SELECT COUNT(*) c FROM world_explore WHERE user_id = ? AND region_id = ?').get(req.userId, prev.id).c;
      if (prevFound < prev.sites.length) {
        return bad(res, `Discover all ${prev.sites.length} sites in ${prev.name} before you survey ${hit.region.name}.`);
      }
    }
    const siteIdx = hit.region.sites.findIndex(s => s.id === siteId);
    if (siteIdx > 0) {
      const prevSite = hit.region.sites[siteIdx - 1];
      const prevSeen = db.prepare('SELECT 1 FROM world_explore WHERE user_id = ? AND site_id = ?').get(req.userId, prevSite.id);
      if (!prevSeen) return bad(res, `Survey the earlier site in ${hit.region.name} first.`);
    }
    const spent = spendStamina(req.userId, STAMINA_COST);
    if (spent.error) return bad(res, spent.error);
    const t = now();
    db.prepare('INSERT INTO world_explore (user_id, site_id, continent_id, region_id, created) VALUES (?,?,?,?,?)')
      .run(req.userId, siteId, hit.site.continentId, hit.region.id, t);
    const gains = grant(req.userId, { gold: 80 + char.level * 8, exp: 40 + char.level * 6, jade: rand(1, 2) });
    bump(req.userId, 'sites', 1);
    const count = db.prepare('SELECT COUNT(*) c FROM world_explore WHERE user_id = ?').get(req.userId).c;
    let lore = null;
    if (count % 2 === 0) {
      const found = new Set(db.prepare('SELECT lore_id FROM world_lore WHERE user_id = ?').all(req.userId).map(r => r.lore_id));
      const next = hit.region.lore.find(l => !found.has(l.id));
      if (next) {
        db.prepare('INSERT INTO world_lore (user_id, lore_id, continent_id, region_id, created) VALUES (?,?,?,?,?)')
          .run(req.userId, next.id, hit.site.continentId, hit.region.id, t);
        lore = { id: next.id, title: next.title, text: next.text };
        bump(req.userId, 'lore', 1);
      } else {
        gains.jade += 2;
        db.prepare('UPDATE chars SET jade = jade + 2 WHERE user_id = ?').run(req.userId);
      }
    }
    let map = null;
    if (Math.random() < 0.3) {
      map = makeTreasureMap(req.userId, hit.site.continentId, hit.region);
    }
    let text = `Discovered ${hit.site.name} in ${hit.region.name}. You gain ${preview(gains)}.`;
    if (lore) text += ` Lore recovered: ${lore.title}.`;
    if (map) text += ' You find a treasure map.';
    log(req.userId, `Discovered ${hit.site.name} in ${hit.region.name}.`);
    res.json({ ok: true, text, gains, lore, map, regionName: hit.region.name, site: hit.site, world: worldView(req.userId), state: stateFor(req.userId) });
  });

  app.get('/api/world/lore', auth, (req, res) => {
    const rows = db.prepare('SELECT lore_id, continent_id, region_id, created FROM world_lore WHERE user_id = ? ORDER BY created DESC, lore_id').all(req.userId);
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
  });

  app.get('/api/world/treasure', auth, (req, res) => {
    const rows = db.prepare('SELECT * FROM treasure_maps WHERE user_id = ? ORDER BY dug ASC, id DESC LIMIT 60').all(req.userId);
    res.json({ maps: rows.map(mapView), cost: MAP_COST });
  });

  app.post('/api/world/treasure/buy', auth, (req, res) => {
    const profile = ensureProfile(req.userId);
    const cid = profile.continent_id || 'valenmark';
    const continent = WD.CONTINENT_BY_ID[cid];
    const char = getChar(req.userId);
    if (char.gold < MAP_COST) return bad(res, `A treasure map costs ${MAP_COST} Crowns.`);
    db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(MAP_COST, req.userId);
    const region = continent.regions[rand(0, continent.regions.length - 1)];
    const map = makeTreasureMap(req.userId, cid, region);
    log(req.userId, `Bought a treasure map for ${region.name}.`);
    res.json({ ok: true, text: `You buy a map for ${region.name}. ${map.clue}`, map, state: stateFor(req.userId) });
  });

  app.post('/api/world/treasure/dig', auth, (req, res) => {
    const id = parseInt(req.body.id, 10) || 0;
    const row = db.prepare('SELECT * FROM treasure_maps WHERE id = ? AND user_id = ?').get(id, req.userId);
    if (!row) return bad(res, 'No such treasure map.');
    if (row.dug) return bad(res, 'You already dug up that treasure.');
    const reward = parse(row.reward_json, {});
    const itemId = rewardItemId(reward.itemId);
    const gains = grant(req.userId, { gold: reward.gold || 0, exp: reward.exp || 0, jade: reward.jade || 0 });
    addItem(req.userId, itemId, 1);
    db.prepare('UPDATE treasure_maps SET dug = 1 WHERE id = ?').run(id);
    const region = WD.REGION_INDEX[row.region_id];
    // Some caches wake a guardian who guards a bonus chamber with extra loot.
    let guardian = null;
    if (Math.random() < GUARDIAN_CHANCE) guardian = spawnGuardian(req.userId, row);
    let text = `You dig at ${region ? region.name : 'the marked spot'} and find ${preview(gains)} and ${itemName(itemId)}.`;
    if (guardian) text += ` A guardian wakes: ${guardian.name} guards a bonus chamber on this map.`;
    log(req.userId, `Treasure map dug in ${region ? region.name : 'the wilds'}.`);
    res.json({ ok: true, text, gains, item: { id: itemId, name: itemName(itemId) }, guardian: guardian ? guardianView(db.prepare('SELECT * FROM treasure_guardians WHERE id = ?').get(guardian.id)) : null, state: stateFor(req.userId) });
  });

  app.post('/api/world/treasure/guardian/fight', auth, (req, res) => {
    const id = parseInt(req.body.id, 10) || 0;
    const g = db.prepare('SELECT * FROM treasure_guardians WHERE id = ? AND user_id = ?').get(id, req.userId);
    if (!g) return bad(res, 'No such bonus chamber.');
    if (g.defeated) return bad(res, 'This bonus chamber is already cleared.');
    const char = getChar(req.userId);
    const stats = G.statsFor(char);
    const mapRow = db.prepare('SELECT * FROM treasure_maps WHERE id = ?').get(g.map_id) || { tier: 1 };
    const tier = Math.max(1, Number(mapRow.tier) || 1);
    let ghp = g.hp > 0 ? g.hp : g.max_hp, php = stats.health, rounds = 0;
    const lines = [];
    while (ghp > 0 && php > 0 && rounds < 30) {
      rounds++;
      const pd = Math.max(1, Math.round(stats.power * (0.9 + Math.random() * 0.25)));
      ghp = Math.max(0, ghp - pd);
      lines.push(`Round ${rounds}: You strike ${g.name} for ${G.fmt(pd)} damage.`);
      if (ghp <= 0) break;
      const bd = Math.max(1, Math.round((stats.health * 0.035 + tier * 3) * (0.85 + Math.random() * 0.3)));
      php = Math.max(0, php - bd);
      lines.push(`${g.name} strikes back for ${G.fmt(bd)} damage.`);
    }
    const won = ghp <= 0;
    if (won) {
      const reward = parse(g.reward_json, {});
      const gains = grant(req.userId, { gold: reward.gold || 0, exp: reward.exp || 0, jade: reward.jade || 0 });
      const itemId = rewardItemId(reward.itemId);
      addItem(req.userId, itemId, 1);
      db.prepare("UPDATE treasure_guardians SET hp = 0, defeated = 1, status = 'defeated' WHERE id = ?").run(g.id);
      const text = `You defeat ${g.name} in ${rounds} round${rounds === 1 ? '' : 's'}! The bonus chamber gives ${preview(gains)} and ${itemName(itemId)}.`;
      log(req.userId, `Cleared a treasure map bonus chamber guarded by ${g.name}.`);
      return res.json({ ok: true, won, rounds, lines, text, reward: { ...gains, item: { id: itemId, name: itemName(itemId) } }, mapId: g.map_id, guardian: guardianView(db.prepare('SELECT * FROM treasure_guardians WHERE id = ?').get(g.id)), state: stateFor(req.userId) });
    }
    db.prepare('UPDATE chars SET health_now = ?, hp_at = ? WHERE user_id = ?').run(Math.max(1, php), now(), req.userId);
    db.prepare('UPDATE treasure_guardians SET hp = ? WHERE id = ?').run(ghp, g.id);
    const text = `${g.name} wins after ${rounds} round${rounds === 1 ? '' : 's'}. You left it with ${G.fmt(ghp)} / ${G.fmt(g.max_hp)} health. Rest and try the chamber again.`;
    log(req.userId, `Lost to the bonus chamber guardian ${g.name}.`);
    const fresh = db.prepare('SELECT * FROM treasure_guardians WHERE id = ?').get(g.id);
    res.json({ ok: true, won, rounds, lines, text, reward: null, mapId: g.map_id, guardian: guardianView(fresh), state: stateFor(req.userId) });
  });

  app.post('/api/world/event/join', auth, (req, res) => {
    const cid = String(req.body.continentId || '');
    if (!WD.CONTINENT_BY_ID[cid]) return bad(res, 'Pick one of the three continents.');
    const ev = eventForContinent(cid);
    if (!ev) return bad(res, 'No world event is active there.');
    const seen = db.prepare('SELECT 1 FROM world_event_claims WHERE user_id = ? AND event_key = ?').get(req.userId, ev.key);
    if (seen) return bad(res, 'You already took part in this event. A new event comes soon.');
    db.prepare('INSERT INTO world_event_claims (user_id, event_key, created) VALUES (?,?,?)').run(req.userId, ev.key, now());
    const gains = grant(req.userId, { gold: 500 + rand(0, 1000), exp: 300 + rand(0, 700), jade: rand(2, 4) });
    bump(req.userId, 'events_attended', 1);
    let map = null;
    if (Math.random() < 0.5) {
      const continent = WD.CONTINENT_BY_ID[cid];
      map = makeTreasureMap(req.userId, cid, continent.regions[rand(0, continent.regions.length - 1)]);
    }
    const text = `You join ${ev.name} and gain ${preview(gains)}.${map ? ' You also find a treasure map.' : ''}`;
    log(req.userId, `Took part in ${ev.name}.`);
    res.json({ ok: true, text, gains, map, state: stateFor(req.userId) });
  });

  // ---- housing ----
  app.get('/api/world/housing', auth, (req, res) => {
    const row = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId);
    res.json({
      mine: row ? housingView(row) : null,
      styles: HOUSING_STYLES, crops: CROPS,
      regions: WD.REGIONS.map(r => ({ id: r.id, name: r.name, continentId: r.continentId, continentName: WD.CONTINENT_BY_ID[r.continentId].name })),
      cost: 50000, plantCost: 100, growSeconds: 60,
    });
  });

  app.post('/api/world/housing/buy', auth, (req, res) => {
    if (db.prepare('SELECT 1 FROM world_housing WHERE user_id = ?').get(req.userId)) return bad(res, 'You already own a home.');
    const cid = String(req.body.continentId || '');
    const rid = String(req.body.regionId || '');
    const region = WD.REGION_INDEX[rid];
    if (!WD.CONTINENT_BY_ID[cid] || !region || region.continentId !== cid) return bad(res, 'Pick a region on that continent.');
    const name = clean(req.body.name, 28);
    if (name.length < 2) return bad(res, 'Give your home a name of 2 to 28 characters.');
    const style = HOUSING_STYLES.includes(req.body.style) ? req.body.style : HOUSING_STYLES[0];
    const char = getChar(req.userId);
    if (char.gold < 50000) return bad(res, 'A home costs 50,000 Crowns.');
    db.prepare('UPDATE chars SET gold = gold - 50000 WHERE user_id = ?').run(req.userId);
    const t = now();
    db.prepare('INSERT INTO world_housing (user_id, continent_id, region_id, name, style, level, garden_json, visitors, created, updated) VALUES (?,?,?,?,?,1,?,0,?,?)')
      .run(req.userId, cid, rid, name, style, JSON.stringify(normalGarden('[]')), t, t);
    log(req.userId, `Bought a home named ${name} in ${region.name}.`);
    res.json({ ok: true, text: `${name} is now your home in ${region.name}.`, home: housingView(db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId)), state: stateFor(req.userId) });
  });

  app.post('/api/world/housing/update', auth, (req, res) => {
    const row = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId);
    if (!row) return bad(res, 'You do not own a home yet.');
    const name = req.body.name !== undefined ? clean(req.body.name, 28) : row.name;
    if (name.length < 2) return bad(res, 'Give your home a name of 2 to 28 characters.');
    const style = HOUSING_STYLES.includes(req.body.style) ? req.body.style : row.style;
    const visitors = req.body.visitors !== undefined ? (req.body.visitors ? 1 : 0) : 1;
    db.prepare('UPDATE world_housing SET name = ?, style = ?, visitors = ?, updated = ? WHERE user_id = ?')
      .run(name, style, visitors, now(), req.userId);
    res.json({ ok: true, text: 'Home saved.', home: housingView(db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId)) });
  });

  app.post('/api/world/housing/plant', auth, (req, res) => {
    const row = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId);
    if (!row) return bad(res, 'You do not own a home yet.');
    const index = clampInt(req.body.index, 0, 3, 0);
    const crop = CROPS.some(c => c.key === req.body.crop) ? req.body.crop : CROPS[0].key;
    const garden = normalGarden(row.garden_json);
    if (garden[index] && garden[index].crop) return bad(res, 'That plot already has a plant.');
    const char = getChar(req.userId);
    if (char.gold < 100) return bad(res, 'Seeds cost 100 Crowns.');
    db.prepare('UPDATE chars SET gold = gold - 100 WHERE user_id = ?').run(req.userId);
    const t = now();
    garden[index] = { crop, plantedAt: t, readyAt: t + 60000 };
    db.prepare('UPDATE world_housing SET garden_json = ?, updated = ? WHERE user_id = ?').run(JSON.stringify(garden), t, req.userId);
    res.json({ ok: true, text: 'You plant a seed. It will be ready in one minute.', home: housingView(db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId)), state: stateFor(req.userId) });
  });

  app.post('/api/world/housing/harvest', auth, (req, res) => {
    const row = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId);
    if (!row) return bad(res, 'You do not own a home yet.');
    const index = clampInt(req.body.index, 0, 3, 0);
    const garden = normalGarden(row.garden_json);
    const plot = garden[index];
    if (!plot || !plot.crop) return bad(res, 'Nothing is planted there.');
    if (plot.readyAt > now()) {
      const wait = Math.ceil((plot.readyAt - now()) / 1000);
      return bad(res, `That plant is not ready. Wait ${wait} seconds.`);
    }
    const char = getChar(req.userId);
    const tier = Math.max(0, Math.min(9, Math.floor((char.level - 1) / 30)));
    const itemId = `herb_${tier}`;
    const qty = rand(2, 4);
    addItem(req.userId, itemId, qty);
    const gains = grant(req.userId, { exp: 25 + tier * 10 });
    garden[index] = {};
    db.prepare('UPDATE world_housing SET garden_json = ?, updated = ? WHERE user_id = ?').run(JSON.stringify(garden), now(), req.userId);
    const crop = CROPS.find(c => c.key === plot.crop);
    res.json({ ok: true, text: `You harvest ${qty} x ${itemName(itemId)} from your ${crop ? crop.name : 'garden'}.`, item: { id: itemId, name: itemName(itemId), qty }, gains, home: housingView(db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(req.userId)), state: stateFor(req.userId) });
  });

  app.post('/api/world/housing/visit', auth, (req, res) => {
    const name = clean(req.body.username, 25).toLowerCase();
    if (!name) return bad(res, 'Enter a player name.');
    const target = db.prepare('SELECT id, username FROM users WHERE username_lc = ?').get(name);
    if (!target) return bad(res, 'No player has that name.');
    if (target.id === req.userId) return bad(res, 'That is your own home. Open it from your house panel.');
    const home = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(target.id);
    if (!home) return bad(res, `${target.username} does not own a home yet.`);
    db.prepare('UPDATE world_housing SET visitors = visitors + 1 WHERE user_id = ?').run(target.id);
    const fresh = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(target.id);
    const tchar = getChar(target.id);
    const cls = CL.classInfo(tchar.class);
    const text = `You visit ${fresh.name} in ${housingView(fresh).regionName}.`;
    res.json({ ok: true, text, home: housingView(fresh, target.username), owner: { username: target.username, level: tchar.level, className: cls.name }, state: stateFor(req.userId) });
  });

  // ---- endless tower ----
  app.get('/api/world/tower', auth, (req, res) => res.json(towerView(req.userId)));
  app.post('/api/world/tower/climb', auth, (req, res) => {
    const r = climbTower(req.userId);
    res.json({ ok: true, ...r, tower: towerView(req.userId), state: stateFor(req.userId) });
  });

  // ---- class saga ----
  app.get('/api/world/classstory', auth, (req, res) => res.json(classStoryView(req.userId)));
  app.post('/api/world/classstory/claim', auth, (req, res) => {
    const char = getChar(req.userId);
    const cls = char.class || CL.DEFAULT_CLASS;
    const claimedRow = db.prepare('SELECT claimed FROM world_class_story WHERE user_id = ? AND class = ?').get(req.userId, cls);
    const claimed = claimedRow ? claimedRow.claimed : 0;
    const defs = WD.classStory(cls);
    if (claimed >= defs.length) return bad(res, `You finished the ${cls} saga.`);
    const def = defs[claimed];
    if (char.level < def.levelReq) return bad(res, `Chapter ${def.n} needs character level ${def.levelReq}. You are level ${char.level}.`);
    const metrics = metricsFor(req.userId);
    const missing = def.objectives.filter(o => (Number(metrics[o.key]) || 0) < o.need);
    if (missing.length) return bad(res, `Chapter ${def.n} is not complete. ${missing.map(o => `${o.label}: ${Math.min(Number(metrics[o.key]) || 0, o.need)}/${o.need}`).join(', ')}.`);
    grant(req.userId, def.reward);
    db.prepare(`INSERT INTO world_class_story (user_id, class, claimed, updated) VALUES (?,?,?,?)
      ON CONFLICT(user_id, class) DO UPDATE SET claimed = excluded.claimed, updated = excluded.updated`)
      .run(req.userId, cls, def.n, now());
    let extra = '';
    if (def.n === defs.length) {
      addItem(req.userId, 'orb_basic', 1);
      extra = ` You also receive a Craftsman's Orb for finishing the ${cls} saga.`;
    }
    const text = `Chapter ${def.n} of the ${cls} saga complete: ${def.title}. Reward: ${preview(def.reward)}.${extra}`;
    log(req.userId, `Completed ${cls} saga chapter ${def.n}.`);
    res.json({ ok: true, text, chapter: def.n, reward: def.reward, saga: classStoryView(req.userId), state: stateFor(req.userId) });
  });

  // ---- achievements ----
  app.get('/api/world/achievements', auth, (req, res) => {
    const keeper = isKeeper(req.userId);
    const metrics = metricsFor(req.userId);
    const claimed = new Set(db.prepare('SELECT key FROM user_achievements WHERE user_id = ? AND claimed = 1').all(req.userId).map(r => r.key));
    const defs = WD.ACHIEVEMENTS.filter(def => keeper || !def.secret);
    const list = defs.map(def => {
      const have = Number(metrics[def.metric]) || 0;
      return { ...def, have, done: have >= def.need, claimed: claimed.has(def.key), label: WD.METRIC_LABELS[def.metric] || def.metric, kind: 'achievement' };
    });
    const claimedDefs = list.filter(d => d.claimed);
    const unlocked = new Map(db.prepare('SELECT key, created FROM user_milestones WHERE user_id = ?').all(req.userId).map(r => [r.key, r.created]));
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
  });

  app.post('/api/world/achievements/claim', auth, (req, res) => {
    const key = String(req.body.key || '');
    const def = WD.ACHIEVEMENT_BY_KEY[key];
    if (!def || (def.secret && !isKeeper(req.userId))) return bad(res, 'No such achievement.');
    const seen = db.prepare('SELECT claimed FROM user_achievements WHERE user_id = ? AND key = ?').get(req.userId, key);
    if (seen && seen.claimed) return bad(res, 'You already claimed that achievement.');
    const metrics = metricsFor(req.userId);
    if ((Number(metrics[def.metric]) || 0) < def.need) return bad(res, 'That achievement is not complete yet.');
    db.prepare(`INSERT INTO user_achievements (user_id, key, claimed, created) VALUES (?,?,1,?)
      ON CONFLICT(user_id, key) DO UPDATE SET claimed = 1`).run(req.userId, key, now());
    grant(req.userId, def.reward);
    if (def.reward.item) addItem(req.userId, def.reward.item, 1);
    const text = `Achievement claimed: ${def.name}. Reward: ${preview(def.reward)}${def.reward.item ? `, ${itemName(def.reward.item)}` : ''}.`;
    log(req.userId, `Achievement unlocked: ${def.name}.`);
    res.json({ ok: true, text, reward: def.reward, state: stateFor(req.userId) });
  });

  // ---- profile card ----
  app.post('/api/world/profile', auth, (req, res) => {
    const r = updateProfile(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ok: true, text: 'Adventure card saved.', card: profileCard(req.userId), state: stateFor(req.userId) });
  });
}

// Record milestones already reached by existing players without posting old
// milestones to global chat when the server starts.
try {
  for (const row of db.prepare('SELECT id FROM users WHERE npc = 0').all()) {
    checkMilestones(row.id, { announce: false });
  }
} catch (e) { console.error('Milestone seed failed:', e.message); }

module.exports = {
  register, bump, metricsFor, grant, profileCard, classStorySummary,
  checkMilestones, milestoneText, visibleAchievements,
  worldView, towerView, towerFloor: WD.towerFloor, activeEvents, ensureProfile, grantDroppedMap,
  STAMINA_MAX, STAMINA_COST, MAP_COST,
};
