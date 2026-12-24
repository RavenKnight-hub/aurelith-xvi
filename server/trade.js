'use strict';
// World trade systems: commissions, gem sockets, player shops, market desk,
// rare gathering nodes, crafting mastery, wardrobe and casino tournaments.
const { db, getChar, addItem, removeItem, countItem, removeInvId, log, now, seed, setLedgerContext } = require('./db');
const PROF = require('./professions');

// The game module is loaded lazily so game.js can also require this module for
// socket bonuses without a circular-load problem.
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
// Combining 10 of one tier makes one of the next tier. Risky upgrades destroy all used gemstones on failure.
const GEM_UPGRADES = [
  { from: 'gem', to: 'gem_t2', need: 10, chance: 1 },
  { from: 'gem_t2', to: 'gem_t3', need: 10, chance: 0.5, destroys: true },
  { from: 'jade', to: 'jade_t2', need: 10, chance: 1 },
  { from: 'jade_t2', to: 'jade_t3', need: 10, chance: 0.5, destroys: true },
];
const SOCKET_STATS = ['strength', 'dexterity', 'vitality', 'intelligence', 'mind', 'vigor', 'might', 'ward', 'precision', 'fleetness', 'attack', 'defence', 'health', 'speed'];

// Rare materials used by masterwork crafting, commissions and treasure.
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

// --- schema -----------------------------------------------------------------
db.exec(`
CREATE TABLE IF NOT EXISTS world_stats (
  user_id INTEGER NOT NULL,
  stat TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, stat)
);
CREATE TABLE IF NOT EXISTS commissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester INTEGER NOT NULL,
  requester_name TEXT NOT NULL,
  crafter INTEGER,
  crafter_name TEXT,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  label TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  batches INTEGER NOT NULL DEFAULT 1,
  reward INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  cls TEXT NOT NULL DEFAULT '',
  slot TEXT NOT NULL DEFAULT '',
  tier INTEGER NOT NULL DEFAULT 0,
  potion TEXT NOT NULL DEFAULT '',
  req_prof TEXT NOT NULL DEFAULT '',
  req_level INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',
  created INTEGER NOT NULL,
  claimed INTEGER,
  done INTEGER,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS commissions_status ON commissions (status, expires);
CREATE TABLE IF NOT EXISTS item_sockets (
  inv_id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  gems TEXT NOT NULL DEFAULT '[]',
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS player_shops (
  user_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  motto TEXT NOT NULL DEFAULT '',
  visits INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS player_shop_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  price INTEGER NOT NULL,
  rarity INTEGER NOT NULL DEFAULT 0,
  upgrade INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS player_shop_items_shop ON player_shop_items (user_id, id DESC);
CREATE TABLE IF NOT EXISTS shop_sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller INTEGER NOT NULL,
  buyer INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  price INTEGER NOT NULL,
  total INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS market_buy_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  item_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  price INTEGER NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS market_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  price INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'sell',
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS market_history_item ON market_history (item_id, id DESC);
CREATE TABLE IF NOT EXISTS market_watch (
  user_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  max_price INTEGER NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS rare_gather_claims (
  user_id INTEGER NOT NULL,
  node_key TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, node_key)
);
CREATE TABLE IF NOT EXISTS mastery_claims (
  user_id INTEGER NOT NULL,
  prof TEXT NOT NULL,
  tier INTEGER NOT NULL,
  claimed INTEGER NOT NULL,
  PRIMARY KEY (user_id, prof, tier)
);
CREATE TABLE IF NOT EXISTS user_wardrobe (
  user_id INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  unlocked INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS wardrobe_looks (
  user_id INTEGER NOT NULL,
  slot TEXT NOT NULL,
  item_id TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, slot)
);
CREATE TABLE IF NOT EXISTS casino_tournaments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  theme TEXT NOT NULL,
  buyin INTEGER NOT NULL,
  prize_pool INTEGER NOT NULL,
  seed INTEGER NOT NULL,
  created INTEGER NOT NULL,
  ends INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS casino_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id INTEGER NOT NULL,
  user_id INTEGER,
  username TEXT NOT NULL,
  score INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT '[]',
  npc INTEGER NOT NULL DEFAULT 0,
  prize INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS casino_entries_t ON casino_entries (tournament_id, score DESC);
`);

// --- shared helpers ---------------------------------------------------------
const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const localClean = (s, max = 80) => String(s ?? '').trim().slice(0, max);

function bump(userId, stat, n = 1) {
  db.prepare(`INSERT INTO world_stats (user_id, stat, value) VALUES (?, ?, ?)
    ON CONFLICT(user_id, stat) DO UPDATE SET value = value + excluded.value`).run(userId, stat, n);
  try { require('./world').checkMilestones(userId); } catch { /* milestones optional */ }
}

function usernameOf(userId) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return u ? u.username : 'Unknown';
}

function grantExp(userId, amount) {
  if (!(amount > 0)) return;
  const char = getChar(userId);
  if (!char) return;
  game().addExp(char, Math.round(amount));
}

function updateProfExp(userId, key, amount) {
  const t = now();
  db.prepare('INSERT OR IGNORE INTO professions (user_id, prof, level, exp, updated) VALUES (?, ?, 1, 0, ?)').run(userId, key, t);
  const row = db.prepare('SELECT * FROM professions WHERE user_id = ? AND prof = ?').get(userId, key);
  if (!row) return;
  let level = row.level;
  let exp = row.exp + Math.max(0, Math.round(amount));
  while (level < PROF.MAX_LEVEL && exp >= PROF.expNeed(level)) { exp -= PROF.expNeed(level); level++; }
  if (level >= PROF.MAX_LEVEL) exp = 0;
  db.prepare('UPDATE professions SET level = ?, exp = ?, updated = ? WHERE user_id = ? AND prof = ?').run(level, exp, now(), userId, key);
  return level;
}

function profLevel(userId, key) {
  const row = db.prepare('SELECT level FROM professions WHERE user_id = ? AND prof = ?').get(userId, key);
  return row ? row.level : 1;
}

function addGold(userId, amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  if (n > 0) db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(n, userId);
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

function socketBonuses(userId) {
  const out = Object.fromEntries(SOCKET_STATS.map(k => [k, 0]));
  const rows = db.prepare(`SELECT s.gems FROM item_sockets s JOIN items i ON i.id = s.inv_id
    WHERE s.user_id = ? AND i.owner = ? AND i.equipped = 1`).all(userId, userId);
  for (const row of rows) {
    for (const gem of parse(row.gems, [])) {
      const info = GEM_INFO[gem];
      if (!info) continue;
      for (const [stat, value] of Object.entries(info.bonuses)) out[stat] = (out[stat] || 0) + value;
    }
  }
  return out;
}

function lookFor(userId, slot) {
  const row = db.prepare('SELECT item_id FROM wardrobe_looks WHERE user_id = ? AND slot = ?').get(userId, slot);
  if (!row) return null;
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return null;
  return { itemId: row.item_id, name: def.name };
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

function commissionNeeds(row) {
  if (row.kind === 'potion') {
    const p = potionDef(row.potion);
    if (!p) return [];
    return Object.entries(p.needs).map(([kind, need]) => {
      const id = `${kind}_${row.tier}`;
      return { itemId: id, name: materialName(id), need: need * row.batches, have: countItem(row.requester, id) };
    });
  }
  return standardNeeds(row.slot, row.tier, row.batches).map(n => ({ ...n, have: countItem(row.requester, n.itemId) }));
}

// Needs are always checked against the crafter's inventory when delivering.
function needsForCrafter(row, userId) {
  if (row.kind === 'potion') {
    const p = potionDef(row.potion);
    if (!p) return [];
    return Object.entries(p.needs).map(([kind, need]) => {
      const id = `${kind}_${row.tier}`;
      return { itemId: id, name: materialName(id), need: need * row.batches, have: countItem(userId, id) };
    });
  }
  return standardNeeds(row.slot, row.tier, row.batches).map(n => ({ ...n, have: countItem(userId, n.itemId) }));
}

function commissionView(row, userId) {
  const needs = userId === row.crafter ? needsForCrafter(row, userId) : needsForCrafter(row, userId);
  const matsOk = needs.every(n => n.have >= n.need);
  const pLevel = userId === row.crafter ? profLevel(userId, row.req_prof) : profLevel(userId, row.req_prof);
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

function sweepCommissions() {
  const expired = db.prepare("SELECT * FROM commissions WHERE status IN ('open','claimed') AND expires <= ?").all(now());
  for (const row of expired) {
    db.prepare("UPDATE commissions SET status = 'expired', done = ? WHERE id = ?").run(now(), row.id);
    if (getChar(row.requester)) addGold(row.requester, row.reward);
    log(row.requester, `Commission expired and its ${fmt(row.reward)}c reward was returned: ${row.label}.`);
    if (row.crafter) log(row.crafter, `Commission expired: ${row.label}.`);
  }
}

function commissionRecipes(char) {
  const recipes = [];
  for (const slot of Object.keys(SLOT_CRAFTER)) {
    const crafterKey = SLOT_CRAFTER[slot];
    for (let tier = 0; tier < 10; tier++) {
      const itemId = seed.gearId(slot, tier, char.class);
      const def = seed.ITEMS[itemId];
      if (!def) continue;
      recipes.push({
        kind: 'gear', slot, tier, itemId, label: def.name, qty: 1, batches: 1,
        reqProf: crafterKey, reqProfName: CRAFTERS[crafterKey].name,
        reqLevel: tier === 0 ? 1 : tier * 10 + 1,
        levelReq: seed.TIERS[tier].req,
        needs: standardNeeds(slot, tier, 1).map(n => ({ ...n, have: countItem(char.user_id, n.itemId) })),
      });
    }
  }
  for (const p of PROF.POTIONS || []) {
    const def = seed.ITEMS[p.out];
    if (!def) continue;
    recipes.push({
      kind: 'potion', potion: p.key, itemId: p.out, label: `${def.name} x${p.qty}`, qty: p.qty, batches: 1,
      reqProf: 'alchemist', reqProfName: 'Alchemist', reqLevel: p.req, levelReq: 1, tier: p.tier,
      needs: Object.entries(p.needs).map(([kind, need]) => {
        const id = `${kind}_${p.tier}`;
        return { itemId: id, name: materialName(id), need, have: countItem(char.user_id, id) };
      }),
    });
  }
  return recipes;
}

function professionLevels(userId) {
  const rows = db.prepare('SELECT prof, level, exp FROM professions WHERE user_id = ?').all(userId);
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
function syncWardrobe(userId) {
  const rows = db.prepare(`SELECT DISTINCT item_id FROM items WHERE owner = ?`).all(userId);
  const ins = db.prepare('INSERT OR IGNORE INTO user_wardrobe (user_id, item_id, unlocked) VALUES (?, ?, ?)');
  for (const r of rows) {
    const def = seed.ITEMS[r.item_id];
    if (def && def.kind === 'gear') ins.run(userId, r.item_id, now());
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

function ensureTournament(at = now()) {
  const key = dayKey(at);
  let t = db.prepare('SELECT * FROM casino_tournaments WHERE day_key = ?').get(key);
  if (t) return t;
  const seedNum = hashSeed(`casino:${key}`);
  const rng = rngFrom(seedNum);
  const name = CASINO_THEMES[seedNum % CASINO_THEMES.length];
  const created = at;
  const ends = dayEnds(key);
  const info = db.prepare(`INSERT INTO casino_tournaments (day_key, name, theme, buyin, prize_pool, seed, created, ends)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(key, name, name, 500, 10000, seedNum, created, ends);
  t = db.prepare('SELECT * FROM casino_tournaments WHERE id = ?').get(info.lastInsertRowid);
  // Insert deterministic house players.
  const insEntry = db.prepare(`INSERT INTO casino_entries (tournament_id, user_id, username, score, detail, npc, prize, created)
    VALUES (?, NULL, ?, ?, ?, 1, 0, ?)`);
  CASINO_NPCS.forEach((npcName, i) => {
    const sim = simulateCasino(seedNum + (i + 1) * 7919, 3);
    insEntry.run(t.id, npcName, sim.score, JSON.stringify(sim.lines), created + i + 1);
  });
  return t;
}

function tournamentView(t, userId) {
  const rows = db.prepare(`SELECT * FROM casino_entries WHERE tournament_id = ? ORDER BY score DESC, created ASC, id ASC`).all(t.id);
  const entries = rows.map((r, i) => ({
    rank: i + 1, username: r.username, score: r.score, npc: !!r.npc, prize: r.prize,
    mine: r.user_id === userId, detail: parse(r.detail, []),
  }));
  const mine = rows.find(r => r.user_id === userId);
  const mineRank = mine ? rows.findIndex(r => r.id === mine.id) + 1 : 0;
  const char = getChar(userId);
  return {
    id: t.id, dayKey: t.day_key, name: t.name, theme: t.theme, buyin: t.buyin, prizePool: t.prize_pool,
    ends: t.ends, entries: entries.slice(0, 20),
    myEntry: mine ? { rank: mineRank, score: mine.score, prize: mine.prize, detail: parse(mine.detail, []) } : null,
    canEnter: !mine && !!char && char.gold >= t.buyin,
  };
}

// --- registration -----------------------------------------------------------
function register(app, helpers) {
  const { auth, bad, stateFor } = helpers;
  const clean = helpers.clean || localClean;

  /* ----------------------------- commissions ---------------------------- */
  app.get('/api/world/commissions', auth, (req, res) => {
    sweepCommissions();
    const char = getChar(req.userId);
    const rows = db.prepare('SELECT * FROM commissions ORDER BY id DESC LIMIT 300').all();
    const all = rows.map(r => commissionView(r, req.userId));
    const open = all.filter(r => r.status === 'open' && r.expires > now());
    const mine = all.filter(r => r.mine && r.status !== 'open');
    const myOpen = all.filter(r => r.mine && r.status === 'open');
    const myWork = all.filter(r => r.isCrafter && (r.status === 'claimed' || r.status === 'done'));
    res.json({
      open, mine, myWork, myOpen,
      recipes: commissionRecipes(char),
      professionLevels: professionLevels(req.userId),
    });
  });

  app.post('/api/world/commissions/create', auth, (req, res) => {
    sweepCommissions();
    const char = getChar(req.userId);
    const recipe = recipeForCreate(char, req.body || {});
    if (recipe.error) return bad(res, recipe.error);
    const reward = parseInt(req.body.reward, 10);
    if (!Number.isFinite(reward) || reward < 100 || reward > 10000000) return bad(res, 'Enter a reward from 100 to 10,000,000 Crowns.');
    if (char.gold < reward) return bad(res, 'You cannot afford that reward.');
    const note = clean(req.body.note, 160);
    const t = now();
    db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(reward, req.userId);
    const info = db.prepare(`INSERT INTO commissions
      (requester, requester_name, kind, item_id, label, qty, batches, reward, note, cls, slot, tier, potion, req_prof, req_level, status, created, expires)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?,?)`).run(
      req.userId, usernameOf(req.userId), recipe.kind, recipe.itemId, recipe.label, recipe.qty, recipe.batches,
      reward, note, recipe.cls, recipe.slot, recipe.tier, recipe.potion, recipe.reqProf, recipe.reqLevel,
      t, t + 7 * 86400000,
    );
    res.json({ ok: true, id: info.lastInsertRowid, text: `Commission posted: ${recipe.label} for ${fmt(reward)}c.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/commissions/accept', auth, (req, res) => {
    sweepCommissions();
    const id = parseInt(req.body.id, 10);
    const row = db.prepare('SELECT * FROM commissions WHERE id = ?').get(id);
    if (!row) return bad(res, 'Commission not found.');
    if (row.status !== 'open' || row.expires <= now()) return bad(res, 'That commission is no longer open.');
    if (row.requester === req.userId) return bad(res, 'You cannot accept your own commission.');
    const char = getChar(req.userId);
    const pLevel = profLevel(req.userId, row.req_prof);
    if (pLevel < row.req_level) return bad(res, `You need ${CRAFTERS[row.req_prof]?.name || 'Alchemist'} level ${row.req_level}. You are level ${pLevel}.`);
    db.prepare("UPDATE commissions SET crafter = ?, crafter_name = ?, status = 'claimed', claimed = ? WHERE id = ? AND status = 'open'")
      .run(req.userId, usernameOf(req.userId), now(), id);
    res.json({ ok: true, text: `You accept the commission for ${row.label}. Bring the materials and deliver it.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/commissions/cancel', auth, (req, res) => {
    const id = parseInt(req.body.id, 10);
    const row = db.prepare('SELECT * FROM commissions WHERE id = ?').get(id);
    if (!row) return bad(res, 'Commission not found.');
    if (row.requester !== req.userId) return bad(res, 'Only the requester can cancel that commission.');
    if (row.status !== 'open') return bad(res, 'You can only cancel an open commission.');
    db.prepare("UPDATE commissions SET status = 'cancelled', done = ? WHERE id = ?").run(now(), id);
    addGold(req.userId, row.reward);
    res.json({ ok: true, text: `Commission cancelled. ${fmt(row.reward)}c returned.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/commissions/deliver', auth, (req, res) => {
    const id = parseInt(req.body.id, 10);
    const row = db.prepare('SELECT * FROM commissions WHERE id = ?').get(id);
    if (!row) return bad(res, 'Commission not found.');
    if (row.status !== 'claimed' || row.crafter !== req.userId) return bad(res, 'You have not accepted that commission.');
    if (row.expires <= now()) return bad(res, 'That commission has expired.');
    const pLevel = profLevel(req.userId, row.req_prof);
    if (pLevel < row.req_level) return bad(res, `You need ${CRAFTERS[row.req_prof]?.name || 'Alchemist'} level ${row.req_level}.`);
    const needs = needsForCrafter(row, req.userId);
    for (const n of needs) {
      if (n.have < n.need) return bad(res, `You need ${n.need} x ${n.name}. You have ${n.have}.`);
    }
    if (!getChar(row.requester)) return bad(res, 'The requester no longer has a character.');
    setLedgerContext({ source: 'Commission', actorId: req.userId, actorName: usernameOf(req.userId), targetId: row.requester, targetName: row.requester_name, note: row.label });
    for (const n of needs) removeItem(req.userId, n.itemId, n.need);
    if (row.kind === 'gear') addItem(row.requester, row.item_id, 1);
    else addItem(row.requester, row.item_id, row.qty);
    db.prepare("UPDATE commissions SET status = 'done', done = ? WHERE id = ?").run(now(), id);
    addGold(req.userId, row.reward);
    const exp = 30 + row.tier * 10 + Math.floor(row.req_level / 2);
    updateProfExp(req.userId, row.req_prof, exp);
    bump(req.userId, 'commissions', 1);
    bump(req.userId, 'crafts', 1);
    bump(row.requester, 'commissions', 1);
    addGold(row.requester, 0);
    log(row.requester, `Commission complete: ${row.label} from ${usernameOf(req.userId)}.`);
    log(req.userId, `You delivered ${row.label} and earned ${fmt(row.reward)}c.`);
    res.json({ ok: true, text: `You deliver ${row.label} and earn ${fmt(row.reward)}c Crowns.`, state: stateFor(req.userId) });
  });

  /* ------------------------------ socketing ----------------------------- */
  app.get('/api/world/socketing', auth, (req, res) => {
    const char = getChar(req.userId);
    const items = db.prepare('SELECT * FROM items WHERE owner = ?').all(req.userId);
    const sockRows = db.prepare('SELECT * FROM item_sockets WHERE user_id = ?').all(req.userId);
    const sockMap = new Map(sockRows.map(r => [r.inv_id, parse(r.gems, [])]));
    const gear = [];
    for (const it of items) {
      const def = seed.ITEMS[it.item_id];
      if (!def || def.kind !== 'gear') continue;
      const sockets = sockMap.get(it.id) || [];
      gear.push({
        invId: it.id, itemId: it.item_id, name: (game().itemName ? game().itemName(it) : def.name),
        slot: def.slot, equipped: !!it.equipped, rarity: it.rarity || 0,
        tier: def.tier ?? 0, sockets, max: maxSockets(it.rarity || 0), cls: def.cls || null,
      });
    }
    gear.sort((a, b) => (Number(b.equipped) - Number(a.equipped)) || a.name.localeCompare(b.name));
    const carried = parse(char.gems_json, {});
    for (const key of ITEM_SOCKET_KEYS) carried[key] = countItem(req.userId, key);
    res.json({
      gear, gems: carried,
      gemInfo: Object.fromEntries([...GEM_TYPES, ...ITEM_SOCKET_KEYS].map(k => [k, { key: k, ...GEM_INFO[k] }])),
      upgrades: GEM_UPGRADES.map(u => ({
        from: u.from, to: u.to, fromName: GEM_INFO[u.from].name, toName: GEM_INFO[u.to].name,
        need: u.need, have: countItem(req.userId, u.from), chance: u.chance, destroys: !!u.destroys,
      })),
    });
  });

  app.post('/api/world/socketing/add', auth, (req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const gem = String(req.body.gem || '');
    if (!GEM_INFO[gem]) return bad(res, 'Pick a valid gem.');
    const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, req.userId);
    if (!row) return bad(res, 'Item not found.');
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') return bad(res, 'Only gear can hold sockets.');
    const max = maxSockets(row.rarity || 0);
    const existing = db.prepare('SELECT * FROM item_sockets WHERE inv_id = ? AND user_id = ?').get(invId, req.userId);
    const sockets = existing ? parse(existing.gems, []) : [];
    if (sockets.length >= max) return bad(res, `That item has ${max} socket${max === 1 ? '' : 's'} and they are full.`);
    if (ITEM_SOCKET_KEYS.includes(gem)) {
      if (countItem(req.userId, gem) < 1) return bad(res, `You have no ${GEM_INFO[gem].name}.`);
      removeItem(req.userId, gem, 1);
    } else {
      const char = getChar(req.userId);
      const gems = parse(char.gems_json, {});
      if ((gems[gem] || 0) < 1) return bad(res, `You have no ${GEM_INFO[gem].name}.`);
      gems[gem] -= 1;
      db.prepare('UPDATE chars SET gems_json = ?, gems = MAX(gems - 1, 0) WHERE user_id = ?').run(JSON.stringify(gems), req.userId);
    }
    sockets.push(gem);
    db.prepare(`INSERT INTO item_sockets (inv_id, user_id, gems, updated) VALUES (?, ?, ?, ?)
      ON CONFLICT(inv_id) DO UPDATE SET gems = excluded.gems, updated = excluded.updated`)
      .run(invId, req.userId, JSON.stringify(sockets), now());
    res.json({ ok: true, text: `Set a ${GEM_INFO[gem].name.replace(/s$/, '')} in ${def.name}.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/socketing/remove', auth, (req, res) => {
    const invId = parseInt(req.body.invId, 10);
    const index = parseInt(req.body.index, 10);
    const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, req.userId);
    if (!row) return bad(res, 'Item not found.');
    const existing = db.prepare('SELECT * FROM item_sockets WHERE inv_id = ? AND user_id = ?').get(invId, req.userId);
    const sockets = existing ? parse(existing.gems, []) : [];
    if (!(index >= 0 && index < sockets.length)) return bad(res, 'That socket is empty.');
    const gem = sockets.splice(index, 1)[0];
    if (ITEM_SOCKET_KEYS.includes(gem)) {
      addItem(req.userId, gem, 1);
    } else {
      const char = getChar(req.userId);
      const gems = parse(char.gems_json, {});
      gems[gem] = (gems[gem] || 0) + 1;
      db.prepare('UPDATE chars SET gems_json = ?, gems = gems + 1 WHERE user_id = ?').run(JSON.stringify(gems), req.userId);
    }
    db.prepare('UPDATE item_sockets SET gems = ?, updated = ? WHERE inv_id = ?').run(JSON.stringify(sockets), now(), invId);
    res.json({ ok: true, text: `Removed a ${GEM_INFO[gem].name.replace(/s$/, '')}.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/socketing/upgrade', auth, (req, res) => {
    const from = String(req.body.from || req.body.gem || '');
    const up = GEM_UPGRADES.find(u => u.from === from);
    if (!up) return bad(res, 'That gemstone cannot be upgraded.');
    const have = countItem(req.userId, up.from);
    if (have < up.need) return bad(res, `You need ${up.need} ${GEM_INFO[up.from].name}s. You have ${have}.`);
    removeItem(req.userId, up.from, up.need);
    const success = Math.random() < up.chance;
    if (success) addItem(req.userId, up.to, 1);
    const fromName = GEM_INFO[up.from].name;
    const toName = GEM_INFO[up.to].name;
    const text = success
      ? `You combine ${up.need} ${fromName}s into 1 ${toName}.`
      : `The upgrade fails! All ${up.need} ${fromName}s shatter and are lost.`;
    log(req.userId, text);
    res.json({
      ok: true, success, from: up.from, to: up.to, fromName, toName, need: up.need,
      chance: up.chance, destroys: !!up.destroys, text, state: stateFor(req.userId),
    });
  });

  /* ---------------------------- player shops ---------------------------- */
  function shopItems(userId) {
    return db.prepare('SELECT * FROM player_shop_items WHERE user_id = ? ORDER BY id DESC').all(userId).map(r => {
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

  function shopInventory(userId) {
    return game().inventoryFor(userId).filter(i => !i.equipped && i.kind !== 'mount' && i.qty > 0 && !seed.ITEMS[i.itemId]?.relic && seed.ITEMS[i.itemId]?.kind !== 'map');
  }

  app.get('/api/world/shops', auth, (req, res) => {
    const rows = db.prepare(`SELECT s.*, u.username, (SELECT COUNT(*) FROM player_shop_items i WHERE i.user_id = s.user_id) item_count,
        (SELECT COALESCE(SUM(qty),0) FROM player_shop_items i WHERE i.user_id = s.user_id) stock
      FROM player_shops s JOIN users u ON u.id = s.user_id ORDER BY s.visits DESC, s.updated DESC LIMIT 100`).all();
    const shops = rows.map(r => ({
      userId: r.user_id, username: r.username, name: r.name, motto: r.motto,
      visits: r.visits, itemCount: r.item_count, stock: r.stock,
    }));
    const own = db.prepare('SELECT * FROM player_shops WHERE user_id = ?').get(req.userId);
    const mine = own ? { name: own.name, motto: own.motto, visits: own.visits, items: shopItems(req.userId) } : null;
    res.json({ mine, shops, inventory: shopInventory(req.userId) });
  });

  app.get('/api/world/shops/view', auth, (req, res) => {
    const name = String(req.query.user || '').trim().toLowerCase();
    const u = db.prepare('SELECT id, username FROM users WHERE username_lc = ?').get(name);
    if (!u) return bad(res, 'No shop owner has that name.');
    const shop = db.prepare('SELECT * FROM player_shops WHERE user_id = ?').get(u.id);
    if (!shop) return bad(res, `${u.username} has not opened a shop.`);
    if (u.id !== req.userId) db.prepare('UPDATE player_shops SET visits = visits + 1 WHERE user_id = ?').run(u.id);
    res.json({
      shop: { userId: u.id, ownerName: u.username, name: shop.name, motto: shop.motto, visits: shop.visits + (u.id === req.userId ? 0 : 1) },
      items: shopItems(u.id), mine: u.id === req.userId,
    });
  });

  app.post('/api/world/shops/open', auth, (req, res) => {
    const name = clean(req.body.name, 30);
    const motto = clean(req.body.motto, 100);
    if (name.length < 3) return bad(res, 'Shop names need at least 3 characters.');
    const t = now();
    db.prepare(`INSERT INTO player_shops (user_id, name, motto, created, updated) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, motto = excluded.motto, updated = excluded.updated`)
      .run(req.userId, name, motto, t, t);
    res.json({ ok: true, text: `Your shop "${name}" is open.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/shops/list', auth, (req, res) => {
    const shop = db.prepare('SELECT * FROM player_shops WHERE user_id = ?').get(req.userId);
    if (!shop) return bad(res, 'Open a shop first.');
    const invId = parseInt(req.body.invId, 10);
    const qty = clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const price = parseInt(req.body.price, 10);
    if (!(price >= 1 && price <= 500000000)) return bad(res, 'Enter a valid price.');
    const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, req.userId);
    if (!row || row.equipped) return bad(res, 'You cannot sell that item.');
    const def = seed.ITEMS[row.item_id];
    if (!def) return bad(res, 'Unknown item.');
    if (def.relic) return bad(res, 'Relic weapons cannot be put in a shop.');
    if (def.kind === 'mount') return bad(res, 'Mounts cannot be put in a shop.');
    if (def.kind === 'map') return bad(res, 'Dungeon maps go on the Market, not in a shop.');
    const take = Math.min(qty, row.qty);
    if (take < 1) return bad(res, 'Nothing to list.');
    const removed = removeInvId(req.userId, invId, take);
    if (!removed) return bad(res, 'Item not found.');
    db.prepare('INSERT INTO player_shop_items (user_id, item_id, qty, price, rarity, upgrade, created) VALUES (?,?,?,?,?,?,?)')
      .run(req.userId, row.item_id, take, price, row.rarity || 0, row.upgrade || 0, now());
    db.prepare('UPDATE player_shops SET updated = ? WHERE user_id = ?').run(now(), req.userId);
    res.json({ ok: true, text: `Listed ${take} x ${def.name} for ${fmt(price)}c each.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/shops/unlist', auth, (req, res) => {
    const id = parseInt(req.body.id, 10);
    const row = db.prepare('SELECT * FROM player_shop_items WHERE id = ? AND user_id = ?').get(id, req.userId);
    if (!row) return bad(res, 'Shop listing not found.');
    addItem(req.userId, row.item_id, row.qty, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
    db.prepare('DELETE FROM player_shop_items WHERE id = ?').run(id);
    res.json({ ok: true, text: `Removed ${seed.ITEMS[row.item_id]?.name || row.item_id} from your shop.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/shops/buy', auth, (req, res) => {
    const id = parseInt(req.body.id, 10);
    const qty = clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const row = db.prepare('SELECT * FROM player_shop_items WHERE id = ?').get(id);
    if (!row) return bad(res, 'That item is no longer for sale.');
    if (row.user_id === req.userId) return bad(res, 'You cannot buy from your own shop.');
    const def = seed.ITEMS[row.item_id];
    if (!def) return bad(res, 'Unknown item.');
    const take = Math.min(qty, row.qty);
    const cost = row.price * take;
    const char = getChar(req.userId);
    if (char.gold < cost) return bad(res, `That costs ${fmt(cost)}c Crowns.`);
    if (def.kind === 'gear' && def.cls && def.cls !== char.class) return bad(res, `That gear is for ${def.cls} only.`);
    setLedgerContext({ source: 'Player shop purchase', actorId: req.userId, actorName: usernameOf(req.userId), targetId: row.user_id, targetName: usernameOf(row.user_id), note: `${take} x ${def.name}` });
    db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(cost, req.userId);
    const sellerCut = Math.floor(cost * 0.95);
    if (getChar(row.user_id)) addGold(row.user_id, sellerCut);
    addItem(req.userId, row.item_id, take, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
    if (row.qty <= take) db.prepare('DELETE FROM player_shop_items WHERE id = ?').run(id);
    else db.prepare('UPDATE player_shop_items SET qty = qty - ? WHERE id = ?').run(take, id);
    db.prepare('INSERT INTO shop_sales (seller, buyer, item_id, qty, price, total, created) VALUES (?,?,?,?,?,?,?)')
      .run(row.user_id, req.userId, row.item_id, take, row.price, cost, now());
    bump(row.user_id, 'shops_sold', take);
    bump(row.user_id, 'market_trades', 1);
    bump(req.userId, 'market_trades', 1);
    log(row.user_id, `Shop sale: ${take} x ${def.name} for ${fmt(cost)}c.`);
    res.json({ ok: true, text: `You buy ${take} x ${def.name} for ${fmt(cost)}c.`, state: stateFor(req.userId) });
  });

  /* ----------------------------- market desk ---------------------------- */
  function marketName(itemId) { return seed.ITEMS[itemId]?.name || itemId; }

  function lowestSellMap() {
    const rows = db.prepare(`SELECT item_id, MIN(price) AS low, SUM(qty) AS qty FROM market
      WHERE side = 'sell' AND expires > ? GROUP BY item_id`).all(now());
    return new Map(rows.map(r => [r.item_id, { lowest: r.low, qty: r.qty }]));
  }

  function highestBuyMap() {
    const rows = db.prepare(`SELECT item_id, MAX(price) AS high, SUM(qty) AS qty FROM market_buy_orders
      WHERE expires > ? GROUP BY item_id`).all(now());
    return new Map(rows.map(r => [r.item_id, { highest: r.high, qty: r.qty }]));
  }

  function marketOptions(userId) {
    const ids = new Set();
    for (const inv of shopInventory(userId)) ids.add(inv.itemId);
    for (const id of [...ITEM_SOCKET_KEYS, 'small_heal', 'heal', 'greater_heal', 'hq_small_heal', 'hq_heal', 'hq_greater_heal', 'orb_basic', 'orb_greater', 'orb_master', 'orb_legendary', ...RARE_IDS]) ids.add(id);
    for (let t = 0; t < 10; t++) {
      for (const kind of ['ore', 'herb', 'fish']) {
        for (const id of [`${kind}_${t}`, `hq_${kind}_${t}`]) if (seed.ITEMS[id]) ids.add(id);
      }
      if (seed.ITEMS[`boss_mat_${t}`]) ids.add(`boss_mat_${t}`);
    }
    return [...ids].filter(id => seed.ITEMS[id] && seed.ITEMS[id].kind !== 'mount' && !seed.ITEMS[id].relic).map(id => ({
      itemId: id, name: marketName(id), have: countItem(userId, id),
    })).sort((a, b) => b.have - a.have || a.name.localeCompare(b.name));
  }

  function marketHistoryView() {
    const rows = db.prepare('SELECT item_id, price, qty, kind, created FROM market_history ORDER BY id DESC LIMIT 1000').all();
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

  function watchView(userId) {
    const lows = lowestSellMap();
    const buys = highestBuyMap();
    const rows = db.prepare('SELECT item_id, max_price, created FROM market_watch WHERE user_id = ? ORDER BY created DESC').all(userId);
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

  app.get('/api/world/marketdesk', auth, (req, res) => {
    const orders = db.prepare('SELECT * FROM market_buy_orders WHERE expires > ? ORDER BY price DESC, id DESC LIMIT 150').all(now());
    const lows = lowestSellMap();
    const buys = highestBuyMap();
    const buyOrders = orders.map(r => ({
      id: r.id, userId: r.user_id, username: r.username, itemId: r.item_id, name: marketName(r.item_id),
      qty: r.qty, price: r.price, created: r.created, expires: r.expires, mine: r.user_id === req.userId,
      lowestSell: lows.get(r.item_id)?.lowest ?? null,
    }));
    const myBuyOrders = db.prepare('SELECT * FROM market_buy_orders WHERE user_id = ? AND expires > ? ORDER BY id DESC').all(req.userId, now())
      .map(r => ({ id: r.id, itemId: r.item_id, name: marketName(r.item_id), qty: r.qty, price: r.price, expires: r.expires }));
    const lowestSells = [...lows.entries()].map(([itemId, v]) => ({ itemId, name: marketName(itemId), lowest: v.lowest, qty: v.qty }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const watchlist = watchView(req.userId);
    res.json({
      buyOrders, myBuyOrders, itemOptions: marketOptions(req.userId),
      history: marketHistoryView(), watchlist, alerts: watchlist.filter(w => w.alert), lowestSells,
    });
  });

  app.post('/api/world/marketdesk/buyorder', auth, (req, res) => {
    const itemId = String(req.body.itemId || '');
    const def = seed.ITEMS[itemId];
    if (!def) return bad(res, 'Pick a valid item.');
    if (def.relic) return bad(res, 'Relic weapons cannot be bought by order.');
    if (def.kind === 'mount') return bad(res, 'Mounts cannot be bought by order.');
    const char = getChar(req.userId);
    if (def.kind === 'gear' && def.cls && def.cls !== char.class) return bad(res, `That gear is for ${def.cls} only.`);
    const qty = def.kind === 'gear' ? 1 : clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const price = parseInt(req.body.price, 10);
    if (!(price >= 1 && price <= 500000000)) return bad(res, 'Enter a valid price.');
    const total = qty * price;
    if (char.gold < total) return bad(res, `That buy order needs ${fmt(total)}c Crowns.`);
    db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(total, req.userId);
    db.prepare('INSERT INTO market_buy_orders (user_id, username, item_id, qty, price, created, expires) VALUES (?,?,?,?,?,?,?)')
      .run(req.userId, usernameOf(req.userId), itemId, qty, price, now(), now() + 7 * 86400000);
    res.json({ ok: true, text: `Buy order placed: ${qty} x ${def.name} at ${fmt(price)}c each.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/marketdesk/fill', auth, (req, res) => {
    const id = parseInt(req.body.id, 10);
    const order = db.prepare('SELECT * FROM market_buy_orders WHERE id = ? AND expires > ?').get(id, now());
    if (!order) return bad(res, 'That buy order is gone.');
    if (order.user_id === req.userId) return bad(res, 'You cannot fill your own buy order.');
    const def = seed.ITEMS[order.item_id];
    if (!def) return bad(res, 'Unknown item.');
    const want = def.kind === 'gear' ? 1 : clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
    const take = Math.min(want, order.qty);
    if (countItem(req.userId, order.item_id) < take) return bad(res, `You do not have ${take} x ${def.name}.`);
    setLedgerContext({ source: 'Market trade', actorId: req.userId, actorName: usernameOf(req.userId), targetId: order.user_id, targetName: order.username || usernameOf(order.user_id), note: `${take} x ${def.name}` });
    if (!removeItem(req.userId, order.item_id, take)) return bad(res, 'You could not hand over that item. Unequip it first.');
    if (!getChar(order.user_id)) return bad(res, 'The buyer no longer has a character.');
    addItem(order.user_id, order.item_id, take);
    const total = take * order.price;
    addGold(req.userId, total);
    if (order.qty <= take) db.prepare('DELETE FROM market_buy_orders WHERE id = ?').run(id);
    else db.prepare('UPDATE market_buy_orders SET qty = qty - ? WHERE id = ?').run(take, id);
    recordMarketTrade(order.item_id, order.price, take, 'fill');
    bump(req.userId, 'market_trades', 1);
    log(order.user_id, `Your buy order for ${def.name} was filled: ${take} for ${fmt(total)}c.`);
    res.json({ ok: true, text: `You fill ${take} x ${def.name} for ${fmt(total)}c Crowns.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/marketdesk/cancel', auth, (req, res) => {
    const id = parseInt(req.body.id, 10);
    const order = db.prepare('SELECT * FROM market_buy_orders WHERE id = ? AND user_id = ?').get(id, req.userId);
    if (!order) return bad(res, 'Buy order not found.');
    const refund = order.qty * order.price;
    db.prepare('DELETE FROM market_buy_orders WHERE id = ?').run(id);
    addGold(req.userId, refund);
    res.json({ ok: true, text: `Buy order cancelled. ${fmt(refund)}c returned.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/marketdesk/watch', auth, (req, res) => {
    const itemId = String(req.body.itemId || '');
    if (!seed.ITEMS[itemId]) return bad(res, 'Pick a valid item.');
    const maxPrice = parseInt(req.body.maxPrice, 10);
    if (!Number.isFinite(maxPrice) || maxPrice < 0) return bad(res, 'Enter a valid alert price.');
    if (maxPrice === 0) {
      db.prepare('DELETE FROM market_watch WHERE user_id = ? AND item_id = ?').run(req.userId, itemId);
      return res.json({ ok: true, text: `Removed price alert for ${marketName(itemId)}.`, state: stateFor(req.userId) });
    }
    db.prepare(`INSERT INTO market_watch (user_id, item_id, max_price, created) VALUES (?,?,?,?)
      ON CONFLICT(user_id, item_id) DO UPDATE SET max_price = excluded.max_price`).run(req.userId, itemId, maxPrice, now());
    res.json({ ok: true, text: `Alert set: ${marketName(itemId)} at or below ${fmt(maxPrice)}c.`, state: stateFor(req.userId) });
  });

  /* ----------------------------- rare nodes ----------------------------- */
  app.get('/api/world/raregather', auth, (req, res) => {
    const char0 = getChar(req.userId);
    PROF.regenGp(char0);
    const char = getChar(req.userId);
    const profile = (() => { try { return db.prepare('SELECT continent_id FROM world_profiles WHERE user_id = ?').get(req.userId); } catch { return null; } })();
    const selected = profile?.continent_id || '';
    const claims = new Set(db.prepare('SELECT node_key FROM rare_gather_claims WHERE user_id = ?').all(req.userId).map(r => r.node_key));
    const nodes = rareNodeList().map(n => ({
      key: n.key, continentId: n.continentId, continentName: n.continentName,
      prof: n.prof, profName: n.profName, name: n.name, region: n.region,
      tier: n.tier, rareItem: n.rareItem, rareName: n.rareName, ends: n.ends,
      gathered: claims.has(n.key), selected: n.continentId === selected, active: true,
    }));
    res.json({ gp: Number(char.gp == null ? PROF.GP_MAX : char.gp), gpMax: PROF.GP_MAX, cost: PROF.GP_COST, selected, nodes });
  });

  app.post('/api/world/raregather/gather', auth, (req, res) => {
    const key = String(req.body.key || '');
    const parsed = parseRareKey(key);
    if (!parsed) return bad(res, 'That rare node is gone.');
    const { window } = rareWindow();
    if (parsed.window !== window) return bad(res, 'That rare node has faded. A new one has appeared.');
    const node = rareNodeList().find(n => n.key === key);
    if (!node) return bad(res, 'That rare node is gone.');
    let selected = '';
    try { selected = db.prepare('SELECT continent_id FROM world_profiles WHERE user_id = ?').get(req.userId)?.continent_id || ''; } catch { /* none */ }
    if (selected !== node.continentId) return bad(res, `Choose ${CONTINENT_NAMES[node.continentId]} on the world map before gathering there.`);
    const claimed = db.prepare('SELECT 1 FROM rare_gather_claims WHERE user_id = ? AND node_key = ?').get(req.userId, key);
    if (claimed) return bad(res, 'You have already gathered from that rare node.');
    PROF.regenGp(getChar(req.userId));
    const char = getChar(req.userId);
    const gp = Number(char.gp == null ? PROF.GP_MAX : char.gp);
    if (gp < PROF.GP_COST) return bad(res, `You need ${PROF.GP_COST} gathering points. You have ${gp}.`);
    const tier = PROF.tierForChar(char);
    const matId = `${node.mat}_${tier}`;
    const qtyRare = 1 + (Math.random() < 0.35 ? 1 : 0);
    db.prepare('UPDATE chars SET gp = ?, gp_at = ? WHERE user_id = ?').run(gp - PROF.GP_COST, now(), req.userId);
    db.prepare('INSERT INTO rare_gather_claims (user_id, node_key, created) VALUES (?,?,?)').run(req.userId, key, now());
    addItem(req.userId, matId, 3);
    addItem(req.userId, node.rareItem, qtyRare);
    const exp = 35 + tier * 8;
    updateProfExp(req.userId, node.prof, exp);
    bump(req.userId, 'rare_gathers', 1);
    log(req.userId, `Rare node: ${node.name} gave 3 x ${materialName(matId)} and ${qtyRare} x ${node.rareName}.`);
    res.json({
      ok: true,
      text: `You gather 3 x ${materialName(matId)} and ${qtyRare} x ${node.rareName} from ${node.name}.`,
      state: stateFor(req.userId),
    });
  });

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

  function masterworkRecipes(char) {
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
        const needs = standardNeeds(slot, tier, 1).map(n => ({ ...n, have: countItem(char.user_id, n.itemId) }));
        needs.push({ itemId: rareId, name: RARE_NAMES[rareId], need: 1, have: countItem(char.user_id, rareId) });
        out.push({
          slot, slotLabel: SLOT_LABEL[slot] || slot, tier, itemId, label: `Masterwork ${def.name}`,
          reqProf: crafterKey, reqProfName: crafterName, reqLevel: reqProf, levelReq: seed.TIERS[tier].req,
          needs, canCraft: profLevel(char.user_id, crafterKey) >= reqProf && char.level >= seed.TIERS[tier].req && needs.every(n => n.have >= n.need),
        });
      }
    }
    return out;
  }

  app.get('/api/world/mastery', auth, (req, res) => {
    const char = getChar(req.userId);
    PROF.ensureRows(req.userId);
    const professions = masteryProfList().map(p => {
      const row = db.prepare('SELECT level, exp FROM professions WHERE user_id = ? AND prof = ?').get(req.userId, p.key) || { level: 1, exp: 0 };
      const claimed = new Set(db.prepare('SELECT tier FROM mastery_claims WHERE user_id = ? AND prof = ?').all(req.userId, p.key).map(r => r.tier));
      const milestones = MASTERY_STEPS.map(m => ({
        ...m, rewardText: `${fmt(m.reward.gold)}c Crowns, ${m.reward.jade} Spiritstone${m.reward.item ? `, 1 x ${RARE_NAMES[m.reward.item]}` : ''}`,
        unlocked: row.level >= m.level, claimed: claimed.has(m.tier),
      }));
      const rank = milestones.filter(m => m.unlocked).length;
      return {
        key: p.key, name: p.name, level: row.level, exp: row.exp, need: PROF.expNeed(row.level), max: PROF.MAX_LEVEL,
        rank, milestones,
      };
    });
    res.json({ professions, recipes: masterworkRecipes(char) });
  });

  app.post('/api/world/mastery/claim', auth, (req, res) => {
    const prof = String(req.body.prof || '');
    const tier = parseInt(req.body.tier, 10);
    const p = masteryProfList().find(x => x.key === prof);
    if (!p) return bad(res, 'Unknown profession.');
    const step = MASTERY_STEPS.find(m => m.tier === tier);
    if (!step) return bad(res, 'Unknown mastery step.');
    PROF.ensureRows(req.userId);
    const level = profLevel(req.userId, prof);
    if (level < step.level) return bad(res, `You need ${p.name} level ${step.level}. You are level ${level}.`);
    const existing = db.prepare('SELECT 1 FROM mastery_claims WHERE user_id = ? AND prof = ? AND tier = ?').get(req.userId, prof, tier);
    if (existing) return bad(res, 'You already claimed that mastery reward.');
    db.prepare('INSERT INTO mastery_claims (user_id, prof, tier, claimed) VALUES (?,?,?,?)').run(req.userId, prof, tier, now());
    addGold(req.userId, step.reward.gold);
    const updates = [];
    let jade = step.reward.jade;
    let itemText = '';
    if (getChar(req.userId)) db.prepare('UPDATE chars SET jade = jade + ? WHERE user_id = ?').run(jade, req.userId);
    if (step.reward.item) { addItem(req.userId, step.reward.item, 1); itemText = ` and 1 x ${RARE_NAMES[step.reward.item]}`; }
    updates.push(`${fmt(step.reward.gold)}c Crowns, ${step.reward.jade} Spiritstone${itemText}`);
    res.json({ ok: true, text: `${p.name} ${step.name} reward claimed: ${updates[0]}.`, state: stateFor(req.userId) });
  });

  app.post('/api/world/mastery/craft', auth, (req, res) => {
    const char = getChar(req.userId);
    const slot = String(req.body.slot || '');
    const tier = parseInt(req.body.tier, 10);
    if (!SLOT_CRAFTER[slot]) return bad(res, 'Pick a valid gear slot.');
    if (!(tier >= 0 && tier <= 9)) return bad(res, 'Pick gear tier 1 to 10.');
    const crafterKey = SLOT_CRAFTER[slot];
    const reqProf = tier === 0 ? 1 : tier * 10 + 1;
    const level = profLevel(req.userId, crafterKey);
    if (level < reqProf) return bad(res, `You need ${CRAFTERS[crafterKey].name} level ${reqProf}. You are level ${level}.`);
    if (char.level < seed.TIERS[tier].req) return bad(res, `You need character level ${seed.TIERS[tier].req} for ${seed.TIERS[tier].name} masterwork gear.`);
    const itemId = seed.gearId(slot, tier, char.class);
    const def = seed.ITEMS[itemId];
    if (!def) return bad(res, 'No masterwork recipe for your class.');
    const rareId = RARE_IDS[tier % RARE_IDS.length];
    const needs = standardNeeds(slot, tier, 1).map(n => ({ ...n, have: countItem(req.userId, n.itemId) }));
    needs.push({ itemId: rareId, name: RARE_NAMES[rareId], need: 1, have: countItem(req.userId, rareId) });
    for (const n of needs) if (n.have < n.need) return bad(res, `You need ${n.need} x ${n.name}. You have ${n.have}.`);
    for (const n of needs) removeItem(req.userId, n.itemId, n.need);
    addItem(req.userId, itemId, 1, { rarity: 3 });
    const exp = 60 + tier * 15;
    updateProfExp(req.userId, crafterKey, exp);
    bump(req.userId, 'masterworks', 1);
    bump(req.userId, 'crafts', 1);
    log(req.userId, `Masterwork crafted: Radiant ${def.name}.`);
    res.json({ ok: true, text: `You forge Radiant ${def.name}! (+${exp} ${CRAFTERS[crafterKey].name} exp)`, state: stateFor(req.userId) });
  });

  /* ------------------------------ wardrobe ------------------------------ */
  const WARDROBE_SLOTS = Object.keys(SLOT_LABEL);

  app.get('/api/world/wardrobe', auth, (req, res) => {
    syncWardrobe(req.userId);
    const char = getChar(req.userId);
    const rows = db.prepare('SELECT item_id, unlocked FROM user_wardrobe WHERE user_id = ?').all(req.userId);
    const active = new Map(db.prepare('SELECT slot, item_id FROM wardrobe_looks WHERE user_id = ?').all(req.userId).map(r => [r.slot, r.item_id]));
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
    const looks = WARDROBE_SLOTS.map(slot => {
      const look = lookFor(req.userId, slot);
      return { slot, slotLabel: SLOT_LABEL[slot], itemId: look?.itemId || '', name: look?.name || '' };
    });
    res.json({ looks, owned, slots: WARDROBE_SLOTS.map(s => ({ key: s, label: SLOT_LABEL[s] })) });
  });

  app.post('/api/world/wardrobe/equip', auth, (req, res) => {
    const char = getChar(req.userId);
    const slot = String(req.body.slot || '');
    const itemId = String(req.body.itemId || '');
    if (!SLOT_LABEL[slot]) return bad(res, 'Pick a valid gear slot.');
    if (!itemId) {
      db.prepare('DELETE FROM wardrobe_looks WHERE user_id = ? AND slot = ?').run(req.userId, slot);
      return res.json({ ok: true, text: `Removed the look on ${SLOT_LABEL[slot]}.`, state: stateFor(req.userId) });
    }
    syncWardrobe(req.userId);
    const def = seed.ITEMS[itemId];
    if (!def || def.kind !== 'gear' || def.slot !== slot) return bad(res, 'That look does not fit that slot.');
    if (def.cls && def.cls !== char.class) return bad(res, `That look is only for ${def.cls} characters.`);
    const unlocked = db.prepare('SELECT 1 FROM user_wardrobe WHERE user_id = ? AND item_id = ?').get(req.userId, itemId);
    if (!unlocked) return bad(res, 'You have not collected that look yet.');
    db.prepare(`INSERT INTO wardrobe_looks (user_id, slot, item_id, updated) VALUES (?,?,?,?)
      ON CONFLICT(user_id, slot) DO UPDATE SET item_id = excluded.item_id, updated = excluded.updated`)
      .run(req.userId, slot, itemId, now());
    res.json({ ok: true, text: `Your ${SLOT_LABEL[slot]} now shows the ${def.name} look. Stats do not change.`, state: stateFor(req.userId) });
  });

  /* --------------------------- casino tournament ------------------------ */
  app.get('/api/world/casino', auth, (req, res) => {
    const t = ensureTournament();
    res.json(tournamentView(t, req.userId));
  });

  app.post('/api/world/casino/enter', auth, (req, res) => {
    const t = ensureTournament();
    const char = getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    const mine = db.prepare('SELECT * FROM casino_entries WHERE tournament_id = ? AND user_id = ?').get(t.id, req.userId);
    if (mine) return bad(res, 'You already played in today\'s tournament. Come back tomorrow.');
    if (char.gold < t.buyin) return bad(res, `The buy-in is ${fmt(t.buyin)}c Crowns.`);
    db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(t.buyin, req.userId);
    db.prepare('UPDATE casino_tournaments SET prize_pool = prize_pool + ? WHERE id = ?').run(t.buyin, t.id);
    const seedNum = (Math.floor(Math.random() * 0x7fffffff) ^ t.seed) >>> 0;
    const sim = simulateCasino(seedNum, 3);
    const tNow = db.prepare('SELECT * FROM casino_tournaments WHERE id = ?').get(t.id);
    const uname = usernameOf(req.userId);
    const info = db.prepare(`INSERT INTO casino_entries (tournament_id, user_id, username, score, detail, npc, prize, created)
      VALUES (?,?,?,?,?,0,0,?)`).run(t.id, req.userId, uname, sim.score, JSON.stringify(sim.lines), now());
    const all = db.prepare('SELECT id, username, score FROM casino_entries WHERE tournament_id = ? ORDER BY score DESC, created ASC, id ASC').all(t.id);
    const rank = all.findIndex(r => r.id === info.lastInsertRowid) + 1;
    const share = rank === 1 ? 0.5 : rank === 2 ? 0.25 : rank === 3 ? 0.1 : 0;
    const prize = share > 0 ? Math.floor(tNow.prize_pool * share) : 0;
    if (prize > 0) {
      db.prepare('UPDATE casino_entries SET prize = ? WHERE id = ?').run(prize, info.lastInsertRowid);
      addGold(req.userId, prize);
    }
    bump(req.userId, 'casino_tournaments', 1);
    const lines = [...sim.lines, `Final score: ${sim.score} — rank ${rank} of ${all.length}.`];
    if (prize > 0) lines.push(`You win ${fmt(prize)}c Crowns from the prize pool!`);
    else lines.push('No prize this time. Try again tomorrow.');
    log(req.userId, `Casino tournament ${t.name}: score ${sim.score}, rank ${rank}, prize ${fmt(prize)}c.`);
    res.json({
      ok: true, text: lines.join(' '), lines, score: sim.score, rank, win: prize,
      state: stateFor(req.userId), tournament: tournamentView(tNow, req.userId),
    });
  });
}

// Record a market sale for price history. Called by the normal market routes too.
function recordMarketTrade(itemId, price, qty, kind = 'sell') {
  if (!seed.ITEMS[itemId]) return;
  const p = Math.max(1, Math.round(Number(price) || 0));
  const q = Math.max(1, Math.round(Number(qty) || 0));
  db.prepare('INSERT INTO market_history (item_id, price, qty, kind, created) VALUES (?,?,?,?,?)')
    .run(itemId, p, q, String(kind || 'sell'), now());
}

module.exports = {
  register, socketBonuses, lookFor, recordMarketTrade,
  GEM_INFO, RARE_ITEMS, maxSockets,
};
