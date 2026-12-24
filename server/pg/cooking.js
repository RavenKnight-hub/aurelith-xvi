'use strict';
// Async Postgres port of server/cooking.js.
const { get, all, run, transaction, getChar, addItem, removeItem, countItem, removeInvId, log } = require('./db');
const seed = require('../seed');
require('./professions'); // registers fish_N and herb_N material items

const MAX_LEVEL = 50;
const MINUTE = 60 * 1000;
const now = () => Date.now();

function expNeed(level) { return 40 + Math.max(1, Number(level) || 1) * 20; }

// Buff fields use plain percent numbers: 8 means +8%.
const RECIPES = [
  {
    id: 'grilled_river_fish', name: 'Grilled River Fish', tier: 0, reqLevel: 1,
    desc: 'A hot fillet with a pinch of wild herb. Sharpens your strikes.',
    needs: [['fish_0', 2], ['herb_0', 1]], qty: 2, exp: 16,
    buff: { attackPct: 6, healthPct: 0, expPct: 0, goldPct: 0, durationMs: 15 * MINUTE },
  },
  {
    id: 'meadow_herb_omelette', name: 'Meadow Herb Omelette', tier: 0, reqLevel: 1,
    desc: 'Soft eggs folded with fresh greens. Keeps you standing longer.',
    needs: [['herb_0', 3]], qty: 2, exp: 16,
    buff: { attackPct: 0, healthPct: 8, expPct: 0, goldPct: 0, durationMs: 15 * MINUTE },
  },
  {
    id: 'fisherman_stew', name: "Fisherman's Stew", tier: 1, reqLevel: 3,
    desc: 'A thick stew of river fish. Helps you learn from every fight.',
    needs: [['fish_0', 2], ['fish_1', 1], ['herb_0', 1]], qty: 2, exp: 28,
    buff: { attackPct: 0, healthPct: 0, expPct: 8, goldPct: 0, durationMs: 20 * MINUTE },
  },
  {
    id: 'spiced_skewer', name: 'Spiced Skewer', tier: 1, reqLevel: 4,
    desc: 'Grilled trout on a stick with ironleaf. A strong attack bonus.',
    needs: [['fish_1', 2], ['herb_1', 2]], qty: 2, exp: 32,
    buff: { attackPct: 9, healthPct: 0, expPct: 0, goldPct: 0, durationMs: 20 * MINUTE },
  },
  {
    id: 'tide_broth', name: 'Tide Broth', tier: 2, reqLevel: 6,
    desc: 'A clear broth that sharpens your eye for Crowns on kills.',
    needs: [['fish_2', 2], ['herb_2', 1]], qty: 2, exp: 42,
    buff: { attackPct: 0, healthPct: 0, expPct: 0, goldPct: 10, durationMs: 20 * MINUTE },
  },
  {
    id: 'honey_herb_bread', name: 'Honey Herb Bread', tier: 2, reqLevel: 7,
    desc: 'A sweet loaf with a little of everything. A small bonus to all.',
    needs: [['herb_1', 3], ['fish_1', 1], ['herb_2', 1]], qty: 2, exp: 46,
    buff: { attackPct: 4, healthPct: 5, expPct: 4, goldPct: 4, durationMs: 20 * MINUTE },
  },
  {
    id: 'silver_carp_roast', name: 'Silver Carp Roast', tier: 3, reqLevel: 10,
    desc: 'A whole roasted carp. A balanced meal for long fights.',
    needs: [['fish_3', 2], ['herb_3', 1]], qty: 2, exp: 60,
    buff: { attackPct: 10, healthPct: 6, expPct: 0, goldPct: 0, durationMs: 25 * MINUTE },
  },
  {
    id: 'obsidian_eel_skillet', name: 'Obsidian Eel Skillet', tier: 4, reqLevel: 14,
    desc: 'Smoked eel with obsidian bloom. Strong attack and health.',
    needs: [['fish_4', 2], ['herb_4', 2]], qty: 2, exp: 80,
    buff: { attackPct: 11, healthPct: 7, expPct: 0, goldPct: 0, durationMs: 25 * MINUTE },
  },
  {
    id: 'astral_banquet', name: 'Astral Banquet', tier: 6, reqLevel: 18,
    desc: 'A great feast of runite fish and dragonbone fern. Boosts all gains.',
    needs: [['fish_6', 2], ['herb_6', 2], ['fish_7', 1]], qty: 2, exp: 110,
    buff: { attackPct: 8, healthPct: 8, expPct: 12, goldPct: 12, durationMs: 30 * MINUTE },
  },
];
const BY_ID = Object.fromEntries(RECIPES.map(r => [r.id, r]));

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function buffText(buff) {
  const b = buff || {};
  const parts = [];
  if (b.attackPct) parts.push(`+${b.attackPct}% attack power`);
  if (b.healthPct) parts.push(`+${b.healthPct}% maximum health`);
  if (b.expPct) parts.push(`+${b.expPct}% experience from kills`);
  if (b.goldPct) parts.push(`+${b.goldPct}% Crowns from kills`);
  return parts.join(', ') || 'No bonus';
}

function durationText(ms) {
  const mins = Math.round((Number(ms) || 0) / MINUTE);
  return `${mins} minute${mins === 1 ? '' : 's'}`;
}

// Register the food items in the shared item table so inventory and mail see them.
for (const r of RECIPES) {
  seed.ITEMS[r.id] = {
    id: r.id, name: r.name, kind: 'food', tier: r.tier,
    price: Math.round(60 * Math.pow(1.6, r.tier) * 2),
    desc: `${r.desc} Effect: ${buffText(r.buff)} for ${durationText(r.buff.durationMs)}.`,
    buff: r.buff,
  };
}

async function profRow(userId) {
  await run(`INSERT INTO cooking_profile (user_id, level, exp, updated)
    VALUES ($1, 1, 0, $2) ON CONFLICT (user_id) DO NOTHING`, [userId, now()]);
  return get('SELECT * FROM cooking_profile WHERE user_id = $1', [userId]);
}

async function addExp(userId, amount) {
  const row = await profRow(userId);
  let level = Number(row.level) || 1;
  let exp = Number(row.exp || 0) + Math.max(0, Math.round(amount));
  let ups = 0;
  while (level < MAX_LEVEL && exp >= expNeed(level)) {
    exp -= expNeed(level);
    level++;
    ups++;
  }
  if (level >= MAX_LEVEL) { level = MAX_LEVEL; exp = Math.min(exp, expNeed(MAX_LEVEL) - 1); }
  await run('UPDATE cooking_profile SET level = $1, exp = $2, updated = $3 WHERE user_id = $4', [level, exp, now(), userId]);
  return { level, exp, ups };
}

// Active food buff for combat. Returns null when no meal is active.
async function activeBuff(userId) {
  const row = await get('SELECT buff_json, ends FROM cooking_buffs WHERE user_id = $1', [userId]);
  if (!row) return null;
  const ends = Number(row.ends) || 0;
  if (ends <= now()) return null;
  const b = parse(row.buff_json, null);
  if (!b || !b.name) return null;
  return {
    name: b.name,
    desc: b.desc || '',
    ends,
    attackPct: Number(b.attackPct) || 0,
    healthPct: Number(b.healthPct) || 0,
    expPct: Number(b.expPct) || 0,
    goldPct: Number(b.goldPct) || 0,
  };
}

async function foodStacks(userId) {
  const rows = await all('SELECT * FROM items WHERE owner = $1 ORDER BY id', [userId]);
  return rows
    .filter(r => seed.ITEMS[r.item_id]?.kind === 'food' && r.qty > 0)
    .map(r => {
      const def = seed.ITEMS[r.item_id];
      return {
        invId: r.id, itemId: r.item_id, name: def.name, qty: r.qty, tier: def.tier || 0,
        desc: def.desc || '', buff: def.buff || {}, buffText: buffText(def.buff),
        durationText: durationText(def.buff?.durationMs), price: def.price || 0,
      };
    });
}

async function recipeView(userId, level, r) {
  const ingredients = [];
  for (const [itemId, need] of r.needs) {
    const have = await countItem(userId, itemId);
    ingredients.push({ itemId, name: seed.ITEMS[itemId]?.name || itemId, need, have, enough: have >= need });
  }
  const locked = level < r.reqLevel;
  const out = seed.ITEMS[r.id];
  return {
    id: r.id, name: r.name, tier: r.tier, tierName: `Tier ${r.tier + 1}`,
    desc: r.desc, reqLevel: r.reqLevel, locked,
    lockText: locked ? `Culinary level ${r.reqLevel} is needed. You are level ${level}.` : null,
    ingredients,
    haveAll: ingredients.every(i => i.enough),
    canCook: !locked && ingredients.every(i => i.enough),
    qty: r.qty, exp: r.exp,
    output: {
      itemId: r.id, name: out.name, qty: r.qty, desc: out.desc,
      buff: r.buff, buffText: buffText(r.buff), durationText: durationText(r.buff.durationMs),
    },
  };
}

async function view(userId) {
  const row = await profRow(userId);
  const level = Number(row.level) || 1;
  const buff = await activeBuff(userId);
  const recipes = [];
  for (const r of RECIPES) recipes.push(await recipeView(userId, level, r));
  return {
    level, exp: row.exp, need: expNeed(level), maxLevel: MAX_LEVEL,
    buff,
    buffText: buff ? buffText(buff) : null,
    recipes,
    foods: await foodStacks(userId),
  };
}

async function cook(userId, body = {}) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const r = BY_ID[String(body.recipe || '')];
  if (!r) return { error: 'Unknown recipe.' };
  const row = await profRow(userId);
  if (row.level < r.reqLevel) {
    return { error: `Culinary level ${r.reqLevel} is needed for ${r.name}. You are level ${row.level}.` };
  }
  for (const [itemId, need] of r.needs) {
    const have = await countItem(userId, itemId);
    if (have < need) {
      return { error: `You need ${need} x ${seed.ITEMS[itemId]?.name || itemId}. You have ${have}.` };
    }
  }
  const up = await transaction(async () => {
    for (const [itemId, need] of r.needs) await removeItem(userId, itemId, need);
    await addItem(userId, r.id, r.qty);
    return addExp(userId, r.exp);
  });
  await log(userId, `Cooked ${r.qty} x ${r.name}.`);
  const lines = [`You cook ${r.qty} x ${r.name}. (+${r.exp} culinary exp)`];
  if (up.ups) lines.push(`Culinary level ${up.level}!`);
  return {
    ok: true, recipeId: r.id, itemId: r.id, itemName: r.name, qty: r.qty,
    exp: r.exp, leveled: up.ups > 0, level: up.level, lines, text: lines.join(' '),
  };
}

async function eat(userId, body = {}) {
  const invId = parseInt(body.invId, 10);
  if (!Number.isFinite(invId) || invId <= 0) return { error: 'Pick a food item.' };
  const item = await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [invId, userId]);
  if (!item) return { error: 'Item not found.' };
  const def = seed.ITEMS[item.item_id];
  if (!def || def.kind !== 'food') return { error: 'That item is not food.' };
  if (!await removeInvId(userId, invId, 1)) return { error: 'You do not have that food.' };
  const b = def.buff || {};
  const ends = now() + (Number(b.durationMs) || 15 * MINUTE);
  const buff = {
    name: def.name, desc: def.desc || '', ends,
    attackPct: Number(b.attackPct) || 0, healthPct: Number(b.healthPct) || 0,
    expPct: Number(b.expPct) || 0, goldPct: Number(b.goldPct) || 0,
  };
  await run(`INSERT INTO cooking_buffs (user_id, buff_json, ends, updated) VALUES ($1,$2,$3,$4)
    ON CONFLICT (user_id) DO UPDATE SET buff_json = excluded.buff_json, ends = excluded.ends, updated = excluded.updated`,
  [userId, JSON.stringify(buff), ends, now()]);
  await log(userId, `Ate ${def.name}.`);
  return {
    ok: true, buff, text: `You eat ${def.name}. ${buffText(buff)} for ${durationText(b.durationMs)}.`,
  };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('Cooking route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/cooking', auth, safe(async (req, res) => res.json(await view(req.userId))));
  app.post('/api/cooking/cook', auth, safe(async (req, res) => {
    const r = await cook(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: await stateFor(req.userId) });
  }));
  app.post('/api/cooking/eat', auth, safe(async (req, res) => {
    const r = await eat(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: await stateFor(req.userId) });
  }));
}

module.exports = {
  register, activeBuff, view, cook, eat, buffText,
  RECIPES, MAX_LEVEL, expNeed, MINUTE,
};
