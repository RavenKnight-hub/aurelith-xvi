'use strict';
// Async Postgres port of server/endgame.js. The SQLite module stays in server/.
// Weekly endgame loop: capped Raid Tokens, harder-duty weekly lockouts,
// first-clear reward chests and Raid Token gear augments.
const { seed, get, all, run, transaction, getChar, addItem, now } = require('./db');
const G = require('./game');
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

async function weeklyRow(userId) {
  const week = weekKey();
  await run('INSERT INTO endgame_weekly (user_id, week_key, tokens_earned, updated) VALUES ($1,$2,0,$3) ON CONFLICT (user_id, week_key) DO NOTHING',
    [userId, week, now()]);
  return get('SELECT * FROM endgame_weekly WHERE user_id = $1 AND week_key = $2', [userId, week]);
}

function isHardMode(mode) {
  return !!HARD_MODES[mode];
}

function dutyKey(areaId, mode, floor) {
  return `${Number(areaId)}:${mode}:${Number(floor)}`;
}

async function grantTokens(userId, amount) {
  const requested = Math.max(0, Math.floor(Number(amount) || 0));
  if (!userId || !requested) {
    const earned = userId ? ((await weeklyRow(userId)) || {}).tokens_earned || 0 : 0;
    return { added: 0, requested, capped: false, earned, cap: WEEKLY_CAP };
  }
  return transaction(async () => {
    const row = await weeklyRow(userId);
    const room = Math.max(0, WEEKLY_CAP - row.tokens_earned);
    const added = Math.min(requested, room);
    if (added > 0) {
      await run('UPDATE endgame_weekly SET tokens_earned = tokens_earned + $1, updated = $2 WHERE user_id = $3 AND week_key = $4',
        [added, now(), userId, row.week_key]);
      await run('UPDATE chars SET rtokens = rtokens + $1 WHERE user_id = $2', [added, userId]);
    }
    return { added, requested, capped: added < requested, earned: row.tokens_earned + added, cap: WEEKLY_CAP };
  });
}

async function isLocked(userId, areaId, mode, floor) {
  if (!isHardMode(mode)) return false;
  const row = await get('SELECT 1 AS x FROM endgame_lockouts WHERE user_id = $1 AND week_key = $2 AND duty_key = $3',
    [userId, weekKey(), dutyKey(areaId, mode, floor)]);
  return !!row;
}

async function decorateDuties(userId, duties) {
  const week = weekKey();
  const rows = await all('SELECT duty_key FROM endgame_lockouts WHERE user_id = $1 AND week_key = $2', [userId, week]);
  const cleared = new Set(rows.map((r) => r.duty_key));
  return duties.map((d) => (isHardMode(d.mode)
    ? { ...d, endgame: true, weeklyLocked: cleared.has(dutyKey(d.areaId, d.mode, d.floor)), lockoutWeek: week }
    : d));
}

function gearTierForLevel(level) {
  return Math.max(0, Math.min(seed.TIERS.length - 1, seed.TIERS.filter((t) => t.req <= level).length - 1));
}

// Called once per real player when a duty is cleared. Hard modes get a weekly
// lockout row and a pending first-clear chest.
async function onDutyClear(userId, run) {
  if (!isHardMode(run.mode)) return null;
  const week = weekKey();
  const key = dutyKey(run.area_id, run.mode, run.floor);
  const info = await run_('INSERT INTO endgame_lockouts (user_id, week_key, duty_key, area_id, mode, floor, duty_name, cleared_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (user_id, week_key, duty_key) DO NOTHING RETURNING user_id',
    [userId, week, key, run.area_id, run.mode, run.floor, run.name, now()]);
  if (!info.changes) return { already: true };
  const def = HARD_MODES[run.mode];
  const tier = gearTierForLevel(run.level);
  const slot = def.chestSlot(run.floor);
  const reward = {
    gold: Math.max(1, Math.round(run.level * def.chestGoldMult)),
    tokens: def.chestTokens, gems: def.chestGems, slot, tier, rarity: def.chestRarity,
  };
  const name = `${def.label} First-Clear Chest`;
  const cinfo = await run_('INSERT INTO endgame_chests (user_id, week_key, duty_key, name, mode, floor, tier, reward, created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
    [userId, week, key, name, run.mode, run.floor, tier, JSON.stringify(reward), now()]);
  return { firstClear: true, chestId: Number(cinfo.lastInsertRowid), name, reward };
}

async function gearView(userId, char) {
  const rows = await all('SELECT * FROM items WHERE owner = $1 ORDER BY equipped DESC, id', [userId]);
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

async function view(userId, char) {
  if (char === undefined) char = await getChar(userId);
  if (!char) return null;
  const week = weekKey();
  const row = await weeklyRow(userId);
  const earned = row.tokens_earned;
  const left = Math.max(0, WEEKLY_CAP - earned);
  const chests = (await all('SELECT * FROM endgame_chests WHERE user_id = $1 AND week_key = $2 AND claimed = 0 ORDER BY id DESC', [userId, week]))
    .map((c) => ({ id: c.id, name: c.name, mode: c.mode, floor: c.floor, tier: c.tier, reward: parse(c.reward, {}), created: c.created }));
  const cleared = (await all('SELECT duty_key, area_id, mode, floor, duty_name, cleared_at FROM endgame_lockouts WHERE user_id = $1 AND week_key = $2 ORDER BY cleared_at DESC', [userId, week]))
    .map((l) => ({ key: l.duty_key, areaId: l.area_id, mode: l.mode, floor: l.floor, name: l.duty_name, clearedAt: l.cleared_at }));
  return {
    weekKey: week, resetsAt: weeklyResetAt(), cap: WEEKLY_CAP, earned, left, capped: left <= 0,
    balance: char.rtokens || 0, chests, cleared, gear: await gearView(userId, char),
    modes: Object.entries(HARD_MODES).map(([id, def]) => ({
      id, label: def.label, chestTokens: def.chestTokens, chestGoldMult: def.chestGoldMult, chestGems: def.chestGems,
      chestRarity: def.chestRarity, weeklyLockout: true,
    })),
    augmentMax: AUGMENT_MAX, augmentPowerPct: Math.round(AUGMENT_POWER_RATE * 100),
    augmentTokenCost: AUGMENT_TOKEN_COST, augmentGoldCost: AUGMENT_GOLD_COST,
  };
}

async function upgradeGear(userId, invId) {
  return transaction(async () => {
    const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, userId]);
    if (!row) return { error: 'Gear not found.' };
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') return { error: 'Only gear can take endgame augments.' };
    if ((def.tier || 0) < 2) return { error: 'Endgame augments need Steel gear or better.' };
    const augment = row.augment || 0;
    if (augment >= AUGMENT_MAX) return { error: `That gear is already at Augment ${AUGMENT_MAX}.` };
    const tokens = AUGMENT_TOKEN_COST[augment];
    const crowns = AUGMENT_GOLD_COST[augment];
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return { error: 'No character.' };
    if ((char.rtokens || 0) < tokens) return { error: `This augment costs ${fmt(tokens)} Raid Tokens. You have ${fmt(char.rtokens || 0)}.` };
    if ((char.gold || 0) < crowns) return { error: `This augment costs ${fmt(crowns)} Crowns. You have ${fmt(char.gold || 0)}.` };
    await run('UPDATE chars SET rtokens = rtokens - $1, gold = gold - $2 WHERE user_id = $3', [tokens, crowns, userId]);
    await run('UPDATE items SET augment = $1 WHERE id = $2', [augment + 1, row.id]);
    const after = { ...row, augment: augment + 1 };
    return {
      ok: true, invId: row.id, augment: augment + 1, max: AUGMENT_MAX, itemName: G.itemName(after),
      power: G.gearPower(after), tokenCost: tokens, goldCost: crowns,
      text: `${def.name} is now Augment ${augment + 1}. Its item level is ${G.gearPower(after)}.`,
    };
  });
}

async function claimChest(userId, chestId) {
  return transaction(async () => {
    const week = weekKey();
    const chest = await get('SELECT * FROM endgame_chests WHERE id = $1 AND user_id = $2 AND week_key = $3 AND claimed = 0 FOR UPDATE', [chestId, userId, week]);
    if (!chest) return { error: 'That first-clear chest is not available. It may be already opened or from last week.' };
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return { error: 'No character.' };
    const reward = parse(chest.reward, {});
    const tokenGrant = await grantTokens(userId, reward.tokens || 0);
    await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [reward.gold || 0, userId]);
    if (reward.gems) await G.addGems(userId, reward.gems);
    const gearId = seed.gearId(reward.slot, reward.tier, char.class);
    const gearDef = seed.ITEMS[gearId];
    if (gearDef) await addItem(userId, gearId, 1, { rarity: reward.rarity || 0 });
    await run('UPDATE endgame_chests SET claimed = 1, claimed_at = $1 WHERE id = $2', [now(), chest.id]);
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
  });
}

function register(app, helpers) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (e) { console.error('Weekly endgame route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  const viewFor = async (userId) => view(userId, await getChar(userId));
  app.get('/api/endgame', auth, safe(async (req, res) => res.json(await viewFor(req.userId))));
  app.post('/api/endgame/upgrade', auth, safe(async (req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const r = await upgradeGear(req.userId, invId);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await viewFor(req.userId), state: await stateFor(req.userId) });
  }));
  app.post('/api/endgame/chest/claim', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const r = await claimChest(req.userId, id);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await viewFor(req.userId), state: await stateFor(req.userId) });
  }));
}

// Local alias so a local variable named run inside onDutyClear does not hide run().
const run_ = run;

module.exports = {
  register, weekKey, weeklyResetAt, WEEKLY_CAP, AUGMENT_MAX, AUGMENT_TOKEN_COST, AUGMENT_GOLD_COST,
  AUGMENT_POWER_RATE, HARD_MODES, isHardMode, grantTokens, isLocked, decorateDuties, onDutyClear,
  view, upgradeGear, claimChest,
};
