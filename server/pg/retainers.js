'use strict';
// Async Postgres port of server/retainers.js. The SQLite module stays in server/.
const { get, all, run, seed, getChar, addItem, now, log } = require('./db');
const G = require('./game');
require('./professions');

const MAX_RETAINERS = 4;
const STARTER_RETAINERS = 2;
const STORAGE_SLOTS = 20;
const HIRE_COSTS = { 2: 5000, 3: 12000 };
const VENTURE_OVERRIDE = Number(process.env.RETAINER_VENTURE_MS) > 0
  ? Number(process.env.RETAINER_VENTURE_MS) : 0;

const STARTERS = [
  { name: 'Mirelle', vocation: 'Botanist' },
  { name: 'Corin', vocation: 'Miner' },
  { name: 'Sylas', vocation: 'Fisher' },
  { name: 'Ysolde', vocation: 'Quartermaster' },
];

const ROUTES = [
  { id: 'errand', name: 'Nearby Errand', tier: 1, durationMs: 60000, cost: 100, minGold: 120, maxGold: 240, matTier: 0, exp: 25, desc: 'A short trip for common supplies.' },
  { id: 'trade', name: 'Trade Run', tier: 2, durationMs: 300000, cost: 500, minGold: 550, maxGold: 950, matTier: 1, exp: 70, desc: 'A steady trade route with better goods.' },
  { id: 'expedition', name: 'Far Expedition', tier: 3, durationMs: 1800000, cost: 2000, minGold: 2000, maxGold: 3400, matTier: 2, exp: 180, desc: 'A long journey into distant lands.' },
];
const ROUTE_BY_ID = Object.fromEntries(ROUTES.map(r => [r.id, r]));

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function expNeed(level) {
  return 50 + Math.max(1, Number(level) || 1) * 25;
}

function routeDuration(route) {
  return VENTURE_OVERRIDE > 0 ? VENTURE_OVERRIDE : route.durationMs;
}

async function ensureRoster(userId) {
  const count = (await get('SELECT COUNT(*)::int AS c FROM retainer_roster WHERE user_id = $1', [userId])).c;
  if (count > 0) return;
  for (let i = 0; i < STARTER_RETAINERS; i++) {
    await run('INSERT INTO retainer_roster (user_id, name, vocation, level, exp, hired_at) VALUES ($1,$2,$3,1,0,$4)',
      [userId, STARTERS[i].name, STARTERS[i].vocation, now()]);
  }
}

async function retainerFor(userId, retainerId) {
  return (await get('SELECT * FROM retainer_roster WHERE id = $1 AND user_id = $2', [Number(retainerId), userId])) || null;
}

function itemView(row) {
  const def = seed.ITEMS[row.item_id];
  const name = def ? G.itemName({ item_id: row.item_id, rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0 }) : 'Unknown item';
  return {
    id: row.id, itemId: row.item_id, name, qty: row.qty,
    rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0,
    kind: def ? def.kind : 'unknown', slot: def ? (def.slot || null) : null,
    price: def ? (def.price || 0) : 0,
  };
}

function sellUnitPrice(row) {
  const def = seed.ITEMS[row.item_id];
  if (!def) return 0;
  const base = Math.max(1, Number(def.price) || 10);
  const gear = def.kind === 'gear';
  const mult = gear
    ? 1 + (row.rarity || 0) * 0.35 + (row.upgrade || 0) * 0.02 + (row.augment || 0) * 0.15
    : 1;
  return Math.max(1, Math.round(base * mult * (gear ? 0.4 : 0.5)));
}

async function storageRows(userId, retainerId) {
  return all('SELECT * FROM retainer_storage WHERE user_id = $1 AND retainer_id = $2 ORDER BY id', [userId, retainerId]);
}

function ventureView(row) {
  const ready = row.status === 'running' && row.ends <= now();
  return {
    id: row.id, retainerId: row.retainer_id, routeId: row.route_id, routeName: row.route_name,
    tier: row.tier, cost: row.cost, started: row.started, ends: row.ends,
    status: row.status === 'running' ? (ready ? 'done' : 'running') : row.status,
    ready, reward: parse(row.reward_json, null), claimedAt: row.claimed_at || null,
  };
}

async function view(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  await ensureRoster(userId);
  const roster = await all('SELECT * FROM retainer_roster WHERE user_id = $1 ORDER BY id', [userId]);
  const retainers = [];
  for (const r of roster) {
    const storage = (await storageRows(userId, r.id)).map(itemView);
    const active = await get("SELECT * FROM retainer_ventures WHERE user_id = $1 AND retainer_id = $2 AND status = 'running' ORDER BY id DESC LIMIT 1", [userId, r.id]);
    retainers.push({
      id: r.id, name: r.name, vocation: r.vocation, level: r.level, exp: r.exp,
      expNeed: expNeed(r.level), hiredAt: r.hired_at,
      storage, used: storage.length, cap: STORAGE_SLOTS,
      activeVenture: active ? ventureView(active) : null,
    });
  }
  const ventures = (await all('SELECT * FROM retainer_ventures WHERE user_id = $1 ORDER BY id DESC LIMIT 30', [userId])).map(ventureView);
  const bag = (await all('SELECT * FROM items WHERE owner = $1 AND equipped = 0 AND qty > 0 ORDER BY item_id, id', [userId]))
    .filter(row => !!seed.ITEMS[row.item_id])
    .map(row => ({ ...itemView(row), invId: row.id, equipped: false }));
  const nextCost = HIRE_COSTS[roster.length] || null;
  const hireName = STARTERS.find(s => !roster.some(r => r.name === s.name)) || null;
  return {
    gold: char.gold || 0,
    retainers, ventures,
    active: ventures.filter(v => v.status === 'running'),
    completed: ventures.filter(v => v.status === 'done'),
    bag,
    routes: ROUTES.map(r => ({ id: r.id, name: r.name, tier: r.tier, cost: r.cost, durationMs: routeDuration(r), desc: r.desc })),
    maxRetainers: MAX_RETAINERS,
    canHire: roster.length < MAX_RETAINERS,
    hireCost: nextCost,
    hireCandidate: hireName,
    storageCap: STORAGE_SLOTS,
  };
}

async function hire(userId) {
  await ensureRoster(userId);
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const roster = await all('SELECT * FROM retainer_roster WHERE user_id = $1 ORDER BY id', [userId]);
  if (roster.length >= MAX_RETAINERS) return { error: `You can keep up to ${MAX_RETAINERS} retainers.` };
  const cost = HIRE_COSTS[roster.length];
  if (!cost) return { error: 'There is no open retainer slot.' };
  if ((char.gold || 0) < cost) return { error: `Hiring a retainer costs ${cost.toLocaleString('en-GB')} Crowns.` };
  const candidate = STARTERS.find(s => !roster.some(r => r.name === s.name));
  if (!candidate) return { error: 'No retainer is available to hire.' };
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [cost, userId]);
  await run('INSERT INTO retainer_roster (user_id, name, vocation, level, exp, hired_at) VALUES ($1,$2,$3,1,0,$4)',
    [userId, candidate.name, candidate.vocation, now()]);
  await log(userId, `You hired ${candidate.name}, a ${candidate.vocation}.`);
  return { ok: true, text: `${candidate.name} joins your roster as a ${candidate.vocation}.`, cost };
}

async function storeItem(userId, body = {}) {
  const retainer = await retainerFor(userId, body.retainerId);
  if (!retainer) return { error: 'Pick one of your retainers.' };
  const invId = parseInt(body.invId, 10);
  const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [invId, userId]);
  if (!row) return { error: 'Item not found in your bag.' };
  if (row.equipped) return { error: 'Unequip that item before you store it.' };
  const def = seed.ITEMS[row.item_id];
  if (!def) return { error: 'That item cannot be stored.' };
  const rows = await storageRows(userId, retainer.id);
  const existing = rows.find(r => r.item_id === row.item_id && (r.rarity || 0) === (row.rarity || 0) && (r.upgrade || 0) === (row.upgrade || 0) && (r.augment || 0) === (row.augment || 0));
  if (!existing && rows.length >= STORAGE_SLOTS) return { error: `${retainer.name} has no free storage slots (${STORAGE_SLOTS} max).` };
  const maxTake = def.kind === 'gear' ? 1 : Math.max(1, row.qty || 1);
  const qty = Math.max(1, Math.min(maxTake, parseInt(body.qty, 10) || maxTake));
  if (qty >= row.qty) await run('DELETE FROM items WHERE id = $1', [row.id]);
  else await run('UPDATE items SET qty = qty - $1 WHERE id = $2', [qty, row.id]);
  if (existing) {
    await run('UPDATE retainer_storage SET qty = qty + $1 WHERE id = $2', [qty, existing.id]);
  } else {
    await run('INSERT INTO retainer_storage (user_id, retainer_id, item_id, qty, rarity, upgrade, augment, created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [userId, retainer.id, row.item_id, qty, row.rarity || 0, row.upgrade || 0, row.augment || 0, now()]);
  }
  return { ok: true, text: `Stored ${qty} x ${itemView({ ...row, qty }).name} with ${retainer.name}.` };
}

async function withdrawItem(userId, body = {}) {
  const row = await get('SELECT * FROM retainer_storage WHERE id = $1 AND user_id = $2', [Number(body.storageId), userId]);
  if (!row) return { error: 'Stored item not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def) return { error: 'That stored item cannot be returned.' };
  const maxTake = def.kind === 'gear' ? 1 : Math.max(1, row.qty || 1);
  const qty = Math.max(1, Math.min(maxTake, parseInt(body.qty, 10) || maxTake));
  const newId = await addItem(userId, row.item_id, qty, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
  if (!newId) return { error: 'Your bag could not take that item.' };
  if (def.kind === 'gear' && (row.augment || 0) > 0) {
    await run('UPDATE items SET augment = $1 WHERE id = $2', [row.augment || 0, newId]);
  }
  if (qty >= row.qty) await run('DELETE FROM retainer_storage WHERE id = $1', [row.id]);
  else await run('UPDATE retainer_storage SET qty = qty - $1 WHERE id = $2', [qty, row.id]);
  const name = G.itemName({ item_id: row.item_id, rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0 });
  return { ok: true, text: `Took back ${qty} x ${name}.` };
}

async function sellItem(userId, body = {}) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const row = await get('SELECT * FROM retainer_storage WHERE id = $1 AND user_id = $2', [Number(body.storageId), userId]);
  if (!row) return { error: 'Stored item not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def) return { error: 'That item has no buyer.' };
  const maxTake = def.kind === 'gear' ? 1 : Math.max(1, row.qty || 1);
  const qty = Math.max(1, Math.min(maxTake, parseInt(body.qty, 10) || maxTake));
  const unit = sellUnitPrice(row);
  const total = Math.max(1, unit * qty);
  if (qty >= row.qty) await run('DELETE FROM retainer_storage WHERE id = $1', [row.id]);
  else await run('UPDATE retainer_storage SET qty = qty - $1 WHERE id = $2', [qty, row.id]);
  await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [total, userId]);
  const name = G.itemName({ item_id: row.item_id, rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0 });
  await log(userId, `A retainer sold ${qty} x ${name} for ${total.toLocaleString('en-GB')} Crowns.`);
  return { ok: true, gold: total, qty, text: `Sold ${qty} x ${name} for ${total.toLocaleString('en-GB')} Crowns.` };
}

async function startVenture(userId, body = {}) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const retainer = await retainerFor(userId, body.retainerId);
  if (!retainer) return { error: 'Pick one of your retainers.' };
  const route = ROUTE_BY_ID[String(body.routeId || '')];
  if (!route) return { error: 'Pick a venture route.' };
  const running = await get("SELECT id FROM retainer_ventures WHERE user_id = $1 AND retainer_id = $2 AND status = 'running'", [userId, retainer.id]);
  if (running) return { error: `${retainer.name} is already away on a venture.` };
  if ((char.gold || 0) < route.cost) return { error: `That venture costs ${route.cost.toLocaleString('en-GB')} Crowns.` };
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [route.cost, userId]);
  const t = now();
  const ends = t + routeDuration(route);
  const info = await run('INSERT INTO retainer_ventures (user_id, retainer_id, route_id, route_name, tier, cost, started, ends, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
    [userId, retainer.id, route.id, route.name, route.tier, route.cost, t, ends, 'running']);
  return {
    ok: true, ventureId: Number(info.lastInsertRowid), ends, durationMs: routeDuration(route),
    text: `${retainer.name} leaves on ${route.name}. It takes ${route.cost.toLocaleString('en-GB')} Crowns.`,
  };
}

async function claimVenture(userId, body = {}) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const row = await get('SELECT * FROM retainer_ventures WHERE id = $1 AND user_id = $2', [Number(body.ventureId), userId]);
  if (!row) return { error: 'Venture not found.' };
  if (row.status !== 'running') return { error: 'That venture is already claimed.' };
  if (row.ends > now()) return { error: 'That venture is still away.' };
  const retainer = await retainerFor(userId, row.retainer_id);
  const route = ROUTE_BY_ID[row.route_id] || ROUTES[0];
  const gold = route.minGold + Math.floor(Math.random() * (route.maxGold - route.minGold + 1));
  const matTier = Math.max(0, Math.min(9, route.matTier + Math.floor(Math.random() * 2)));
  const mats = [`ore_${matTier}`, `herb_${matTier}`, `fish_${matTier}`];
  const matId = mats[Math.floor(Math.random() * mats.length)];
  const matQty = route.tier >= 3 ? 2 : 1;
  const matDef = seed.ITEMS[matId];
  await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [gold, userId]);
  if (matDef) await addItem(userId, matId, matQty);
  let levelUp = false;
  const reward = { gold, items: matDef ? [{ id: matId, name: matDef.name, qty: matQty }] : [], exp: route.exp };
  if (retainer) {
    let level = retainer.level || 1;
    let exp = (retainer.exp || 0) + route.exp;
    while (exp >= expNeed(level)) { exp -= expNeed(level); level++; levelUp = true; }
    await run('UPDATE retainer_roster SET level = $1, exp = $2 WHERE id = $3', [level, exp, retainer.id]);
    reward.level = level; reward.levelUp = levelUp;
  }
  await run("UPDATE retainer_ventures SET status = 'claimed', reward_json = $1, claimed_at = $2 WHERE id = $3",
    [JSON.stringify(reward), now(), row.id]);
  const itemsText = matDef ? ` and ${matQty} x ${matDef.name}` : '';
  await log(userId, `Venture claimed: ${route.name} gives ${gold.toLocaleString('en-GB')} Crowns${itemsText}.`);
  return {
    ok: true, reward, text: `${retainer ? retainer.name : 'Your retainer'} returns from ${route.name} with ${gold.toLocaleString('en-GB')} Crowns${itemsText}.${levelUp ? ` ${retainer.name} reached level ${reward.level}!` : ''}`,
  };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('Retainer route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/retainers', auth, safe(async (req, res) => res.json(await view(req.userId))));
  const reply = async (req, res, r) => {
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined });
  };
  app.post('/api/retainers/hire', auth, safe(async (req, res) => reply(req, res, await hire(req.userId))));
  app.post('/api/retainers/store', auth, safe(async (req, res) => reply(req, res, await storeItem(req.userId, req.body || {}))));
  app.post('/api/retainers/withdraw', auth, safe(async (req, res) => reply(req, res, await withdrawItem(req.userId, req.body || {}))));
  app.post('/api/retainers/sell', auth, safe(async (req, res) => reply(req, res, await sellItem(req.userId, req.body || {}))));
  app.post('/api/retainers/venture/start', auth, safe(async (req, res) => reply(req, res, await startVenture(req.userId, req.body || {}))));
  app.post('/api/retainers/venture/claim', auth, safe(async (req, res) => reply(req, res, await claimVenture(req.userId, req.body || {}))));
}

module.exports = {
  register, view, hire, storeItem, withdrawItem, sellItem, startVenture, claimVenture,
  MAX_RETAINERS, STORAGE_SLOTS, ROUTES, VENTURE_OVERRIDE,
};
