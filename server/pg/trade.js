'use strict';
// Async Postgres port of server/trade.js: commissions, gem sockets, player
// shops, market desk, rare gathering, crafting mastery, wardrobe and casino
// tournaments. The SQLite module stays in server/ until server/index.js moves.
const {
  get, all, run, transaction, getChar, addItem, removeItem, countItem, removeInvId,
  log, now, seed, setLedgerContext,
} = require('./db');
const PROF = require('./professions');
const WORLD = require('./world');

const game = () => require('./game');

const GEM_TYPES = ['diamond', 'sapphire', 'ruby', 'emerald', 'opal'];
const ITEM_SOCKET_KEYS = ['gem', 'gem_t2', 'gem_t3', 'jade', 'jade_t2', 'jade_t3'];
const GEM_INFO = {
  diamond: { name: 'Starstones', bonuses: { strength: 4, precision: 2 }, desc: '+4 Strength, +2 Precision per socket.' },
  sapphire: { name: 'Skystones', bonuses: { intelligence: 4, mind: 2 }, desc: '+4 Intelligence, +2 Mind per socket.' },
  ruby: { name: 'Emberstones', bonuses: { strength: 2, might: 4 }, desc: '+2 Strength, +4 Might per socket.' },
  emerald: { name: 'Verdstones', bonuses: { vitality: 4, vigor: 2 }, desc: '+4 Vitality, +2 Vigor per socket.' },
  opal: { name: 'Miststones', bonuses: { dexterity: 4, fleetness: 2 }, desc: '+4 Dexterity, +2 Fleetness per socket.' },
  gem: { name: 'Gem', bonuses: { attack: 10, defence: 8, health: 20 }, desc: '+10 Attack, +8 Defence, +20 Health per socket.', item: true },
  gem_t2: { name: 'Greater Gem', bonuses: { attack: 24, defence: 18, health: 45 }, desc: '+24 Attack, +18 Defence, +45 Health per socket.', item: true },
  gem_t3: { name: 'Grand Gem', bonuses: { attack: 60, defence: 45, health: 110 }, desc: '+60 Attack, +45 Defence, +110 Health per socket.', item: true },
  jade: { name: 'Spiritstone', bonuses: { speed: 12, defence: 6, health: 30 }, desc: '+12 Speed (Skill and Spell Speed), +6 Defence, +30 Health per socket.', item: true },
  jade_t2: { name: 'Greater Spiritstone', bonuses: { speed: 28, defence: 14, health: 70 }, desc: '+28 Speed (Skill and Spell Speed), +14 Defence, +70 Health per socket.', item: true },
  jade_t3: { name: 'Grand Spiritstone', bonuses: { speed: 68, defence: 34, health: 170 }, desc: '+68 Speed (Skill and Spell Speed), +34 Defence, +170 Health per socket.', item: true },
};
const GEM_UPGRADES = [
  { from: 'gem', to: 'gem_t2', need: 10, chance: 1 },
  { from: 'gem_t2', to: 'gem_t3', need: 10, chance: 0.5, destroys: true },
  { from: 'jade', to: 'jade_t2', need: 10, chance: 1 },
  { from: 'jade_t2', to: 'jade_t3', need: 10, chance: 0.5, destroys: true },
];
const SOCKET_STATS = ['strength', 'dexterity', 'vitality', 'intelligence', 'mind', 'vigor', 'might', 'ward', 'precision', 'fleetness', 'attack', 'defence', 'health', 'speed'];

const RARE_ITEMS = [
  ['rare_star_sand', 'Star Sand', 4200],
  ['rare_moon_silk', 'Moon Silk', 5200],
  ['rare_dragon_amber', 'Dragon Amber', 6800],
  ['rare_void_pearl', 'Void Pearl', 8400],
  ['rare_sun_crystal', 'Sun Crystal', 10500],
  ['rare_frost_iron', 'Frost Iron', 12800],
];
for (const [id, name, price] of RARE_ITEMS) {
  seed.ITEMS[id] = {
    id, name, kind: 'material', price,
    desc: 'A rare world material. Used for masterwork crafting, commissions and high-value trades.',
  };
}
const RARE_IDS = RARE_ITEMS.map(r => r[0]);
const RARE_NAMES = Object.fromEntries(RARE_ITEMS.map(([id, name]) => [id, name]));

const SLOT_LABEL = {
  weapon: 'Weapon', shield: 'Shield', helmet: 'Helm', body: 'Plate', gauntlets: 'Gauntlets',
  legs: 'Greaves', boots: 'Boots', cape: 'Cape', ring: 'Ring', amulet: 'Amulet', bracelet: 'Bracelet', earring: 'Earring',
};
const CRAFTERS = {
  blacksmith: { name: 'Blacksmith', slots: ['weapon', 'shield', 'gauntlets'], cost: { ore: 3, herb: 1 } },
  armorer: { name: 'Armorer', slots: ['helmet', 'body', 'legs', 'boots', 'cape'], cost: { ore: 4, fish: 1 } },
  goldsmith: { name: 'Goldsmith', slots: ['ring', 'amulet', 'bracelet', 'earring'], cost: { ore: 2, herb: 2 } },
};
const SLOT_CRAFTER = {};
for (const [key, def] of Object.entries(CRAFTERS)) for (const slot of def.slots) SLOT_CRAFTER[slot] = key;

const CONTINENT_NAMES = { valenmark: 'Valenmark', isenreach: 'Isenreach', qadresh: 'Qadresh' };
const NODE_REGIONS = {
  valenmark: ['Crownlands', 'Mistfall Coast', 'Thornwood', 'Ashen Marches'],
  isenreach: ['Frostspine', 'Iron Steppe', 'Glacier Crown', 'Pale Sound'],
  qadresh: ['Sunsteppe', 'Jade Harbor', 'Dunes of Qar', 'Ember Coast'],
};
const NODE_NAMES = {
  miner: ['Starfall Outcrop', "Titan's Vein", 'Glimmering Seam', 'Old Delve'],
  botanist: ['Moonpetal Glade', 'Sunroot Hollow', 'Frostbloom Thicket', 'Amber Bough'],
  fisher: ['Silver Eddy', 'Deepwater Shelf', 'Moonlit Shoal', 'Stormwake Reef'],
};
const NODE_PROFS = [
  { key: 'miner', mat: 'ore', name: 'Miner' },
  { key: 'botanist', mat: 'herb', name: 'Botanist' },
  { key: 'fisher', mat: 'fish', name: 'Fisher' },
];

// --- shared helpers ---------------------------------------------------------
const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const localClean = (s, max = 80) => String(s ?? '').trim().slice(0, max);

async function bump(userId, stat, n = 1) {
  await run(`INSERT INTO world_stats (user_id, stat, value) VALUES ($1, $2, $3)
    ON CONFLICT (user_id, stat) DO UPDATE SET value = world_stats.value + EXCLUDED.value`,
  [userId, stat, n]);
  try { await WORLD.checkMilestones(userId); } catch { /* milestones optional */ }
}

async function usernameOf(userId) {
  const u = await get('SELECT username FROM users WHERE id = $1', [userId]);
  return u ? u.username : 'Unknown';
}

async function grantExp(userId, amount) {
  if (!(amount > 0)) return;
  const char = await getChar(userId);
  if (!char) return;
  await game().addExp(char, Math.round(amount));
}

async function updateProfExp(userId, key, amount) {
  const t = now();
  await run(`INSERT INTO professions (user_id, prof, level, exp, updated) VALUES ($1, $2, 1, 0, $3)
    ON CONFLICT (user_id, prof) DO NOTHING`, [userId, key, t]);
  const row = await get('SELECT * FROM professions WHERE user_id = $1 AND prof = $2', [userId, key]);
  if (!row) return;
  let level = row.level;
  let exp = row.exp + Math.max(0, Math.round(amount));
  while (level < PROF.MAX_LEVEL && exp >= PROF.expNeed(level)) { exp -= PROF.expNeed(level); level++; }
  if (level >= PROF.MAX_LEVEL) exp = 0;
  await run('UPDATE professions SET level = $1, exp = $2, updated = $3 WHERE user_id = $4 AND prof = $5',
    [level, exp, now(), userId, key]);
  return level;
}

async function profLevel(userId, key) {
  const row = await get('SELECT level FROM professions WHERE user_id = $1 AND prof = $2', [userId, key]);
  return row ? row.level : 1;
}

async function addGold(userId, amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  if (n > 0) await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [n, userId]);
  return n;
}

function fmt(n) { return Number(n || 0).toLocaleString('en-GB'); }

function materialName(id) { return seed.ITEMS[id]?.name || id; }

function slotForCost(slot) {
  return CRAFTERS[SLOT_CRAFTER[slot]] || CRAFTERS.blacksmith;
}

function standardNeeds(slot, tier, batches = 1) {
  const c = slotForCost(slot);
  return Object.entries(c.cost).map(([kind, need]) => ({
    itemId: `${kind}_${tier}`, name: materialName(`${kind}_${tier}`), need: need * batches,
  }));
}

function potionDef(key) {
  return (PROF.POTIONS || []).find(p => p.key === key) || null;
}

// --- socket bonuses ---------------------------------------------------------
function maxSockets(rarity) {
  return [1, 1, 2, 2, 3][clamp(Number(rarity) || 0, 0, 4)] || 1;
}

async function socketBonuses(userId) {
  const out = Object.fromEntries(SOCKET_STATS.map(k => [k, 0]));
  const rows = await all(`SELECT s.gems FROM item_sockets s JOIN items i ON i.id = s.inv_id
    WHERE s.user_id = $1 AND i.owner = $1 AND i.equipped = 1`, [userId]);
  for (const row of rows) {
    for (const gem of parse(row.gems, [])) {
      const info = GEM_INFO[gem];
      if (!info) continue;
      for (const [stat, value] of Object.entries(info.bonuses)) out[stat] = (out[stat] || 0) + value;
    }
  }
  return out;
}

async function lookFor(userId, slot) {
  const row = await get('SELECT item_id FROM wardrobe_looks WHERE user_id = $1 AND slot = $2', [userId, slot]);
  if (!row) return null;
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return null;
  return { itemId: row.item_id, name: def.name };
}

async function recordMarketTrade(itemId, price, qty, kind = 'sell') {
  if (!seed.ITEMS[itemId]) return;
  const p = Math.max(1, Math.round(Number(price) || 0));
  const q = Math.max(1, Math.round(Number(qty) || 0));
  await run('INSERT INTO market_history (item_id, price, qty, kind, created) VALUES ($1, $2, $3, $4, $5)',
    [itemId, p, q, String(kind || 'sell'), now()]);
}

// --- commissions ------------------------------------------------------------
function recipeForCreate(char, body) {
  const kind = String(body.kind || '');
  if (kind === 'gear') {
    const slot = String(body.slot || '');
    const tier = parseInt(body.tier, 10);
    if (!SLOT_CRAFTER[slot]) return { error: 'That slot cannot be commissioned.' };
    if (!(tier >= 0 && tier <= 9)) return { error: 'Pick gear tier 1 to 10.' };
    if (char.level < seed.TIERS[tier].req) return { error: `You need character level ${seed.TIERS[tier].req} to commission ${seed.TIERS[tier].name} gear.` };
    const itemId = seed.gearId(slot, tier, char.class);
    const def = seed.ITEMS[itemId];
    if (!def) return { error: 'No crafter can make that for your class.' };
    const crafterKey = SLOT_CRAFTER[slot];
    return {
      kind: 'gear', itemId, label: def.name, qty: 1, batches: 1, cls: char.class,
      slot, tier, potion: '', reqProf: crafterKey, reqLevel: tier === 0 ? 1 : tier * 10 + 1,
    };
  }
  if (kind === 'potion') {
    const p = potionDef(String(body.potion || ''));
    if (!p) return { error: 'Pick a valid potion recipe.' };
    const batches = clamp(parseInt(body.qty, 10) || 1, 1, 20);
    const def = seed.ITEMS[p.out];
    if (!def) return { error: 'That potion is not available.' };
    return {
      kind: 'potion', itemId: p.out, label: `${def.name} x${p.qty * batches}`, qty: p.qty * batches, batches,
      cls: '', slot: '', tier: p.tier, potion: p.key, reqProf: 'alchemist', reqLevel: p.req,
    };
  }
  return { error: 'Unknown commission type.' };
}

async function commissionNeeds(row) {
  if (row.kind === 'potion') {
    const p = potionDef(row.potion);
    if (!p) return [];
    const out = [];
    for (const [kind, need] of Object.entries(p.needs)) {
      const id = `${kind}_${row.tier}`;
      out.push({ itemId: id, name: materialName(id), need: need * row.batches, have: await countItem(row.requester, id) });
    }
    return out;
  }
  const out = [];
  for (const n of standardNeeds(row.slot, row.tier, row.batches)) {
    out.push({ ...n, have: await countItem(row.requester, n.itemId) });
  }
  return out;
}

async function needsForCrafter(row, userId) {
  if (row.kind === 'potion') {
    const p = potionDef(row.potion);
    if (!p) return [];
    const out = [];
    for (const [kind, need] of Object.entries(p.needs)) {
      const id = `${kind}_${row.tier}`;
      out.push({ itemId: id, name: materialName(id), need: need * row.batches, have: await countItem(userId, id) });
    }
    return out;
  }
  const out = [];
  for (const n of standardNeeds(row.slot, row.tier, row.batches)) {
    out.push({ ...n, have: await countItem(userId, n.itemId) });
  }
  return out;
}

async function commissionView(row, userId) {
  const needs = await needsForCrafter(row, userId);
  const matsOk = needs.every(n => n.have >= n.need);
  const pLevel = await profLevel(userId, row.req_prof);
  return {
    id: row.id, requesterName: row.requester_name, crafterName: row.crafter_name || '',
    kind: row.kind, itemId: row.item_id, label: row.label, qty: row.qty, batches: row.batches,
    reward: row.reward, note: row.note, status: row.status, cls: row.cls,
    slot: row.slot, tier: row.tier, potion: row.potion, reqProf: row.req_prof, reqLevel: row.req_level,
    needs, mine: row.requester === userId, isCrafter: row.crafter === userId,
    canAccept: row.status === 'open' && row.requester !== userId && row.expires > now(),
    canDeliver: row.status === 'claimed' && row.crafter === userId && matsOk && pLevel >= row.req_level,
    matsOk, professionLevel: pLevel, created: row.created, expires: row.expires,
  };
}

async function sweepCommissions() {
  const expired = await all("SELECT * FROM commissions WHERE status IN ('open','claimed') AND expires <= $1", [now()]);
  for (const row of expired) {
    await run("UPDATE commissions SET status = 'expired', done = $1 WHERE id = $2", [now(), row.id]);
    if (await getChar(row.requester)) await addGold(row.requester, row.reward);
    await log(row.requester, `Commission expired and its ${fmt(row.reward)}c reward was returned: ${row.label}.`);
    if (row.crafter) await log(row.crafter, `Commission expired: ${row.label}.`);
  }
}

async function commissionRecipes(char) {
  const recipes = [];
  for (const slot of Object.keys(SLOT_CRAFTER)) {
    const crafterKey = SLOT_CRAFTER[slot];
    for (let tier = 0; tier < 10; tier++) {
      const itemId = seed.gearId(slot, tier, char.class);
      const def = seed.ITEMS[itemId];
      if (!def) continue;
      const needs = [];
      for (const n of standardNeeds(slot, tier, 1)) {
        needs.push({ ...n, have: await countItem(char.user_id, n.itemId) });
      }
      recipes.push({
        kind: 'gear', slot, tier, itemId, label: def.name, qty: 1, batches: 1,
        reqProf: crafterKey, reqProfName: CRAFTERS[crafterKey].name,
        reqLevel: tier === 0 ? 1 : tier * 10 + 1,
        levelReq: seed.TIERS[tier].req,
        needs,
      });
    }
  }
  for (const p of PROF.POTIONS || []) {
    const def = seed.ITEMS[p.out];
    if (!def) continue;
    const needs = [];
    for (const [kind, need] of Object.entries(p.needs)) {
      const id = `${kind}_${p.tier}`;
      needs.push({ itemId: id, name: materialName(id), need, have: await countItem(char.user_id, id) });
    }
    recipes.push({
      kind: 'potion', potion: p.key, itemId: p.out, label: `${def.name} x${p.qty}`, qty: p.qty, batches: 1,
      reqProf: 'alchemist', reqProfName: 'Alchemist', reqLevel: p.req, levelReq: 1, tier: p.tier,
      needs,
    });
  }
  return recipes;
}

async function professionLevels(userId) {
  const rows = await all('SELECT prof, level, exp FROM professions WHERE user_id = $1', [userId]);
  return Object.fromEntries(rows.map(r => [r.prof, { level: r.level, exp: r.exp }]));
}

// --- rare nodes -------------------------------------------------------------
const RARE_WINDOW_MS = 15 * 60 * 1000;
function rareWindow(at = now()) {
  const w = Math.floor(at / RARE_WINDOW_MS);
  return { window: w, ends: (w + 1) * RARE_WINDOW_MS };
}

function rareNodeList(at = now()) {
  const { window, ends } = rareWindow(at);
  const continents = Object.keys(CONTINENT_NAMES);
  const nodes = [];
  for (let ci = 0; ci < continents.length; ci++) {
    const continentId = continents[ci];
    for (let pi = 0; pi < NODE_PROFS.length; pi++) {
      const prof = NODE_PROFS[pi];
      const nameIdx = (window + ci * 3 + pi) % NODE_NAMES[prof.key].length;
      const regionIdx = (window + ci + pi) % NODE_REGIONS[continentId].length;
      const rareId = RARE_IDS[(window * 2 + ci + pi) % RARE_IDS.length];
      nodes.push({
        key: `rare:${continentId}:${prof.key}:${window}`,
        continentId, continentName: CONTINENT_NAMES[continentId],
        prof: prof.key, profName: prof.name, mat: prof.mat,
        name: NODE_NAMES[prof.key][nameIdx],
        region: NODE_REGIONS[continentId][regionIdx],
        tier: 0, rareItem: rareId, rareName: RARE_NAMES[rareId],
        ends, window,
      });
    }
  }
  return nodes;
}

function parseRareKey(key) {
  const m = /^rare:(valenmark|isenreach|qadresh):(miner|botanist|fisher):(\d+)$/.exec(String(key || ''));
  if (!m) return null;
  return { continentId: m[1], prof: m[2], window: Number(m[3]) };
}

// --- wardrobe ---------------------------------------------------------------
async function syncWardrobe(userId) {
  const rows = await all('SELECT DISTINCT item_id FROM items WHERE owner = $1', [userId]);
  for (const r of rows) {
    const def = seed.ITEMS[r.item_id];
    if (def && def.kind === 'gear') {
      await run('INSERT INTO user_wardrobe (user_id, item_id, unlocked) VALUES ($1, $2, $3) ON CONFLICT (user_id, item_id) DO NOTHING',
        [userId, r.item_id, now()]);
    }
  }
}

// --- casino tournament ------------------------------------------------------
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function rngFrom(seedNum) {
  let a = seedNum >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CASINO_THEMES = ['Crowns & Comets', 'The Gilded Spin', 'Moonlit Wager', 'Starfall Draw', 'Jade Jackpot'];
const CASINO_NPCS = ['Cassian Voss', 'Mirelle', 'Old Tarrow', 'Lady Sable', 'Orrin', 'Vesper', 'Dain', 'Mistress Quill'];
const CASINO_HANDS = [
  { text: 'Two Crowns align', score: 18 },
  { text: 'Three Spiritstones!', score: 35 },
  { text: 'A perfect royal row!', score: 60 },
  { text: 'The reels stop on a bust', score: 0 },
  { text: 'A lucky pair pays', score: 12 },
  { text: 'The coin lands true', score: 24 },
];

function simulateCasino(seedNum, hands = 3) {
  const rng = rngFrom(seedNum);
  let score = 0;
  const lines = [];
  for (let i = 0; i < hands; i++) {
    const r = rng();
    let pick;
    if (r < 0.10) pick = CASINO_HANDS[2];
    else if (r < 0.25) pick = CASINO_HANDS[1];
    else if (r < 0.42) pick = CASINO_HANDS[5];
    else if (r < 0.58) pick = CASINO_HANDS[0];
    else if (r < 0.72) pick = CASINO_HANDS[4];
    else pick = CASINO_HANDS[3];
    score += pick.score;
    lines.push(`Hand ${i + 1}: ${pick.text} (+${pick.score})`);
  }
  return { score, lines };
}

function dayKey(at = now()) { return new Date(at).toISOString().slice(0, 10); }
function dayEnds(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d + 1);
}

async function ensureTournament(at = now()) {
  const key = dayKey(at);
  const existing = await get('SELECT * FROM casino_tournaments WHERE day_key = $1', [key]);
  if (existing) return existing;
  return transaction(async () => {
    const again = await get('SELECT * FROM casino_tournaments WHERE day_key = $1', [key]);
    if (again) return again;
    const seedNum = hashSeed(`casino:${key}`);
    const rng = rngFrom(seedNum);
    const name = CASINO_THEMES[seedNum % CASINO_THEMES.length];
    const created = at;
    const ends = dayEnds(key);
    const info = await run(`INSERT INTO casino_tournaments (day_key, name, theme, buyin, prize_pool, seed, created, ends)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [key, name, name, 500, 10000, seedNum, created, ends]);
    const t = await get('SELECT * FROM casino_tournaments WHERE id = $1', [info.lastInsertRowid]);
    for (let i = 0; i < CASINO_NPCS.length; i++) {
      const sim = simulateCasino(seedNum + (i + 1) * 7919, 3);
      await run(`INSERT INTO casino_entries (tournament_id, user_id, username, score, detail, npc, prize, created)
        VALUES ($1, NULL, $2, $3, $4, 1, 0, $5)`,
      [t.id, CASINO_NPCS[i], sim.score, JSON.stringify(sim.lines), created + i + 1]);
    }
    return t;
  });
}

async function tournamentView(t, userId) {
  const rows = await all('SELECT * FROM casino_entries WHERE tournament_id = $1 ORDER BY score DESC, created ASC, id ASC', [t.id]);
  const entries = rows.map((r, i) => ({
    rank: i + 1, username: r.username, score: r.score, npc: !!r.npc, prize: r.prize,
    mine: r.user_id === userId, detail: parse(r.detail, []),
  }));
  const mine = rows.find(r => r.user_id === userId);
  const mineRank = mine ? rows.findIndex(r => r.id === mine.id) + 1 : 0;
  const char = await getChar(userId);
  return {
    id: t.id, dayKey: t.day_key, name: t.name, theme: t.theme, buyin: t.buyin, prizePool: t.prize_pool,
    ends: t.ends, entries: entries.slice(0, 20),
    myEntry: mine ? { rank: mineRank, score: mine.score, prize: mine.prize, detail: parse(mine.detail, []) } : null,
    canEnter: !mine && !!char && char.gold >= t.buyin,
  };
}

// --- shop / market helpers --------------------------------------------------
async function shopItems(userId) {
  const rows = await all('SELECT * FROM player_shop_items WHERE user_id = $1 ORDER BY id DESC', [userId]);
  return rows.map(r => {
    const def = seed.ITEMS[r.item_id];
    let name = def ? def.name : r.item_id;
    const rarityName = ['Common', 'Fine', 'Superior', 'Radiant', 'Legendary'][r.rarity || 0] || 'Common';
    if (def?.kind === 'gear' && r.rarity > 0) name = `${rarityName} ${name}`;
    if (def?.kind === 'gear' && r.upgrade > 0) name += ` +${r.upgrade}`;
    return {
      id: r.id, itemId: r.item_id, name, qty: r.qty, price: r.price, rarity: r.rarity || 0,
      upgrade: r.upgrade || 0, slot: def?.slot || null, cls: def?.cls || null, kind: def?.kind || 'material',
    };
  });
}

async function shopInventory(userId) {
  const inv = await game().inventoryFor(userId);
  return inv.filter(i => !i.equipped && i.kind !== 'mount' && i.qty > 0 && !seed.ITEMS[i.itemId]?.relic && seed.ITEMS[i.itemId]?.kind !== 'map');
}

async function lowestSellMap() {
  const rows = await all(`SELECT item_id, MIN(price) AS low, SUM(qty)::bigint AS qty FROM market
    WHERE side = 'sell' AND expires > $1 GROUP BY item_id`, [now()]);
  return new Map(rows.map(r => [r.item_id, { lowest: r.low, qty: r.qty }]));
}

async function highestBuyMap() {
  const rows = await all(`SELECT item_id, MAX(price) AS high, SUM(qty)::bigint AS qty FROM market_buy_orders
    WHERE expires > $1 GROUP BY item_id`, [now()]);
  return new Map(rows.map(r => [r.item_id, { highest: r.high, qty: r.qty }]));
}

function marketName(itemId) { return seed.ITEMS[itemId]?.name || itemId; }

async function marketOptions(userId) {
  const ids = new Set();
  for (const inv of await shopInventory(userId)) ids.add(inv.itemId);
  for (const id of [...ITEM_SOCKET_KEYS, 'small_heal', 'heal', 'greater_heal', 'hq_small_heal', 'hq_heal', 'hq_greater_heal', 'orb_basic', 'orb_greater', 'orb_master', 'orb_legendary', ...RARE_IDS]) ids.add(id);
  for (let t = 0; t < 10; t++) {
    for (const kind of ['ore', 'herb', 'fish']) {
      for (const id of [`${kind}_${t}`, `hq_${kind}_${t}`]) if (seed.ITEMS[id]) ids.add(id);
    }
    if (seed.ITEMS[`boss_mat_${t}`]) ids.add(`boss_mat_${t}`);
  }
  const out = [];
  for (const id of ids) {
    const def = seed.ITEMS[id];
    if (!def || def.kind === 'mount' || def.relic) continue;
    out.push({ itemId: id, name: marketName(id), have: await countItem(userId, id) });
  }
  return out.sort((a, b) => b.have - a.have || a.name.localeCompare(b.name));
}

async function marketHistoryView() {
  const rows = await all('SELECT item_id, price, qty, kind, created FROM market_history ORDER BY id DESC LIMIT 1000');
  const map = new Map();
  for (const r of rows) {
    let h = map.get(r.item_id);
    if (!h) { h = { itemId: r.item_id, name: marketName(r.item_id), last: r.price, sum: 0, low: r.price, high: r.price, count: 0 }; map.set(r.item_id, h); }
    h.sum += r.price;
    h.low = Math.min(h.low, r.price);
    h.high = Math.max(h.high, r.price);
    h.count++;
  }
  return [...map.values()].map(h => ({ itemId: h.itemId, name: h.name, last: h.last, avg: Math.round(h.sum / Math.max(1, h.count)), low: h.low, high: h.high, count: h.count }))
    .sort((a, b) => b.count - a.count).slice(0, 60);
}

async function watchView(userId) {
  const lows = await lowestSellMap();
  const buys = await highestBuyMap();
  const rows = await all('SELECT item_id, max_price, created FROM market_watch WHERE user_id = $1 ORDER BY created DESC', [userId]);
  return rows.map(r => {
    const low = lows.get(r.item_id);
    const high = buys.get(r.item_id);
    const lowestSell = low ? (low.lowest ?? low.low) : null;
    const highestBuy = high ? (high.highest ?? high.high) : null;
    return {
      itemId: r.item_id, name: marketName(r.item_id), maxPrice: r.max_price,
      lowestSell, highestBuy, alert: lowestSell !== null && lowestSell <= r.max_price,
    };
  });
}

// --- registration -----------------------------------------------------------
function register(app, helpers) {
  const { auth, bad, stateFor } = helpers;
  const clean = helpers.clean || localClean;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('Trade route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };

  /* ----------------------------- commissions ---------------------------- */
  app.get('/api/world/commissions', auth, safe(async (req, res) => {
    await sweepCommissions();
    const char = await getChar(req.userId);
    const rows = await all('SELECT * FROM commissions ORDER BY id DESC LIMIT 300');
    const allRows = [];
    for (const r of rows) allRows.push(await commissionView(r, req.userId));
    const open = allRows.filter(r => r.status === 'open' && r.expires > now());
    const mine = allRows.filter(r => r.mine && r.status !== 'open');
    const myOpen = allRows.filter(r => r.mine && r.status === 'open');
    const myWork = allRows.filter(r => r.isCrafter && (r.status === 'claimed' || r.status === 'done'));
    res.json({
      open, mine, myWork, myOpen,
      recipes: char ? await commissionRecipes(char) : [],
      professionLevels: await professionLevels(req.userId),
    });
  }));

  app.post('/api/world/commissions/create', auth, safe(async (req, res) => {
    await sweepCommissions();
    const char = await getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    const recipe = recipeForCreate(char, req.body || {});
    if (recipe.error) return bad(res, recipe.error);
    const reward = parseInt(req.body.reward, 10);
    if (!Number.isFinite(reward) || reward < 100 || reward > 10000000) return bad(res, 'Enter a reward from 100 to 10,000,000 Crowns.');
    if (char.gold < reward) return bad(res, 'You cannot afford that reward.');
    const note = clean(req.body.note, 160);
    const t = now();
    const info = await transaction(async () => {
      await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [reward, req.userId]);
      return run(`INSERT INTO commissions
        (requester, requester_name, kind, item_id, label, qty, batches, reward, note, cls, slot, tier, potion, req_prof, req_level, status, created, expires)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'open',$16,$17) RETURNING id`,
      [req.userId, await usernameOf(req.userId), recipe.kind, recipe.itemId, recipe.label, recipe.qty, recipe.batches,
        reward, note, recipe.cls, recipe.slot, recipe.tier, recipe.potion, recipe.reqProf, recipe.reqLevel,
        t, t + 7 * 86400000]);
    });
    res.json({ ok: true, id: info.lastInsertRowid, text: `Commission posted: ${recipe.label} for ${fmt(reward)}c.`, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/commissions/accept', auth, safe(async (req, res) => {
    await sweepCommissions();
    const id = parseInt(req.body.id, 10);
    const row = await get('SELECT * FROM commissions WHERE id = $1', [id]);
    if (!row) return bad(res, 'Commission not found.');
    if (row.status !== 'open' || row.expires <= now()) return bad(res, 'That commission is no longer open.');
    if (row.requester === req.userId) return bad(res, 'You cannot accept your own commission.');
    const pLevel = await profLevel(req.userId, row.req_prof);
    if (pLevel < row.req_level) return bad(res, `You need ${CRAFTERS[row.req_prof]?.name || 'Alchemist'} level ${row.req_level}. You are level ${pLevel}.`);
    await transaction(async () => {
      await run("UPDATE commissions SET crafter = $1, crafter_name = $2, status = 'claimed', claimed = $3 WHERE id = $4 AND status = 'open'",
        [req.userId, await usernameOf(req.userId), now(), id]);
    });
    res.json({ ok: true, text: `You accept the commission for ${row.label}. Bring the materials and deliver it.`, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/commissions/cancel', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const result = await transaction(async () => {
      const row = await get('SELECT * FROM commissions WHERE id = $1 FOR UPDATE', [id]);
      if (!row) return { error: 'Commission not found.' };
      if (row.requester !== req.userId) return { error: 'Only the requester can cancel that commission.' };
      if (row.status !== 'open') return { error: 'You can only cancel an open commission.' };
      await run("UPDATE commissions SET status = 'cancelled', done = $1 WHERE id = $2", [now(), id]);
      await addGold(req.userId, row.reward);
      return { ok: true, text: `Commission cancelled. ${fmt(row.reward)}c returned.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/commissions/deliver', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const result = await transaction(async () => {
      const row = await get('SELECT * FROM commissions WHERE id = $1 FOR UPDATE', [id]);
      if (!row) return { error: 'Commission not found.' };
      if (row.status !== 'claimed' || row.crafter !== req.userId) return { error: 'You have not accepted that commission.' };
      if (row.expires <= now()) return { error: 'That commission has expired.' };
      const pLevel = await profLevel(req.userId, row.req_prof);
      if (pLevel < row.req_level) return { error: `You need ${CRAFTERS[row.req_prof]?.name || 'Alchemist'} level ${row.req_level}.` };
      const needs = await needsForCrafter(row, req.userId);
      for (const n of needs) {
        if (n.have < n.need) return { error: `You need ${n.need} x ${n.name}. You have ${n.have}.` };
      }
      if (!await getChar(row.requester)) return { error: 'The requester no longer has a character.' };
      await setLedgerContext({ source: 'Commission', actorId: req.userId, actorName: await usernameOf(req.userId), targetId: row.requester, targetName: row.requester_name, note: row.label });
      for (const n of needs) await removeItem(req.userId, n.itemId, n.need);
      if (row.kind === 'gear') await addItem(row.requester, row.item_id, 1);
      else await addItem(row.requester, row.item_id, row.qty);
      await run("UPDATE commissions SET status = 'done', done = $1 WHERE id = $2", [now(), id]);
      await addGold(req.userId, row.reward);
      const exp = 30 + row.tier * 10 + Math.floor(row.req_level / 2);
      await updateProfExp(req.userId, row.req_prof, exp);
      await bump(req.userId, 'commissions', 1);
      await bump(req.userId, 'crafts', 1);
      await bump(row.requester, 'commissions', 1);
      await log(row.requester, `Commission complete: ${row.label} from ${await usernameOf(req.userId)}.`);
      await log(req.userId, `You delivered ${row.label} and earned ${fmt(row.reward)}c.`);
      return { ok: true, text: `You deliver ${row.label} and earn ${fmt(row.reward)}c Crowns.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  /* ------------------------------ socketing ----------------------------- */
  app.get('/api/world/socketing', auth, safe(async (req, res) => {
    const char = await getChar(req.userId);
    const items = await all('SELECT * FROM items WHERE owner = $1', [req.userId]);
    const sockRows = await all('SELECT * FROM item_sockets WHERE user_id = $1', [req.userId]);
    const sockMap = new Map(sockRows.map(r => [r.inv_id, parse(r.gems, [])]));
    const gear = [];
    const G = game();
    for (const it of items) {
      const def = seed.ITEMS[it.item_id];
      if (!def || def.kind !== 'gear') continue;
      const sockets = sockMap.get(it.id) || [];
      gear.push({
        invId: it.id, itemId: it.item_id, name: G.itemName ? G.itemName(it) : def.name,
        slot: def.slot, equipped: !!it.equipped, rarity: it.rarity || 0,
        tier: def.tier ?? 0, sockets, max: maxSockets(it.rarity || 0), cls: def.cls || null,
      });
    }
    gear.sort((a, b) => (Number(b.equipped) - Number(a.equipped)) || a.name.localeCompare(b.name));
    const carried = parse(char ? char.gems_json : '{}', {});
    const upgrades = [];
    for (const u of GEM_UPGRADES) {
      upgrades.push({
        from: u.from, to: u.to, fromName: GEM_INFO[u.from].name, toName: GEM_INFO[u.to].name,
        need: u.need, have: await countItem(req.userId, u.from), chance: u.chance, destroys: !!u.destroys,
      });
    }
    for (const key of ITEM_SOCKET_KEYS) carried[key] = await countItem(req.userId, key);
    res.json({
      gear, gems: carried,
      gemInfo: Object.fromEntries([...GEM_TYPES, ...ITEM_SOCKET_KEYS].map(k => [k, { key: k, ...GEM_INFO[k] }])),
      upgrades,
    });
  }));

  app.post('/api/world/socketing/add', auth, safe(async (req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const gem = String(req.body.gem || '');
    if (!GEM_INFO[gem]) return bad(res, 'Pick a valid gem.');
    const result = await transaction(async () => {
      const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
      if (!row) return { error: 'Item not found.' };
      const def = seed.ITEMS[row.item_id];
      if (!def || def.kind !== 'gear') return { error: 'Only gear can hold sockets.' };
      const max = maxSockets(row.rarity || 0);
      const existing = await get('SELECT * FROM item_sockets WHERE inv_id = $1 AND user_id = $2', [invId, req.userId]);
      const sockets = existing ? parse(existing.gems, []) : [];
      if (sockets.length >= max) return { error: `That item has ${max} socket${max === 1 ? '' : 's'} and they are full.` };
      if (ITEM_SOCKET_KEYS.includes(gem)) {
        if (await countItem(req.userId, gem) < 1) return { error: `You have no ${GEM_INFO[gem].name}.` };
        await removeItem(req.userId, gem, 1);
      } else {
        const char = await get('SELECT gems_json FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
        if (!char) return { error: 'No character.' };
        const gems = parse(char.gems_json, {});
        if ((gems[gem] || 0) < 1) return { error: `You have no ${GEM_INFO[gem].name}.` };
        gems[gem] -= 1;
        await run('UPDATE chars SET gems_json = $1, gems = GREATEST(gems - 1, 0) WHERE user_id = $2', [JSON.stringify(gems), req.userId]);
      }
      sockets.push(gem);
      await run(`INSERT INTO item_sockets (inv_id, user_id, gems, updated) VALUES ($1, $2, $3, $4)
        ON CONFLICT (inv_id) DO UPDATE SET gems = EXCLUDED.gems, updated = EXCLUDED.updated`,
      [invId, req.userId, JSON.stringify(sockets), now()]);
      return { ok: true, text: `Set a ${GEM_INFO[gem].name.replace(/s$/, '')} in ${def.name}.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/socketing/remove', auth, safe(async (req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const index = parseInt(req.body.index, 10);
    const result = await transaction(async () => {
      const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
      if (!row) return { error: 'Item not found.' };
      const existing = await get('SELECT * FROM item_sockets WHERE inv_id = $1 AND user_id = $2 FOR UPDATE', [invId, req.userId]);
      const sockets = existing ? parse(existing.gems, []) : [];
      if (!(index >= 0 && index < sockets.length)) return { error: 'That socket is empty.' };
      const gem = sockets.splice(index, 1)[0];
      if (ITEM_SOCKET_KEYS.includes(gem)) {
        await addItem(req.userId, gem, 1);
      } else {
        const char = await get('SELECT gems_json FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
        if (char) {
          const gems = parse(char.gems_json, {});
          gems[gem] = (gems[gem] || 0) + 1;
          await run('UPDATE chars SET gems_json = $1, gems = gems + 1 WHERE user_id = $2', [JSON.stringify(gems), req.userId]);
        }
      }
      await run('UPDATE item_sockets SET gems = $1, updated = $2 WHERE inv_id = $3', [JSON.stringify(sockets), now(), invId]);
      return { ok: true, text: `Removed a ${GEM_INFO[gem].name.replace(/s$/, '')}.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/socketing/upgrade', auth, safe(async (req, res) => {
    const from = String(req.body.from || req.body.gem || '');
    const up = GEM_UPGRADES.find(u => u.from === from);
    if (!up) return bad(res, 'That gemstone cannot be upgraded.');
    const result = await transaction(async () => {
      const have = await countItem(req.userId, up.from);
      if (have < up.need) return { error: `You need ${up.need} ${GEM_INFO[up.from].name}s. You have ${have}.` };
      await removeItem(req.userId, up.from, up.need);
      const success = Math.random() < up.chance;
      if (success) await addItem(req.userId, up.to, 1);
      const fromName = GEM_INFO[up.from].name;
      const toName = GEM_INFO[up.to].name;
      const text = success
        ? `You combine ${up.need} ${fromName}s into 1 ${toName}.`
        : `The upgrade fails! All ${up.need} ${fromName}s shatter and are lost.`;
      await log(req.userId, text);
      return {
        ok: true, success, from: up.from, to: up.to, fromName, toName, need: up.need,
        chance: up.chance, destroys: !!up.destroys, text,
      };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  /* ---------------------------- player shops ---------------------------- */
  app.get('/api/world/shops', auth, safe(async (req, res) => {
    const rows = await all(`SELECT s.*, u.username,
        (SELECT COUNT(*)::int FROM player_shop_items i WHERE i.user_id = s.user_id) AS item_count,
        (SELECT COALESCE(SUM(qty),0)::bigint FROM player_shop_items i WHERE i.user_id = s.user_id) AS stock
      FROM player_shops s JOIN users u ON u.id = s.user_id ORDER BY s.visits DESC, s.updated DESC LIMIT 100`);
    const shops = rows.map(r => ({
      userId: r.user_id, username: r.username, name: r.name, motto: r.motto,
      visits: r.visits, itemCount: r.item_count, stock: r.stock,
    }));
    const own = await get('SELECT * FROM player_shops WHERE user_id = $1', [req.userId]);
    const mine = own ? { name: own.name, motto: own.motto, visits: own.visits, items: await shopItems(req.userId) } : null;
    res.json({ mine, shops, inventory: await shopInventory(req.userId) });
  }));

  app.get('/api/world/shops/view', auth, safe(async (req, res) => {
    const name = String(req.query.user || '').trim().toLowerCase();
    const u = await get('SELECT id, username FROM users WHERE username_lc = $1', [name]);
    if (!u) return bad(res, 'No shop owner has that name.');
    const shop = await get('SELECT * FROM player_shops WHERE user_id = $1', [u.id]);
    if (!shop) return bad(res, `${u.username} has not opened a shop.`);
    if (u.id !== req.userId) await run('UPDATE player_shops SET visits = visits + 1 WHERE user_id = $1', [u.id]);
    res.json({
      shop: { userId: u.id, ownerName: u.username, name: shop.name, motto: shop.motto, visits: shop.visits + (u.id === req.userId ? 0 : 1) },
      items: await shopItems(u.id), mine: u.id === req.userId,
    });
  }));

  app.post('/api/world/shops/open', auth, safe(async (req, res) => {
    const name = clean(req.body.name, 30);
    const motto = clean(req.body.motto, 100);
    if (name.length < 3) return bad(res, 'Shop names need at least 3 characters.');
    const t = now();
    await transaction(async () => {
      await run(`INSERT INTO player_shops (user_id, name, motto, created, updated) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, motto = EXCLUDED.motto, updated = EXCLUDED.updated`,
      [req.userId, name, motto, t, t]);
    });
    res.json({ ok: true, text: `Your shop "${name}" is open.`, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/shops/list', auth, safe(async (req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const qty = clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const price = parseInt(req.body.price, 10);
    const result = await transaction(async () => {
      const shop = await get('SELECT * FROM player_shops WHERE user_id = $1', [req.userId]);
      if (!shop) return { error: 'Open a shop first.' };
      if (!(price >= 1 && price <= 500000000)) return { error: 'Enter a valid price.' };
      const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
      if (!row || row.equipped) return { error: 'You cannot sell that item.' };
      const def = seed.ITEMS[row.item_id];
      if (!def) return { error: 'Unknown item.' };
      if (def.relic) return { error: 'Relic weapons cannot be put in a shop.' };
      if (def.kind === 'mount') return { error: 'Mounts cannot be put in a shop.' };
      if (def.kind === 'map') return { error: 'Dungeon maps go on the Market, not in a shop.' };
      const take = Math.min(qty, row.qty);
      if (take < 1) return { error: 'Nothing to list.' };
      const removed = await removeInvId(req.userId, invId, take);
      if (!removed) return { error: 'Item not found.' };
      await run('INSERT INTO player_shop_items (user_id, item_id, qty, price, rarity, upgrade, created) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [req.userId, row.item_id, take, price, row.rarity || 0, row.upgrade || 0, now()]);
      await run('UPDATE player_shops SET updated = $1 WHERE user_id = $2', [now(), req.userId]);
      return { ok: true, text: `Listed ${take} x ${def.name} for ${fmt(price)}c each.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/shops/unlist', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const result = await transaction(async () => {
      const row = await get('SELECT * FROM player_shop_items WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.userId]);
      if (!row) return { error: 'Shop listing not found.' };
      await addItem(req.userId, row.item_id, row.qty, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
      await run('DELETE FROM player_shop_items WHERE id = $1', [id]);
      return { ok: true, text: `Removed ${seed.ITEMS[row.item_id]?.name || row.item_id} from your shop.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/shops/buy', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const qty = clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const result = await transaction(async () => {
      const row = await get('SELECT * FROM player_shop_items WHERE id = $1 FOR UPDATE', [id]);
      if (!row) return { error: 'That item is no longer for sale.' };
      if (row.user_id === req.userId) return { error: 'You cannot buy from your own shop.' };
      const def = seed.ITEMS[row.item_id];
      if (!def) return { error: 'Unknown item.' };
      const take = Math.min(qty, row.qty);
      const cost = row.price * take;
      const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!char) return { error: 'No character.' };
      if (char.gold < cost) return { error: `That costs ${fmt(cost)}c Crowns.` };
      if (def.kind === 'gear' && def.cls && def.cls !== char.class) return { error: `That gear is for ${def.cls} only.` };
      await setLedgerContext({ source: 'Player shop purchase', actorId: req.userId, actorName: await usernameOf(req.userId), targetId: row.user_id, targetName: await usernameOf(row.user_id), note: `${take} x ${def.name}` });
      await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [cost, req.userId]);
      const sellerCut = Math.floor(cost * 0.95);
      if (await getChar(row.user_id)) await addGold(row.user_id, sellerCut);
      await addItem(req.userId, row.item_id, take, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
      if (row.qty <= take) await run('DELETE FROM player_shop_items WHERE id = $1', [id]);
      else await run('UPDATE player_shop_items SET qty = qty - $1 WHERE id = $2', [take, id]);
      await run('INSERT INTO shop_sales (seller, buyer, item_id, qty, price, total, created) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [row.user_id, req.userId, row.item_id, take, row.price, cost, now()]);
      await bump(row.user_id, 'shops_sold', take);
      await bump(row.user_id, 'market_trades', 1);
      await bump(req.userId, 'market_trades', 1);
      await log(row.user_id, `Shop sale: ${take} x ${def.name} for ${fmt(cost)}c.`);
      return { ok: true, text: `You buy ${take} x ${def.name} for ${fmt(cost)}c.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  /* ----------------------------- market desk ---------------------------- */
  app.get('/api/world/marketdesk', auth, safe(async (req, res) => {
    const orders = await all('SELECT * FROM market_buy_orders WHERE expires > $1 ORDER BY price DESC, id DESC LIMIT 150', [now()]);
    const lows = await lowestSellMap();
    const buys = await highestBuyMap();
    const buyOrders = orders.map(r => ({
      id: r.id, userId: r.user_id, username: r.username, itemId: r.item_id, name: marketName(r.item_id),
      qty: r.qty, price: r.price, created: r.created, expires: r.expires, mine: r.user_id === req.userId,
      lowestSell: lows.get(r.item_id)?.lowest ?? null,
    }));
    const myBuyOrders = (await all('SELECT * FROM market_buy_orders WHERE user_id = $1 AND expires > $2 ORDER BY id DESC', [req.userId, now()]))
      .map(r => ({ id: r.id, itemId: r.item_id, name: marketName(r.item_id), qty: r.qty, price: r.price, expires: r.expires }));
    const lowestSells = [...lows.entries()].map(([itemId, v]) => ({ itemId, name: marketName(itemId), lowest: v.lowest, qty: v.qty }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const watchlist = await watchView(req.userId);
    res.json({
      buyOrders, myBuyOrders, itemOptions: await marketOptions(req.userId),
      history: await marketHistoryView(), watchlist, alerts: watchlist.filter(w => w.alert), lowestSells,
    });
  }));

  app.post('/api/world/marketdesk/buyorder', auth, safe(async (req, res) => {
    const itemId = String(req.body.itemId || '');
    const def = seed.ITEMS[itemId];
    if (!def) return bad(res, 'Pick a valid item.');
    if (def.relic) return bad(res, 'Relic weapons cannot be bought by order.');
    if (def.kind === 'mount') return bad(res, 'Mounts cannot be bought by order.');
    const qty = def.kind === 'gear' ? 1 : clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const price = parseInt(req.body.price, 10);
    if (!(price >= 1 && price <= 500000000)) return bad(res, 'Enter a valid price.');
    const total = qty * price;
    const result = await transaction(async () => {
      const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!char) return { error: 'No character.' };
      if (def.kind === 'gear' && def.cls && def.cls !== char.class) return { error: `That gear is for ${def.cls} only.` };
      if (char.gold < total) return { error: `That buy order needs ${fmt(total)}c Crowns.` };
      await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [total, req.userId]);
      await run('INSERT INTO market_buy_orders (user_id, username, item_id, qty, price, created, expires) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [req.userId, await usernameOf(req.userId), itemId, qty, price, now(), now() + 7 * 86400000]);
      return { ok: true, text: `Buy order placed: ${qty} x ${def.name} at ${fmt(price)}c each.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/marketdesk/fill', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const result = await transaction(async () => {
      const order = await get('SELECT * FROM market_buy_orders WHERE id = $1 AND expires > $2 FOR UPDATE', [id, now()]);
      if (!order) return { error: 'That buy order is gone.' };
      if (order.user_id === req.userId) return { error: 'You cannot fill your own buy order.' };
      const def = seed.ITEMS[order.item_id];
      if (!def) return { error: 'Unknown item.' };
      const want = def.kind === 'gear' ? 1 : clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
      const take = Math.min(want, order.qty);
      if (await countItem(req.userId, order.item_id) < take) return { error: `You do not have ${take} x ${def.name}.` };
      await setLedgerContext({ source: 'Market trade', actorId: req.userId, actorName: await usernameOf(req.userId), targetId: order.user_id, targetName: order.username || await usernameOf(order.user_id), note: `${take} x ${def.name}` });
      if (!await removeItem(req.userId, order.item_id, take)) return { error: 'You could not hand over that item. Unequip it first.' };
      if (!await getChar(order.user_id)) return { error: 'The buyer no longer has a character.' };
      await addItem(order.user_id, order.item_id, take);
      const total = take * order.price;
      await addGold(req.userId, total);
      if (order.qty <= take) await run('DELETE FROM market_buy_orders WHERE id = $1', [id]);
      else await run('UPDATE market_buy_orders SET qty = qty - $1 WHERE id = $2', [take, id]);
      await recordMarketTrade(order.item_id, order.price, take, 'fill');
      await bump(req.userId, 'market_trades', 1);
      await log(order.user_id, `Your buy order for ${def.name} was filled: ${take} for ${fmt(total)}c.`);
      return { ok: true, text: `You fill ${take} x ${def.name} for ${fmt(total)}c Crowns.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/marketdesk/cancel', auth, safe(async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const result = await transaction(async () => {
      const order = await get('SELECT * FROM market_buy_orders WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, req.userId]);
      if (!order) return { error: 'Buy order not found.' };
      const refund = order.qty * order.price;
      await run('DELETE FROM market_buy_orders WHERE id = $1', [id]);
      await addGold(req.userId, refund);
      return { ok: true, text: `Buy order cancelled. ${fmt(refund)}c returned.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/marketdesk/watch', auth, safe(async (req, res) => {
    const itemId = String(req.body.itemId || '');
    if (!seed.ITEMS[itemId]) return bad(res, 'Pick a valid item.');
    const maxPrice = parseInt(req.body.maxPrice, 10);
    if (!Number.isFinite(maxPrice) || maxPrice < 0) return bad(res, 'Enter a valid alert price.');
    if (maxPrice === 0) {
      await run('DELETE FROM market_watch WHERE user_id = $1 AND item_id = $2', [req.userId, itemId]);
      return res.json({ ok: true, text: `Removed price alert for ${marketName(itemId)}.`, state: await stateFor(req.userId) });
    }
    await run(`INSERT INTO market_watch (user_id, item_id, max_price, created) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id, item_id) DO UPDATE SET max_price = EXCLUDED.max_price`, [req.userId, itemId, maxPrice, now()]);
    res.json({ ok: true, text: `Alert set: ${marketName(itemId)} at or below ${fmt(maxPrice)}c.`, state: await stateFor(req.userId) });
  }));

  /* ----------------------------- rare nodes ----------------------------- */
  app.get('/api/world/raregather', auth, safe(async (req, res) => {
    const char0 = await getChar(req.userId);
    await PROF.regenGp(char0);
    const char = await getChar(req.userId);
    const profile = await get('SELECT continent_id FROM world_profiles WHERE user_id = $1', [req.userId]).catch(() => null);
    const selected = profile?.continent_id || '';
    const claims = new Set((await all('SELECT node_key FROM rare_gather_claims WHERE user_id = $1', [req.userId])).map(r => r.node_key));
    const nodes = rareNodeList().map(n => ({
      key: n.key, continentId: n.continentId, continentName: n.continentName,
      prof: n.prof, profName: n.profName, name: n.name, region: n.region,
      tier: n.tier, rareItem: n.rareItem, rareName: n.rareName, ends: n.ends,
      gathered: claims.has(n.key), selected: n.continentId === selected, active: true,
    }));
    res.json({ gp: Number(char.gp == null ? PROF.GP_MAX : char.gp), gpMax: PROF.GP_MAX, cost: PROF.GP_COST, selected, nodes });
  }));

  app.post('/api/world/raregather/gather', auth, safe(async (req, res) => {
    const key = String(req.body.key || '');
    const result = await transaction(async () => {
      const parsed = parseRareKey(key);
      if (!parsed) return { error: 'That rare node is gone.' };
      const { window } = rareWindow();
      if (parsed.window !== window) return { error: 'That rare node has faded. A new one has appeared.' };
      const node = rareNodeList().find(n => n.key === key);
      if (!node) return { error: 'That rare node is gone.' };
      const prof = await get('SELECT continent_id FROM world_profiles WHERE user_id = $1', [req.userId]).catch(() => null);
      const selected = prof?.continent_id || '';
      if (selected !== node.continentId) return { error: `Choose ${CONTINENT_NAMES[node.continentId]} on the world map before gathering there.` };
      const claimed = await get('SELECT 1 AS x FROM rare_gather_claims WHERE user_id = $1 AND node_key = $2', [req.userId, key]);
      if (claimed) return { error: 'You have already gathered from that rare node.' };
      await PROF.regenGp(await getChar(req.userId));
      const char = await getChar(req.userId);
      if (!char) return { error: 'No character.' };
      const gp = Number(char.gp == null ? PROF.GP_MAX : char.gp);
      if (gp < PROF.GP_COST) return { error: `You need ${PROF.GP_COST} gathering points. You have ${gp}.` };
      const tier = PROF.tierForChar(char);
      const matId = `${node.mat}_${tier}`;
      const qtyRare = 1 + (Math.random() < 0.35 ? 1 : 0);
      await run('UPDATE chars SET gp = $1, gp_at = $2 WHERE user_id = $3', [gp - PROF.GP_COST, now(), req.userId]);
      await run('INSERT INTO rare_gather_claims (user_id, node_key, created) VALUES ($1,$2,$3)', [req.userId, key, now()]);
      await addItem(req.userId, matId, 3);
      await addItem(req.userId, node.rareItem, qtyRare);
      const exp = 35 + tier * 8;
      await updateProfExp(req.userId, node.prof, exp);
      await bump(req.userId, 'rare_gathers', 1);
      await log(req.userId, `Rare node: ${node.name} gave 3 x ${materialName(matId)} and ${qtyRare} x ${node.rareName}.`);
      return {
        ok: true,
        text: `You gather 3 x ${materialName(matId)} and ${qtyRare} x ${node.rareName} from ${node.name}.`,
      };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  /* -------------------------- crafting mastery -------------------------- */
  const MASTERY_STEPS = [
    { tier: 1, level: 10, name: 'Apprentice', desc: 'A steady hand.', reward: { gold: 5000, jade: 2 } },
    { tier: 2, level: 25, name: 'Journeyman', desc: 'Fine work.', reward: { gold: 15000, jade: 5 } },
    { tier: 3, level: 50, name: 'Adept', desc: 'Master of the bench.', reward: { gold: 40000, jade: 10 } },
    { tier: 4, level: 75, name: 'Expert', desc: 'Rare skill.', reward: { gold: 120000, jade: 20, item: 'rare_sun_crystal' } },
    { tier: 5, level: 100, name: 'Grandmaster', desc: 'A living legend.', reward: { gold: 300000, jade: 40, item: 'rare_frost_iron' } },
  ];

  function masteryProfList() {
    const defs = { ...PROF.GATHERERS, ...PROF.CRAFTERS };
    return Object.entries(defs).map(([key, def]) => ({ key, name: def.name }));
  }

  async function masterworkRecipes(char) {
    const maxTier = Math.min(9, PROF.tierForChar(char));
    const out = [];
    for (const slot of Object.keys(SLOT_CRAFTER)) {
      const crafterKey = SLOT_CRAFTER[slot];
      const crafterName = CRAFTERS[crafterKey].name;
      for (let tier = 0; tier <= maxTier; tier++) {
        const itemId = seed.gearId(slot, tier, char.class);
        const def = seed.ITEMS[itemId];
        if (!def) continue;
        const reqProf = tier === 0 ? 1 : tier * 10 + 1;
        const rareId = RARE_IDS[tier % RARE_IDS.length];
        const needs = [];
        for (const n of standardNeeds(slot, tier, 1)) {
          needs.push({ ...n, have: await countItem(char.user_id, n.itemId) });
        }
        needs.push({ itemId: rareId, name: RARE_NAMES[rareId], need: 1, have: await countItem(char.user_id, rareId) });
        const pLevel = await profLevel(char.user_id, crafterKey);
        out.push({
          slot, slotLabel: SLOT_LABEL[slot] || slot, tier, itemId, label: `Masterwork ${def.name}`,
          reqProf: crafterKey, reqProfName: crafterName, reqLevel: reqProf, levelReq: seed.TIERS[tier].req,
          needs, canCraft: pLevel >= reqProf && char.level >= seed.TIERS[tier].req && needs.every(n => n.have >= n.need),
        });
      }
    }
    return out;
  }

  app.get('/api/world/mastery', auth, safe(async (req, res) => {
    const char = await getChar(req.userId);
    await PROF.ensureRows(req.userId);
    const professions = [];
    for (const p of masteryProfList()) {
      const row = await get('SELECT level, exp FROM professions WHERE user_id = $1 AND prof = $2', [req.userId, p.key]) || { level: 1, exp: 0 };
      const claimed = new Set((await all('SELECT tier FROM mastery_claims WHERE user_id = $1 AND prof = $2', [req.userId, p.key])).map(r => r.tier));
      const milestones = MASTERY_STEPS.map(m => ({
        ...m, rewardText: `${fmt(m.reward.gold)}c Crowns, ${m.reward.jade} Spiritstone${m.reward.item ? `, 1 x ${RARE_NAMES[m.reward.item]}` : ''}`,
        unlocked: row.level >= m.level, claimed: claimed.has(m.tier),
      }));
      const rank = milestones.filter(m => m.unlocked).length;
      professions.push({
        key: p.key, name: p.name, level: row.level, exp: row.exp, need: PROF.expNeed(row.level), max: PROF.MAX_LEVEL,
        rank, milestones,
      });
    }
    res.json({ professions, recipes: char ? await masterworkRecipes(char) : [] });
  }));

  app.post('/api/world/mastery/claim', auth, safe(async (req, res) => {
    const prof = String(req.body.prof || '');
    const tier = parseInt(req.body.tier, 10);
    const p = masteryProfList().find(x => x.key === prof);
    if (!p) return bad(res, 'Unknown profession.');
    const step = MASTERY_STEPS.find(m => m.tier === tier);
    if (!step) return bad(res, 'Unknown mastery step.');
    const result = await transaction(async () => {
      await PROF.ensureRows(req.userId);
      const level = await profLevel(req.userId, prof);
      if (level < step.level) return { error: `You need ${p.name} level ${step.level}. You are level ${level}.` };
      const existing = await get('SELECT 1 AS x FROM mastery_claims WHERE user_id = $1 AND prof = $2 AND tier = $3', [req.userId, prof, tier]);
      if (existing) return { error: 'You already claimed that mastery reward.' };
      await run('INSERT INTO mastery_claims (user_id, prof, tier, claimed) VALUES ($1,$2,$3,$4)', [req.userId, prof, tier, now()]);
      await addGold(req.userId, step.reward.gold);
      let itemText = '';
      if (await getChar(req.userId)) {
        await run('UPDATE chars SET jade = jade + $1 WHERE user_id = $2', [step.reward.jade, req.userId]);
      }
      if (step.reward.item) {
        await addItem(req.userId, step.reward.item, 1);
        itemText = ` and 1 x ${RARE_NAMES[step.reward.item]}`;
      }
      const line = `${fmt(step.reward.gold)}c Crowns, ${step.reward.jade} Spiritstone${itemText}`;
      return { ok: true, text: `${p.name} ${step.name} reward claimed: ${line}.` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  app.post('/api/world/mastery/craft', auth, safe(async (req, res) => {
    const slot = String(req.body.slot || '');
    const tier = parseInt(req.body.tier, 10);
    if (!SLOT_CRAFTER[slot]) return bad(res, 'Pick a valid gear slot.');
    if (!(tier >= 0 && tier <= 9)) return bad(res, 'Pick gear tier 1 to 10.');
    const result = await transaction(async () => {
      const char = await getChar(req.userId);
      if (!char) return { error: 'No character.' };
      const crafterKey = SLOT_CRAFTER[slot];
      const reqProf = tier === 0 ? 1 : tier * 10 + 1;
      const level = await profLevel(req.userId, crafterKey);
      if (level < reqProf) return { error: `You need ${CRAFTERS[crafterKey].name} level ${reqProf}. You are level ${level}.` };
      if (char.level < seed.TIERS[tier].req) return { error: `You need character level ${seed.TIERS[tier].req} for ${seed.TIERS[tier].name} masterwork gear.` };
      const itemId = seed.gearId(slot, tier, char.class);
      const def = seed.ITEMS[itemId];
      if (!def) return { error: 'No masterwork recipe for your class.' };
      const rareId = RARE_IDS[tier % RARE_IDS.length];
      const needs = [];
      for (const n of standardNeeds(slot, tier, 1)) {
        needs.push({ ...n, have: await countItem(req.userId, n.itemId) });
      }
      needs.push({ itemId: rareId, name: RARE_NAMES[rareId], need: 1, have: await countItem(req.userId, rareId) });
      for (const n of needs) if (n.have < n.need) return { error: `You need ${n.need} x ${n.name}. You have ${n.have}.` };
      for (const n of needs) await removeItem(req.userId, n.itemId, n.need);
      await addItem(req.userId, itemId, 1, { rarity: 3 });
      const exp = 60 + tier * 15;
      await updateProfExp(req.userId, crafterKey, exp);
      await bump(req.userId, 'masterworks', 1);
      await bump(req.userId, 'crafts', 1);
      await log(req.userId, `Masterwork crafted: Radiant ${def.name}.`);
      return { ok: true, text: `You forge Radiant ${def.name}! (+${exp} ${CRAFTERS[crafterKey].name} exp)` };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));

  /* ------------------------------ wardrobe ------------------------------ */
  const WARDROBE_SLOTS = Object.keys(SLOT_LABEL);

  app.get('/api/world/wardrobe', auth, safe(async (req, res) => {
    await syncWardrobe(req.userId);
    const char = await getChar(req.userId);
    const rows = await all('SELECT item_id, unlocked FROM user_wardrobe WHERE user_id = $1', [req.userId]);
    const active = new Map((await all('SELECT slot, item_id FROM wardrobe_looks WHERE user_id = $1', [req.userId])).map(r => [r.slot, r.item_id]));
    const owned = [];
    for (const r of rows) {
      const def = seed.ITEMS[r.item_id];
      if (!def || def.kind !== 'gear') continue;
      owned.push({
        itemId: r.item_id, name: def.name, slot: def.slot, slotLabel: SLOT_LABEL[def.slot] || def.slot,
        rarity: 0, unlocked: true, active: active.get(def.slot) === r.item_id, cls: def.cls || null,
        ownClass: def.cls === char.class,
      });
    }
    owned.sort((a, b) => WARDROBE_SLOTS.indexOf(a.slot) - WARDROBE_SLOTS.indexOf(b.slot) || a.name.localeCompare(b.name));
    const looks = [];
    for (const slot of WARDROBE_SLOTS) {
      const look = await lookFor(req.userId, slot);
      looks.push({ slot, slotLabel: SLOT_LABEL[slot], itemId: look?.itemId || '', name: look?.name || '' });
    }
    res.json({ looks, owned, slots: WARDROBE_SLOTS.map(s => ({ key: s, label: SLOT_LABEL[s] })) });
  }));

  app.post('/api/world/wardrobe/equip', auth, safe(async (req, res) => {
    const char = await getChar(req.userId);
    const slot = String(req.body.slot || '');
    const itemId = String(req.body.itemId || '');
    if (!SLOT_LABEL[slot]) return bad(res, 'Pick a valid gear slot.');
    if (!itemId) {
      await run('DELETE FROM wardrobe_looks WHERE user_id = $1 AND slot = $2', [req.userId, slot]);
      return res.json({ ok: true, text: `Removed the look on ${SLOT_LABEL[slot]}.`, state: await stateFor(req.userId) });
    }
    await syncWardrobe(req.userId);
    const def = seed.ITEMS[itemId];
    if (!def || def.kind !== 'gear' || def.slot !== slot) return bad(res, 'That look does not fit that slot.');
    if (def.cls && char && def.cls !== char.class) return bad(res, `That look is only for ${def.cls} characters.`);
    const unlocked = await get('SELECT 1 AS x FROM user_wardrobe WHERE user_id = $1 AND item_id = $2', [req.userId, itemId]);
    if (!unlocked) return bad(res, 'You have not collected that look yet.');
    await run(`INSERT INTO wardrobe_looks (user_id, slot, item_id, updated) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id, slot) DO UPDATE SET item_id = EXCLUDED.item_id, updated = EXCLUDED.updated`,
    [req.userId, slot, itemId, now()]);
    res.json({ ok: true, text: `Your ${SLOT_LABEL[slot]} now shows the ${def.name} look. Stats do not change.`, state: await stateFor(req.userId) });
  }));

  /* --------------------------- casino tournament ------------------------ */
  app.get('/api/world/casino', auth, safe(async (req, res) => {
    const t = await ensureTournament();
    res.json(await tournamentView(t, req.userId));
  }));

  app.post('/api/world/casino/enter', auth, safe(async (req, res) => {
    const result = await transaction(async () => {
      const t = await ensureTournament();
      const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!char) return { error: 'No character.' };
      const mine = await get('SELECT * FROM casino_entries WHERE tournament_id = $1 AND user_id = $2', [t.id, req.userId]);
      if (mine) return { error: "You already played in today's tournament. Come back tomorrow." };
      if (char.gold < t.buyin) return { error: `The buy-in is ${fmt(t.buyin)}c Crowns.` };
      await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [t.buyin, req.userId]);
      await run('UPDATE casino_tournaments SET prize_pool = prize_pool + $1 WHERE id = $2', [t.buyin, t.id]);
      const seedNum = (Math.floor(Math.random() * 0x7fffffff) ^ t.seed) >>> 0;
      const sim = simulateCasino(seedNum, 3);
      const tNow = await get('SELECT * FROM casino_tournaments WHERE id = $1', [t.id]);
      const uname = await usernameOf(req.userId);
      const info = await run(`INSERT INTO casino_entries (tournament_id, user_id, username, score, detail, npc, prize, created)
        VALUES ($1,$2,$3,$4,$5,0,0,$6) RETURNING id`,
      [t.id, req.userId, uname, sim.score, JSON.stringify(sim.lines), now()]);
      const entries = await all('SELECT id, username, score FROM casino_entries WHERE tournament_id = $1 ORDER BY score DESC, created ASC, id ASC', [t.id]);
      const rank = entries.findIndex(r => r.id === info.lastInsertRowid) + 1;
      const share = rank === 1 ? 0.5 : rank === 2 ? 0.25 : rank === 3 ? 0.1 : 0;
      const prize = share > 0 ? Math.floor(tNow.prize_pool * share) : 0;
      if (prize > 0) {
        await run('UPDATE casino_entries SET prize = $1 WHERE id = $2', [prize, info.lastInsertRowid]);
        await addGold(req.userId, prize);
      }
      await bump(req.userId, 'casino_tournaments', 1);
      const lines = [...sim.lines, `Final score: ${sim.score} — rank ${rank} of ${entries.length}.`];
      if (prize > 0) lines.push(`You win ${fmt(prize)}c Crowns from the prize pool!`);
      else lines.push('No prize this time. Try again tomorrow.');
      await log(req.userId, `Casino tournament ${t.name}: score ${sim.score}, rank ${rank}, prize ${fmt(prize)}c.`);
      return {
        ok: true, text: lines.join(' '), lines, score: sim.score, rank, win: prize,
        tournament: await tournamentView(tNow, req.userId),
      };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ...result, state: await stateFor(req.userId) });
  }));
}

module.exports = {
  register, socketBonuses, lookFor, recordMarketTrade,
  GEM_INFO, RARE_ITEMS, maxSockets,
};
