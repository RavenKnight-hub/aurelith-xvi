'use strict';
// Async Postgres port of server/professions.js. The SQLite module stays in server/.
// Gathering and crafting professions. Side professions any character can train.
const { get, all, run, seed, getChar, addItem, removeItem, countItem, now } = require('./db');

const GP_MAX = 200;
const GP_COST = 30;
const GP_TICK = 1000;
const MAX_LEVEL = 100;
const TIMED_GP_COST = 20;
const TIMED_CYCLE_MS = 20 * 60 * 1000;
const TIMED_OPEN_MS = 10 * 60 * 1000;
const TIMED_OFFSETS = { miner: 0, botanist: 7, fisher: 14 };
const TIMED_NAMES = { miner: 'Starfall Outcrop', botanist: 'Moonpetal Glade', fisher: 'Silver Eddy' };

const ORE = ['Rusty Scrap', 'Iron Ore', 'Steel Ore', 'Silver Ore', 'Obsidian Ore', 'Mithril Ore', 'Runite Ore', 'Dragonbone Ore', 'Starmetal Ore', 'Eternal Ore'];
const HERB = ['Meadow Herb', 'Ironleaf', 'Steelthorn', 'Silvermoss', 'Obsidian Bloom', 'Mithril Lotus', 'Runite Root', 'Dragonbone Fern', 'Starmetal Flower', 'Eternal Bloom'];
const FISH = ['Pond Minnow', 'River Trout', 'Steelfin', 'Silver Carp', 'Obsidian Eel', 'Mithril Pike', 'Runite Shark', 'Dragonbone Sturgeon', 'Starmetal Ray', 'Eternal Koi'];

const BOSS_MATS = [
  "Warden's Core", 'Cavern Totem', 'Ashen Titan Core', 'Sunken Relic', 'Highland Plume',
  "Bog Queen's Bloom", 'Prism Wyrm Scale', 'Emberforge Slag', 'Void Pearl Core', 'Eternal Ember',
];
const HQ_POTION_DEFS = {
  hq_small_heal: { id: 'hq_small_heal', name: 'High-Quality Minor Healing Draught', kind: 'potion', heal: 90, price: 90, desc: 'Restores 90 health between fights. High quality.' },
  hq_heal: { id: 'hq_heal', name: 'High-Quality Healing Draught', kind: 'potion', heal: 330, price: 320, desc: 'Restores 330 health between fights. High quality.' },
  hq_greater_heal: { id: 'hq_greater_heal', name: 'High-Quality Greater Healing Draught', kind: 'potion', heal: 1350, price: 1400, desc: 'Restores 1,350 health between fights. High quality.' },
};
Object.assign(seed.ITEMS, HQ_POTION_DEFS);
for (let t = 0; t < 10; t++) {
  seed.ITEMS[`ore_${t}`] = { id: `ore_${t}`, name: ORE[t], kind: 'material', tier: t, price: (t + 1) * 20, desc: `Tier ${t + 1} ore gathered by a Miner.` };
  seed.ITEMS[`herb_${t}`] = { id: `herb_${t}`, name: HERB[t], kind: 'material', tier: t, price: (t + 1) * 20, desc: `Tier ${t + 1} herb gathered by a Botanist.` };
  seed.ITEMS[`fish_${t}`] = { id: `fish_${t}`, name: FISH[t], kind: 'material', tier: t, price: (t + 1) * 20, desc: `Tier ${t + 1} fish gathered by a Fisher.` };
  seed.ITEMS[`hq_ore_${t}`] = { id: `hq_ore_${t}`, name: `High-Quality ${ORE[t]}`, kind: 'material', tier: t, price: (t + 1) * 32, desc: `Tier ${t + 1} high-quality ore. Used to force high-quality crafts.` };
  seed.ITEMS[`hq_herb_${t}`] = { id: `hq_herb_${t}`, name: `High-Quality ${HERB[t]}`, kind: 'material', tier: t, price: (t + 1) * 32, desc: `Tier ${t + 1} high-quality herb. Used to force high-quality crafts.` };
  seed.ITEMS[`hq_fish_${t}`] = { id: `hq_fish_${t}`, name: `High-Quality ${FISH[t]}`, kind: 'material', tier: t, price: (t + 1) * 32, desc: `Tier ${t + 1} high-quality fish. Used to force high-quality crafts.` };
  seed.ITEMS[`boss_mat_${t}`] = {
    id: `boss_mat_${t}`, name: BOSS_MATS[t], kind: 'material', tier: t,
    price: Math.round(12000 * Math.pow(1.55, t)),
    desc: `Tier ${t + 1} boss material. Drops from area bosses and unlocks boss-forged Legendary gear.`,
  };
}

const GATHERERS = {
  miner: { key: 'miner', name: 'Miner', mat: 'ore', desc: 'Gathers ore from rocks. Higher character levels unlock higher ore tiers.' },
  botanist: { key: 'botanist', name: 'Botanist', mat: 'herb', desc: 'Gathers herbs from plants. Higher character levels unlock higher herb tiers.' },
  fisher: { key: 'fisher', name: 'Fisher', mat: 'fish', desc: 'Gathers fish from water. Higher character levels unlock higher fish tiers.' },
};
const GATHER_KEYS = Object.keys(GATHERERS);

const SLOT_LABEL = {
  weapon: 'Weapon', shield: 'Shield', helmet: 'Helm', body: 'Plate', gauntlets: 'Gauntlets',
  legs: 'Greaves', boots: 'Boots', cape: 'Cape', ring: 'Ring', amulet: 'Amulet', bracelet: 'Bracelet', earring: 'Earring',
};

const CRAFTERS = {
  blacksmith: { key: 'blacksmith', name: 'Blacksmith', slots: ['weapon', 'shield', 'gauntlets'], cost: { ore: 3, herb: 1 }, desc: 'Crafts weapons, shields and gauntlets for your class.' },
  armorer: { key: 'armorer', name: 'Armorer', slots: ['helmet', 'body', 'legs', 'boots', 'cape'], cost: { ore: 4, fish: 1 }, desc: 'Crafts helms, plate, greaves, boots and capes for your class.' },
  goldsmith: { key: 'goldsmith', name: 'Goldsmith', slots: ['ring', 'amulet', 'bracelet', 'earring'], cost: { ore: 2, herb: 2 }, desc: 'Crafts rings, amulets, bracelets and earrings for your class.' },
  alchemist: { key: 'alchemist', name: 'Alchemist', potions: true, desc: 'Crafts healing draughts from herbs and fish.' },
};
const CRAFT_KEYS = Object.keys(CRAFTERS);
const ALL_KEYS = [...GATHER_KEYS, ...CRAFT_KEYS];

const POTIONS = [
  { key: 'small', out: 'small_heal', hqOut: 'hq_small_heal', qty: 3, req: 1, tier: 0, needs: { herb: 2 } },
  { key: 'heal', out: 'heal', hqOut: 'hq_heal', qty: 2, req: 21, tier: 2, needs: { herb: 2, fish: 1 } },
  { key: 'greater', out: 'greater_heal', hqOut: 'hq_greater_heal', qty: 2, req: 51, tier: 5, needs: { herb: 3, fish: 2 } },
];

function expNeed(level) { return 30 + Math.round(level * 1.5); }
function tierForChar(char) { return Math.max(0, Math.min(9, Math.floor((char.level - 1) / 30))); }
function matId(kind, tier) { return `${kind}_${tier}`; }
function hqMatId(kind, tier) { return `hq_${kind}_${tier}`; }
function matName(id) { return seed.ITEMS[id]?.name || id; }
function hqChanceFor(level, req) { return Math.max(0.05, Math.min(0.75, 0.1 + Math.max(0, level - req) * 0.008)); }
function gatherHqChance(level) { return Math.max(0.08, Math.min(0.45, 0.08 + level * 0.003)); }
function bossMaterialForArea(areaId) {
  const tier = Math.max(0, Math.min(9, Math.floor((Number(areaId) - 1) * 10 / 18)));
  return seed.ITEMS[`boss_mat_${tier}`];
}

function timedWindow(prof, at = now()) {
  const offset = (TIMED_OFFSETS[prof] || 0) * 60000;
  let start = Math.floor(at / TIMED_CYCLE_MS) * TIMED_CYCLE_MS + offset;
  if (at < start) start -= TIMED_CYCLE_MS;
  if (at >= start + TIMED_OPEN_MS) start += TIMED_CYCLE_MS;
  const active = at >= start && at < start + TIMED_OPEN_MS;
  return { key: `${prof}:${start}`, active, startsAt: start, endsAt: start + TIMED_OPEN_MS };
}

async function ensureRows(userId) {
  const t = now();
  for (const k of ALL_KEYS) {
    await run(`INSERT INTO professions (user_id, prof, level, exp, updated) VALUES ($1, $2, 1, 0, $3)
      ON CONFLICT (user_id, prof) DO NOTHING`, [userId, k, t]);
  }
}

async function profRow(userId, key) {
  let r = await get('SELECT * FROM professions WHERE user_id = $1 AND prof = $2', [userId, key]);
  if (!r) {
    await run(`INSERT INTO professions (user_id, prof, level, exp, updated) VALUES ($1, $2, 1, 0, $3)
      ON CONFLICT (user_id, prof) DO NOTHING`, [userId, key, now()]);
    r = await get('SELECT * FROM professions WHERE user_id = $1 AND prof = $2', [userId, key]);
  }
  return r;
}

async function regenGp(char) {
  if (!char) return 0;
  const gp = Number(char.gp == null ? GP_MAX : char.gp);
  if (gp >= GP_MAX) return GP_MAX;
  const since = char.gp_at || now();
  const gained = Math.floor((now() - since) / GP_TICK);
  if (gained <= 0) return gp;
  const next = Math.min(GP_MAX, gp + gained);
  await run('UPDATE chars SET gp = $1, gp_at = $2 WHERE user_id = $3', [next, since + gained * GP_TICK, char.user_id]);
  return next;
}

async function addExp(userId, key, amount) {
  const r = await profRow(userId, key);
  let level = r.level;
  let exp = r.exp + amount;
  let ups = 0;
  while (level < MAX_LEVEL && exp >= expNeed(level)) { exp -= expNeed(level); level++; ups++; }
  if (level >= MAX_LEVEL) exp = 0;
  await run('UPDATE professions SET level = $1, exp = $2, updated = $3 WHERE user_id = $4 AND prof = $5',
    [level, exp, now(), userId, key]);
  if (ups > 0) {
    try { await require('./titles').check(userId); } catch { /* titles optional */ }
  }
  return { level, exp, ups, need: expNeed(level) };
}

async function gather(userId, key) {
  const g = GATHERERS[key];
  if (!g) return { error: 'Unknown gathering profession.' };
  let char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  await regenGp(char);
  char = await getChar(userId);
  const gp = Number(char.gp == null ? GP_MAX : char.gp);
  if (gp < GP_COST) return { error: `You need ${GP_COST} gathering points. You have ${gp}. Rest for a few seconds.` };
  const tier = tierForChar(char);
  const id = matId(g.mat, tier);
  const hqId = hqMatId(g.mat, tier);
  const row = await profRow(userId, key);
  const lucky = Math.random() < 0.4 ? 1 : 0;
  const bonus = Math.random() < Math.min(0.35, 0.08 + row.level * 0.002) ? 1 : 0;
  const qty = 1 + lucky + bonus;
  const hqChance = gatherHqChance(row.level);
  const hq = Math.random() < hqChance;
  await run('UPDATE chars SET gp = $1, gp_at = $2 WHERE user_id = $3', [gp - GP_COST, now(), userId]);
  await addItem(userId, id, qty);
  if (hq) await addItem(userId, hqId, 1);
  let expGain = 16 + tier * 3 + Math.floor(row.level / 5);
  if (hq) expGain = Math.round(expGain * 1.25);
  const up = await addExp(userId, key, expGain);
  const lines = [`You gather ${qty} x ${seed.ITEMS[id].name}. (+${expGain} ${g.name} exp)`];
  if (hq) lines.push(`High-quality gather: 1 x ${seed.ITEMS[hqId].name}!`);
  if (up.ups) lines.push(`${g.name} reached level ${up.level}!`);
  return { ok: true, qty, itemId: id, itemName: seed.ITEMS[id].name, hq, hqItemId: hqId, hqItemName: seed.ITEMS[hqId].name, hqChance: Math.round(hqChance * 1000) / 1000, lines, text: lines.join(' ') };
}

async function timedGather(userId, key) {
  const g = GATHERERS[key];
  if (!g) return { error: 'Unknown gathering profession.' };
  let char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  await regenGp(char);
  char = await getChar(userId);
  const w = timedWindow(key);
  const nodeName = TIMED_NAMES[key];
  if (!w.active) {
    const mins = Math.max(1, Math.ceil((w.startsAt - now()) / 60000));
    return { error: `${nodeName} is not open. It opens in ${mins} minute${mins === 1 ? '' : 's'}.` };
  }
  const already = await get('SELECT 1 AS x FROM timed_node_claims WHERE user_id = $1 AND node_key = $2', [userId, w.key]);
  if (already) return { error: `You already gathered from ${nodeName} this window.` };
  const gp = Number(char.gp == null ? GP_MAX : char.gp);
  if (gp < TIMED_GP_COST) return { error: `You need ${TIMED_GP_COST} gathering points. You have ${gp}. Rest for a few seconds.` };
  const tier = tierForChar(char);
  const id = matId(g.mat, tier);
  const hqId = hqMatId(g.mat, tier);
  await run('UPDATE chars SET gp = $1, gp_at = $2 WHERE user_id = $3', [gp - TIMED_GP_COST, now(), userId]);
  await run('INSERT INTO timed_node_claims (user_id, node_key, claimed_at) VALUES ($1,$2,$3)', [userId, w.key, now()]);
  await addItem(userId, id, 3);
  await addItem(userId, hqId, 1);
  const row = await profRow(userId, key);
  const expGain = 40 + tier * 6 + Math.floor(row.level / 5);
  const up = await addExp(userId, key, expGain);
  const lines = [`You gather from ${nodeName}: 3 x ${seed.ITEMS[id].name} and 1 x ${seed.ITEMS[hqId].name}. High quality! (+${expGain} ${g.name} exp)`];
  if (up.ups) lines.push(`${g.name} reached level ${up.level}!`);
  return {
    ok: true, timed: true, prof: key, nodeName, qty: 3, itemId: id, itemName: seed.ITEMS[id].name,
    hq: true, hqItemId: hqId, hqItemName: seed.ITEMS[hqId].name, hqQty: 1, gpCost: TIMED_GP_COST, lines, text: lines.join(' '),
  };
}

async function hqOptions(kinds, tier, userId) {
  const out = [];
  for (const kind of kinds) {
    const id = hqMatId(kind, tier);
    out.push({ id, kind, name: matName(id), need: 1, have: await countItem(userId, id) });
  }
  return out;
}

function hqHave(options) {
  return (options || []).reduce((sum, option) => sum + Math.max(0, Number(option.have) || 0), 0);
}

async function consumeHq(userId, options) {
  for (const option of options || []) {
    if (await countItem(userId, option.id) >= 1) {
      await removeItem(userId, option.id, 1);
      return option;
    }
  }
  return null;
}

async function needsList(needs, userId, tier) {
  const out = [];
  for (const [kind, need] of Object.entries(needs)) {
    const id = matId(kind, tier);
    out.push({ id, name: matName(id), need, have: await countItem(userId, id) });
  }
  return out;
}

async function gearRecipes(userId, char, profKey, level) {
  const c = CRAFTERS[profKey];
  const out = [];
  for (const slot of c.slots) {
    for (let t = 0; t < 10; t++) {
      const req = t * 10 + 1;
      out.push({
        id: `${profKey}:${slot}:${t}`, prof: profKey, kind: 'gear', slot, tier: t,
        name: `${seed.TIERS[t].name} ${SLOT_LABEL[slot]} (${char.class})`,
        req, levelReq: seed.TIERS[t].req, needs: await needsList(c.cost, userId, t),
        hqChance: hqChanceFor(level, req), hqNeeds: await hqOptions(Object.keys(c.cost), t, userId),
      });
    }
  }
  return out;
}

async function bossGearRecipes(userId, char, profKey, level) {
  const c = CRAFTERS[profKey];
  if (!c || c.potions) return [];
  const out = [];
  for (const slot of c.slots) {
    for (let t = 0; t < 10; t++) {
      const outId = seed.gearId(slot, t, char.class);
      const def = seed.ITEMS[outId];
      if (!def) continue;
      const req = Math.max(5, t * 10 + 5);
      const bm = seed.ITEMS[`boss_mat_${t}`];
      const needs = [
        ...await needsList(c.cost, userId, t),
        { id: bm.id, name: bm.name, need: 1, have: await countItem(userId, bm.id), boss: true },
      ];
      out.push({
        id: `${profKey}:boss:${slot}:${t}`, prof: profKey, kind: 'gear', boss: true, slot, tier: t,
        name: `Boss-forged ${seed.TIERS[t].name} ${SLOT_LABEL[slot]} (${char.class})`,
        req, levelReq: seed.TIERS[t].req, rarity: 4, needs,
        hqChance: 1, hqNeeds: await hqOptions(Object.keys(c.cost), t, userId),
        bossMat: { id: bm.id, name: bm.name, have: await countItem(userId, bm.id) },
      });
    }
  }
  return out;
}

async function potionRecipes(userId, level) {
  const out = [];
  for (const p of POTIONS) {
    out.push({
      id: `alchemist:${p.key}`, prof: 'alchemist', kind: 'potion', potion: p.key,
      name: `${seed.ITEMS[p.out].name} x${p.qty}`, hqName: `${seed.ITEMS[p.hqOut].name} x${p.qty}`, qty: p.qty, req: p.req, tier: p.tier,
      needs: await needsList(p.needs, userId, p.tier),
      hqChance: hqChanceFor(level, p.req), hqNeeds: await hqOptions(Object.keys(p.needs), p.tier, userId),
    });
  }
  return out;
}

async function timedNodeView(userId, key, g, tier) {
  const w = timedWindow(key);
  const hqId = hqMatId(g.mat, tier);
  const claimed = !!await get('SELECT 1 AS x FROM timed_node_claims WHERE user_id = $1 AND node_key = $2', [userId, w.key]);
  return {
    prof: key, name: TIMED_NAMES[key], active: w.active, startsAt: w.startsAt, endsAt: w.endsAt,
    key: w.key, claimed, gpCost: TIMED_GP_COST, hqId, hqName: matName(hqId),
  };
}

async function view(userId, charArg) {
  await ensureRows(userId);
  let char = charArg || await getChar(userId);
  await regenGp(char);
  char = await getChar(userId);
  const tier = tierForChar(char);
  const gp = Number(char.gp == null ? GP_MAX : char.gp);
  const gatherers = [];
  for (const k of GATHER_KEYS) {
    const g = GATHERERS[k];
    const r = await profRow(userId, k);
    const id = matId(g.mat, tier);
    const hqId = hqMatId(g.mat, tier);
    gatherers.push({
      key: k, name: g.name, desc: g.desc, level: r.level, exp: r.exp, need: expNeed(r.level), max: MAX_LEVEL,
      tier, matId: id, matName: seed.ITEMS[id].name, have: await countItem(userId, id),
      hqMatId: hqId, hqMatName: seed.ITEMS[hqId].name, hqHave: await countItem(userId, hqId),
      hqChance: gatherHqChance(r.level), timed: await timedNodeView(userId, k, g, tier),
    });
  }
  const crafters = [];
  for (const k of CRAFT_KEYS) {
    const c = CRAFTERS[k];
    const r = await profRow(userId, k);
    crafters.push({
      key: k, name: c.name, desc: c.desc, level: r.level, exp: r.exp, need: expNeed(r.level), max: MAX_LEVEL,
      slots: c.slots || [],
      recipes: k === 'alchemist' ? await potionRecipes(userId, r.level) : await gearRecipes(userId, char, k, r.level),
      bossRecipes: k === 'alchemist' ? [] : await bossGearRecipes(userId, char, k, r.level),
    });
  }
  return {
    gp, gpMax: GP_MAX, gpCost: GP_COST, timedGpCost: TIMED_GP_COST, tier, charLevel: char.level, className: char.class,
    gatherers, crafters,
  };
}

async function craft(userId, body) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const profKey = String(body.prof || '');
  const c = CRAFTERS[profKey];
  if (!c) return { error: 'Unknown crafting profession.' };
  const row = await profRow(userId, profKey);
  const isBoss = body.boss === true || body.boss === 'true' || body.boss === 1;
  const wantHq = body.hq === true || body.hq === 'true' || body.hq === 1;
  const G = require('./game');

  if (profKey === 'alchemist') {
    if (isBoss) return { error: 'Alchemist has no boss recipes.' };
    const p = POTIONS.find(x => x.key === String(body.potion || ''));
    if (!p) return { error: 'Unknown recipe.' };
    if (row.level < p.req) return { error: `${c.name} level ${p.req} is needed for that recipe. You are level ${row.level}.` };
    const hqChance = hqChanceFor(row.level, p.req);
    const hqNeeds = await hqOptions(Object.keys(p.needs), p.tier, userId);
    const matNeeds = Object.entries(p.needs).map(([kind, need]) => [matId(kind, p.tier), need]);
    for (const [id, need] of matNeeds) {
      const have = await countItem(userId, id);
      if (have < need) return { error: `You need ${need} x ${matName(id)}. You have ${have}.` };
    }
    if (wantHq && hqHave(hqNeeds) < 1) return { error: `You need 1 High-Quality herb or fish of tier ${p.tier + 1} for a guaranteed high-quality craft.` };
    for (const [id, need] of matNeeds) await removeItem(userId, id, need);
    if (wantHq) await consumeHq(userId, hqNeeds);
    const hq = wantHq || Math.random() < hqChance;
    const outId = hq ? p.hqOut : p.out;
    await addItem(userId, outId, p.qty);
    const expGain = 18 + p.tier * 6 + Math.floor(row.level / 5) + (wantHq ? 8 : 0);
    const up = await addExp(userId, profKey, expGain);
    try { await require('./world').bump(userId, 'crafts', 1); } catch { /* counter optional */ }
    const name = G.itemName({ item_id: outId, rarity: 0, upgrade: 0 });
    const label = `${p.qty} x ${name}`;
    const lines = [`You craft ${label}.${hq ? ' High quality!' : ''} (+${expGain} ${c.name} exp)`];
    if (up.ups) lines.push(`${c.name} reached level ${up.level}!`);
    return { ok: true, hq, boss: false, rarity: 0, itemId: outId, itemName: name, qty: p.qty, power: 0, hqChance: Math.round(hqChance * 1000) / 1000, hqMaterialUsed: wantHq, lines, text: lines.join(' ') };
  }

  const slot = String(body.slot || '');
  const tier = parseInt(body.tier, 10);
  if (!c.slots.includes(slot)) return { error: `${c.name} cannot make that slot.` };
  if (!(tier >= 0 && tier <= 9)) return { error: 'Pick a tier from 1 to 10.' };
  if (char.level < seed.TIERS[tier].req) return { error: `You need character level ${seed.TIERS[tier].req} to make ${seed.TIERS[tier].name} gear.` };
  const outId = seed.gearId(slot, tier, char.class);
  if (!seed.ITEMS[outId]) return { error: 'That recipe is not for your class.' };
  const hqNeeds = await hqOptions(Object.keys(c.cost), tier, userId);
  const expBase = Math.floor(row.level / 5);
  let hq = false, boss = false, rarity = 0, expGain = 0;
  const matNeeds = Object.entries(c.cost).map(([kind, need]) => [matId(kind, tier), need]);

  if (isBoss) {
    const req = Math.max(5, tier * 10 + 5);
    if (row.level < req) return { error: `${c.name} level ${req} is needed for boss-forged tier ${tier + 1} gear. You are level ${row.level}.` };
    const bm = seed.ITEMS[`boss_mat_${tier}`];
    matNeeds.push([bm.id, 1]);
    for (const [id, need] of matNeeds) {
      const have = await countItem(userId, id);
      if (have < need) return { error: `You need ${need} x ${matName(id)}. You have ${have}.` };
    }
    if (hqHave(hqNeeds) < 1) return { error: `Boss-forged recipes need 1 High-Quality material of tier ${tier + 1}. You have none.` };
    for (const [id, need] of matNeeds) await removeItem(userId, id, need);
    await consumeHq(userId, hqNeeds);
    boss = true; hq = true; rarity = 4;
    expGain = 45 + tier * 12 + expBase;
    await addItem(userId, outId, 1, { rarity: 4 });
    try { await require('./world').bump(userId, 'masterworks', 1); } catch { /* counter optional */ }
  } else {
    const req = tier * 10 + 1;
    if (row.level < req) return { error: `${c.name} level ${req} is needed for that tier. You are level ${row.level}.` };
    for (const [id, need] of matNeeds) {
      const have = await countItem(userId, id);
      if (have < need) return { error: `You need ${need} x ${matName(id)}. You have ${have}.` };
    }
    if (wantHq && hqHave(hqNeeds) < 1) return { error: `You need 1 High-Quality material of tier ${tier + 1} for a guaranteed high-quality craft.` };
    for (const [id, need] of matNeeds) await removeItem(userId, id, need);
    if (wantHq) await consumeHq(userId, hqNeeds);
    hq = wantHq || Math.random() < hqChanceFor(row.level, req);
    rarity = hq ? 1 : 0;
    expGain = 20 + tier * 8 + expBase + (wantHq ? 10 : 0);
    await addItem(userId, outId, 1, { rarity });
  }

  const up = await addExp(userId, profKey, expGain);
  try { await require('./world').bump(userId, 'crafts', 1); } catch { /* counter optional */ }
  const name = G.itemName({ item_id: outId, rarity, upgrade: 0 });
  const power = G.gearPower({ item_id: outId, rarity, upgrade: 0, augment: 0 });
  const defaultName = seed.ITEMS[outId].name;
  const lines = [boss
    ? `You forge ${name}! Boss-forged Legendary gear is very strong. (+${expGain} ${c.name} exp)`
    : `You craft ${name}.${hq ? ' High quality!' : ''} (+${expGain} ${c.name} exp)`];
  if (up.ups) lines.push(`${c.name} reached level ${up.level}!`);
  return {
    ok: true, hq, boss, rarity, itemId: outId, itemName: name, baseName: defaultName, qty: 1, power,
    hqChance: Math.round(hqChanceFor(row.level, isBoss ? Math.max(5, tier * 10 + 5) : tier * 10 + 1) * 1000) / 1000,
    hqMaterialUsed: boss || wantHq, lines, text: lines.join(' '),
  };
}

module.exports = {
  GP_MAX, GP_COST, GP_TICK, TIMED_GP_COST, TIMED_CYCLE_MS, TIMED_OPEN_MS, MAX_LEVEL,
  GATHERERS, CRAFTERS, POTIONS, ORE, HERB, FISH, BOSS_MATS, HQ_POTION_DEFS, TIMED_NAMES,
  expNeed, tierForChar, gatherHqChance, hqChanceFor, bossMaterialForArea, timedWindow,
  ensureRows, regenGp, view, gather, timedGather, craft,
};
