'use strict';
// Async Postgres port of the helper layer in server/game.js.
// This file holds the helpers that depend only on pure data and the shared
// Postgres layer. Combat/session functions that still need the unported
// pets, passive, gauges, cooking and trade modules stay in server/game.js
// until those modules move.
const { seed, get, all, run, transaction, getChar, addItem, log, now } = require('./db');
const { ITEMS, MOBS, AREAS, SLOTS, SHOP_STOCK, TIERS, gearId } = seed;
const QL = require('../quests');
const R = require('../raids');
const CL = require('../classes');
const PS = require('./passive');
const B = require('./boosts');
const QOL = require('./qol');
const GA = require('./gauges');
const LB = require('../limitbreak');
const PETS = require('./pets');
const MOUNTS = require('./mounts');
const TRADE = require('./trade');
const TITLES = require('./titles');
const GC = require('./gc');
const GP = require('./guildprojects');
const SD = require('../storydata');
const MD = require('../mountdata');

const MOB_BY_ID = Object.fromEntries(MOBS.map(m => [m.id, m]));
const AREA_BY_ID = Object.fromEntries(AREAS.map(a => [a.id, a]));
const ITEM_LIST = ITEMS;
const RARITY = ['Common', 'Fine', 'Superior', 'Radiant', 'Legendary'];
const GUILD_EXP = (level) => level * 1000;

const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const chance = (p) => Math.random() < p;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (n) => Number(n || 0).toLocaleString('en-GB');

const NIGHT_START_HOUR = 20;
const NIGHT_END_HOUR = 6;
const NIGHT_START_MIN = NIGHT_START_HOUR * 60;
const NIGHT_END_MIN = NIGHT_END_HOUR * 60;
const NIGHT_MULT = 2.5;

function clampTzOffset(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= -840 && r <= 840 ? r : null;
}

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function tzOffsetForChar(char) {
  const settings = parse(char && char.settings, {});
  const off = clampTzOffset(settings.tzOffset);
  return off === null ? 0 : off;
}

function clockText(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function nightInfo(offsetMinutes, at = now()) {
  const off = clampTzOffset(offsetMinutes) ?? 0;
  const local = new Date(Number(at) + off * 60000);
  const mins = local.getUTCHours() * 60 + local.getUTCMinutes();
  const active = mins >= NIGHT_START_MIN || mins < NIGHT_END_MIN;
  let nextChangeInMinutes;
  if (active) {
    nextChangeInMinutes = mins >= NIGHT_START_MIN
      ? (1440 - mins) + NIGHT_END_MIN
      : NIGHT_END_MIN - mins;
  } else {
    nextChangeInMinutes = NIGHT_START_MIN - mins;
  }
  return {
    active,
    mult: active ? NIGHT_MULT : 1,
    nightMult: NIGHT_MULT,
    nightStart: clockText(NIGHT_START_MIN),
    nightEnd: clockText(NIGHT_END_MIN),
    localTime: clockText(mins),
    nextChange: clockText(active ? NIGHT_END_MIN : NIGHT_START_MIN),
    nextChangeInMinutes,
  };
}

function nightForChar(char, at = now()) {
  return nightInfo(tzOffsetForChar(char), at);
}

function gearPower(inst) {
  const def = ITEMS[inst.item_id];
  if (!def) return 0;
  return Math.round(def.power * (1 + 0.25 * inst.rarity) + inst.upgrade * 1.5 + def.power * 0.08 * (inst.augment || 0));
}

function itemName(inst) {
  const def = ITEMS[inst.item_id];
  if (!def) return 'Unknown item';
  let name = def.name;
  if (inst.rarity > 0) name = `${RARITY[inst.rarity]} ${name}`;
  if (inst.upgrade > 0) name += ` +${inst.upgrade}`;
  if (inst.augment > 0) name += ` (Augment ${inst.augment})`;
  return name;
}

const TIER_WEIGHTS = [40, 24, 14, 8, 5, 3, 2, 1.2, 0.7, 0.4];
const RARITY_WEIGHTS = [60, 25, 10, 4, 1];

function weightedPick(weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i];
    if (roll < 0) return i;
  }
  return weights.length - 1;
}

function randomGearDrop(char, level) {
  const maxTier = Math.max(0, Math.min(seed.TIERS.length - 1,
    seed.TIERS.filter(t => t.req <= Math.max(1, level) + 5).length - 1));
  const tier = weightedPick(TIER_WEIGHTS.slice(0, maxTier + 1));
  const rarity = weightedPick(RARITY_WEIGHTS);
  const slot = seed.SLOTS[Math.floor(Math.random() * seed.SLOTS.length)];
  const itemId = seed.gearId(slot.key, tier, char.class);
  if (!ITEMS[itemId]) return null;
  return { itemId, rarity, tier, slot: slot.key, name: `${RARITY[rarity]} ${ITEMS[itemId].name}` };
}

// The five attributes come from level, class role and gear.
function attributesFor(char, weapon, armour) {
  const cls = CL.classInfo(char.class);
  const lvl = char.level;
  const role = cls.role;
  return {
    strength: Math.round(8 + lvl * 2 + weapon * 0.6 + (role === 'Tank' ? lvl * 0.5 : 0)),
    dexterity: Math.round(6 + lvl * 1.6 + weapon * 0.35 + (role === 'DPS' ? lvl * 0.3 : 0)),
    vitality: Math.round(10 + lvl * 2.2 + armour * 0.5),
    intelligence: Math.round(6 + lvl * 1.6 + weapon * 0.3 + (role === 'Healer' ? lvl * 0.4 : 0)),
    mind: Math.round(6 + lvl * 1.6 + weapon * 0.25 + (role === 'Healer' ? lvl * 0.5 : 0)),
  };
}

// A summoned mount. Most mount items end in "Whistle"; the display name drops it.
function mountOf(char) {
  if (!char || !char.mount) return null;
  const def = ITEMS[char.mount];
  if (!def) return null;
  const md = MD.BY_KEY[char.mount];
  return {
    itemId: char.mount,
    name: md ? md.displayName : def.name.replace(/ Whistle$/, ''),
    rarity: md ? md.rarity : null,
    rarityName: md ? md.rarityName : '',
    rarityColor: md ? md.rarityColor : null,
    effectText: md ? md.effectText : '',
    celestial: !!(md && md.rarity === 'celestial'),
  };
}

// Item level: the average power of the equipped gear. Raids gate on this.
async function itemLevel(userId) {
  const rows = await all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [userId]);
  if (!rows.length) return 0;
  return Math.round(rows.reduce((sum, r) => sum + gearPower(r), 0) / rows.length);
}

function gearTierForIlvl(need) {
  for (let t = 0; t < TIERS.length; t++) {
    const avg = Math.round(SLOTS.reduce((sum, s) => sum + Math.round(TIERS[t].power * s.power), 0) / SLOTS.length);
    if (avg >= need) return t;
  }
  return TIERS.length - 1;
}

async function equipNpc(userId, cls, level, ilvlNeed) {
  const tier = gearTierForIlvl(ilvlNeed);
  const lvl = Math.max(level, TIERS[tier].req);
  await run('DELETE FROM items WHERE owner = $1', [userId]);
  for (const s of SLOTS) await addItem(userId, gearId(s.key, tier, cls), 1, { equipped: true });
  await addItem(userId, 'small_heal', 5);
  await run('UPDATE chars SET level = $1 WHERE user_id = $2', [lvl, userId]);
  const char = await getChar(userId);
  if (!char) return;
  const stats = await statsFor(char);
  await run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [stats.health, now(), userId]);
}

function expNeeded(level) { return level * 25; }

function totalGold(char, amount) { return char.gold + amount; }

async function addExp(char, amount) {
  let exp = char.exp + amount;
  let level = char.level;
  let gained = 0;
  while (exp >= expNeeded(level)) {
    exp -= expNeeded(level);
    level++;
    gained++;
    if (gained > 5000) break;
  }
  await run('UPDATE chars SET exp = $1, level = $2 WHERE user_id = $3', [exp, level, char.user_id]);
  try {
    const W = require('./world');
    await W.checkMilestones(char.user_id);
  } catch { /* milestones optional */ }
  return { exp, level, gained };
}

const GEM_TYPES = ['diamond', 'sapphire', 'ruby', 'emerald', 'opal'];
const GEM_NAMES = { diamond: 'Starstones', sapphire: 'Skystones', ruby: 'Emberstones', emerald: 'Verdstones', opal: 'Miststones' };
const STAT_DROPS = [
  ['strength', 'Strength'], ['dexterity', 'Dexterity'], ['vitality', 'Vitality'],
  ['intelligence', 'Intelligence'], ['mind', 'Mind'],
  ['vigor', 'Vigor'], ['might', 'Might'], ['ward', 'Ward'], ['precision', 'Precision'], ['fleetness', 'Fleetness'],
];

async function addGems(userId, n) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return {};
    const by = parse(char.gems_json, {});
    const added = {};
    for (let i = 0; i < n; i++) {
      const t = GEM_TYPES[Math.floor(Math.random() * GEM_TYPES.length)];
      by[t] = (by[t] || 0) + 1;
      added[t] = (added[t] || 0) + 1;
    }
    await run('UPDATE chars SET gems = gems + $1, gems_json = $2 WHERE user_id = $3', [n, JSON.stringify(by), userId]);
    return added;
  });
}

async function lookFor(userId, slot) {
  try {
    const T = require('./trade');
    return T.lookFor ? await T.lookFor(userId, slot) : null;
  } catch { return null; }
}

async function inventoryFor(userId) {
  const rows = await all('SELECT * FROM items WHERE owner = $1 ORDER BY equipped DESC, item_id', [userId]);
  const out = [];
  for (const r of rows) {
    const def = ITEMS[r.item_id];
    const kind = def?.kind || 'gear';
    const power = gearPower(r);
    out.push({
      id: r.id, itemId: r.item_id, name: itemName(r), qty: r.qty, equipped: !!r.equipped,
      upgrade: r.upgrade, rarity: r.rarity, orbRarity: kind === 'orb' ? (def?.rarity || 0) : 0, slot: def?.slot || null,
      cls: def?.cls || null, tier: def?.tier ?? null, augment: r.augment || 0,
      kind, power, iLvl: kind === 'gear' ? power : 0, reqLevel: def?.reqLevel || 1,
      desc: def?.desc || '', heal: def?.heal || 0,
      look: def?.slot ? await lookFor(userId, def.slot) : null,
      map: def?.map || 0, price: def?.price || 0,
      rarityName: kind === 'gear' ? RARITY[r.rarity] : (def?.rarityName || ''),
      mount: kind === 'mount' ? {
        name: MD.BY_KEY[r.item_id]?.displayName || def?.displayName || def?.name || '',
        rarity: def?.rarity || null, rarityName: def?.rarityName || '',
        effectText: MD.BY_KEY[r.item_id]?.effectText || '', celestial: def?.rarity === 'celestial',
      } : null,
    });
  }
  return out;
}

// --- Fighting formulas ----------------------------------------------------
function hitRoll(acc, eva) {
  return clamp(0.78 + ((acc - eva) / Math.max(1, acc + eva)) * 0.34, 0.4, 0.98);
}

const ELEMENTS = ['fire', 'ice', 'wind', 'earth', 'lightning', 'water'];
const ELEMENT_LABEL = { fire: 'Fire', ice: 'Ice', wind: 'Wind', earth: 'Earth', lightning: 'Lightning', water: 'Water' };
const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
const elementForArea = (areaId) => seed.AREA_ELEMENT[areaId] || 'earth';

function strike(atk, def, acc, eva, opts = {}) {
  if (!chance(hitRoll(acc, eva))) return { hit: false, dmg: 0, crit: false, direct: false };
  const crit = chance(opts.critChance ?? 0.09);
  const direct = !crit && chance(opts.directChance ?? 0);
  let dmg = Math.max(1, Math.round(atk * (0.86 + Math.random() * 0.26) - def * 0.45));
  dmg = Math.max(1, Math.round(dmg * (opts.damageMult ?? 1)));
  if (crit) dmg = Math.round(dmg * (opts.critMult ?? 1.8));
  else if (direct) dmg = Math.round(dmg * 1.25);
  return { hit: true, dmg, crit, direct };
}

function playerHits(stats, target, magic, hpFrac) {
  const fx = stats.fx || {};
  const def = target.defence * (1 - (fx.pierce || 0) / 100);
  let mult = stats.damageMult;
  if (fx.berserk && hpFrac != null && hpFrac < 0.5) mult *= 1 + fx.berserk / 100;
  const opts = {
    critChance: stats.critChance, directChance: stats.directChance, damageMult: mult,
    critMult: 1.8 + (fx.keen || 0) / 100,
  };
  const out = [strike(stats.power, def, stats.accuracy, target.evasion, opts)];
  const extraChance = (magic ? stats.spellChance : stats.speedChance) + (fx.trance || 0) / 100;
  if (out[0].hit && chance(Math.min(0.6, extraChance))) {
    const extra = strike(stats.power, def, stats.accuracy, target.evasion, opts);
    if (extra.hit) { extra.extra = true; out.push(extra); }
  }
  return out;
}

function applyResist(dmg, stats, element) {
  const res = (stats.resistances && stats.resistances[element]) || 0;
  let out = dmg * (1 - res / 600) * (stats.takenMult ?? 1);
  const fx = stats.fx || {};
  if (fx.iron) out *= 1 - fx.iron / 100;
  if (stats.role === 'Tank') out *= 0.85;
  return Math.max(1, Math.round(out));
}

function incomingHit(stats, raw, accuracy, evasion, kind, element) {
  const def = kind === 'magic' ? stats.magicDefense : stats.defence;
  const hit = strike(raw, def, accuracy, evasion, { critChance: 0.09 });
  if (!hit.hit) return hit;
  hit.dmg = applyResist(hit.dmg, stats, element);
  return hit;
}

function healPower(stats, share = 1) {
  return Math.max(1, Math.round(stats.healing * share * stats.healMult));
}

// --- Optional module helpers ----------------------------------------------
// The cooking, guild, story, world and social modules are not ported yet.
// These small readers keep the combat functions working on Postgres tables.
async function activeBuff(userId) {
  const row = await get('SELECT buff_json, ends FROM cooking_buffs WHERE user_id = $1', [userId]);
  if (!row) return null;
  const ends = Number(row.ends) || 0;
  if (ends <= now()) return null;
  const b = parse(row.buff_json, null);
  if (!b || !b.name) return null;
  return {
    name: b.name, desc: b.desc || '', ends,
    attackPct: Number(b.attackPct) || 0, healthPct: Number(b.healthPct) || 0,
    expPct: Number(b.expPct) || 0, goldPct: Number(b.goldPct) || 0,
  };
}

const GUILD_ACTIONS = {
  battle1: ['battle', 5], battle2: ['battle', 10], battle3: ['battle', 15],
  travel1: ['travel', 20], travel2: ['travel', 30], travel3: ['travel', 40],
  potion1: ['potion', 15], casino2: ['casino', 10], casino3: ['casino', 15],
};

async function guildRow(userId) {
  return get(`SELECT g.* FROM guilds g JOIN chars c ON c.guild_id = g.id WHERE c.user_id = $1`, [userId]);
}

async function guildEffect(userId, key) {
  const g = await guildRow(userId);
  if (!g) return 0;
  let best = 0;
  for (const a of parse(g.actions, [])) {
    if (!(a.ends > now())) continue;
    const def = GUILD_ACTIONS[a.key];
    if (def && def[0] === key) best = Math.max(best, def[1]);
  }
  return best;
}

const GUILD_MAX_RANK = 30;
const guildRankNeed = (rank, count) => (rank >= GUILD_MAX_RANK ? 0 : Math.round(rank * 800 * (1 + count * 0.15)));

async function guildAddProgress(userId, exp, credits = 0) {
  const g = await guildRow(userId);
  if (!g) return;
  const countRow = await get('SELECT COUNT(*)::int AS c FROM chars WHERE guild_id = $1', [g.id]);
  const count = countRow ? countRow.c : 0;
  let rank = g.level;
  let xp = g.exp + Math.max(0, Math.round(exp));
  while (rank < GUILD_MAX_RANK && xp >= guildRankNeed(rank, count)) {
    xp -= guildRankNeed(rank, count);
    rank++;
  }
  if (rank >= GUILD_MAX_RANK) { rank = GUILD_MAX_RANK; xp = 0; }
  const earned = Math.round(credits * (g.land ? 1.05 : 1));
  await run('UPDATE guilds SET level = $1, exp = $2, credits = credits + $3 WHERE id = $4',
    [rank, xp, Math.max(0, earned), g.id]);
  await TITLES.check(userId);
  if (g.leader && g.leader !== userId) await TITLES.check(g.leader);
}

async function worldBump(userId, stat, n = 1) {
  await run(`INSERT INTO world_stats (user_id, stat, value) VALUES ($1, $2, $3)
    ON CONFLICT (user_id, stat) DO UPDATE SET value = world_stats.value + EXCLUDED.value`,
  [userId, stat, Number(n) || 0]);
}

async function areaKillBump(userId, areaId, n = 1) {
  const id = Number(areaId) || 0;
  if (!id || !userId) return;
  await run(`INSERT INTO area_kills (user_id, area_id, kills) VALUES ($1, $2, $3)
    ON CONFLICT (user_id, area_id) DO UPDATE SET kills = area_kills.kills + EXCLUDED.kills`,
  [userId, id, Math.max(1, Math.floor(Number(n)) || 1)]);
}

function storyUnlockTime(started, chapterNumber) {
  return Number(started || 0) + (Math.max(1, chapterNumber) - 1) * SD.RELEASE_MS;
}

async function storyView(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const started = (char.story_started || 0) > 0;
  const done = Math.min(SD.TOTAL, char.story_done || 0);
  const earnedRows = await all('SELECT title, chapter, earned FROM story_titles WHERE user_id = $1 ORDER BY chapter, id', [userId]);
  const titles = earnedRows.map(r => ({
    title: r.title, chapter: r.chapter, earned: r.earned, equipped: char.title === r.title,
    info: TITLES.infoByTitle(r.title),
  }));
  const arcs = SD.ARCS.map(a => ({
    id: a.id, name: a.name, first: a.first, last: a.last,
    done: Math.max(0, Math.min(done, a.last) - a.first + 1),
    complete: done >= a.last,
  }));
  const base = {
    started, total: SD.TOTAL, done, complete: false, releaseMs: SD.RELEASE_MS,
    titles, equippedTitle: char.title || null, arcs, completed: [],
    current: null, next: null,
  };
  if (!started) return base;
  base.completed = SD.CHAPTERS.slice(0, done).map(c => ({
    number: c.number, title: c.title, arc: c.arc, summary: c.summary, titleReward: c.titleReward,
  }));
  const chNum = char.story_chapter || 1;
  const chapter = SD.chapterAt(chNum);
  if (done >= SD.TOTAL || !chapter) {
    base.complete = true;
    return base;
  }
  const t = Date.now();
  const unlockAt = storyUnlockTime(char.story_started, chNum);
  const unlocked = t >= unlockAt;
  const stepIndex = Math.max(0, Math.min(chapter.steps.length - 1, char.story_step || 0));
  const rawStep = chapter.steps[stepIndex];
  const progress = Math.min(rawStep.count, char.story_progress || 0);
  const ready = unlocked && progress >= rawStep.count;
  const steps = chapter.steps.map((s, idx) => ({
    ...s,
    state: idx < stepIndex ? 'done' : idx === stepIndex ? (ready ? 'ready' : 'current') : 'locked',
    progress: idx < stepIndex ? s.count : idx === stepIndex ? progress : 0,
  }));
  base.current = {
    number: chapter.number, arcId: chapter.arcId, arc: chapter.arc, title: chapter.title,
    summary: chapter.summary, areaId: chapter.areaId, areaName: chapter.areaName,
    isArcFinale: chapter.isArcFinale, chapterReward: chapter.chapterReward,
    titleReward: chapter.titleReward, steps, stepIndex,
    step: steps[stepIndex], progress, count: rawStep.count,
    unlocked, ready, unlockAt, lockRemainingMs: Math.max(0, unlockAt - t),
    isLastStep: stepIndex === chapter.steps.length - 1,
  };
  const nextNum = chNum + 1;
  if (nextNum <= SD.TOTAL) {
    const nc = SD.chapterAt(nextNum);
    const nAt = storyUnlockTime(char.story_started, nextNum);
    base.next = { number: nextNum, title: nc.title, unlockAt: nAt, lockRemainingMs: Math.max(0, nAt - t) };
  }
  base.now = t;
  return base;
}

async function storyOnEvent(userId, type, data = {}) {
  const char = await getChar(userId);
  if (!char || !(char.story_started > 0)) return null;
  const chNum = char.story_chapter || 0;
  const chapter = SD.chapterAt(chNum);
  if (!chapter || (char.story_done || 0) >= SD.TOTAL) return null;
  if (Date.now() < storyUnlockTime(char.story_started, chNum)) return null;
  const stepIndex = Math.max(0, Math.min(chapter.steps.length - 1, char.story_step || 0));
  const step = chapter.steps[stepIndex];
  if (!step || step.type !== type) return null;
  if (step.areaId && Number(data.areaId) !== Number(step.areaId)) return null;
  const before = char.story_progress || 0;
  if (before >= step.count) return null;
  const amount = Math.max(1, Number(data.amount) || 1);
  const after = Math.min(step.count, before + amount);
  await run('UPDATE chars SET story_progress = $1 WHERE user_id = $2', [after, userId]);
  const out = {
    chapter: chNum, title: chapter.title, stepIndex,
    objective: step.objective, progress: after, count: step.count,
    ready: after >= step.count,
  };
  if (out.ready) await log(userId, `Story ready: Chapter ${chNum} - ${chapter.title}. ${step.objective} Open the Story page.`);
  return out;
}

// --- Character stats and turns ---------------------------------------------
async function statsFor(char) {
  const equipped = await all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [char.user_id]);
  let weapon = 0, armour = 0;
  for (const inst of equipped) {
    const p = gearPower(inst);
    if (inst.item_id.startsWith('weapon')) weapon += p;
    else armour += p;
  }
  const temple = parse(char.temple, {});
  const tb = (k) => 1 + (temple[k] || 0) * 0.02;
  const sd = parse(char.stat_drops, {});
  const sv = (k) => Number(sd[k]) || 0;
  const sock = await TRADE.socketBonuses(char.user_id).catch(() => ({}));
  const sg = (k) => Number(sock[k]) || 0;
  const a = attributesFor(char, weapon, armour);
  const pb = await PS.bonusFor(char.user_id, char.class);
  a.strength += pb.str + sv('strength') + sg('strength');
  a.dexterity += pb.dex + sv('dexterity') + sg('dexterity');
  a.vitality += pb.vit + sv('vitality') + sg('vitality');
  a.intelligence += pb.int + sv('intelligence') + sg('intelligence');
  a.mind += pb.mnd + sv('mind') + sg('mind');
  const boosts = B.boostsOf(char);
  const jadeMult = 1 + (boosts.jack || 0) / 100;
  if (jadeMult !== 1) {
    a.strength = Math.round(a.strength * jadeMult);
    a.dexterity = Math.round(a.dexterity * jadeMult);
    a.vitality = Math.round(a.vitality * jadeMult);
    a.intelligence = Math.round(a.intelligence * jadeMult);
    a.mind = Math.round(a.mind * jadeMult);
  }
  const MB = MD.bonusesForChar(char);
  const foodBuff = await activeBuff(char.user_id);
  let gpAttack = 0, gpHealth = 0;
  try {
    gpAttack = await GP.bonus(char.user_id, 'attack') || 0;
    gpHealth = await GP.bonus(char.user_id, 'health') || 0;
  } catch { /* optional */ }
  const pct = (k) => 1 + pb[k] / 100;
  const healthMult = 1 + ((boosts.health || 0) + (MB.health || 0) + (foodBuff?.healthPct || 0) + gpHealth) / 100;
  const attackMult = 1 + ((boosts.attack || 0) + (MB.attack || 0) + (foodBuff?.attackPct || 0) + gpAttack) / 100;
  const defenceMult = 1 + ((boosts.defence || 0) + (MB.defense || 0)) / 100;
  const accuracyMult = 1 + (boosts.accuracy || 0) / 100;
  const evasionMult = 1 + (boosts.evasion || 0) / 100;
  const baseHealth = char.base_health + sv('vigor') + sg('vigor') + sg('health');
  const baseAttack = char.base_attack + sv('might') + sg('might') + sg('attack');
  const baseDefence = char.base_defence + sv('ward') + sg('ward') + sg('defence');
  const baseAccuracy = char.base_accuracy + sv('precision') + sg('precision');
  const baseEvasion = char.base_evasion + sv('fleetness') + sg('fleetness');
  const health = Math.max(1, Math.round((baseHealth + a.vitality * 3 + armour * 0.1) * tb('health') * pct('healthPct') * healthMult));
  const petAtk = await PETS.bonus(char, 'attack');
  const attack = Math.max(1, Math.round((baseAttack + a.strength * 0.7 + a.dexterity * 0.2 + weapon * 0.9 + armour * 0.05) * tb('attack') * pct('attackPct') * attackMult)) + petAtk;
  const magic = Math.max(1, Math.round((baseAttack * 0.8 + a.intelligence * 1.4 + weapon * 1.0) * tb('attack') * pct('attackPct') * attackMult)) + petAtk;
  const healing = Math.max(1, Math.round((10 + a.mind * 1.5 + weapon * 0.5) * tb('attack') * pct('attackPct')));
  const power = CL.classInfo(char.class).magic ? magic : attack;
  const defence = Math.round((baseDefence + char.level * 1 + armour * 0.85) * tb('defence') * pct('defencePct') * defenceMult);
  const accuracy = Math.round((baseAccuracy + char.level * 1.2 + armour * 0.12) * tb('accuracy') * accuracyMult);
  const evasion = Math.round((baseEvasion + char.level * 1 + armour * 0.08 + a.dexterity * 0.2) * tb('evasion') * evasionMult);
  const level = char.level;
  const res = Math.round(20 + level * 0.5 + armour * 0.1);
  const criticalHit = Math.round(20 + level * 1.3 + weapon * 0.4 + a.dexterity * 0.5);
  const determination = Math.round(20 + level * 1.4 + armour * 0.2);
  const directHit = Math.round(18 + level * 1.2 + weapon * 0.35 + a.dexterity * 0.3);
  const magicDefense = Math.round(defence * 0.95 + level * 0.5 + a.mind * 0.2);
  const skillSpeed = Math.round(20 + level * 1.2 + weapon * 0.25 + a.dexterity * 0.2 + sg('speed'));
  const spellSpeed = Math.round(20 + level * 1.1 + armour * 0.15 + a.intelligence * 0.2 + sg('speed'));
  const tenacity = Math.round(10 + level * 0.8 + armour * 0.1);
  const piety = Math.round(10 + level * 0.7 + armour * 0.1 + a.mind * 0.3);
  const resistances = { fire: res, ice: res, wind: res, earth: res, lightning: res, water: res };
  const critChance = clamp(0.05 + criticalHit / 1000 + (MB.crit || 0) / 100, 0.05, 0.75);
  const directChance = clamp(directHit / 1200, 0, 0.3);
  const damageMult = 1 + determination / 1000 + tenacity / 2000;
  const takenMult = 1 - tenacity / 2000;
  const healMult = 1 + piety / 1000;
  const regen = Math.max(0, Math.round(piety / 10));
  const speedChance = clamp((skillSpeed - 20) / 1500, 0, 0.2);
  const spellChance = clamp((spellSpeed - 20) / 1500, 0, 0.2);
  const gb = GA.buffOf(char);
  return {
    health, attack, magic, healing, power, defence, accuracy, evasion, weapon, armour, equipped, ...a,
    level, role: CL.classInfo(char.class).role, resistances,
    criticalHit, determination, directHit, magicDefense, skillSpeed, spellSpeed, tenacity, piety,
    critChance: clamp(critChance + (gb ? (gb.crit || 0) / 100 : 0), 0.05, 0.75), directChance,
    damageMult: damageMult * (1 + (gb ? (gb.dmg || 0) / 100 : 0)),
    takenMult: takenMult * (1 - (gb ? (gb.taken || 0) / 100 : 0)),
    healMult: healMult * (1 + (gb ? (gb.healPct || 0) / 100 : 0)),
    regen, speedChance, spellChance,
    bossSlayer: (boosts.bossSlayer || 0) + (MB.boss || 0),
    fx: pb.fx || {},
    gaugeBuff: gb ? { release: gb.release, fights: gb.fights, desc: gb.desc } : null,
    food: foodBuff ? { name: foodBuff.name, desc: foodBuff.desc, ends: foodBuff.ends } : null,
  };
}

async function petBonus(char, effectKey, perLevel) {
  return PETS.bonus(char, effectKey, perLevel);
}

// A failed raid mechanic hits with the area element and magic defense.
async function mechanicDamage(char, run) {
  const stats = await statsFor(char);
  const raw = Math.max(1, Math.round(stats.health * 0.25));
  let out = applyResist(raw, stats, elementForArea(run.area_id));
  if (run.lb_guard) out = Math.max(1, Math.round(out * 0.65));
  return out;
}

// A raid boss attack. Half are physical, half are magic, all carry the area element.
async function bossHit(run, char, mode) {
  const stats = await statsFor(char);
  const element = elementForArea(run.area_id);
  const magic = Math.random() < 0.5;
  const nm = Number(run.night_mult) || 1;
  const raw = Math.max(1, Math.round((5 + run.level * 3.1) * (1 + (mode.mult - 5) * 0.1) * (1 + (run.phase - 1) * 0.2) * nm));
  const acc = Math.round((4 + run.level * 1.4) * nm);
  const hit = incomingHit(stats, raw, acc, stats.evasion, magic ? 'magic' : 'physical', element);
  if (run.lb_guard && hit.hit) hit.dmg = Math.max(1, Math.round(hit.dmg * 0.65));
  return { ...hit, element, magic };
}

function raidPlayerHits(stats, run, magic, hpFrac) {
  const nm = Number(run.night_mult) || 1;
  const bossDef = Math.round((1 + run.level * 2.1) * 1.2 * nm);
  const bossEva = Math.round((2 + run.level * 1.1) * nm);
  const out = playerHits(stats, { defence: bossDef, evasion: bossEva }, magic, hpFrac);
  const mult = 1 + (Number(stats.bossSlayer) || 0) / 100;
  if (mult !== 1) for (const h of out) if (h.hit) h.dmg = Math.round(h.dmg * mult);
  return out;
}

async function fightOnce(userId, mobId, logLines) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const baseMob = MOB_BY_ID[mobId] || R.contentFor(mobId, char.level);
  if (!baseMob) return { error: 'No such monster.' };
  const area = AREA_BY_ID[baseMob.areaId];
  if (char.area_id !== baseMob.areaId) return { error: `You must travel to ${area.name} to fight that.` };
  const night = nightForChar(char);
  const mob = !night.active ? baseMob : {
    ...baseMob,
    health: Math.round(baseMob.health * night.mult),
    attack: Math.round(baseMob.attack * night.mult),
    defence: Math.round(baseMob.defence * night.mult),
    accuracy: Math.round(baseMob.accuracy * night.mult),
    evasion: Math.round(baseMob.evasion * night.mult),
    exp: Math.round(baseMob.exp * night.mult),
    gold: Math.round(baseMob.gold * night.mult),
  };
  const stats = await statsFor(char);
  const magic = CL.classInfo(char.class).magic;
  let php = Math.max(1, Math.min(stats.health, char.health_now || stats.health));
  let mhp = mob.health;
  let rounds = 0;
  const lines = logLines || [];
  const hits = { pDealt: 0, pTaken: 0, pHits: 0, pMiss: 0, pCrit: 0, mHits: 0, mMiss: 0, mCrit: 0 };
  const fx = stats.fx || {};
  let undyingUsed = false;

  while (rounds < 120 && php > 0 && mhp > 0) {
    rounds++;
    const strikes = playerHits(stats, mob, magic, php / stats.health);
    let dealt = 0;
    for (const p of strikes) {
      if (p.hit) {
        mhp -= p.dmg;
        dealt += p.dmg;
        hits.pDealt += p.dmg;
        hits.pHits++;
        if (p.crit) hits.pCrit++;
        lines.push(p.crit
          ? `Critical hit! You strike ${mob.name} for ${fmt(p.dmg)} damage.`
          : p.direct
            ? `Direct hit! You strike ${mob.name} for ${fmt(p.dmg)} damage.`
            : p.extra
              ? `Your speed gives you another strike for ${fmt(p.dmg)} damage.`
              : `You hit ${mob.name} for ${fmt(p.dmg)} damage.`);
      } else {
        hits.pMiss++;
        lines.push(`You swing at ${mob.name} and miss.`);
      }
    }
    if (dealt > 0 && fx.vampire && php < stats.health) {
      const heal = Math.round(dealt * fx.vampire / 100);
      if (heal > 0) { php = Math.min(stats.health, php + heal); lines.push(`Bloodthirst restores ${fmt(heal)} health.`); }
    }
    if (mhp <= 0) break;
    const m = incomingHit(stats, mob.attack, mob.accuracy, stats.evasion, mob.magic ? 'magic' : 'physical', mob.element);
    if (m.hit) {
      php -= m.dmg;
      hits.pTaken += m.dmg;
      hits.mHits++;
      if (m.crit) hits.mCrit++;
      const el = ELEMENT_LABEL[mob.element] || 'Earth';
      lines.push(m.crit
        ? `${mob.name} lands a heavy ${el} blow for ${fmt(m.dmg)} damage.`
        : mob.magic
          ? `${mob.name} casts ${article(el)} ${el} spell for ${fmt(m.dmg)} damage.`
          : `${mob.name} hits you with ${article(el)} ${el} attack for ${fmt(m.dmg)} damage.`);
      if (fx.thorns && mhp > 0) {
        const back = Math.max(1, Math.round(m.dmg * fx.thorns / 100));
        mhp -= back;
        lines.push(`Your thorns strike ${mob.name} for ${fmt(back)} damage.`);
        if (mhp <= 0) break;
      }
    } else {
      hits.mMiss++;
      lines.push(`${mob.name} attacks and misses.`);
    }
    if (php <= 0 && fx.undying && !undyingUsed) {
      undyingUsed = true;
      php = 1;
      lines.push('Undying Will keeps you on your feet with 1 health.');
    }
    if (php > 0 && php < stats.health && stats.regen > 0) php = Math.min(stats.health, php + stats.regen);
  }

  const won = mhp <= 0;
  let expGain = 0, goldGain = 0;
  const drops = [];
  if (won) {
    const boosts = B.boostsOf(char);
    const MB = MD.bonusesForChar(char);
    const meal = await activeBuff(userId);
    let gpExp = 0, gpGold = 0;
    try {
      gpExp = await GP.bonus(userId, 'exp') || 0;
      gpGold = await GP.bonus(userId, 'gold') || 0;
    } catch { /* optional */ }
    const expBoost = (boosts.exp || 0) + await PETS.bonus(char, 'exp') + (MB.exp || 0) + (meal?.expPct || 0) + gpExp;
    const goldBoost = (boosts.gold || 0) + await PETS.bonus(char, 'gold') + (MB.gold || 0) + (meal?.goldPct || 0) + gpGold;
    const guildBoost = await guildEffect(userId, 'battle');
    const dropMult = (1 + ((boosts.globalDrop || 0) + await PETS.bonus(char, 'drop') + (MB.drop || 0)) / 100) * (night.active ? night.mult : 1);
    const statMult = 1 + ((boosts.statDrop || 0) + await PETS.bonus(char, 'jade') + (MB.jade || 0)) / 100;
    const gemMult = 1 + ((boosts.jewelers || 0) + await PETS.bonus(char, 'gem') + (MB.gem || 0)) / 100;
    expGain = Math.floor(mob.exp * (1 + expBoost / 100) * (1 + guildBoost / 100) * (1 + await GC.bonus(userId, 'exp') * 0.05));
    goldGain = Math.floor(mob.gold * (1 + goldBoost / 100) * (1 + await GC.bonus(userId, 'gold') * 0.05));
    lines.push(`You have slain ${mob.name}! You gain ${fmt(expGain)} exp and ${fmt(goldGain)}c Crowns.`);

    const dropChance = (base) => chance(Math.min(1, base * dropMult));
    if (chance(Math.min(1, 0.36 * gemMult * dropMult))) {
      const q = rand(1, 2);
      const got = await addGems(userId, q);
      drops.push(Object.entries(got).map(([k, v]) => `${GEM_NAMES[k]} x${v}`).join(', '));
    }
    if (dropChance(0.22)) {
      const q = rand(1, 3);
      await run('UPDATE chars SET frags = frags + $1 WHERE user_id = $2', [q, userId]);
      drops.push(`Gem Splinters x${q}`);
    }
    if (chance(Math.min(1, 0.09 * statMult * dropMult))) {
      const q = rand(1, 3);
      await run('UPDATE chars SET jade = jade + $1 WHERE user_id = $2', [q, userId]);
      drops.push(`Spiritstone x${q}`);
    }
    const orbBoost = 1 + B.pct(char, 'eyeglass') / 100;
    if (dropChance(0.004 * orbBoost)) { await addItem(userId, 'orb_basic'); drops.push("Craftsman's Orb"); }
    if (dropChance(0.0005 * orbBoost)) { await addItem(userId, 'orb_greater'); drops.push("Great Craftsman's Orb"); }
    if (dropChance(0.00012 * orbBoost)) { await addItem(userId, 'orb_master'); drops.push("Master Craftsman's Orb"); }
    if (dropChance(0.00003 * orbBoost)) { await addItem(userId, 'orb_legendary'); drops.push("Grand Craftsman's Orb"); }
    if (dropChance(0.008)) {
      const MN = require('../maps');
      const mapN = 1 + Math.floor(Math.pow(Math.random(), 2.4) * 100);
      await addItem(userId, MN.itemId(mapN));
      drops.push(ITEMS[MN.itemId(mapN)].name);
    }
    const mapDropChance = process.env.TREASURE_DROP_CHANCE !== undefined ? Number(process.env.TREASURE_DROP_CHANCE) : 0.006;
    if (dropChance(mapDropChance)) {
      try {
        const W = require('./world');
        if (typeof W.grantDroppedMap === 'function') {
          const dropped = await W.grantDroppedMap(userId);
          if (dropped) {
            drops.push('Treasure Map');
            lines.push(`Treasure map found: ${dropped.clue} Open it on the World Map under Explore > Treasure Maps.`);
          }
        }
      } catch { /* world is not ported yet */ }
    }
    if (dropChance(0.08)) {
      const g = randomGearDrop(char, char.level);
      if (g) {
        await addItem(userId, g.itemId, 1, { rarity: g.rarity });
        drops.push(g.name);
      }
    }
    const petCharm = await PETS.monsterDropCharm(userId, char.area_id, dropMult);
    if (petCharm) drops.push(petCharm);
    if (chance(Math.min(0.01, 0.0025 * dropMult))) {
      try {
        const T = require('./tokens');
        if (typeof T.awardToken === 'function') {
          await T.awardToken(userId);
          drops.push('Token');
          lines.push('Rare drop: A Token! Tokens are counted at the start of next month for a Monthly Token Chest.');
        }
      } catch { /* tokens is not ported yet */ }
    }
    const mountDrop = await MOUNTS.monsterDrop(char, dropMult);
    if (mountDrop) {
      drops.push(`${mountDrop.name} (Mount)`);
      lines.push(`Mount drop: ${mountDrop.name} (${mountDrop.rarityName})! Use it from the Mounts page to summon it.`);
    }
    const giftPet = await PETS.giftDrop(char);
    if (giftPet) {
      await addItem(userId, PETS.GIFT_ITEM, 1);
      drops.push('Red Starlight Gift Bag');
      lines.push(`Pet Drop: Your ${giftPet} found a Red Starlight Gift Bag!`);
    }
    if (chance(Math.min(1, 0.03 * statMult * dropMult))) {
      const [key, label] = STAT_DROPS[Math.floor(Math.random() * STAT_DROPS.length)];
      const cur = parse((await getChar(userId) || char).stat_drops, {});
      cur[key] = (Number(cur[key]) || 0) + 1;
      await run('UPDATE chars SET stat_drops = $1 WHERE user_id = $2', [JSON.stringify(cur), userId]);
      drops.push(`${label} +1`);
    }
    if (drops.length) lines.push(`Loot: ${drops.join(', ')}`);

    const quest = char.quest_id > 0 ? QL.questAt(char.quest_id) : null;
    const questBase = !!(quest && quest.mob === mobId && (quest.type === 'battle' || chance(QL.COLLECT_CHANCE)));
    const qb = Number(boosts.quest) || 0;
    const questStep = questBase ? 1 + Math.floor(qb / 100) + (chance((qb % 100) / 100) ? 1 : 0) : 0;
    await run('UPDATE chars SET gold = gold + $1, kills = kills + 1, quest_progress = quest_progress + $2 WHERE user_id = $3',
      [goldGain, questStep, userId]);
    await addExp(char, expGain);
    await guildAddProgress(userId, mob.level, Math.max(1, Math.floor(mob.level / 10)));
    await GC.addSeals(userId, Math.max(1, Math.round(5 * (1 + (MB.seals || 0) / 100))));
    await worldBump(userId, 'wins', 1);
    await areaKillBump(userId, mob.areaId, 1);

    const fresh = await getChar(userId);
    const ready = fresh.quest_id > 0 ? QL.questAt(fresh.quest_id) : null;
    if (ready && ready.mob === mobId && fresh.quest_progress >= ready.count) {
      lines.push(`Quest ready: ${ready.text}. Hand it in from the Quests page.`);
    }

    await storyOnEvent(userId, 'battle', { areaId: mob.areaId });

    if (fresh.guild_id) {
      const g = await get('SELECT * FROM guilds WHERE id = $1', [fresh.guild_id]);
      if (g) {
        let gexp = g.exp + Math.max(1, Math.floor(expGain * 0.1));
        let level = g.level;
        while (gexp >= GUILD_EXP(level) && level < 500) { gexp -= GUILD_EXP(level); level++; }
        await run('UPDATE guilds SET exp = $1, level = $2 WHERE id = $3', [gexp, level, g.id]);
      }
    }

    await PETS.addPetExp(userId, expGain);
    await TITLES.check(userId);
  } else {
    lines.push(`You were defeated by ${mob.name}. You limp away with ${fmt(Math.floor(mob.gold / 4))}c Crowns.`);
    goldGain = Math.floor(mob.gold / 4);
    await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [goldGain, userId]);
  }

  await GA.gain(userId, won ? 10 : 3);
  await GA.consumeFight(userId);

  const hpLeft = Math.max(1, Math.min(stats.health, php));
  await run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [hpLeft, now(), userId]);

  for (const l of lines.slice(-40)) await log(userId, l);
  const after = await getChar(userId);
  return {
    won, rounds, expGain, goldGain, drops, lines, stats: hits,
    mob: { name: baseMob.name, level: baseMob.level, health: mob.health, night: night.active, mult: night.mult },
    night: { active: night.active, mult: night.mult },
    level: after.level, exp: after.exp, health: stats.health, healthNow: hpLeft,
  };
}

async function autoFight(userId, mobId, count) {
  count = clamp(parseInt(count, 10) || 5, 1, 40);
  const results = { fights: 0, wins: 0, exp: 0, gold: 0, drops: {}, lines: [], stats: { pDealt: 0, pTaken: 0, pHits: 0, pMiss: 0, pCrit: 0, mHits: 0, mMiss: 0, mCrit: 0 } };
  let lines = [];
  for (let i = 0; i < count; i++) {
    const char = await getChar(userId);
    const mob = MOB_BY_ID[mobId];
    if (!char || !mob || char.area_id !== mob.areaId) break;
    const r = await fightOnce(userId, mobId, []);
    if (r.error) break;
    results.fights++;
    if (r.won) results.wins++;
    for (const k of Object.keys(results.stats)) results.stats[k] += r.stats[k] || 0;
    results.exp += r.expGain;
    results.gold += r.goldGain;
    for (const d of r.drops) results.drops[d] = (results.drops[d] || 0) + 1;
    if (i < 3 || i === count - 1) lines = lines.concat(r.lines.slice(0, 8));
  }
  results.lines = lines.slice(-60);
  return results;
}

async function playerSnapshot(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const stats = await statsFor(char);
  const user = await get('SELECT username, gender, created, verified, role FROM users WHERE id = $1', [userId]);
  const guild = char.guild_id ? await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id]) : null;
  const quest = char.quest_id > 0 ? QL.questAt(char.quest_id) : null;
  const nextQuest = QL.questAt(char.quests_done + 1);
  const pet = await PETS.active(userId, char);
  const petsOwned = await PETS.ownedKeys(userId);
  const cls = CL.classInfo(char.class);
  const ilvl = await itemLevel(userId);
  const character = {
    role: cls.role,
    strength: stats.strength,
    dexterity: stats.dexterity,
    vitality: stats.vitality,
    intelligence: stats.intelligence,
    mind: stats.mind,
    fire: stats.resistances.fire, ice: stats.resistances.ice, wind: stats.resistances.wind,
    earth: stats.resistances.earth, lightning: stats.resistances.lightning, water: stats.resistances.water,
    criticalHit: stats.criticalHit,
    determination: stats.determination,
    directHit: stats.directHit,
    defense: stats.defence,
    magicDefense: stats.magicDefense,
    attackPower: stats.attack,
    skillSpeed: stats.skillSpeed,
    attackMagic: stats.magic,
    healingMagic: stats.healing,
    spellSpeed: stats.spellSpeed,
    tenacity: stats.tenacity,
    piety: stats.piety,
    itemLevel: ilvl,
  };
  const gcm = await GC.mine(userId);
  let dungeon = null;
  const d = parse(char.dungeon, null);
  if (d) {
    try {
      const D = require('./dungeons');
      if (typeof D.enrich === 'function') dungeon = D.enrich(d, char);
    } catch { /* dungeons is not ported yet */ }
  }
  return {
    username: user.username, gender: user.gender, created: user.created, verified: !!user.verified,
    staff: user.role || 'player',
    className: cls.name, role: cls.role, title: char.title || null, titleInfo: TITLES.infoByTitle(char.title || null),
    rtokens: char.rtokens || 0, itemLevel: ilvl, mount: mountOf(char), character,
    id: userId,
    level: char.level, exp: char.exp, expNeeded: expNeeded(char.level),
    gold: char.gold, jade: char.jade, gems: char.gems, gemsBy: parse(char.gems_json, {}), frags: char.frags,
    tokens: char.tokens, credits: char.credits,
    dp: char.dp, kills: char.kills, healthNow: char.health_now,
    stats: { ...stats, equipped: undefined, healthMax: stats.health },
    areaId: char.area_id, temple: parse(char.temple, {}),
    guild: guild ? { id: guild.id, name: guild.name, tag: guild.tag, level: guild.level, exp: guild.exp, rank: char.guild_rank } : null,
    company: gcm ? { key: gcm.company, name: gcm.def.name, rankName: GC.RANKS[gcm.rank], seals: gcm.seals, bonus: gcm.def.bonus } : null,
    quest: quest ? { ...quest, progress: Math.min(char.quest_progress, quest.count) } : null,
    nextQuest: nextQuest ? { ...nextQuest, progress: 0 } : null,
        pet, petsOwned, settings: parse(char.settings, {}), boosts: B.boostsOf(char), autos: B.metaOf(char).autos, qol: await QOL.state(userId),
    ancients: await PS.ancientEffects(userId, char.class),
    gauge: GA.info(char.class, char), lb: LB.info(char),
    questsDone: char.quests_done, questTotal: QL.TOTAL, story: await storyView(userId),
    dungeon,
  };
}

module.exports = {
  ITEMS, MOBS, AREAS, SLOTS, MOB_BY_ID, AREA_BY_ID, RARITY, ITEM_LIST, SHOP_STOCK,
  rand, chance, clamp, fmt, parse, gearPower, itemName, statsFor, itemLevel, gearTierForIlvl, equipNpc, mountOf, expNeeded, totalGold, addGems, GEM_TYPES,
  addExp, playerSnapshot, inventoryFor, fightOnce, autoFight, petBonus, GUILD_EXP,
  randomGearDrop, TIER_WEIGHTS, RARITY_WEIGHTS,
  NIGHT_MULT, clampTzOffset, tzOffsetForChar, nightInfo, nightForChar,
  ELEMENTS, ELEMENT_LABEL, article, elementForArea, playerHits, incomingHit, applyResist, healPower,
  mechanicDamage, bossHit, raidPlayerHits,
};
