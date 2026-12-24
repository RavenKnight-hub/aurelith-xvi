'use strict';
// Migrated copy of server/boosts.js for the Neon proof of concept.
// Database functions are async now. Each write locks the character row inside
// a transaction, so two requests cannot lose each other's changes.
const { get, run, transaction, setLedgerContext, log } = require('./db');

const BASE_META = { spent: 0, resets: 0, autos: 5 };
const MAX_AUTOS = 10000;

const LIST = [
  { key: 'gold', name: 'Gold Boost', max: 1000, step: 5, cost: 20, unit: '%', desc: '+5% Crowns from kills per step.' },
  { key: 'exp', name: 'Exp Boost', max: 1000, step: 5, cost: 20, unit: '%', desc: '+5% experience from kills per step.' },
  { key: 'statDrop', name: 'Stat Drop Boost', max: 1000, step: 5, cost: 20, unit: '%', desc: '+5% Spiritstone and stat drop chance per step.' },
  { key: 'quest', name: 'Quest Boost', max: 1000, step: 5, cost: 20, unit: '%', desc: 'More quest progress per kill.' },
  { key: 'globalDrop', name: 'Global Drop Boost', max: 1000, step: 5, cost: 20, unit: '%', desc: '+5% to all monster drop chances per step.' },
  { key: 'health', name: 'Health Boost', max: 50, step: 1, cost: 25, unit: '%', desc: '+1% maximum health per step.' },
  { key: 'attack', name: 'Attack Boost', max: 50, step: 1, cost: 25, unit: '%', desc: '+1% attack power per step.' },
  { key: 'defence', name: 'Defence Boost', max: 50, step: 1, cost: 25, unit: '%', desc: '+1% defence per step.' },
  { key: 'accuracy', name: 'Accuracy Boost', max: 25, step: 1, cost: 25, unit: '%', desc: '+1% accuracy per step.' },
  { key: 'evasion', name: 'Evasion Boost', max: 25, step: 1, cost: 25, unit: '%', desc: '+1% evasion per step.' },
  { key: 'jack', name: 'Jack of All Jades', max: 50, step: 1, cost: 25, unit: '%', desc: '+1% to all attributes per step.' },
  { key: 'dungeon', name: 'Dungeon Mastery', max: 50, step: 1, cost: 25, unit: '%', desc: '+1% dungeon Crowns, exp and Dungeon Points per step.' },
  { key: 'areaboss', name: "Areaboss Taxonomy'n Taxidermy", max: 50, step: 1, cost: 25, unit: '%', desc: '+1% area boss rewards per step.' },
  { key: 'eyeglass', name: 'Enchanters Eyeglass', max: 100, step: 10, cost: 500, unit: '%', desc: '+10% chance for monsters to drop an orb per step.' },
  { key: 'jewelers', name: 'Jewelers Luck', max: 100, step: 1, cost: 25, unit: '%', desc: '+1% gem drop chance per step.' },
  { key: 'bossSlayer', name: 'Boss Slayer', max: 10, step: 1, cost: 1000, unit: '', desc: '+1% damage to area and raid bosses per step.' },
  {
    key: 'summoner', name: 'Summoner Precision', max: 90, unit: '%',
    options: [
      { step: 0.1, cost: 10, label: '+0.1% for 10 Gil' },
      { step: 1, cost: 100, label: '+1% for 100 Gil' },
      { step: 10, cost: 1000, label: '+10% for 1,000 Gil' },
    ],
    desc: 'Pets give more of their bonus.',
  },
];

const BY_KEY = Object.fromEntries(LIST.map((b) => [b.key, b]));

function parseJson(text, fallback) {
  try { return JSON.parse(text || 'null') ?? fallback; } catch { return fallback; }
}

function roundVal(v, step) {
  return Number.isInteger(step) ? Math.round(v) : Math.round(v * 10) / 10;
}

function metaOf(char) {
  const m = parseJson(char && char.boost_meta, {});
  return {
    spent: Math.max(0, Number(m.spent) || 0),
    resets: Math.max(0, Math.floor(Number(m.resets) || 0)),
    autos: Math.max(1, Math.min(MAX_AUTOS, Math.floor(Number(m.autos) || BASE_META.autos))),
  };
}

function boostsOf(char) {
  const raw = parseJson(char && char.boosts, {});
  const out = {};
  for (const def of LIST) out[def.key] = Number(raw[def.key]) || 0;
  return out;
}

function pct(char, key) {
  const raw = parseJson(char && char.boosts, {});
  return Number(raw[key]) || 0;
}

function autoCost(current, qty) {
  const from = Math.max(1, Math.floor(Number(current) || BASE_META.autos));
  const n = Math.max(0, Math.floor(Number(qty) || 0));
  let total = 0;
  for (let i = 0; i < n; i++) total += Math.ceil(10 * Math.pow(Math.max(1, from - 4 + i), 1.6));
  return total;
}

function resetFee(spent, resets) {
  if (spent <= 0) return 0;
  return Math.max(1, Math.min(50 * (Math.max(0, resets) + 1), Math.ceil(spent * 0.10)));
}

function info(char) {
  const meta = metaOf(char);
  const fee = resetFee(meta.spent, meta.resets);
  return {
    spent: meta.spent, resets: meta.resets, fee, refund: meta.spent, net: Math.max(0, meta.spent - fee),
    autos: meta.autos, nextAutoCost: autoCost(meta.autos, 1),
  };
}

async function save(char, boosts, meta, tokens) {
  await run('UPDATE chars SET tokens = $1, boosts = $2, boost_meta = $3 WHERE user_id = $4',
    [tokens, JSON.stringify(boosts), JSON.stringify(meta), char.user_id]);
}

// Lock the character row and run fn with the fresh row. The caller may pass a
// character object or a user id; only the id is used, because the copy read
// before the transaction can be stale.
async function withLockedChar(charOrId, fn) {
  const userId = typeof charOrId === 'object' && charOrId ? charOrId.user_id : charOrId;
  return transaction(async () => {
    const fresh = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!fresh) return { error: 'Character not found.' };
    return fn(fresh);
  });
}

async function buyBoost(char, key, optionIndex) {
  const def = BY_KEY[key];
  if (!def) return { error: 'Unknown boost.' };
  return withLockedChar(char, async (fresh) => {
    const boosts = boostsOf(fresh);
    const cur = boosts[key] || 0;
    if (cur >= def.max) return { error: 'That boost is at its maximum.' };
    let option;
    if (def.options) {
      const idx = Number.isInteger(Number(optionIndex)) ? Number(optionIndex) : 0;
      option = def.options[idx];
      if (!option) return { error: 'Choose a boost amount.' };
    } else {
      option = { step: def.step, cost: def.cost };
    }
    if (cur + option.step > def.max + 1e-9) return { error: 'That would pass the maximum.' };
    if (fresh.tokens < option.cost) return { error: 'You do not have enough Gil.' };
    const meta = metaOf(fresh);
    boosts[key] = roundVal(cur + option.step, option.step);
    meta.spent += option.cost;
    await setLedgerContext({ source: 'Boost purchase', actorId: fresh.user_id, note: `Boost: ${def.key}` });
    await save(fresh, boosts, meta, fresh.tokens - option.cost);
    return { ok: true, key, value: boosts[key], cost: option.cost, spent: meta.spent };
  });
}

async function buyAutos(char, qty) {
  const n = Math.floor(Number(qty));
  if (!Number.isFinite(n) || n < 1 || n > 9999) return { error: 'Enter 1 to 9,999 autos.' };
  return withLockedChar(char, async (fresh) => {
    const meta = metaOf(fresh);
    if (meta.autos + n > MAX_AUTOS) return { error: 'That is more autos than you can hold.' };
    const cost = autoCost(meta.autos, n);
    if (fresh.tokens < cost) return { error: 'You do not have enough Gil.' };
    meta.autos += n;
    meta.spent += cost;
    await setLedgerContext({ source: 'Boost purchase', actorId: fresh.user_id, note: 'Autos' });
    await save(fresh, boostsOf(fresh), meta, fresh.tokens - cost);
    return { ok: true, autos: meta.autos, qty: n, cost, spent: meta.spent };
  });
}

async function reset(char) {
  return withLockedChar(char, async (fresh) => {
    const meta = metaOf(fresh);
    if (meta.spent <= 0) return { error: 'There is nothing to reset.' };
    const fee = resetFee(meta.spent, meta.resets);
    const refund = meta.spent;
    const net = Math.max(0, refund - fee);
    const resets = meta.resets + 1;
    const next = { ...BASE_META, resets };
    await setLedgerContext({ source: 'Boost reset', actorId: fresh.user_id, note: 'Reset boosts' });
    await save(fresh, {}, next, fresh.tokens + net);
    await log(fresh.user_id, `Boosts reset. You got ${refund.toLocaleString('en-GB')} Gil back, paid a ${fee.toLocaleString('en-GB')} Gil fee, and now have ${resets} reset${resets === 1 ? '' : 's'}.`);
    return { ok: true, refund, fee, net, resets };
  });
}

module.exports = {
  LIST, BASE_META, MAX_AUTOS,
  metaOf, boostsOf, pct, autoCost, resetFee, info,
  buyBoost, buyAutos, reset,
};
