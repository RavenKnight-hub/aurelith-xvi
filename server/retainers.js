'use strict';
// Retainers and ventures: NPC helpers that store items, sell goods and run
// timed missions. All tables use the retainer_ prefix.
const { db, seed, getChar, addItem, now, log } = require('./db');
const G = require('./game');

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

db.exec(`
CREATE TABLE IF NOT EXISTS retainer_roster (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  vocation TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  exp INTEGER NOT NULL DEFAULT 0,
  hired_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS retainer_roster_user ON retainer_roster (user_id, id);

CREATE TABLE IF NOT EXISTS retainer_storage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  retainer_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  rarity INTEGER NOT NULL DEFAULT 0,
  upgrade INTEGER NOT NULL DEFAULT 0,
  augment INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS retainer_storage_user ON retainer_storage (user_id, retainer_id, id);

CREATE TABLE IF NOT EXISTS retainer_ventures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  retainer_id INTEGER NOT NULL,
  route_id TEXT NOT NULL,
  route_name TEXT NOT NULL,
  tier INTEGER NOT NULL,
  cost INTEGER NOT NULL,
  started INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  reward_json TEXT,
  claimed_at INTEGER
);
CREATE INDEX IF NOT EXISTS retainer_ventures_user ON retainer_ventures (user_id, id DESC);
`);

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function expNeed(level) {
  return 50 + Math.max(1, Number(level) || 1) * 25;
}

function routeDuration(route) {
  return VENTURE_OVERRIDE > 0 ? VENTURE_OVERRIDE : route.durationMs;
}

function ensureRoster(userId) {
  const count = db.prepare('SELECT COUNT(*) c FROM retainer_roster WHERE user_id = ?').get(userId).c;
  if (count > 0) return;
  const ins = db.prepare('INSERT INTO retainer_roster (user_id, name, vocation, level, exp, hired_at) VALUES (?,?,?,1,0,?)');
  for (let i = 0; i < STARTER_RETAINERS; i++) {
    ins.run(userId, STARTERS[i].name, STARTERS[i].vocation, now());
  }
}

function retainerFor(userId, retainerId) {
  return db.prepare('SELECT * FROM retainer_roster WHERE id = ? AND user_id = ?').get(Number(retainerId), userId) || null;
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

function storageRows(userId, retainerId) {
  return db.prepare('SELECT * FROM retainer_storage WHERE user_id = ? AND retainer_id = ? ORDER BY id').all(userId, retainerId);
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

function view(userId) {
  const char = getChar(userId);
  if (!char) return null;
  ensureRoster(userId);
  const roster = db.prepare('SELECT * FROM retainer_roster WHERE user_id = ? ORDER BY id').all(userId);
  const retainers = roster.map(r => {
    const storage = storageRows(userId, r.id).map(itemView);
    const active = db.prepare("SELECT * FROM retainer_ventures WHERE user_id = ? AND retainer_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(userId, r.id);
    return {
      id: r.id, name: r.name, vocation: r.vocation, level: r.level, exp: r.exp,
      expNeed: expNeed(r.level), hiredAt: r.hired_at,
      storage, used: storage.length, cap: STORAGE_SLOTS,
      activeVenture: active ? ventureView(active) : null,
    };
  });
  const ventures = db.prepare('SELECT * FROM retainer_ventures WHERE user_id = ? ORDER BY id DESC LIMIT 30').all(userId).map(ventureView);
  const bag = db.prepare('SELECT * FROM items WHERE owner = ? AND equipped = 0 AND qty > 0 ORDER BY item_id, id').all(userId)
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

function hire(userId) {
  ensureRoster(userId);
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const roster = db.prepare('SELECT * FROM retainer_roster WHERE user_id = ? ORDER BY id').all(userId);
  if (roster.length >= MAX_RETAINERS) return { error: `You can keep up to ${MAX_RETAINERS} retainers.` };
  const cost = HIRE_COSTS[roster.length];
  if (!cost) return { error: 'There is no open retainer slot.' };
  if ((char.gold || 0) < cost) return { error: `Hiring a retainer costs ${cost.toLocaleString('en-GB')} Crowns.` };
  const candidate = STARTERS.find(s => !roster.some(r => r.name === s.name));
  if (!candidate) return { error: 'No retainer is available to hire.' };
  db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(cost, userId);
  db.prepare('INSERT INTO retainer_roster (user_id, name, vocation, level, exp, hired_at) VALUES (?,?,?,1,0,?)')
    .run(userId, candidate.name, candidate.vocation, now());
  log(userId, `You hired ${candidate.name}, a ${candidate.vocation}.`);
  return { ok: true, text: `${candidate.name} joins your roster as a ${candidate.vocation}.`, cost };
}

function storeItem(userId, body = {}) {
  const retainer = retainerFor(userId, body.retainerId);
  if (!retainer) return { error: 'Pick one of your retainers.' };
  const invId = parseInt(body.invId, 10);
  const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, userId);
  if (!row) return { error: 'Item not found in your bag.' };
  if (row.equipped) return { error: 'Unequip that item before you store it.' };
  const def = seed.ITEMS[row.item_id];
  if (!def) return { error: 'That item cannot be stored.' };
  const rows = storageRows(userId, retainer.id);
  const existing = rows.find(r => r.item_id === row.item_id && (r.rarity || 0) === (row.rarity || 0) && (r.upgrade || 0) === (row.upgrade || 0) && (r.augment || 0) === (row.augment || 0));
  if (!existing && rows.length >= STORAGE_SLOTS) return { error: `${retainer.name} has no free storage slots (${STORAGE_SLOTS} max).` };
  const maxTake = def.kind === 'gear' ? 1 : Math.max(1, row.qty || 1);
  const qty = Math.max(1, Math.min(maxTake, parseInt(body.qty, 10) || maxTake));
  if (qty >= row.qty) db.prepare('DELETE FROM items WHERE id = ?').run(row.id);
  else db.prepare('UPDATE items SET qty = qty - ? WHERE id = ?').run(qty, row.id);
  if (existing) {
    db.prepare('UPDATE retainer_storage SET qty = qty + ? WHERE id = ?').run(qty, existing.id);
  } else {
    db.prepare('INSERT INTO retainer_storage (user_id, retainer_id, item_id, qty, rarity, upgrade, augment, created) VALUES (?,?,?,?,?,?,?,?)')
      .run(userId, retainer.id, row.item_id, qty, row.rarity || 0, row.upgrade || 0, row.augment || 0, now());
  }
  return { ok: true, text: `Stored ${qty} x ${itemView({ ...row, qty }).name} with ${retainer.name}.` };
}

function withdrawItem(userId, body = {}) {
  const row = db.prepare('SELECT * FROM retainer_storage WHERE id = ? AND user_id = ?').get(Number(body.storageId), userId);
  if (!row) return { error: 'Stored item not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def) return { error: 'That stored item cannot be returned.' };
  const maxTake = def.kind === 'gear' ? 1 : Math.max(1, row.qty || 1);
  const qty = Math.max(1, Math.min(maxTake, parseInt(body.qty, 10) || maxTake));
  const newId = addItem(userId, row.item_id, qty, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
  if (!newId) return { error: 'Your bag could not take that item.' };
  if (def.kind === 'gear' && (row.augment || 0) > 0) {
    db.prepare('UPDATE items SET augment = ? WHERE id = ?').run(row.augment || 0, newId);
  }
  if (qty >= row.qty) db.prepare('DELETE FROM retainer_storage WHERE id = ?').run(row.id);
  else db.prepare('UPDATE retainer_storage SET qty = qty - ? WHERE id = ?').run(qty, row.id);
  const name = G.itemName({ item_id: row.item_id, rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0 });
  return { ok: true, text: `Took back ${qty} x ${name}.` };
}

function sellItem(userId, body = {}) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const row = db.prepare('SELECT * FROM retainer_storage WHERE id = ? AND user_id = ?').get(Number(body.storageId), userId);
  if (!row) return { error: 'Stored item not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def) return { error: 'That item has no buyer.' };
  const maxTake = def.kind === 'gear' ? 1 : Math.max(1, row.qty || 1);
  const qty = Math.max(1, Math.min(maxTake, parseInt(body.qty, 10) || maxTake));
  const unit = sellUnitPrice(row);
  const total = Math.max(1, unit * qty);
  if (qty >= row.qty) db.prepare('DELETE FROM retainer_storage WHERE id = ?').run(row.id);
  else db.prepare('UPDATE retainer_storage SET qty = qty - ? WHERE id = ?').run(qty, row.id);
  db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(total, userId);
  const name = G.itemName({ item_id: row.item_id, rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0 });
  log(userId, `A retainer sold ${qty} x ${name} for ${total.toLocaleString('en-GB')} Crowns.`);
  return { ok: true, gold: total, qty, text: `Sold ${qty} x ${name} for ${total.toLocaleString('en-GB')} Crowns.` };
}

function startVenture(userId, body = {}) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const retainer = retainerFor(userId, body.retainerId);
  if (!retainer) return { error: 'Pick one of your retainers.' };
  const route = ROUTE_BY_ID[String(body.routeId || '')];
  if (!route) return { error: 'Pick a venture route.' };
  const running = db.prepare("SELECT id FROM retainer_ventures WHERE user_id = ? AND retainer_id = ? AND status = 'running'").get(userId, retainer.id);
  if (running) return { error: `${retainer.name} is already away on a venture.` };
  if ((char.gold || 0) < route.cost) return { error: `That venture costs ${route.cost.toLocaleString('en-GB')} Crowns.` };
  db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(route.cost, userId);
  const t = now();
  const ends = t + routeDuration(route);
  const info = db.prepare('INSERT INTO retainer_ventures (user_id, retainer_id, route_id, route_name, tier, cost, started, ends, status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(userId, retainer.id, route.id, route.name, route.tier, route.cost, t, ends, 'running');
  return {
    ok: true, ventureId: Number(info.lastInsertRowid), ends, durationMs: routeDuration(route),
    text: `${retainer.name} leaves on ${route.name}. It takes ${route.cost.toLocaleString('en-GB')} Crowns.`,
  };
}

function claimVenture(userId, body = {}) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const row = db.prepare('SELECT * FROM retainer_ventures WHERE id = ? AND user_id = ?').get(Number(body.ventureId), userId);
  if (!row) return { error: 'Venture not found.' };
  if (row.status !== 'running') return { error: 'That venture is already claimed.' };
  if (row.ends > now()) return { error: 'That venture is still away.' };
  const retainer = retainerFor(userId, row.retainer_id);
  const route = ROUTE_BY_ID[row.route_id] || ROUTES[0];
  const gold = route.minGold + Math.floor(Math.random() * (route.maxGold - route.minGold + 1));
  const matTier = Math.max(0, Math.min(9, route.matTier + Math.floor(Math.random() * 2)));
  const mats = [`ore_${matTier}`, `herb_${matTier}`, `fish_${matTier}`];
  const matId = mats[Math.floor(Math.random() * mats.length)];
  const matQty = route.tier >= 3 ? 2 : 1;
  const matDef = seed.ITEMS[matId];
  db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(gold, userId);
  if (matDef) addItem(userId, matId, matQty);
  let levelUp = false;
  const reward = { gold, items: matDef ? [{ id: matId, name: matDef.name, qty: matQty }] : [], exp: route.exp };
  if (retainer) {
    let level = retainer.level || 1;
    let exp = (retainer.exp || 0) + route.exp;
    while (exp >= expNeed(level)) { exp -= expNeed(level); level++; levelUp = true; }
    db.prepare('UPDATE retainer_roster SET level = ?, exp = ? WHERE id = ?').run(level, exp, retainer.id);
    reward.level = level; reward.levelUp = levelUp;
  }
  db.prepare("UPDATE retainer_ventures SET status = 'claimed', reward_json = ?, claimed_at = ? WHERE id = ?")
    .run(JSON.stringify(reward), now(), row.id);
  const itemsText = matDef ? ` and ${matQty} x ${matDef.name}` : '';
  log(userId, `Venture claimed: ${route.name} gives ${gold.toLocaleString('en-GB')} Crowns${itemsText}.`);
  return {
    ok: true, reward, text: `${retainer ? retainer.name : 'Your retainer'} returns from ${route.name} with ${gold.toLocaleString('en-GB')} Crowns${itemsText}.${levelUp ? ` ${retainer.name} reached level ${reward.level}!` : ''}`,
  };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { console.error('Retainer route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/retainers', auth, safe((req, res) => res.json(view(req.userId))));
  app.post('/api/retainers/hire', auth, safe((req, res) => {
    const r = hire(req.userId);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/retainers/store', auth, safe((req, res) => {
    const r = storeItem(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/retainers/withdraw', auth, safe((req, res) => {
    const r = withdrawItem(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/retainers/sell', auth, safe((req, res) => {
    const r = sellItem(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/retainers/venture/start', auth, safe((req, res) => {
    const r = startVenture(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/retainers/venture/claim', auth, safe((req, res) => {
    const r = claimVenture(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
}

module.exports = {
  register, view, hire, storeItem, withdrawItem, sellItem, startVenture, claimVenture,
  MAX_RETAINERS, STORAGE_SLOTS, ROUTES, VENTURE_OVERRIDE,
};
