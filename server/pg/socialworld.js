'use strict';
/*
 * Social & guild world systems (Postgres port):
 * guild halls, airship expeditions, guild wars, guild projects,
 * friends, mentors, community events, rankings and profile card data.
 */
const { get, all, run, getChar, addItem, now } = require('./db');
const G = require('./game');
const CL = require('../classes');
const GUILD = require('./guild');
const seed = require('../seed');

/* ------------------------------------------------------------------ shared data */
const CONTINENT_IDS = ['valenmark', 'isenreach', 'qadresh'];
const CONTINENTS = {
  valenmark: {
    name: 'Valenmark',
    regions: [
      { id: 'crownlands', name: 'Crownlands' }, { id: 'mistfall', name: 'Mistfall Coast' },
      { id: 'thornwood', name: 'Thornwood' }, { id: 'ashenmarch', name: 'Ashen Marches' },
      { id: 'sunken_dales', name: 'Sunken Dales' }, { id: 'highvale', name: 'Highvale' },
      { id: 'riverwatch', name: 'Riverwatch' }, { id: 'amberfields', name: 'Amberfields' },
      { id: 'kingsroad', name: 'Kingsroad' }, { id: 'westwatch', name: 'Westwatch' },
    ],
  },
  isenreach: {
    name: 'Isenreach',
    regions: [
      { id: 'frostspine', name: 'Frostspine' }, { id: 'iron_steppe', name: 'Iron Steppe' },
      { id: 'glacier_crown', name: 'Glacier Crown' }, { id: 'ashfall_tundra', name: 'Ashfall Tundra' },
      { id: 'pale_sound', name: 'Pale Sound' }, { id: 'wintergate', name: 'Wintergate' },
      { id: 'starfall_basin', name: 'Starfall Basin' }, { id: 'rimehold', name: 'Rimehold' },
      { id: 'coldharbor', name: 'Coldharbor' }, { id: 'white_expanse', name: 'White Expanse' },
    ],
  },
  qadresh: {
    name: 'Qadresh',
    regions: [
      { id: 'sunsteppe', name: 'Sunsteppe' }, { id: 'jade_harbor', name: 'Jade Harbor' },
      { id: 'dunes_of_qar', name: 'Dunes of Qar' }, { id: 'storm_isles', name: 'Storm Isles' },
      { id: 'ember_coast', name: 'Ember Coast' }, { id: 'silk_road', name: 'Silk Road' },
      { id: 'red_canyon', name: 'Red Canyon' }, { id: 'pearl_bay', name: 'Pearl Bay' },
      { id: 'monsoon_hills', name: 'Monsoon Hills' }, { id: 'far_isles', name: 'Far Isles' },
    ],
  },
};

const HALL_STYLES = [
  { key: 'stone', name: 'Stone Keep', desc: 'Thick walls and a warm hearth.' },
  { key: 'timber', name: 'Timber Lodge', desc: 'A tall hall of oak and iron.' },
  { key: 'marble', name: 'Marble Hall', desc: 'Pale stone with gilded arches.' },
  { key: 'obsidian', name: 'Obsidian Bastion', desc: 'Dark glass towers above the gate.' },
];
const HALL_MAX_LEVEL = 10;
const HALL_FOUND_COST = 15000;

const RARE_ITEMS = {
  rare_star_sand: { id: 'rare_star_sand', name: 'Star Sand', kind: 'material', price: 4500, desc: 'Glittering sand used in masterwork crafts.' },
  rare_moon_silk: { id: 'rare_moon_silk', name: 'Moon Silk', kind: 'material', price: 5000, desc: 'Fine thread woven under moonlight.' },
  rare_dragon_amber: { id: 'rare_dragon_amber', name: 'Dragon Amber', kind: 'material', price: 6500, desc: 'Warm amber with a sleeping spark inside.' },
  rare_void_pearl: { id: 'rare_void_pearl', name: 'Void Pearl', kind: 'material', price: 7500, desc: 'A dark pearl from the deepest trench.' },
  rare_sun_crystal: { id: 'rare_sun_crystal', name: 'Sun Crystal', kind: 'material', price: 6000, desc: 'A crystal that holds the noon light.' },
  rare_frost_iron: { id: 'rare_frost_iron', name: 'Frost Iron', kind: 'material', price: 5500, desc: 'Iron that never loses its winter chill.' },
};
for (const [id, def] of Object.entries(RARE_ITEMS)) {
  if (!seed.ITEMS[id]) seed.ITEMS[id] = def;
}
const RARE_POOL = Object.keys(RARE_ITEMS);

const EXPEDITION_ROUTES = [];
for (const continentId of CONTINENT_IDS) {
  const name = CONTINENTS[continentId].name;
  const defs = [
    { tier: 1, label: 'Scout Flight', duration: 60, cost: 500 },
    { tier: 2, label: 'Trade Wind Run', duration: 300, cost: 2500 },
    { tier: 3, label: 'Grand Sky Voyage', duration: 1800, cost: 10000 },
  ];
  for (const d of defs) {
    EXPEDITION_ROUTES.push({
      id: `exp_${continentId}_${d.tier}`,
      name: `${name} ${d.label}`,
      continentId, continentName: name,
      tier: d.tier, duration: d.duration, cost: d.cost,
    });
  }
}
const ROUTE_BY_ID = Object.fromEntries(EXPEDITION_ROUTES.map(r => [r.id, r]));

const WAR_RIVALS = [
  { name: 'Iron Covenant', tag: 'IC' }, { name: 'Sable Wardens', tag: 'SW' },
  { name: 'Ember Compact', tag: 'EC' }, { name: 'Tidebound League', tag: 'TL' },
  { name: 'Frostbound Order', tag: 'FO' }, { name: 'Dune Riders', tag: 'DR' },
  { name: 'Gilded Syndicate', tag: 'GS' }, { name: 'Stonewatch', tag: 'ST' },
];
const WAR_FIGHTS_PER_DAY = 3;

const PROJECTS = [
  {
    key: 'sky_citadel', name: 'Sky Citadel',
    desc: 'Raise a floating bastion above the guild hall. Every stage adds prestige and Guild Credits.',
    goals: [100, 300, 600, 1000, 1800], credits: [120, 250, 450, 700, 1200],
  },
  {
    key: 'harvest_hall', name: 'Harvest Hall',
    desc: 'Build granaries and glass gardens to feed every guild expedition.',
    goals: [100, 300, 600, 1000, 1800], credits: [110, 240, 430, 680, 1150],
  },
  {
    key: 'war_gallery', name: 'War Gallery',
    desc: 'A hall of banners and trophies for guild war champions.',
    goals: [100, 300, 600, 1000, 1800], credits: [130, 260, 470, 720, 1250],
  },
  {
    key: 'arcane_observatory', name: 'Arcane Observatory',
    desc: 'A star tower that charts the skies over all three continents.',
    goals: [100, 300, 600, 1000, 1800], credits: [140, 280, 500, 760, 1300],
  },
  {
    key: 'merchant_quay', name: 'Merchant Quay',
    desc: 'A busy harbor for guild trade, visitors and cargo.',
    goals: [100, 300, 600, 1000, 1800], credits: [115, 245, 440, 690, 1180],
  },
];
const PROJECT_BY_KEY = Object.fromEntries(PROJECTS.map(p => [p.key, p]));

/* ------------------------------------------------------------------ helpers */
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; };
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}
function dayKey(t = now()) { return new Date(t).toISOString().slice(0, 10); }
function weekKey(t = now()) {
  const d = new Date(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}
async function tableExists(name) {
  try {
    return !!(await get("SELECT 1 AS x FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1", [name]));
  } catch { return false; }
}
function parseJson(raw, fallback) {
  try { return JSON.parse(raw || 'null') ?? fallback; } catch { return fallback; }
}
async function bump(userId, stat, n = 1) {
  await run('INSERT INTO world_stats (user_id,stat,value) VALUES ($1,$2,$3) ON CONFLICT(user_id,stat) DO UPDATE SET value = world_stats.value + excluded.value',
    [userId, stat, n]);
  try { await require('./world').checkMilestones(userId); } catch { /* milestones optional */ }
}
async function grant(userId, { gold = 0, exp = 0, jade = 0, frags = 0 } = {}) {
  const g = Math.round(gold), j = Math.round(jade), f = Math.round(frags), e = Math.round(exp);
  if (g || j || f) {
    await run('UPDATE chars SET gold = gold + $1, jade = jade + $2, frags = frags + $3 WHERE user_id = $4', [g, j, f, userId]);
  }
  if (e > 0) {
    const c = await getChar(userId);
    if (c) await G.addExp(c, e);
  }
}
async function usernameOf(userId) {
  const u = await get('SELECT username FROM users WHERE id = $1', [userId]);
  return u ? u.username : 'Unknown';
}
async function charAndGuild(userId) {
  const char = await getChar(userId);
  if (!char || !char.guild_id) return { char, guild: null };
  const guild = (await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id])) || null;
  return { char, guild };
}
function guildLeader(userId, char, guild) {
  return !!(guild && (Number(guild.leader) === Number(userId) || (char && char.guild_rank === 'Leader')));
}
function guildOfficer(userId, char, guild) {
  return guildLeader(userId, char, guild) || !!(char && char.guild_rank === 'Officer');
}
function continentName(id) { return CONTINENTS[id] ? CONTINENTS[id].name : id; }
function regionName(continentId, regionId) {
  const c = CONTINENTS[continentId];
  const r = c && c.regions.find(x => x.id === regionId);
  return r ? r.name : regionId;
}
function validRegion(continentId, regionId) {
  const c = CONTINENTS[continentId];
  return !!(c && c.regions.some(r => r.id === regionId));
}
function allRegions() {
  const out = [];
  for (const cid of CONTINENT_IDS) {
    for (const r of CONTINENTS[cid].regions) out.push({
      continentId: cid, continentName: CONTINENTS[cid].name, regionId: r.id, regionName: r.name,
    });
  }
  return out;
}
async function continentsMap() {
  if (!(await tableExists('world_profiles'))) return {};
  const m = {};
  try {
    for (const r of await all('SELECT user_id, continent_id FROM world_profiles')) {
      if (r.continent_id) m[r.user_id] = r.continent_id;
    }
  } catch { /* ignore */ }
  return m;
}
function styleDef(key) { return HALL_STYLES.find(s => s.key === key) || HALL_STYLES[0]; }
async function hallView(hall) {
  if (!hall) return null;
  const g = await get('SELECT name, tag FROM guilds WHERE id = $1', [hall.guild_id]);
  const nextCost = hall.level < HALL_MAX_LEVEL ? hall.level * 10000 : null;
  return {
    guildId: hall.guild_id, guildName: g ? g.name : '', guildTag: g ? g.tag : '',
    name: hall.name, continentId: hall.continent_id, continentName: continentName(hall.continent_id),
    regionId: hall.region_id, regionName: regionName(hall.continent_id, hall.region_id),
    style: hall.style, styleName: styleDef(hall.style).name,
    level: hall.level, maxLevel: HALL_MAX_LEVEL, nextLevelCost: nextCost,
    created: hall.created, updated: hall.updated,
    perk: `Hall level ${hall.level}: a grand meeting place for the guild and a place on your profile card.`,
  };
}

/* ------------------------------------------------------------------ guild halls */
async function getGuildHall(req, res, bad) {
  const { char, guild } = await charAndGuild(req.userId);
  let hall = null;
  if (guild) {
    const row = await get('SELECT * FROM guild_halls WHERE guild_id = $1', [guild.id]);
    hall = row ? await hallView(row) : null;
  }
  res.json({
    guild: guild ? {
      id: guild.id, name: guild.name, tag: guild.tag, level: guild.level, credits: guild.credits || 0,
      rank: char.guild_rank || '', leader: guildLeader(req.userId, char, guild),
      officer: guildOfficer(req.userId, char, guild),
    } : null,
    hall,
    styles: HALL_STYLES,
    regions: allRegions(),
    levels: Array.from({ length: HALL_MAX_LEVEL }, (_, i) => ({
      level: i + 1, upgradeCost: i === 0 ? HALL_FOUND_COST : i * 10000,
    })),
  });
}

async function foundGuildHall(req, res, bad, stateFor) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must join or create a guild first.');
  if (!guildLeader(req.userId, char, guild)) return bad(res, 'Only the guild leader can found the guild hall.');
  if (await get('SELECT 1 AS x FROM guild_halls WHERE guild_id = $1', [guild.id])) return bad(res, 'Your guild already has a hall.');
  const name = str(req.body?.name, 30);
  const continentId = str(req.body?.continentId, 20);
  const regionId = str(req.body?.regionId, 30);
  const style = str(req.body?.style, 20) || 'stone';
  if (!/^[A-Za-z0-9 ']{3,30}$/.test(name)) return bad(res, 'Hall names are 3 to 30 letters, numbers, spaces or apostrophes.');
  if (!CONTINENTS[continentId]) return bad(res, 'Pick a continent.');
  if (!validRegion(continentId, regionId)) return bad(res, 'Pick a region in that continent.');
  if (!HALL_STYLES.some(s => s.key === style)) return bad(res, 'Pick a hall style.');
  if (char.gold < HALL_FOUND_COST) return bad(res, `Founding the guild hall costs ${G.fmt(HALL_FOUND_COST)}c Crowns.`);
  const t = now();
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [HALL_FOUND_COST, req.userId]);
  await run('INSERT INTO guild_halls (guild_id,name,continent_id,region_id,style,level,created,updated) VALUES ($1,$2,$3,$4,$5,1,$6,$7)',
    [guild.id, name, continentId, regionId, style, t, t]);
  return res.json({
    ok: true, text: `Your guild hall, ${name}, opens in ${regionName(continentId, regionId)}.`,
    state: await stateFor(req.userId),
  });
}

async function upgradeGuildHall(req, res, bad, stateFor) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must be in a guild.');
  if (!guildLeader(req.userId, char, guild)) return bad(res, 'Only the guild leader can upgrade the guild hall.');
  const hall = await get('SELECT * FROM guild_halls WHERE guild_id = $1', [guild.id]);
  if (!hall) return bad(res, 'Your guild has no hall yet. Found one first.');
  if (hall.level >= HALL_MAX_LEVEL) return bad(res, 'The guild hall is already at the highest level.');
  const cost = hall.level * 10000;
  if (char.gold < cost) return bad(res, `The next hall level costs ${G.fmt(cost)}c Crowns.`);
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [cost, req.userId]);
  await run('UPDATE guild_halls SET level = level + 1, updated = $1 WHERE guild_id = $2', [now(), guild.id]);
  return res.json({ ok: true, text: `${hall.name} reaches level ${hall.level + 1}.`, state: await stateFor(req.userId) });
}

/* ------------------------------------------------------------------ airship expeditions */
function expeditionView(row, char, userId) {
  const route = ROUTE_BY_ID[row.route_id];
  const t = now();
  const remainingMs = Math.max(0, row.ends - t);
  return {
    id: row.id, routeId: row.route_id, name: row.name, tier: route ? route.tier : 1,
    continentId: row.continent_id, continentName: continentName(row.continent_id),
    duration: row.duration, cost: row.cost, startedByName: row.started_by_name,
    starts: row.starts, ends: row.ends, status: row.status, remainingMs,
    canClaim: row.status !== 'claimed' && remainingMs === 0,
    loot: row.loot_json && row.loot_json !== '{}' ? parseJson(row.loot_json, {}) : null,
    expected: route ? `Rare materials and Guild Credits from ${continentName(row.continent_id)}.` : '',
  };
}

async function getExpeditions(req, res) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return res.json({ routes: EXPEDITION_ROUTES, active: [], history: [], guild: null });
  const openRows = await all("SELECT * FROM guild_expeditions WHERE guild_id = $1 AND status != 'claimed' ORDER BY id DESC", [guild.id]);
  const histRows = await all("SELECT * FROM guild_expeditions WHERE guild_id = $1 AND status = 'claimed' ORDER BY id DESC LIMIT 10", [guild.id]);
  res.json({
    routes: EXPEDITION_ROUTES,
    active: openRows.map(r => expeditionView(r, char, req.userId)),
    history: histRows.map(r => expeditionView(r, char, req.userId)),
    guild: { id: guild.id, name: guild.name, tag: guild.tag, rank: char.guild_rank || '', officer: guildOfficer(req.userId, char, guild) },
  });
}

async function launchExpedition(req, res, bad, stateFor) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must be in a guild to launch an airship.');
  if (!guildOfficer(req.userId, char, guild)) return bad(res, 'Only the guild leader or an officer can launch the airship.');
  const route = ROUTE_BY_ID[str(req.body?.routeId, 40)];
  if (!route) return bad(res, 'Pick an airship route.');
  const running = await get("SELECT id FROM guild_expeditions WHERE guild_id = $1 AND status = 'running' AND ends > $2", [guild.id, now()]);
  if (running) return bad(res, 'The guild airship is already on an expedition.');
  if (char.gold < route.cost) return bad(res, `That expedition costs ${G.fmt(route.cost)}c Crowns from your purse.`);
  const t = now();
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [route.cost, req.userId]);
  await run(`INSERT INTO guild_expeditions (guild_id,route_id,name,continent_id,duration,cost,started_by,started_by_name,starts,ends,status,created)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'running',$11)`,
  [guild.id, route.id, route.name, route.continentId, route.duration, route.cost, req.userId, await usernameOf(req.userId), t, t + route.duration * 1000, t]);
  return res.json({
    ok: true,
    text: `The airship sets off on ${route.name}. It returns in ${route.duration < 120 ? `${route.duration} seconds` : `${Math.round(route.duration / 60)} minutes`}.`,
    state: await stateFor(req.userId),
  });
}

async function claimExpedition(req, res, bad, stateFor) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must be in a guild.');
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM guild_expeditions WHERE id = $1 AND guild_id = $2', [id, guild.id]);
  if (!row) return bad(res, 'Expedition not found.');
  if (row.status === 'claimed') return bad(res, 'That expedition is already claimed.');
  if (row.ends > now()) return bad(res, 'The airship is still away.');
  const route = ROUTE_BY_ID[row.route_id] || { tier: 1 };
  const tier = route.tier || 1;
  const prof = char.level ? Math.max(0, Math.min(9, Math.floor((char.level - 1) / 30))) : 0;
  const loot = [];
  const rareCount = tier === 1 ? rand(1, 2) : tier === 2 ? rand(2, 3) : rand(4, 6);
  for (let i = 0; i < rareCount; i++) {
    const rid = RARE_POOL[(hashStr(`${row.route_id}:${row.id}:${i}`) + i) % RARE_POOL.length];
    await addItem(req.userId, rid, 1);
    const found = loot.find(x => x.id === rid);
    if (found) found.qty++;
    else loot.push({ id: rid, name: RARE_ITEMS[rid].name, qty: 1 });
  }
  const matKinds = ['ore', 'herb', 'fish'];
  for (const kind of matKinds) {
    const mid = `${kind}_${prof}`;
    if (!seed.ITEMS[mid]) continue;
    const qty = tier + rand(1, 2);
    await addItem(req.userId, mid, qty);
    loot.push({ id: mid, name: seed.ITEMS[mid].name, qty });
  }
  const credits = tier === 1 ? 150 : tier === 2 ? 400 : 900;
  const jade = tier === 1 ? 1 : tier === 2 ? 2 : 4;
  await run('UPDATE chars SET jade = jade + $1 WHERE user_id = $2', [jade, req.userId]);
  await GUILD.addProgress(req.userId, 200 * tier, credits);
  await bump(req.userId, 'guild_points', 10 * tier);
  const result = { items: loot, credits, jade };
  await run("UPDATE guild_expeditions SET status = 'claimed', claimed_by = $1, loot_json = $2 WHERE id = $3",
    [req.userId, JSON.stringify(result), row.id]);
  return res.json({
    ok: true,
    text: `The airship returns from ${row.name} with ${loot.map(i => `${i.name} x${i.qty}`).join(', ')}, ${jade} Spiritstone and ${credits} Guild Credits.`,
    loot: result, state: await stateFor(req.userId),
  });
}

/* ------------------------------------------------------------------ guild wars */
function rivalGuildsFor(continentId, week) {
  const base = hashStr(`${continentId}:${week}`);
  const out = [];
  const used = new Set();
  for (let i = 0; i < 4; i++) {
    let idx = (base + i * 3) % WAR_RIVALS.length;
    let tries = 0;
    while (used.has(idx) && tries < WAR_RIVALS.length) { idx = (idx + 1) % WAR_RIVALS.length; tries++; }
    used.add(idx);
    const r = WAR_RIVALS[idx];
    const pts = 70 + (hashStr(`${week}:${continentId}:${r.tag}:${i}`) % 260);
    out.push({ guildId: null, name: r.name, tag: r.tag, points: pts, rival: true, mine: false });
  }
  return out;
}

async function warBoardFor(continentId, week, myGuildId, includeMine) {
  const rows = await all(`SELECT p.guild_id, g.name, g.tag, p.points
    FROM guild_war_points p JOIN guilds g ON g.id = p.guild_id
    WHERE p.continent_id = $1 AND p.week_key = $2 ORDER BY p.points DESC`, [continentId, week]);
  const board = rows.map(r => ({
    guildId: r.guild_id, name: r.name, tag: r.tag || '', points: r.points || 0,
    rival: false, mine: Number(myGuildId) === Number(r.guild_id),
  }));
  if (myGuildId && includeMine && !board.some(b => Number(b.guildId) === Number(myGuildId))) {
    const g = await get('SELECT id, name, tag FROM guilds WHERE id = $1', [myGuildId]);
    if (g) board.push({ guildId: g.id, name: g.name, tag: g.tag || '', points: 0, rival: false, mine: true });
  }
  board.push(...rivalGuildsFor(continentId, week));
  board.sort((a, b) => b.points - a.points || String(a.name).localeCompare(String(b.name)));
  return board.map((b, i) => ({ ...b, rank: i + 1 }));
}

async function getGuildWar(req, res) {
  const { char, guild } = await charAndGuild(req.userId);
  const week = weekKey();
  const today = dayKey();
  const continents = [];
  for (const cid of CONTINENT_IDS) {
    const board = await warBoardFor(cid, week, guild ? guild.id : null, !!guild);
    const fightsToday = guild
      ? (await get('SELECT COUNT(*)::int AS c FROM guild_war_fights WHERE guild_id = $1 AND continent_id = $2 AND day_key = $3', [guild.id, cid, today])).c
      : 0;
    const mine = guild ? await get('SELECT points FROM guild_war_points WHERE guild_id = $1 AND continent_id = $2 AND week_key = $3', [guild.id, cid, week]) : null;
    continents.push({
      id: cid, name: CONTINENTS[cid].name,
      controller: board[0] ? board[0].name : 'None', controllerTag: board[0] ? board[0].tag : '',
      board, fightsToday, maxFights: WAR_FIGHTS_PER_DAY,
      myPoints: mine ? mine.points : 0,
      remaining: Math.max(0, WAR_FIGHTS_PER_DAY - fightsToday),
    });
  }
  res.json({
    week,
    continents,
    myGuild: guild ? {
      id: guild.id, name: guild.name, tag: guild.tag, rank: char.guild_rank || '',
      officer: guildOfficer(req.userId, char, guild),
    } : null,
    fightsToday: Object.fromEntries(continents.map(c => [c.id, c.fightsToday])),
    maxFights: WAR_FIGHTS_PER_DAY,
  });
}

async function fightGuildWar(req, res, bad, stateFor) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must be in a guild to join the guild war.');
  const continentId = str(req.body?.continentId, 20);
  if (!CONTINENTS[continentId]) return bad(res, 'Pick a continent.');
  const week = weekKey();
  const today = dayKey();
  const count = (await get('SELECT COUNT(*)::int AS c FROM guild_war_fights WHERE guild_id = $1 AND continent_id = $2 AND day_key = $3', [guild.id, continentId, today])).c;
  if (count >= WAR_FIGHTS_PER_DAY) return bad(res, `Your guild has fought ${WAR_FIGHTS_PER_DAY} times in ${continentName(continentId)} today. Come back tomorrow.`);
  const stats = await G.statsFor(char);
  const power = stats.attack + stats.magic * 0.4 + stats.defence * 0.8 + stats.health * 0.12;
  const foe = 55 + char.level * 3.5 + Math.floor(Math.random() * 45);
  const won = power + Math.random() * 30 >= foe;
  const points = won ? 10 + Math.min(20, Math.floor(char.level / 20)) + rand(0, 5) : 3;
  const gold = won ? 250 + char.level * 4 : 80 + char.level;
  const exp = won ? 180 + char.level * 3 : 60 + char.level;
  const t = now();
  await run(`INSERT INTO guild_war_points (guild_id,continent_id,week_key,points,updated) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT(guild_id,continent_id,week_key) DO UPDATE SET points = guild_war_points.points + excluded.points, updated = excluded.updated`,
  [guild.id, continentId, week, points, t]);
  await run('INSERT INTO guild_war_fights (guild_id,user_id,continent_id,week_key,day_key,won,points,created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [guild.id, req.userId, continentId, week, today, won ? 1 : 0, points, t]);
  await grant(req.userId, { gold, exp });
  await bump(req.userId, 'guild_points', points);
  await GUILD.addProgress(req.userId, 40 + points * 2, Math.max(1, Math.floor(points / 2)));
  const left = Math.max(0, WAR_FIGHTS_PER_DAY - (count + 1));
  return res.json({
    ok: true, won, points, reward: { gold, exp }, remaining: left,
    text: `${won ? `Your guild wins a skirmish in ${continentName(continentId)}` : `Your guild loses a skirmish in ${continentName(continentId)}`} and earns ${points} war points. You get ${G.fmt(gold)}c Crowns and ${G.fmt(exp)} exp. ${left} fight${left === 1 ? '' : 's'} left today.`,
    state: await stateFor(req.userId),
  });
}

/* ------------------------------------------------------------------ guild projects */
async function projectRow(guildId, key) {
  let row = await get('SELECT * FROM guild_projects WHERE guild_id = $1 AND key = $2', [guildId, key]);
  if (!row) {
    const t = now();
    await run('INSERT INTO guild_projects (guild_id,key,stage,progress,updated) VALUES ($1,$2,0,0,$3) ON CONFLICT(guild_id,key) DO NOTHING',
      [guildId, key, t]);
    row = await get('SELECT * FROM guild_projects WHERE guild_id = $1 AND key = $2', [guildId, key]);
  }
  return row;
}

async function projectView(def, row, guildId, userId, t) {
  const goal = row.stage < def.goals.length ? def.goals[row.stage] : null;
  const work = await get('SELECT last_work FROM guild_project_work WHERE guild_id = $1 AND user_id = $2 AND key = $3', [guildId, userId, def.key]);
  const claim = await get('SELECT MAX(stage) AS s FROM guild_project_member_claims WHERE guild_id = $1 AND user_id = $2 AND key = $3 AND claimed = 1', [guildId, userId, def.key]);
  const claimedStage = claim && claim.s ? claim.s : 0;
  const readyMs = work ? Math.max(0, work.last_work + 60000 - t) : 0;
  return {
    key: def.key, name: def.name, desc: def.desc, stage: row.stage, stages: def.goals.length,
    goal, progress: row.progress, stageDone: row.stage >= def.goals.length,
    nextGoal: goal, stageProgressPct: goal ? Math.min(100, Math.floor((row.progress / goal) * 100)) : 100,
    canWork: !goal ? false : readyMs === 0, workReadyMs: readyMs,
    canClaim: row.stage > claimedStage, claimedStage,
    claimStage: row.stage > claimedStage ? claimedStage + 1 : null,
    goals: def.goals, updated: row.updated,
  };
}

async function getProjects(req, res) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return res.json({ guild: null, projects: [], workCooldownSec: 60 });
  const t = now();
  const projects = [];
  for (const def of PROJECTS) {
    projects.push(await projectView(def, await projectRow(guild.id, def.key), guild.id, req.userId, t));
  }
  res.json({
    guild: { id: guild.id, name: guild.name, tag: guild.tag, rank: char.guild_rank || '' },
    projects, workCooldownSec: 60,
  });
}

async function applyProjectProgress(guildId, key, add, userId) {
  const def = PROJECT_BY_KEY[key];
  let row = await projectRow(guildId, key);
  if (row.stage >= def.goals.length) return { row, completed: 0 };
  let stage = row.stage;
  let progress = row.progress + Math.max(0, add);
  let completed = 0;
  while (stage < def.goals.length && progress >= def.goals[stage]) {
    progress -= def.goals[stage];
    const finishedStage = stage;
    stage++;
    completed++;
    await GUILD.addProgress(userId, 400, def.credits[finishedStage] || 100);
  }
  if (stage >= def.goals.length) progress = 0;
  await run('UPDATE guild_projects SET stage = $1, progress = $2, updated = $3 WHERE guild_id = $4 AND key = $5',
    [stage, progress, now(), guildId, key]);
  row = { ...row, stage, progress };
  return { row, completed };
}

async function contributeProject(req, res, bad, stateFor) {
  const { char, guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must be in a guild to help with guild projects.');
  const key = str(req.body?.key, 40);
  const def = PROJECT_BY_KEY[key];
  if (!def) return bad(res, 'Unknown guild project.');
  const kind = str(req.body?.kind, 10);
  const row = await projectRow(guild.id, key);
  if (row.stage >= def.goals.length) return bad(res, `${def.name} is already complete.`);
  const t = now();
  let added = 0;
  let message = '';
  if (kind === 'work') {
    const work = await get('SELECT last_work FROM guild_project_work WHERE guild_id = $1 AND user_id = $2 AND key = $3', [guild.id, req.userId, key]);
    if (work && t - work.last_work < 60000) {
      const left = Math.ceil((60000 - (t - work.last_work)) / 1000);
      return bad(res, `You need to rest ${left} more second${left === 1 ? '' : 's'} before you work on ${def.name} again.`);
    }
    added = 25;
    await run(`INSERT INTO guild_project_work (guild_id,user_id,key,last_work) VALUES ($1,$2,$3,$4)
      ON CONFLICT(guild_id,user_id,key) DO UPDATE SET last_work = excluded.last_work`, [guild.id, req.userId, key, t]);
    await GUILD.addProgress(req.userId, 60, 4);
    await bump(req.userId, 'guild_points', 2);
    message = `You work on ${def.name} (+25 progress).`;
  } else if (kind === 'crowns') {
    const amount = int(req.body?.amount);
    if (amount < 100) return bad(res, 'Donate at least 100 Crowns to a project.');
    if (amount > 100000000) return bad(res, 'That donation is too large.');
    if (char.gold < amount) return bad(res, 'You cannot afford that donation.');
    await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [amount, req.userId]);
    added = Math.max(1, Math.floor(amount / 4));
    await bump(req.userId, 'guild_points', Math.max(1, Math.floor(amount / 100)));
    message = `You donate ${G.fmt(amount)}c Crowns to ${def.name} (+${added} progress).`;
  } else return bad(res, 'Project help must be work or Crowns.');
  const applied = await applyProjectProgress(guild.id, key, added, req.userId);
  if (applied.completed > 0) {
    message += ` ${applied.completed} stage${applied.completed === 1 ? '' : 's'} complete! Claim your stage reward.`;
  }
  return res.json({ ok: true, text: message, added, stage: applied.row.stage, state: await stateFor(req.userId) });
}

async function claimProject(req, res, bad, stateFor) {
  const { guild } = await charAndGuild(req.userId);
  if (!guild) return bad(res, 'You must be in a guild.');
  const key = str(req.body?.key, 40);
  const def = PROJECT_BY_KEY[key];
  if (!def) return bad(res, 'Unknown guild project.');
  const row = await projectRow(guild.id, key);
  if (row.stage <= 0) return bad(res, `${def.name} has no completed stage yet.`);
  const claim = await get('SELECT MAX(stage) AS s FROM guild_project_member_claims WHERE guild_id = $1 AND user_id = $2 AND key = $3 AND claimed = 1', [guild.id, req.userId, key]);
  const claimedStage = claim && claim.s ? claim.s : 0;
  if (claimedStage >= row.stage) return bad(res, 'You already claimed every completed stage reward.');
  const next = claimedStage + 1;
  await run(`INSERT INTO guild_project_member_claims (guild_id,user_id,key,stage,claimed) VALUES ($1,$2,$3,$4,1)
    ON CONFLICT(guild_id,user_id,key,stage) DO UPDATE SET claimed = 1`, [guild.id, req.userId, key, next]);
  const gold = 250 * next;
  const jade = next;
  const exp = 100 * next;
  await grant(req.userId, { gold, exp, jade });
  const parts = [`${G.fmt(gold)}c Crowns`, `${G.fmt(exp)} exp`, `${jade} Spiritstone`];
  if (next >= 2) {
    const rareId = RARE_POOL[(PROJECTS.findIndex(p => p.key === key) + next) % RARE_POOL.length];
    await addItem(req.userId, rareId, 1);
    parts.push(`${RARE_ITEMS[rareId].name} x1`);
  }
  return res.json({
    ok: true,
    text: `${def.name} stage ${next} reward claimed: ${parts.join(', ')}.`,
    state: await stateFor(req.userId),
  });
}

/* ------------------------------------------------------------------ friends */
async function friendCard(userId, t, continents) {
  const row = await get(`SELECT u.id, u.username, u.last_seen, c.level, c.class cls
    FROM users u LEFT JOIN chars c ON c.user_id = u.id WHERE u.id = $1`, [userId]);
  if (!row) return null;
  return {
    userId: row.id, username: row.username, level: row.level || 1,
    className: CL.classInfo(row.cls).name,
    online: Number(row.last_seen || 0) > t - 5 * 60000,
    continent: continents[userId] || '',
  };
}

async function getFriends(req, res) {
  const t = now();
  const continents = await continentsMap();
  const rows = await all('SELECT * FROM friends WHERE requester = $1 OR recipient = $2 ORDER BY id DESC', [req.userId, req.userId]);
  const friends = [], incoming = [], outgoing = [];
  for (const r of rows) {
    const otherId = Number(r.requester) === Number(req.userId) ? r.recipient : r.requester;
    const card = await friendCard(otherId, t, continents);
    if (!card) continue;
    const entry = { id: r.id, rowId: r.id, ...card, status: r.status, created: r.created };
    if (r.status === 'accepted') friends.push(entry);
    else if (Number(r.recipient) === Number(req.userId)) incoming.push(entry);
    else outgoing.push(entry);
  }
  friends.sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || a.username.localeCompare(b.username));
  res.json({ friends, incoming, outgoing });
}

async function friendRequest(req, res, bad, stateFor, clean) {
  const name = str(req.body?.username, 25).toLowerCase();
  if (!name) return bad(res, 'Enter a player name.');
  const target = await get('SELECT id, username, npc FROM users WHERE username_lc = $1', [name]);
  if (!target) return bad(res, 'No player has that name.');
  if (Number(target.id) === Number(req.userId)) return bad(res, 'You cannot add yourself.');
  if (target.npc) return bad(res, 'Only real players can be added as friends.');
  const t = now();
  const mine = await get('SELECT * FROM friends WHERE requester = $1 AND recipient = $2', [req.userId, target.id]);
  if (mine) return bad(res, mine.status === 'accepted' ? 'You are already friends.' : 'Your friend request is already waiting.');
  const rev = await get('SELECT * FROM friends WHERE requester = $1 AND recipient = $2', [target.id, req.userId]);
  if (rev) {
    if (rev.status === 'accepted') return bad(res, 'You are already friends.');
    await run("UPDATE friends SET status = 'accepted', updated = $1 WHERE id = $2", [t, rev.id]);
    await bump(req.userId, 'friends', 1);
    await bump(target.id, 'friends', 1);
    return res.json({ ok: true, accepted: true, text: `You and ${target.username} are now friends.`, state: await stateFor(req.userId) });
  }
  await run("INSERT INTO friends (requester,recipient,status,created,updated) VALUES ($1,$2,'pending',$3,$4)", [req.userId, target.id, t, t]);
  return res.json({ ok: true, text: `Friend request sent to ${target.username}.`, state: await stateFor(req.userId) });
}

async function friendRespond(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM friends WHERE id = $1', [id]);
  if (!row || Number(row.recipient) !== Number(req.userId) || row.status !== 'pending') return bad(res, 'That friend request is gone.');
  const otherId = row.requester;
  if (req.body?.accept) {
    await run("UPDATE friends SET status = 'accepted', updated = $1 WHERE id = $2", [now(), id]);
    await bump(req.userId, 'friends', 1);
    await bump(otherId, 'friends', 1);
    return res.json({ ok: true, text: `You accept ${await usernameOf(otherId)} as a friend.`, state: await stateFor(req.userId) });
  }
  await run('DELETE FROM friends WHERE id = $1', [id]);
  return res.json({ ok: true, text: `You decline ${await usernameOf(otherId)}'s friend request.`, state: await stateFor(req.userId) });
}

async function friendRemove(req, res, bad, stateFor) {
  const otherId = int(req.body?.userId);
  const before = await all('SELECT id FROM friends WHERE (requester = $1 AND recipient = $2) OR (requester = $3 AND recipient = $4)',
    [req.userId, otherId, otherId, req.userId]);
  if (!before.length) return bad(res, 'That player is not on your friends list.');
  await run('DELETE FROM friends WHERE (requester = $1 AND recipient = $2) OR (requester = $3 AND recipient = $4)',
    [req.userId, otherId, otherId, req.userId]);
  return res.json({ ok: true, text: `${await usernameOf(otherId)} was removed from your friends.`, state: await stateFor(req.userId) });
}

/* ------------------------------------------------------------------ mentors */
function parseSpecialties(raw) {
  if (Array.isArray(raw)) return raw.map(s => str(s, 30)).filter(Boolean).slice(0, 6);
  const text = str(raw, 200);
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map(s => str(s, 30)).filter(Boolean).slice(0, 6);
  } catch { /* plain text */ }
  return text.split(',').map(s => str(s, 30)).filter(Boolean).slice(0, 6);
}

async function mentorCard(userId, t, continents, extra = {}) {
  const row = await get(`SELECT u.id, u.username, u.last_seen, c.level, c.class cls, c.area_id
    FROM users u LEFT JOIN chars c ON c.user_id = u.id WHERE u.id = $1`, [userId]);
  if (!row) return null;
  return {
    userId: row.id, username: row.username, level: row.level || 1,
    className: CL.classInfo(row.cls).name,
    online: Number(row.last_seen || 0) > t - 5 * 60000,
    continent: continents[userId] || '',
    ...extra,
  };
}

async function getMentors(req, res) {
  const t = now();
  const char = await getChar(req.userId);
  const continents = await continentsMap();
  const mine = await get('SELECT * FROM mentor_profiles WHERE user_id = $1 AND active = 1', [req.userId]);
  const mentorRows = await all(`SELECT mp.*, u.username, u.last_seen, c.level, c.class cls
    FROM mentor_profiles mp JOIN users u ON u.id = mp.user_id LEFT JOIN chars c ON c.user_id = mp.user_id
    WHERE mp.active = 1 ORDER BY mp.updated DESC LIMIT 100`);
  const mentors = mentorRows.map(m => ({
    userId: m.user_id, username: m.username, level: m.level || 1,
    className: CL.classInfo(m.cls).name,
    online: Number(m.last_seen || 0) > t - 5 * 60000,
    continent: continents[m.user_id] || '',
    bio: m.bio, specialties: parseJson(m.specialties, []),
    isSelf: Number(m.user_id) === Number(req.userId),
  }));
  const linkRows = await all(`SELECT ml.* FROM mentor_links ml
    WHERE ml.mentor = $1 OR ml.mentee = $2 ORDER BY ml.id DESC`, [req.userId, req.userId]);
  const links = [];
  for (const l of linkRows) {
    const otherId = Number(l.mentor) === Number(req.userId) ? l.mentee : l.mentor;
    const other = await mentorCard(otherId, t, continents) || { userId: otherId, username: 'Unknown' };
    const sessionToday = await get('SELECT 1 AS x FROM mentor_sessions WHERE link_id = $1 AND day_key = $2', [l.id, dayKey(t)]);
    links.push({
      id: l.id, mentorId: l.mentor, menteeId: l.mentee, role: Number(l.mentor) === Number(req.userId) ? 'mentor' : 'mentee',
      status: l.status, created: l.created, updated: l.updated,
      otherUserId: otherId, username: other.username, level: other.level, className: other.className,
      online: other.online,
      canSession: l.status === 'accepted' && !sessionToday,
      sessionToday: !!sessionToday,
    });
  }
  const acceptedLinks = links.filter(l => l.status === 'accepted');
  res.json({
    isMentor: !!mine,
    profile: mine ? { bio: mine.bio, specialties: parseJson(mine.specialties, []), updated: mine.updated } : null,
    mentors,
    links,
    myMentees: acceptedLinks.filter(l => l.role === 'mentor'),
    myMentors: acceptedLinks.filter(l => l.role === 'mentee'),
    incoming: links.filter(l => l.status === 'pending' && l.role === 'mentor'),
    outgoing: links.filter(l => l.status === 'pending' && l.role === 'mentee'),
    canRegister: !!(char && char.level >= 10),
  });
}

async function registerMentor(req, res, bad, stateFor) {
  const char = await getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  if (char.level < 10) return bad(res, 'You must reach level 10 before you can become a mentor.');
  const bio = str(req.body?.bio, 300);
  if (bio.length < 5) return bad(res, 'Write a short mentor bio of at least 5 characters.');
  const specs = parseSpecialties(req.body?.specialties);
  if (!specs.length) return bad(res, 'Add at least one specialty, such as dungeons or crafting.');
  const t = now();
  await run(`INSERT INTO mentor_profiles (user_id,bio,specialties,active,created,updated) VALUES ($1,$2,$3,1,$4,$5)
    ON CONFLICT(user_id) DO UPDATE SET bio = excluded.bio, specialties = excluded.specialties, active = 1, updated = excluded.updated`,
  [req.userId, bio, JSON.stringify(specs), t, t]);
  return res.json({ ok: true, text: 'Your mentor profile is open. New players can ask for your help.', state: await stateFor(req.userId) });
}

async function leaveMentor(req, res, bad, stateFor) {
  const row = await get('SELECT 1 AS x FROM mentor_profiles WHERE user_id = $1', [req.userId]);
  if (!row) return bad(res, 'You do not have a mentor profile.');
  await run('DELETE FROM mentor_profiles WHERE user_id = $1', [req.userId]);
  return res.json({ ok: true, text: 'Your mentor profile is closed.', state: await stateFor(req.userId) });
}

async function requestMentor(req, res, bad, stateFor) {
  const name = str(req.body?.mentorName, 25).toLowerCase();
  if (!name) return bad(res, 'Enter a mentor name.');
  const target = await get('SELECT id, username FROM users WHERE username_lc = $1', [name]);
  if (!target) return bad(res, 'No player has that name.');
  if (Number(target.id) === Number(req.userId)) return bad(res, 'You cannot ask yourself for mentorship.');
  const profile = await get('SELECT 1 AS x FROM mentor_profiles WHERE user_id = $1 AND active = 1', [target.id]);
  if (!profile) return bad(res, `${target.username} is not an active mentor.`);
  const existing = await get('SELECT * FROM mentor_links WHERE mentor = $1 AND mentee = $2', [target.id, req.userId]);
  if (existing) return bad(res, existing.status === 'accepted' ? 'That mentor already guides you.' : 'Your request to that mentor is already waiting.');
  const reverse = await get('SELECT * FROM mentor_links WHERE mentor = $1 AND mentee = $2', [req.userId, target.id]);
  if (reverse) return bad(res, 'You already have a mentor link with that player.');
  const t = now();
  await run("INSERT INTO mentor_links (mentor,mentee,status,created,updated) VALUES ($1,$2,'pending',$3,$4)", [target.id, req.userId, t, t]);
  return res.json({ ok: true, text: `You ask ${target.username} to be your mentor.`, state: await stateFor(req.userId) });
}

async function respondMentor(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM mentor_links WHERE id = $1', [id]);
  if (!row || Number(row.mentor) !== Number(req.userId) || row.status !== 'pending') return bad(res, 'That mentorship request is gone.');
  if (req.body?.accept) {
    await run("UPDATE mentor_links SET status = 'accepted', updated = $1 WHERE id = $2", [now(), id]);
    await bump(req.userId, 'mentees', 1);
    return res.json({ ok: true, text: `You accept ${await usernameOf(row.mentee)} as your mentee.`, state: await stateFor(req.userId) });
  }
  await run('DELETE FROM mentor_links WHERE id = $1', [id]);
  return res.json({ ok: true, text: `You decline ${await usernameOf(row.mentee)}'s mentorship request.`, state: await stateFor(req.userId) });
}

async function mentorSession(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const link = await get('SELECT * FROM mentor_links WHERE id = $1', [id]);
  if (!link || (Number(link.mentor) !== Number(req.userId) && Number(link.mentee) !== Number(req.userId))) return bad(res, 'Mentor link not found.');
  if (link.status !== 'accepted') return bad(res, 'Only an accepted mentor link can hold a session.');
  const today = dayKey();
  const done = await get('SELECT 1 AS x FROM mentor_sessions WHERE link_id = $1 AND day_key = $2', [link.id, today]);
  if (done) return bad(res, 'That mentor pair already had a session today.');
  const menteeChar = await getChar(link.mentee);
  const exp = 150 + (menteeChar ? menteeChar.level * 4 : 0);
  await grant(link.mentee, { gold: 250, jade: 1, exp });
  await grant(link.mentor, { gold: 500, jade: 2 });
  await run('INSERT INTO mentor_sessions (link_id,mentor,mentee,day_key,created) VALUES ($1,$2,$3,$4,$5)',
    [link.id, link.mentor, link.mentee, today, now()]);
  await bump(link.mentor, 'mentor_sessions', 1);
  await bump(link.mentee, 'mentor_sessions', 1);
  return res.json({
    ok: true,
    text: `Mentor session complete. ${await usernameOf(link.mentee)} gains 250 Crowns, 1 Spiritstone and ${G.fmt(exp)} exp. ${await usernameOf(link.mentor)} gains 500 Crowns and 2 Spiritstone.`,
    state: await stateFor(req.userId),
  });
}

async function removeMentorLink(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const link = await get('SELECT * FROM mentor_links WHERE id = $1', [id]);
  if (!link || (Number(link.mentor) !== Number(req.userId) && Number(link.mentee) !== Number(req.userId))) return bad(res, 'Mentor link not found.');
  const other = Number(link.mentor) === Number(req.userId) ? link.mentee : link.mentor;
  await run('DELETE FROM mentor_links WHERE id = $1', [id]);
  return res.json({ ok: true, text: `The mentor link with ${await usernameOf(other)} is removed.`, state: await stateFor(req.userId) });
}

/* ------------------------------------------------------------------ community events */
async function eventRowView(row, userId, t) {
  const signups = (await get('SELECT COUNT(*)::int AS c FROM community_event_signups WHERE event_id = $1', [row.id])).c;
  const mine = await get('SELECT * FROM community_event_signups WHERE event_id = $1 AND user_id = $2', [row.id, userId]);
  const host = Number(row.host) === Number(userId);
  return {
    id: row.id, title: row.title, description: row.description,
    hostId: row.host, hostName: row.host_name,
    continentId: row.continent_id, continentName: continentName(row.continent_id),
    regionId: row.region_id, regionName: regionName(row.continent_id, row.region_id),
    starts: row.starts, durationMin: row.duration_min, ends: row.starts + row.duration_min * 60000,
    capacity: row.capacity, status: row.status, created: row.created, completed: row.completed || null,
    signups, signed: !!mine, host,
    canSignup: row.status === 'open' && !mine && signups < row.capacity && t <= row.starts + row.duration_min * 60000,
    canLeave: row.status === 'open' && !!mine && !host,
    canComplete: host && row.status === 'open' && t >= row.starts,
    canCancel: host && row.status === 'open',
    canClaim: row.status === 'completed' && !!mine && !mine.claimed,
  };
}

async function getCommunityEvents(req, res) {
  const t = now();
  const rows = await all(`SELECT * FROM community_events WHERE status != 'cancelled'
    ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, starts ASC LIMIT 80`);
  const events = [];
  for (const r of rows) events.push(await eventRowView(r, req.userId, t));
  events.sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || a.starts - b.starts);
  res.json({ events, regions: allRegions(), now: t });
}

async function createCommunityEvent(req, res, bad, stateFor) {
  const title = str(req.body?.title, 70);
  const description = str(req.body?.description, 600);
  const continentId = str(req.body?.continentId, 20);
  const regionId = str(req.body?.regionId, 30);
  const starts = Number(req.body?.starts);
  const durationMin = int(req.body?.durationMin);
  const capacity = int(req.body?.capacity);
  const t = now();
  if (title.length < 4) return bad(res, 'Event titles need at least 4 characters.');
  if (!CONTINENTS[continentId]) return bad(res, 'Pick a continent.');
  if (!validRegion(continentId, regionId)) return bad(res, 'Pick a region.');
  if (!Number.isFinite(starts) || starts < t - 30 * 60000 || starts > t + 30 * 86400000) return bad(res, 'The start time must be between 30 minutes ago and 30 days from now.');
  if (durationMin < 15 || durationMin > 480) return bad(res, 'Event length must be 15 to 480 minutes.');
  if (capacity < 2 || capacity > 200) return bad(res, 'Capacity must be 2 to 200 players.');
  const hostName = await usernameOf(req.userId);
  const info = await run(`INSERT INTO community_events (host,host_name,title,description,continent_id,region_id,starts,duration_min,capacity,status,created)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10) RETURNING id`,
  [req.userId, hostName, title, description, continentId, regionId, Math.round(starts), durationMin, capacity, t]);
  const eventId = info.lastInsertRowid;
  await run('INSERT INTO community_event_signups (event_id,user_id,username,created) VALUES ($1,$2,$3,$4) ON CONFLICT(event_id,user_id) DO NOTHING',
    [eventId, req.userId, hostName, t]);
  await bump(req.userId, 'events_hosted', 1);
  return res.json({ ok: true, id: eventId, text: `You create "${title}" in ${regionName(continentId, regionId)}.`, state: await stateFor(req.userId) });
}

async function signupCommunityEvent(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM community_events WHERE id = $1', [id]);
  if (!row) return bad(res, 'Event not found.');
  if (row.status !== 'open') return bad(res, 'That event is not open for sign-ups.');
  const t = now();
  if (t > row.starts + row.duration_min * 60000) return bad(res, 'That event has already ended.');
  if (await get('SELECT 1 AS x FROM community_event_signups WHERE event_id = $1 AND user_id = $2', [id, req.userId])) return bad(res, 'You are already signed up.');
  const count = (await get('SELECT COUNT(*)::int AS c FROM community_event_signups WHERE event_id = $1', [id])).c;
  if (count >= row.capacity) return bad(res, 'That event is full.');
  await run('INSERT INTO community_event_signups (event_id,user_id,username,created) VALUES ($1,$2,$3,$4)',
    [id, req.userId, await usernameOf(req.userId), t]);
  return res.json({ ok: true, text: `You sign up for "${row.title}".`, state: await stateFor(req.userId) });
}

async function leaveCommunityEvent(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM community_events WHERE id = $1', [id]);
  if (!row) return bad(res, 'Event not found.');
  if (Number(row.host) === Number(req.userId)) return bad(res, 'The host cannot leave. Cancel the event instead.');
  if (row.status !== 'open') return bad(res, 'The event is closed.');
  const mine = await get('SELECT 1 AS x FROM community_event_signups WHERE event_id = $1 AND user_id = $2', [id, req.userId]);
  if (!mine) return bad(res, 'You are not signed up for that event.');
  await run('DELETE FROM community_event_signups WHERE event_id = $1 AND user_id = $2', [id, req.userId]);
  return res.json({ ok: true, text: `You leave "${row.title}".`, state: await stateFor(req.userId) });
}

async function cancelCommunityEvent(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM community_events WHERE id = $1', [id]);
  if (!row) return bad(res, 'Event not found.');
  if (Number(row.host) !== Number(req.userId)) return bad(res, 'Only the host can cancel the event.');
  if (row.status !== 'open') return bad(res, 'That event is already closed.');
  await run("UPDATE community_events SET status = 'cancelled' WHERE id = $1", [id]);
  return res.json({ ok: true, text: `You cancel "${row.title}".`, state: await stateFor(req.userId) });
}

async function completeCommunityEvent(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM community_events WHERE id = $1', [id]);
  if (!row) return bad(res, 'Event not found.');
  if (Number(row.host) !== Number(req.userId)) return bad(res, 'Only the host can complete the event.');
  if (row.status !== 'open') return bad(res, 'That event is already closed.');
  const t = now();
  if (t < row.starts) return bad(res, 'The event cannot finish before its start time.');
  await run("UPDATE community_events SET status = 'completed', completed = $1 WHERE id = $2", [t, id]);
  const signups = await all('SELECT * FROM community_event_signups WHERE event_id = $1', [id]);
  let attendees = 0;
  for (const s of signups) {
    if (Number(s.user_id) === Number(row.host)) {
      if (!s.claimed) {
        await grant(row.host, { gold: 500, jade: 2, exp: 250 + row.duration_min });
        await run('UPDATE community_event_signups SET claimed = 1 WHERE event_id = $1 AND user_id = $2', [id, row.host]);
      }
      continue;
    }
    if (s.claimed) continue;
    await grant(s.user_id, { gold: 300, jade: 1, exp: 100 + Math.floor(row.duration_min / 2) });
    await run('UPDATE community_event_signups SET claimed = 1 WHERE event_id = $1 AND user_id = $2', [id, s.user_id]);
    await bump(s.user_id, 'events_attended', 1);
    attendees++;
  }
  return res.json({
    ok: true, attendees,
    text: `"${row.title}" is complete. ${attendees} attendee${attendees === 1 ? '' : 's'} got a reward, and the host earned a host reward.`,
    state: await stateFor(req.userId),
  });
}

async function claimCommunityEvent(req, res, bad, stateFor) {
  const id = int(req.body?.id);
  const row = await get('SELECT * FROM community_events WHERE id = $1', [id]);
  if (!row) return bad(res, 'Event not found.');
  if (row.status !== 'completed') return bad(res, 'That event is not complete.');
  const signup = await get('SELECT * FROM community_event_signups WHERE event_id = $1 AND user_id = $2', [id, req.userId]);
  if (!signup) return bad(res, 'You did not attend that event.');
  if (signup.claimed) return bad(res, 'You already claimed that event reward.');
  await run('UPDATE community_event_signups SET claimed = 1 WHERE event_id = $1 AND user_id = $2', [id, req.userId]);
  if (Number(row.host) === Number(req.userId)) await grant(req.userId, { gold: 500, jade: 2, exp: 250 });
  else {
    await grant(req.userId, { gold: 300, jade: 1, exp: 100 });
    await bump(req.userId, 'events_attended', 1);
  }
  return res.json({ ok: true, text: `Event reward claimed for "${row.title}".`, state: await stateFor(req.userId) });
}

/* ------------------------------------------------------------------ rankings & profile card exports */
async function bumpAreaKill(userId, areaId, n = 1) {
  const id = int(areaId);
  if (!id || !userId) return;
  await run(`INSERT INTO area_kills (user_id,area_id,kills) VALUES ($1,$2,$3)
    ON CONFLICT(user_id,area_id) DO UPDATE SET kills = area_kills.kills + excluded.kills`,
  [userId, id, Math.max(1, int(n) || 1)]);
}

async function rankingsExtra() {
  const classes = [...CL.CLASSES.map(c => c.name)];
  const classMap = new Map(classes.map(name => [name, []]));
  const classRows = await all(`SELECT u.username, c.class, c.level, c.exp, c.kills, COALESCE(g.tag, '') tag
    FROM chars c JOIN users u ON u.id = c.user_id LEFT JOIN guilds g ON g.id = c.guild_id
    WHERE u.npc = 0 ORDER BY c.level DESC, c.exp DESC, c.kills DESC`);
  for (const r of classRows) {
    if (!classMap.has(r.class)) classMap.set(r.class, []);
    const list = classMap.get(r.class);
    if (list.length < 25) list.push({ username: r.username, level: r.level, exp: r.exp, kills: r.kills, tag: r.tag });
  }
  const byClass = [...classMap.entries()].map(([className, entries]) => ({ className, entries }));

  const areaMap = new Map((G.AREAS || []).map(a => [a.id, []]));
  const areaRows = await all(`SELECT ak.area_id, ak.kills, u.username
    FROM area_kills ak JOIN users u ON u.id = ak.user_id
    WHERE u.npc = 0 ORDER BY ak.kills DESC, u.username_lc ASC`);
  for (const r of areaRows) {
    if (!areaMap.has(r.area_id)) areaMap.set(r.area_id, []);
    const list = areaMap.get(r.area_id);
    if (list.length < 25) list.push({ username: r.username, kills: r.kills });
  }
  const areasById = Object.fromEntries((G.AREAS || []).map(a => [a.id, a.name]));
  const byArea = [...areaMap.entries()].map(([areaId, entries]) => ({
    areaId, name: areasById[areaId] || `Area ${areaId}`, entries,
  })).sort((a, b) => a.areaId - b.areaId);

  let tower = [];
  if (await tableExists('world_tower')) {
    tower = await all(`SELECT u.username, t.best, t.floor, t.cleared
      FROM world_tower t JOIN users u ON u.id = t.user_id WHERE u.npc = 0
      ORDER BY t.best DESC, t.cleared DESC, u.username_lc ASC LIMIT 50`);
  }
  let explore = [];
  if (await tableExists('world_explore')) {
    explore = (await all(`SELECT u.username, COUNT(*)::int AS sites
      FROM world_explore e JOIN users u ON u.id = e.user_id WHERE u.npc = 0
      GROUP BY u.id, u.username, u.username_lc ORDER BY sites DESC, u.username_lc ASC LIMIT 50`))
      .map(r => ({ username: r.username, sites: r.sites, pct: Math.min(100, Math.round((r.sites / 300) * 100)) }));
  }
  return { byClass, byArea, tower, explore };
}

async function profileCard(userId) {
  const acceptedFriends = (await get("SELECT COUNT(*)::int AS c FROM friends WHERE status = 'accepted' AND (requester = $1 OR recipient = $2)", [userId, userId])).c;
  const char = await getChar(userId);
  let guildHall = null;
  if (char && char.guild_id) {
    const hall = await get('SELECT * FROM guild_halls WHERE guild_id = $1', [char.guild_id]);
    if (hall) guildHall = await hallView(hall);
  }
  const mentorSessions = (await get('SELECT COUNT(*)::int AS c FROM mentor_sessions WHERE mentor = $1 OR mentee = $2', [userId, userId])).c;
  const mentees = (await get("SELECT COUNT(*)::int AS c FROM mentor_links WHERE mentor = $1 AND status = 'accepted'", [userId])).c;
  const friends = (await all(`SELECT f.requester, f.recipient, u1.username rname, u2.username pname
    FROM friends f JOIN users u1 ON u1.id = f.requester JOIN users u2 ON u2.id = f.recipient
    WHERE f.status = 'accepted' AND (f.requester = $1 OR f.recipient = $2) ORDER BY f.id DESC LIMIT 12`, [userId, userId]))
    .map(f => ({ username: Number(f.requester) === Number(userId) ? f.pname : f.rname }));
  return { friendsCount: acceptedFriends, friends, guildHall, mentorSessions, mentees };
}

/* ------------------------------------------------------------------ route registration */
function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => async (req, res, next) => {
    try { await fn(req, res, next); }
    catch (e) {
      console.error('Social world route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
      else if (next) next(e);
    }
  };
  const username = (v) => (clean ? clean(v, 25) : str(v, 25));

  /* guild halls */
  app.get('/api/world/guildhall', auth, safe(async (req, res) => getGuildHall(req, res, bad)));
  app.post('/api/world/guildhall/found', auth, safe(async (req, res) => foundGuildHall(req, res, bad, stateFor)));
  app.post('/api/world/guildhall/upgrade', auth, safe(async (req, res) => upgradeGuildHall(req, res, bad, stateFor)));

  /* airship expeditions */
  app.get('/api/world/expeditions', auth, safe(async (req, res) => getExpeditions(req, res)));
  app.post('/api/world/expeditions/launch', auth, safe(async (req, res) => launchExpedition(req, res, bad, stateFor)));
  app.post('/api/world/expeditions/claim', auth, safe(async (req, res) => claimExpedition(req, res, bad, stateFor)));

  /* guild wars */
  app.get('/api/world/guildwar', auth, safe(async (req, res) => getGuildWar(req, res)));
  app.post('/api/world/guildwar/fight', auth, safe(async (req, res) => fightGuildWar(req, res, bad, stateFor)));

  /* guild projects */
  app.get('/api/world/projects', auth, safe(async (req, res) => getProjects(req, res)));
  app.post('/api/world/projects/contribute', auth, safe(async (req, res) => contributeProject(req, res, bad, stateFor)));
  app.post('/api/world/projects/claim', auth, safe(async (req, res) => claimProject(req, res, bad, stateFor)));

  /* friends */
  app.get('/api/world/friends', auth, safe(async (req, res) => getFriends(req, res)));
  app.post('/api/world/friends/request', auth, safe(async (req, res) => friendRequest(req, res, bad, stateFor, username)));
  app.post('/api/world/friends/respond', auth, safe(async (req, res) => friendRespond(req, res, bad, stateFor)));
  app.post('/api/world/friends/remove', auth, safe(async (req, res) => friendRemove(req, res, bad, stateFor)));

  /* mentors */
  app.get('/api/world/mentor', auth, safe(async (req, res) => getMentors(req, res)));
  app.post('/api/world/mentor/register', auth, safe(async (req, res) => registerMentor(req, res, bad, stateFor)));
  app.post('/api/world/mentor/leave', auth, safe(async (req, res) => leaveMentor(req, res, bad, stateFor)));
  app.post('/api/world/mentor/request', auth, safe(async (req, res) => requestMentor(req, res, bad, stateFor)));
  app.post('/api/world/mentor/respond', auth, safe(async (req, res) => respondMentor(req, res, bad, stateFor)));
  app.post('/api/world/mentor/session', auth, safe(async (req, res) => mentorSession(req, res, bad, stateFor)));
  app.post('/api/world/mentor/remove', auth, safe(async (req, res) => removeMentorLink(req, res, bad, stateFor)));

  /* community events */
  app.get('/api/world/events', auth, safe(async (req, res) => getCommunityEvents(req, res)));
  app.post('/api/world/events/create', auth, safe(async (req, res) => createCommunityEvent(req, res, bad, stateFor)));
  app.post('/api/world/events/signup', auth, safe(async (req, res) => signupCommunityEvent(req, res, bad, stateFor)));
  app.post('/api/world/events/leave', auth, safe(async (req, res) => leaveCommunityEvent(req, res, bad, stateFor)));
  app.post('/api/world/events/cancel', auth, safe(async (req, res) => cancelCommunityEvent(req, res, bad, stateFor)));
  app.post('/api/world/events/complete', auth, safe(async (req, res) => completeCommunityEvent(req, res, bad, stateFor)));
  app.post('/api/world/events/claim', auth, safe(async (req, res) => claimCommunityEvent(req, res, bad, stateFor)));

  /* rankings extra */
  app.get('/api/world/rankings', auth, safe(async (req, res) => res.json(await rankingsExtra())));
}

module.exports = { register, bumpAreaKill, rankingsExtra, profileCard };
