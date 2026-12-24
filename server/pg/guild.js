'use strict';
// Async Postgres port of server/guild.js. The SQLite module stays in server/.
const { get, all, run, getChar, addItem, removeInvId, now } = require('./db');
const seed = require('../seed');
const TITLES = require('./titles');

const MAX_RANK = 30;
const ACTION_MS = 24 * 3600 * 1000;
const VOYAGE_MS = 6 * 3600 * 1000;
const LAND_COST = 25000;
const LAND_BONUS = 0.05;

const CREST_SYMBOLS = ['✦', '✧', '⚔', '⚜', '☾', '☀', '✠', '♜'];
const CREST_COLORS = ['#c8a44a', '#d95763', '#5fb3d9', '#7bc47f', '#b58de0', '#e08a4b'];

const ENTITLEMENTS = [
  { rank: 1, name: 'Guild Chest', text: 'One chest tab.' },
  { rank: 2, name: 'Crest Customization', text: 'Pick a guild crest from four marks.' },
  { rank: 3, name: 'Chest Expansion', text: 'Three chest tabs.' },
  { rank: 4, name: 'Gear Customization', text: 'The crest shows in the guild header and rankings.' },
  { rank: 5, name: 'Guild Actions', text: 'Grade 1 actions and the airship.' },
  { rank: 6, name: 'Land Acquisition', text: 'Buy the guild hall for 25,000 credits. The hall adds 5% guild credits.' },
  { rank: 7, name: 'Crest Expansion', text: 'All eight crest marks and six colours.' },
  { rank: 8, name: 'Action Expansion', text: 'Grade 2 and 3 actions.' },
  { rank: 10, name: 'Chest Expansion', text: 'Four chest tabs.' },
  { rank: 12, name: 'Action Expansion', text: 'Three actions at once.' },
  { rank: 15, name: 'Chest Expansion', text: 'Five chest tabs.' },
  { rank: 18, name: 'Action Expansion', text: 'Four actions at once.' },
  { rank: 20, name: 'Action Expansion', text: 'Five actions at once.' },
];

// Only actions that touch a real game system are here.
const ACTIONS = [
  { key: 'battle1', grade: 1, name: 'The Heat of Battle', desc: '+5% battle experience', cost: 3010, effect: 'battle', value: 5 },
  { key: 'travel1', grade: 1, name: 'Reduced Rates', desc: '-20% travel cost', cost: 3010, effect: 'travel', value: 20 },
  { key: 'potion1', grade: 1, name: 'Meat and Mead', desc: '+15% potion healing', cost: 2408, effect: 'potion', value: 15 },
  { key: 'battle2', grade: 2, name: 'The Heat of Battle II', desc: '+10% battle experience', cost: 6020, effect: 'battle', value: 10 },
  { key: 'travel2', grade: 2, name: 'Reduced Rates II', desc: '-30% travel cost', cost: 6020, effect: 'travel', value: 30 },
  { key: 'casino2', grade: 2, name: 'Jackpot', desc: '+10% casino winnings', cost: 6020, effect: 'casino', value: 10 },
  { key: 'battle3', grade: 3, name: 'The Heat of Battle III', desc: '+15% battle experience', cost: 0, effect: 'battle', value: 15 },
  { key: 'travel3', grade: 3, name: 'Reduced Rates III', desc: '-40% travel cost', cost: 0, effect: 'travel', value: 40 },
  { key: 'casino3', grade: 3, name: 'Jackpot III', desc: '+15% casino winnings', cost: 0, effect: 'casino', value: 15 },
];

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

async function guildFor(userId) {
  const char = await getChar(userId);
  if (!char || !char.guild_id) return null;
  return (await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id])) || null;
}

async function memberCount(guildId) {
  const row = await get('SELECT COUNT(*)::int AS c FROM chars WHERE guild_id = $1', [guildId]);
  return row.c;
}

// More members means each rank costs more experience.
function rankNeed(rank, count) {
  if (rank >= MAX_RANK) return 0;
  return Math.round(rank * 800 * (1 + count * 0.15));
}

async function addProgress(userId, exp, credits = 0) {
  const g = await guildFor(userId);
  if (!g) return;
  const count = await memberCount(g.id);
  let rank = g.level;
  let xp = g.exp + Math.max(0, Math.round(exp));
  while (rank < MAX_RANK && xp >= rankNeed(rank, count)) {
    xp -= rankNeed(rank, count);
    rank++;
  }
  if (rank >= MAX_RANK) { rank = MAX_RANK; xp = 0; }
  const earned = Math.round(credits * (g.land ? 1 + LAND_BONUS : 1));
  await run('UPDATE guilds SET level = $1, exp = $2, credits = credits + $3 WHERE id = $4',
    [rank, xp, Math.max(0, earned), g.id]);
  await TITLES.check(userId);
  if (g.leader && g.leader !== userId) await TITLES.check(g.leader);
}

function activeActions(guild) {
  return parse(guild.actions, []).filter(a => a.ends > now());
}

// A guild buff for one effect. Effects do not stack: the best one counts.
async function effect(userId, key) {
  const g = await guildFor(userId);
  if (!g) return 0;
  let best = 0;
  for (const a of activeActions(g)) {
    const def = ACTIONS.find(x => x.key === a.key);
    if (def && def.effect === key) best = Math.max(best, def.value);
  }
  return best;
}

// Rank 12, 18 and 20 add an action slot.
function actionSlots(rank) {
  if (rank >= 20) return 5;
  if (rank >= 18) return 4;
  if (rank >= 12) return 3;
  return 2;
}

function crestOf(guild) {
  const own = parse(guild.crest, null);
  return own && own.symbol ? own : { symbol: CREST_SYMBOLS[0], color: CREST_COLORS[0] };
}

async function setCrest(userId, symbol, color) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const char = await getChar(userId);
  if (g.leader !== userId && char.guild_rank !== 'Leader') return { error: 'Only the guild leader can change the crest.' };
  if (g.level < 2) return { error: 'The crest unlocks at rank 2.' };
  const marks = g.level >= 7 ? CREST_SYMBOLS : CREST_SYMBOLS.slice(0, 4);
  if (!marks.includes(symbol)) return { error: 'That crest mark is not unlocked.' };
  if (!CREST_COLORS.includes(color)) return { error: 'That colour is not available.' };
  await run('UPDATE guilds SET crest = $1 WHERE id = $2', [JSON.stringify({ symbol, color }), g.id]);
  return { ok: true };
}

async function buyLand(userId) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const char = await getChar(userId);
  if (g.leader !== userId && char.guild_rank !== 'Leader') return { error: 'Only the guild leader can buy the hall.' };
  if (g.level < 6) return { error: 'Land unlocks at rank 6.' };
  if (g.land) return { error: 'The guild hall is already bought.' };
  if (g.credits < LAND_COST) return { error: `The hall costs ${LAND_COST} Guild Credits.` };
  await run('UPDATE guilds SET credits = credits - $1, land = 1 WHERE id = $2', [LAND_COST, g.id]);
  return { ok: true };
}

function chestTabs(rank) {
  if (rank >= 15) return 5;
  if (rank >= 10) return 4;
  if (rank >= 3) return 3;
  return 1;
}

async function activate(userId, key) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const char = await getChar(userId);
  if (g.leader !== userId && char.guild_rank !== 'Leader') return { error: 'Only the guild leader can use actions.' };
  const def = ACTIONS.find(a => a.key === key);
  if (!def) return { error: 'No such action.' };
  if (g.level < 5) return { error: 'Guild actions unlock at rank 5.' };
  if (def.grade > 1 && g.level < 8) return { error: 'Grade 2 and 3 actions unlock at rank 8.' };
  const active = activeActions(g);
  if (active.some(a => a.key === key)) return { error: 'That action is already running.' };
  const slots = actionSlots(g.level);
  if (active.length >= slots) return { error: `${slots} actions can run at once.` };
  const same = active.some(a => ACTIONS.find(x => x.key === a.key)?.effect === def.effect);
  if (same) return { error: 'An action for that effect is already running.' };

  const wheels = parse(g.wheels, {});
  if (def.grade === 3) {
    if ((wheels[3] || 0) < 1) return { error: 'Grade 3 actions need a Grade 3 Aetherial Wheel.' };
    wheels[3] -= 1;
    await run('UPDATE guilds SET wheels = $1 WHERE id = $2', [JSON.stringify(wheels), g.id]);
  } else {
    if (g.credits < def.cost) return { error: `That needs ${def.cost} Guild Credits.` };
    await run('UPDATE guilds SET credits = credits - $1 WHERE id = $2', [def.cost, g.id]);
  }

  const list = active.concat([{ key, grade: def.grade, ends: now() + ACTION_MS }]);
  await run('UPDATE guilds SET actions = $1 WHERE id = $2', [JSON.stringify(list), g.id]);
  return { ok: true };
}

async function sendVoyage(userId) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const char = await getChar(userId);
  if (g.leader !== userId && char.guild_rank !== 'Leader') return { error: 'Only the guild leader can send the airship.' };
  if (g.level < 5) return { error: 'The airship unlocks at rank 5.' };
  const voyage = parse(g.voyage, null);
  if (voyage && voyage.ends > now()) return { error: 'The airship is already away.' };
  await run('UPDATE guilds SET voyage = $1 WHERE id = $2', [JSON.stringify({ ends: now() + VOYAGE_MS }), g.id]);
  return { ok: true };
}

async function claimVoyage(userId) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const voyage = parse(g.voyage, null);
  if (!voyage) return { error: 'The airship has not been sent.' };
  if (voyage.ends > now()) return { error: 'The airship is still away.' };
  const credits = 500 + Math.floor(Math.random() * 1000);
  const wheels = parse(g.wheels, {});
  const roll = Math.random();
  const grade = roll < 0.2 ? 3 : roll < 0.6 ? 2 : 1;
  wheels[grade] = (wheels[grade] || 0) + 1;
  const gems = 2 + Math.floor(Math.random() * 4);
  const jade = 1 + Math.floor(Math.random() * 3);
  await run('UPDATE guilds SET voyage = NULL, credits = credits + $1, wheels = $2 WHERE id = $3',
    [credits, JSON.stringify(wheels), g.id]);
  await run('UPDATE chars SET jade = jade + $1, gems = gems + $2 WHERE user_id = $3', [jade, gems, userId]);
  return {
    ok: true,
    text: `The airship returns with ${credits} Guild Credits, a Grade ${grade} Aetherial Wheel, ${gems} gems and ${jade} Spiritstone.`,
  };
}

async function logDonation(guildId, userId, kind, itemId, itemName, amount) {
  const u = await get('SELECT username FROM users WHERE id = $1', [userId]);
  await run('INSERT INTO guild_donations (guild_id, user_id, username, kind, item_id, item_name, amount, created) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [guildId, userId, u ? u.username : 'Unknown', kind, itemId || '', itemName || '', amount, now()]);
}

async function donateCrowns(userId, amount) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const give = Math.max(1, parseInt(amount, 10) || 0);
  const char = await getChar(userId);
  if (char.gold < give) return { error: 'You cannot afford that.' };
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [give, userId]);
  await addProgress(userId, Math.floor(give / 10), Math.floor(give / 100));
  await logDonation(g.id, userId, 'crowns', '', '', give);
  return { ok: true };
}

async function chest(userId) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  return { guild: g, items: parse(g.chest, {}), tabs: chestTabs(g.level) };
}

async function deposit(userId, invId, qty) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [invId, userId]);
  if (!row) return { error: 'Item not found.' };
  if (row.equipped) return { error: 'Unequip that first.' };
  const take = Math.max(1, Math.min(qty, row.qty));
  if (row.item_id.startsWith('mount_') || row.item_id.startsWith('coffer_')) return { error: 'That item cannot go in the chest.' };
  const inv = seed.ITEMS[row.item_id];
  if (!inv || inv.kind === 'gear') return { error: 'Only materials and potions go in the chest.' };
  const items = parse(g.chest, {});
  if (!items[row.item_id] && Object.keys(items).length >= chestTabs(g.level) * 10) return { error: 'The chest has no free stack.' };
  await removeInvId(userId, invId, take);
  items[row.item_id] = (items[row.item_id] || 0) + take;
  await run('UPDATE guilds SET chest = $1 WHERE id = $2', [JSON.stringify(items), g.id]);
  await logDonation(g.id, userId, 'item', row.item_id, inv.name || row.item_id, take);
  return { ok: true };
}

async function withdraw(userId, itemId, qty) {
  const g = await guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const items = parse(g.chest, {});
  const have = items[itemId] || 0;
  if (have < 1) return { error: 'The chest does not hold that.' };
  const take = Math.max(1, Math.min(qty, have));
  items[itemId] = have - take;
  if (items[itemId] <= 0) delete items[itemId];
  await addItem(userId, itemId, take);
  await run('UPDATE guilds SET chest = $1 WHERE id = $2', [JSON.stringify(items), g.id]);
  return { ok: true };
}

async function view(userId) {
  const g = await guildFor(userId);
  if (!g) return null;
  const count = await memberCount(g.id);
  const active = activeActions(g).map(a => {
    const def = ACTIONS.find(x => x.key === a.key);
    return { key: a.key, grade: a.grade, name: def ? def.name : a.key, desc: def ? def.desc : '', ends: a.ends };
  });
  const voyage = parse(g.voyage, null);
  const donations = await all('SELECT id, username, kind, item_id, item_name, amount, created FROM guild_donations WHERE guild_id = $1 ORDER BY id DESC LIMIT 50', [g.id]);
  return {
    rank: g.level, exp: g.exp, need: rankNeed(g.level, count),
    credits: g.credits, members: count, land: !!g.land,
    crest: crestOf(g),
    canCrest: g.level >= 2, fullCrest: g.level >= 7,
    crestMarks: g.level >= 7 ? CREST_SYMBOLS : CREST_SYMBOLS.slice(0, 4),
    crestColors: CREST_COLORS,
    active,
    wheels: parse(g.wheels, {}),
    voyage: voyage ? { ends: voyage.ends, away: voyage.ends > now() } : null,
    chest: parse(g.chest, {}),
    chestItems: Object.entries(parse(g.chest, {})).map(([id, qty]) => ({
      itemId: id, name: seed.ITEMS[id]?.name || id, qty,
    })),
    tabs: chestTabs(g.level),
    donations: donations
      .map(d => ({ id: d.id, member: d.username, kind: d.kind, itemId: d.item_id || null, itemName: d.item_name || null, amount: d.amount, created: d.created })),
    entitlements: ENTITLEMENTS.map(e => ({ ...e, unlocked: g.level >= e.rank })),
    actions: ACTIONS.map(a => ({ ...a, running: active.some(x => x.key === a.key) })),
    maxActions: actionSlots(g.level),
  };
}

module.exports = {
  MAX_RANK, ACTIONS, ENTITLEMENTS, CREST_SYMBOLS, CREST_COLORS, rankNeed, addProgress, effect, activate,
  sendVoyage, claimVoyage, chest, deposit, withdraw, view, guildFor, setCrest, buyLand, actionSlots, donateCrowns, logDonation,
};
