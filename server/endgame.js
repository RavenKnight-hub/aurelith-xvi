'use strict';
// Weekly endgame loop: capped Raid Tokens, harder-duty weekly lockouts,
// first-clear reward chests and Raid Token gear augments.
const { db, seed, getChar, addItem } = require('./db');
const G = require('./game');
const now = () => Date.now();
const fmt = G.fmt;

const WEEKLY_CAP = Math.max(1, Number(process.env.ENDGAME_WEEKLY_CAP) || 450);
const AUGMENT_MAX = 5;
const AUGMENT_TOKEN_COST = [10, 20, 30, 40, 50];
const AUGMENT_GOLD_COST = [1000, 2500, 5000, 10000, 20000];
const AUGMENT_POWER_RATE = 0.08;

const HARD_MODES = {
  savage: { label: 'Savage', chestTokens: 20, chestGoldMult: 25, chestGems: 2, chestRarity: 2, chestSlot: (floor) => ['weapon', 'body', 'legs', 'ring'][Math.min(3, Math.max(0, floor - 1))] },
  ultimate: { label: 'Ultimate', chestTokens: 40, chestGoldMult: 45, chestGems: 3, chestRarity: 3, chestSlot: () => 'weapon' },
  chaotic: { label: 'Chaotic', chestTokens: 30, chestGoldMult: 35, chestGems: 3, chestRarity: 2, chestSlot: () => 'body' },
};

db.exec(`CREATE TABLE IF NOT EXISTS endgame_weekly (
  user_id INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  tokens_earned INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, week_key)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS endgame_lockouts (
  user_id INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  duty_key TEXT NOT NULL,
  area_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  floor INTEGER NOT NULL,
  duty_name TEXT NOT NULL DEFAULT '',
  cleared_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, week_key, duty_key)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS endgame_chests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  duty_key TEXT NOT NULL,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  floor INTEGER NOT NULL,
  tier INTEGER NOT NULL,
  reward TEXT NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  claimed_at INTEGER
)`);

function weekKey(t = now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return new Date(mon).toISOString().slice(0, 10);
}

function weeklyResetAt(t = now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return mon + 7 * 86400000;
}

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function weeklyRow(userId) {
  const week = weekKey();
  let row = db.prepare('SELECT * FROM endgame_weekly WHERE user_id = ? AND week_key = ?').get(userId, week);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO endgame_weekly (user_id, week_key, tokens_earned, updated) VALUES (?,?,0,?)').run(userId, week, now());
    row = db.prepare('SELECT * FROM endgame_weekly WHERE user_id = ? AND week_key = ?').get(userId, week);
  }
  return row;
}

function isHardMode(mode) {
  return !!HARD_MODES[mode];
}

function dutyKey(areaId, mode, floor) {
  return `${Number(areaId)}:${mode}:${Number(floor)}`;
}

function grantTokens(userId, amount) {
  const requested = Math.max(0, Math.floor(Number(amount) || 0));
  if (!userId || !requested) return { added: 0, requested, capped: false, earned: weeklyRow(userId)?.tokens_earned || 0, cap: WEEKLY_CAP };
  const row = weeklyRow(userId);
  const room = Math.max(0, WEEKLY_CAP - row.tokens_earned);
  const added = Math.min(requested, room);
  if (added > 0) {
    db.prepare('UPDATE endgame_weekly SET tokens_earned = tokens_earned + ?, updated = ? WHERE user_id = ? AND week_key = ?')
      .run(added, now(), userId, row.week_key);
    db.prepare('UPDATE chars SET rtokens = rtokens + ? WHERE user_id = ?').run(added, userId);
  }
  return { added, requested, capped: added < requested, earned: row.tokens_earned + added, cap: WEEKLY_CAP };
}

function isLocked(userId, areaId, mode, floor) {
  if (!isHardMode(mode)) return false;
  const row = db.prepare('SELECT 1 FROM endgame_lockouts WHERE user_id = ? AND week_key = ? AND duty_key = ?')
    .get(userId, weekKey(), dutyKey(areaId, mode, floor));
  return !!row;
}

function decorateDuties(userId, duties) {
  const week = weekKey();
  const cleared = new Set(db.prepare('SELECT duty_key FROM endgame_lockouts WHERE user_id = ? AND week_key = ?').all(userId, week).map((r) => r.duty_key));
  return duties.map((d) => (isHardMode(d.mode)
    ? { ...d, endgame: true, weeklyLocked: cleared.has(dutyKey(d.areaId, d.mode, d.floor)), lockoutWeek: week }
    : d));
}

function gearTierForLevel(level) {
  return Math.max(0, Math.min(seed.TIERS.length - 1, seed.TIERS.filter((t) => t.req <= level).length - 1));
}

// Called once per real player when a duty is cleared. Hard modes get a weekly
// lockout row and a pending first-clear chest.
function onDutyClear(userId, run) {
  if (!isHardMode(run.mode)) return null;
  const week = weekKey();
  const key = dutyKey(run.area_id, run.mode, run.floor);
  const info = db.prepare('INSERT OR IGNORE INTO endgame_lockouts (user_id, week_key, duty_key, area_id, mode, floor, duty_name, cleared_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(userId, week, key, run.area_id, run.mode, run.floor, run.name, now());
  if (!info.changes) return { already: true };
  const def = HARD_MODES[run.mode];
  const tier = gearTierForLevel(run.level);
  const slot = def.chestSlot(run.floor);
  const reward = {
    gold: Math.max(1, Math.round(run.level * def.chestGoldMult)),
    tokens: def.chestTokens, gems: def.chestGems, slot, tier, rarity: def.chestRarity,
  };
  const name = `${def.label} First-Clear Chest`;
  const cinfo = db.prepare('INSERT INTO endgame_chests (user_id, week_key, duty_key, name, mode, floor, tier, reward, created) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(userId, week, key, name, run.mode, run.floor, tier, JSON.stringify(reward), now());
  return { firstClear: true, chestId: Number(cinfo.lastInsertRowid), name, reward };
}

function gearView(userId, char) {
  const rows = db.prepare('SELECT * FROM items WHERE owner = ? ORDER BY equipped DESC, id').all(userId);
  const out = [];
  for (const row of rows) {
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') continue;
    const augment = row.augment || 0;
    const power = G.gearPower(row);
    let next = null;
    if (augment < AUGMENT_MAX) {
      const tokens = AUGMENT_TOKEN_COST[augment];
      const crowns = AUGMENT_GOLD_COST[augment];
      let reason = '';
      if ((def.tier || 0) < 2) reason = 'Needs Steel gear or better.';
      else if (char.rtokens < tokens) reason = `Needs ${fmt(tokens)} Raid Tokens. You have ${fmt(char.rtokens)}.`;
      else if (char.gold < crowns) reason = `Needs ${fmt(crowns)} Crowns. You have ${fmt(char.gold)}.`;
      next = { tokens, crowns, canAfford: !reason, reason };
    }
    out.push({
      id: row.id, itemId: row.item_id, name: G.itemName(row), slot: def.slot, tier: def.tier,
      rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment, augmentMax: AUGMENT_MAX,
      power, equipped: !!row.equipped, next,
    });
  }
  return out.sort((a, b) => Number(b.equipped) - Number(a.equipped) || b.power - a.power);
}

function view(userId, char = getChar(userId)) {
  if (!char) return null;
  const week = weekKey();
  const row = weeklyRow(userId);
  const earned = row.tokens_earned;
  const left = Math.max(0, WEEKLY_CAP - earned);
  const chests = db.prepare('SELECT * FROM endgame_chests WHERE user_id = ? AND week_key = ? AND claimed = 0 ORDER BY id DESC').all(userId, week)
    .map((c) => ({ id: c.id, name: c.name, mode: c.mode, floor: c.floor, tier: c.tier, reward: parse(c.reward, {}), created: c.created }));
  const cleared = db.prepare('SELECT duty_key, area_id, mode, floor, duty_name, cleared_at FROM endgame_lockouts WHERE user_id = ? AND week_key = ? ORDER BY cleared_at DESC').all(userId, week)
    .map((l) => ({ key: l.duty_key, areaId: l.area_id, mode: l.mode, floor: l.floor, name: l.duty_name, clearedAt: l.cleared_at }));
  return {
    weekKey: week, resetsAt: weeklyResetAt(), cap: WEEKLY_CAP, earned, left, capped: left <= 0,
    balance: char.rtokens || 0, chests, cleared, gear: gearView(userId, char),
    modes: Object.entries(HARD_MODES).map(([id, def]) => ({
      id, label: def.label, chestTokens: def.chestTokens, chestGoldMult: def.chestGoldMult, chestGems: def.chestGems,
      chestRarity: def.chestRarity, weeklyLockout: true,
    })),
    augmentMax: AUGMENT_MAX, augmentPowerPct: Math.round(AUGMENT_POWER_RATE * 100),
    augmentTokenCost: AUGMENT_TOKEN_COST, augmentGoldCost: AUGMENT_GOLD_COST,
  };
}

function upgradeGear(userId, invId) {
  const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, userId);
  if (!row) return { error: 'Gear not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return { error: 'Only gear can take endgame augments.' };
  if ((def.tier || 0) < 2) return { error: 'Endgame augments need Steel gear or better.' };
  const augment = row.augment || 0;
  if (augment >= AUGMENT_MAX) return { error: `That gear is already at Augment ${AUGMENT_MAX}.` };
  const tokens = AUGMENT_TOKEN_COST[augment];
  const crowns = AUGMENT_GOLD_COST[augment];
  const char = getChar(userId);
  if ((char.rtokens || 0) < tokens) return { error: `This augment costs ${fmt(tokens)} Raid Tokens. You have ${fmt(char.rtokens || 0)}.` };
  if ((char.gold || 0) < crowns) return { error: `This augment costs ${fmt(crowns)} Crowns. You have ${fmt(char.gold || 0)}.` };
  db.prepare('UPDATE chars SET rtokens = rtokens - ?, gold = gold - ? WHERE user_id = ?').run(tokens, crowns, userId);
  db.prepare('UPDATE items SET augment = ? WHERE id = ?').run(augment + 1, row.id);
  const after = { ...row, augment: augment + 1 };
  return {
    ok: true, invId: row.id, augment: augment + 1, max: AUGMENT_MAX, itemName: G.itemName(after),
    power: G.gearPower(after), tokenCost: tokens, goldCost: crowns,
    text: `${def.name} is now Augment ${augment + 1}. Its item level is ${G.gearPower(after)}.`,
  };
}

function claimChest(userId, chestId) {
  const week = weekKey();
  const chest = db.prepare('SELECT * FROM endgame_chests WHERE id = ? AND user_id = ? AND week_key = ? AND claimed = 0').get(chestId, userId, week);
  if (!chest) return { error: 'That first-clear chest is not available. It may be already opened or from last week.' };
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const reward = parse(chest.reward, {});
  const tokenGrant = grantTokens(userId, reward.tokens || 0);
  db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(reward.gold || 0, userId);
  if (reward.gems) G.addGems(userId, reward.gems);
  const gearId = seed.gearId(reward.slot, reward.tier, char.class);
  const gearDef = seed.ITEMS[gearId];
  if (gearDef) addItem(userId, gearId, 1, { rarity: reward.rarity || 0 });
  db.prepare('UPDATE endgame_chests SET claimed = 1, claimed_at = ? WHERE id = ?').run(now(), chest.id);
  const parts = [
    `${fmt(reward.gold || 0)} Crowns`,
    `+${tokenGrant.added} Raid Token${tokenGrant.added === 1 ? '' : 's'}${tokenGrant.capped ? ' (weekly cap)' : ''}`,
  ];
  if (reward.gems) parts.push(`${reward.gems} gems`);
  if (gearDef) parts.push(G.RARITY[reward.rarity || 0] + ' ' + gearDef.name);
  return {
    ok: true, chestId: chest.id, name: chest.name, reward, tokensAdded: tokenGrant.added, tokensCapped: tokenGrant.capped,
    text: `Opened ${chest.name}: ${parts.join(', ')}.`,
  };
}

function register(app, helpers) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); } catch (e) { console.error('Weekly endgame route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/endgame', auth, safe((req, res) => res.json(view(req.userId, getChar(req.userId)))));
  app.post('/api/endgame/upgrade', auth, safe((req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const r = upgradeGear(req.userId, invId);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId, getChar(req.userId)), state: stateFor(req.userId) });
  }));
  app.post('/api/endgame/chest/claim', auth, safe((req, res) => {
    const id = parseInt(req.body.id, 10);
    const r = claimChest(req.userId, id);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId, getChar(req.userId)), state: stateFor(req.userId) });
  }));
}

module.exports = {
  register, weekKey, weeklyResetAt, WEEKLY_CAP, AUGMENT_MAX, AUGMENT_TOKEN_COST, AUGMENT_GOLD_COST,
  AUGMENT_POWER_RATE, HARD_MODES, isHardMode, grantTokens, isLocked, decorateDuties, onDutyClear,
  view, upgradeGear, claimChest,
};
