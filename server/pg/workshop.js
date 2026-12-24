'use strict';
// Async Postgres port of server/workshop.js. The SQLite module stays in server/.
const { get, all, run, seed, getChar, addItem, countItem, removeItem, now, log } = require('./db');
const G = require('./game');
require('./professions');

const TRIP_OVERRIDE = Number(process.env.SUBMERSIBLE_TRIP_MS) > 0
  ? Number(process.env.SUBMERSIBLE_TRIP_MS) : 0;
const MAX_SUBS = 3;
const BUILD_COST = 8000;
const UPGRADE_COST = { 1: 10000, 2: 16000 };
const MAX_TIER = 3;

const PROJECTS = [
  {
    key: 'hull', name: 'Reinforced Hull Frame', tier: 1, itemId: 'ore_0', need: 5,
    reqProf: 'blacksmith', reqProfName: 'Blacksmith', reqLevel: 1, reqGuildLevel: 1,
    guildCredits: 300, reward: { gold: 900, gems: 3 },
    desc: 'Plate the workshop hull for the first deep-sea runner.',
  },
  {
    key: 'engine', name: 'Aether Engine Core', tier: 2, itemId: 'ore_1', need: 6,
    reqProf: 'blacksmith', reqProfName: 'Blacksmith', reqLevel: 5, reqGuildLevel: 2,
    guildCredits: 550, reward: { gold: 1600, gems: 4 },
    desc: 'Build a steady engine that can push a submersible deeper.',
  },
  {
    key: 'chart', name: 'Deep-Sea Chart Room', tier: 3, itemId: 'herb_1', need: 6,
    reqProf: 'botanist', reqProfName: 'Botanist', reqLevel: 10, reqGuildLevel: 3,
    guildCredits: 850, reward: { gold: 2400, gems: 5 },
    desc: 'Map the dark trenches for long voyages and rare salvage.',
  },
];
const PROJECT_BY_KEY = Object.fromEntries(PROJECTS.map(p => [p.key, p]));

const ROUTES = [
  { id: 'shallows', name: 'Shallows Survey', tier: 1, reqTier: 1, cost: 0, durationMs: 60000, minGold: 260, maxGold: 460, gems: 1, credits: 60, mats: [{ id: 'fish_0', qty: 1 }], desc: 'A short dive near the coast for common salvage.' },
  { id: 'trench', name: 'Sunken Trench', tier: 2, reqTier: 2, cost: 300, durationMs: 300000, minGold: 950, maxGold: 1500, gems: 2, credits: 160, mats: [{ id: 'fish_2', qty: 1 }, { id: 'ore_2', qty: 1 }], desc: 'A longer dive into the trench for better materials.' },
  { id: 'abyss', name: 'Starfall Abyss', tier: 3, reqTier: 3, cost: 800, durationMs: 1200000, minGold: 2600, maxGold: 4200, gems: 3, credits: 420, mats: [{ id: 'fish_4', qty: 1 }, { id: 'boss_mat_0', qty: 1 }], desc: 'A deep voyage for rare salvage.' },
];
const ROUTE_BY_ID = Object.fromEntries(ROUTES.map(r => [r.id, r]));
const ROMAN = ['I', 'II', 'III', 'IV', 'V'];

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

async function guildFor(userId) {
  const char = await getChar(userId);
  if (!char || !char.guild_id) return { char, guild: null };
  return { char, guild: (await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id])) || null };
}

async function profLevel(userId, key) {
  const row = await get('SELECT level FROM professions WHERE user_id = $1 AND prof = $2', [userId, key]);
  return row ? row.level : 1;
}

function canManage(userId, char, guild) {
  return !!guild && (guild.leader === userId || ['Leader', 'Officer'].includes(char.guild_rank || ''));
}

async function ensureProjects(guildId) {
  const t = now();
  for (const p of PROJECTS) {
    await run('INSERT INTO workshop_projects (guild_id, project_key, progress, status, updated) VALUES ($1,$2,0,$3,$4) ON CONFLICT(guild_id, project_key) DO NOTHING',
      [guildId, p.key, 'open', t]);
  }
}

function routeDuration(route) {
  return TRIP_OVERRIDE > 0 ? TRIP_OVERRIDE : route.durationMs;
}

async function projectView(userId, guildId, row, def, guildLevel) {
  const contribution = await get('SELECT * FROM workshop_contributions WHERE guild_id = $1 AND project_key = $2 AND user_id = $3',
    [guildId, def.key, userId]);
  const level = await profLevel(userId, def.reqProf);
  let locked = '';
  if (guildLevel < def.reqGuildLevel) locked = `Guild level ${def.reqGuildLevel} needed.`;
  else if (level < def.reqLevel) locked = `${def.reqProfName} level ${def.reqLevel} needed. You are level ${level}.`;
  const status = row.status === 'done' ? 'done' : (locked ? 'locked' : 'open');
  const itemDef = seed.ITEMS[def.itemId];
  return {
    key: def.key, name: def.name, tier: def.tier, desc: def.desc,
    itemId: def.itemId, itemName: itemDef ? itemDef.name : def.itemId,
    need: def.need, progress: row.progress || 0,
    remaining: Math.max(0, def.need - (row.progress || 0)),
    status, lockedReason: locked, completedAt: row.completed_at || null,
    reqProf: def.reqProf, reqProfName: def.reqProfName, reqLevel: def.reqLevel, reqGuildLevel: def.reqGuildLevel,
    guildCredits: def.guildCredits, reward: def.reward,
    myContribution: contribution ? contribution.amount : 0,
    claimed: !!(contribution && contribution.claimed),
    canClaim: status === 'done' && !!contribution && contribution.amount > 0 && !contribution.claimed,
  };
}

function tripView(row) {
  const ready = row.status === 'running' && row.ends <= now();
  return {
    id: row.id, subId: row.sub_id, routeId: row.route_id, routeName: row.route_name,
    startedBy: row.started_by, started: row.started, ends: row.ends,
    status: row.status === 'running' ? (ready ? 'done' : 'running') : row.status,
    ready, reward: parse(row.reward_json, null), claimedBy: row.claimed_by || null, claimedAt: row.claimed_at || null,
  };
}

async function professionLevels(userId) {
  const keys = ['blacksmith', 'armorer', 'goldsmith', 'alchemist', 'botanist', 'miner', 'fisher'];
  const entries = [];
  for (const k of keys) entries.push([k, await profLevel(userId, k)]);
  return Object.fromEntries(entries);
}

async function view(userId) {
  const { char, guild } = await guildFor(userId);
  if (!char) return null;
  const routeList = ROUTES.map(r => ({
    id: r.id, name: r.name, tier: r.tier, reqTier: r.reqTier, cost: r.cost,
    durationMs: routeDuration(r), minGold: r.minGold, maxGold: r.maxGold,
    gems: r.gems, credits: r.credits, mats: r.mats.map(m => ({ id: m.id, name: seed.ITEMS[m.id]?.name || m.id, qty: m.qty })),
    desc: r.desc,
  }));
  const levels = await professionLevels(userId);
  if (!guild) {
    return {
      guild: null, canManage: false, projects: [], submersibles: [], trips: [], routes: routeList,
      message: 'Join a guild to use the company workshop and submersibles.',
      professionLevels: levels,
    };
  }
  await ensureProjects(guild.id);
  const rows = await all('SELECT * FROM workshop_projects WHERE guild_id = $1', [guild.id]);
  const rowMap = new Map(rows.map(r => [r.project_key, r]));
  const projects = [];
  for (const def of PROJECTS) projects.push(await projectView(userId, guild.id, rowMap.get(def.key), def, guild.level || 1));
  const subs = await all('SELECT * FROM workshop_submersibles WHERE guild_id = $1 ORDER BY id', [guild.id]);
  const trips = (await all('SELECT * FROM workshop_trips WHERE guild_id = $1 ORDER BY id DESC LIMIT 30', [guild.id])).map(tripView);
  const submersibles = subs.map(s => ({
    id: s.id, name: s.name, tier: s.tier, maxTier: MAX_TIER, builtBy: s.built_by, created: s.created,
    upgradeCost: s.tier < MAX_TIER ? UPGRADE_COST[s.tier] : null,
    activeTrip: trips.find(t => t.subId === s.id && t.status === 'running') || null,
  }));
  return {
    guild: { id: guild.id, name: guild.name, tag: guild.tag, level: guild.level, credits: guild.credits || 0, leader: guild.leader },
    canManage: canManage(userId, char, guild),
    projects, submersibles,
    trips,
    activeTrips: trips.filter(t => t.status === 'running'),
    completedTrips: trips.filter(t => t.status === 'done'),
    routes: routeList,
    maxSubs: MAX_SUBS,
    canBuild: canManage(userId, char, guild) && subs.length < MAX_SUBS && (guild.credits || 0) >= BUILD_COST,
    buildCost: BUILD_COST,
    professionLevels: levels,
  };
}

async function contribute(userId, body = {}) {
  const { guild } = await guildFor(userId);
  if (!guild) return { error: 'You must be in a guild to work on workshop projects.' };
  const def = PROJECT_BY_KEY[String(body.projectKey || '')];
  if (!def) return { error: 'Pick a workshop project.' };
  await ensureProjects(guild.id);
  const row = await get('SELECT * FROM workshop_projects WHERE guild_id = $1 AND project_key = $2', [guild.id, def.key]);
  if (!row) return { error: 'Project not found.' };
  if (row.status === 'done') return { error: `${def.name} is already complete.` };
  if ((guild.level || 1) < def.reqGuildLevel) return { error: `Your guild must be level ${def.reqGuildLevel} for that project.` };
  const level = await profLevel(userId, def.reqProf);
  if (level < def.reqLevel) return { error: `${def.reqProfName} level ${def.reqLevel} is needed. You are level ${level}.` };
  const remaining = Math.max(0, def.need - (row.progress || 0));
  if (remaining <= 0) return { error: 'That project has all the materials it needs.' };
  const requested = parseInt(body.qty, 10) || 1;
  const qty = Math.max(1, Math.min(remaining, Math.min(50, requested)));
  const have = await countItem(userId, def.itemId);
  if (have < qty) {
    const itemName = seed.ITEMS[def.itemId]?.name || def.itemId;
    return { error: `You need ${qty} x ${itemName}. You have ${have}.` };
  }
  await removeItem(userId, def.itemId, qty);
  const progress = Math.min(def.need, (row.progress || 0) + qty);
  const complete = progress >= def.need;
  const t = now();
  await run('UPDATE workshop_projects SET progress = $1, status = $2, completed_at = $3, updated = $4 WHERE guild_id = $5 AND project_key = $6',
    [progress, complete ? 'done' : 'open', complete ? t : null, t, guild.id, def.key]);
  await run(`INSERT INTO workshop_contributions (guild_id, project_key, user_id, amount, claimed) VALUES ($1,$2,$3,$4,0)
    ON CONFLICT(guild_id, project_key, user_id) DO UPDATE SET amount = workshop_contributions.amount + excluded.amount`,
  [guild.id, def.key, userId, qty]);
  if (complete) {
    await run('UPDATE guilds SET credits = credits + $1 WHERE id = $2', [def.guildCredits, guild.id]);
    await log(userId, `Workshop project complete: ${def.name}. The guild gains ${def.guildCredits} Guild Credits.`);
  }
  const itemName = seed.ITEMS[def.itemId]?.name || def.itemId;
  return {
    ok: true, progress, need: def.need, complete, qty,
    text: complete
      ? `${def.name} is complete! You gave ${qty} x ${itemName}. The guild gains ${def.guildCredits} Guild Credits.`
      : `You give ${qty} x ${itemName} to ${def.name}. Progress: ${progress}/${def.need}.`,
  };
}

async function claimProject(userId, body = {}) {
  const { guild } = await guildFor(userId);
  if (!guild) return { error: 'You must be in a guild to claim workshop rewards.' };
  const def = PROJECT_BY_KEY[String(body.projectKey || '')];
  if (!def) return { error: 'Pick a workshop project.' };
  const row = await get('SELECT * FROM workshop_projects WHERE guild_id = $1 AND project_key = $2', [guild.id, def.key]);
  if (!row || row.status !== 'done') return { error: 'That project is not complete yet.' };
  const contribution = await get('SELECT * FROM workshop_contributions WHERE guild_id = $1 AND project_key = $2 AND user_id = $3',
    [guild.id, def.key, userId]);
  if (!contribution || contribution.amount <= 0) return { error: 'You did not help with that project.' };
  if (contribution.claimed) return { error: 'You already claimed that project reward.' };
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  await run('UPDATE workshop_contributions SET claimed = 1, claimed_at = $1 WHERE guild_id = $2 AND project_key = $3 AND user_id = $4',
    [now(), guild.id, def.key, userId]);
  await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [def.reward.gold, userId]);
  if (def.reward.gems) await G.addGems(userId, def.reward.gems);
  await log(userId, `Workshop reward claimed from ${def.name}: ${def.reward.gold.toLocaleString('en-GB')} Crowns and ${def.reward.gems} gems.`);
  return {
    ok: true, reward: def.reward,
    text: `You claim ${def.reward.gold.toLocaleString('en-GB')} Crowns and ${def.reward.gems} gems for helping with ${def.name}.`,
  };
}

async function buildSub(userId) {
  const { char, guild } = await guildFor(userId);
  if (!guild) return { error: 'You must be in a guild to build a submersible.' };
  if (!canManage(userId, char, guild)) return { error: 'Only the guild leader or an officer can build a submersible.' };
  const count = (await get('SELECT COUNT(*)::int AS c FROM workshop_submersibles WHERE guild_id = $1', [guild.id])).c;
  if (count >= MAX_SUBS) return { error: `The workshop can hold up to ${MAX_SUBS} submersibles.` };
  if ((guild.credits || 0) < BUILD_COST) return { error: `Building a submersible costs ${BUILD_COST.toLocaleString('en-GB')} Guild Credits.` };
  const name = `Deep Runner ${ROMAN[count] || count + 1}`;
  await run('UPDATE guilds SET credits = credits - $1 WHERE id = $2', [BUILD_COST, guild.id]);
  const info = await run('INSERT INTO workshop_submersibles (guild_id, name, tier, built_by, created) VALUES ($1,$2,1,$3,$4) RETURNING id',
    [guild.id, name, userId, now()]);
  await log(userId, `The guild builds ${name} in the company workshop.`);
  return { ok: true, subId: Number(info.lastInsertRowid), name, text: `${name} is ready in the workshop dock.` };
}

async function upgradeSub(userId, body = {}) {
  const { char, guild } = await guildFor(userId);
  if (!guild) return { error: 'You must be in a guild to upgrade a submersible.' };
  if (!canManage(userId, char, guild)) return { error: 'Only the guild leader or an officer can upgrade a submersible.' };
  const sub = await get('SELECT * FROM workshop_submersibles WHERE id = $1 AND guild_id = $2', [Number(body.subId), guild.id]);
  if (!sub) return { error: 'Submersible not found.' };
  if (sub.tier >= MAX_TIER) return { error: `${sub.name} is already at the highest tier.` };
  const cost = UPGRADE_COST[sub.tier];
  if (!cost) return { error: 'That submersible cannot be upgraded.' };
  if ((guild.credits || 0) < cost) return { error: `That upgrade costs ${cost.toLocaleString('en-GB')} Guild Credits.` };
  await run('UPDATE guilds SET credits = credits - $1 WHERE id = $2', [cost, guild.id]);
  await run('UPDATE workshop_submersibles SET tier = $1 WHERE id = $2', [sub.tier + 1, sub.id]);
  await log(userId, `${sub.name} is upgraded to tier ${sub.tier + 1}.`);
  return { ok: true, tier: sub.tier + 1, text: `${sub.name} is now tier ${sub.tier + 1}.` };
}

async function sendSub(userId, body = {}) {
  const { char, guild } = await guildFor(userId);
  if (!guild) return { error: 'You must be in a guild to send a submersible.' };
  if (!canManage(userId, char, guild)) return { error: 'Only the guild leader or an officer can send a submersible.' };
  const sub = await get('SELECT * FROM workshop_submersibles WHERE id = $1 AND guild_id = $2', [Number(body.subId), guild.id]);
  if (!sub) return { error: 'Submersible not found.' };
  const route = ROUTE_BY_ID[String(body.routeId || '')];
  if (!route) return { error: 'Pick a deep-sea route.' };
  if (sub.tier < route.reqTier) return { error: `${sub.name} must be tier ${route.reqTier} for ${route.name}.` };
  const running = await get("SELECT id FROM workshop_trips WHERE guild_id = $1 AND sub_id = $2 AND status = 'running'", [guild.id, sub.id]);
  if (running) return { error: `${sub.name} is already on a trip.` };
  if ((char.gold || 0) < route.cost) return { error: `${route.name} costs ${route.cost.toLocaleString('en-GB')} Crowns.` };
  if (route.cost > 0) await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [route.cost, userId]);
  const t = now();
  const ends = t + routeDuration(route);
  const info = await run('INSERT INTO workshop_trips (guild_id, sub_id, route_id, route_name, started_by, started, ends, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
    [guild.id, sub.id, route.id, route.name, userId, t, ends, 'running']);
  return {
    ok: true, tripId: Number(info.lastInsertRowid), ends, durationMs: routeDuration(route),
    text: `${sub.name} leaves on ${route.name}.`,
  };
}

async function claimTrip(userId, body = {}) {
  const { guild } = await guildFor(userId);
  if (!guild) return { error: 'You must be in a guild to claim a submersible trip.' };
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const row = await get('SELECT * FROM workshop_trips WHERE id = $1 AND guild_id = $2', [Number(body.tripId), guild.id]);
  if (!row) return { error: 'Trip not found.' };
  if (row.status !== 'running') return { error: 'That trip is already claimed.' };
  if (row.ends > now()) return { error: 'That submersible is still away.' };
  const route = ROUTE_BY_ID[row.route_id] || ROUTES[0];
  const gold = route.minGold + Math.floor(Math.random() * (route.maxGold - route.minGold + 1));
  const items = [];
  for (const m of route.mats) {
    const def = seed.ITEMS[m.id];
    if (!def) continue;
    await addItem(userId, m.id, m.qty);
    items.push({ id: m.id, name: def.name, qty: m.qty });
  }
  await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [gold, userId]);
  if (route.gems) await G.addGems(userId, route.gems);
  if (route.credits) await run('UPDATE guilds SET credits = credits + $1 WHERE id = $2', [route.credits, guild.id]);
  const reward = { gold, gems: route.gems || 0, credits: route.credits || 0, items };
  await run("UPDATE workshop_trips SET status = 'claimed', reward_json = $1, claimed_by = $2, claimed_at = $3 WHERE id = $4",
    [JSON.stringify(reward), userId, now(), row.id]);
  const itemText = items.length ? `, ${items.map(i => `${i.qty} x ${i.name}`).join(' and ')}` : '';
  await log(userId, `Submersible returns from ${route.name} with ${gold.toLocaleString('en-GB')} Crowns${itemText} and ${route.credits || 0} Guild Credits.`);
  return {
    ok: true, reward,
    text: `The submersible returns from ${route.name} with ${gold.toLocaleString('en-GB')} Crowns${itemText}, ${route.gems || 0} gems and ${route.credits || 0} Guild Credits.`,
  };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('Workshop route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/workshop', auth, safe(async (req, res) => res.json(await view(req.userId))));
  const reply = async (req, res, r) => {
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined });
  };
  app.post('/api/workshop/contribute', auth, safe(async (req, res) => reply(req, res, await contribute(req.userId, req.body || {}))));
  app.post('/api/workshop/project/claim', auth, safe(async (req, res) => reply(req, res, await claimProject(req.userId, req.body || {}))));
  app.post('/api/workshop/submersible/build', auth, safe(async (req, res) => reply(req, res, await buildSub(req.userId))));
  app.post('/api/workshop/submersible/upgrade', auth, safe(async (req, res) => reply(req, res, await upgradeSub(req.userId, req.body || {}))));
  app.post('/api/workshop/submersible/send', auth, safe(async (req, res) => reply(req, res, await sendSub(req.userId, req.body || {}))));
  app.post('/api/workshop/submersible/claim', auth, safe(async (req, res) => reply(req, res, await claimTrip(req.userId, req.body || {}))));
}

module.exports = {
  register, view, contribute, claimProject, buildSub, upgradeSub, sendSub, claimTrip,
  PROJECTS, ROUTES, MAX_SUBS, BUILD_COST, UPGRADE_COST, MAX_TIER,
};
