'use strict';
// Grand Companies: three orders, twelve ranks, Company Seals, a quartermaster
// and gear delivery. Each order gives one useful bonus.
const { db, getChar, addItem, removeInvId, now } = require('./db');
const MD = require('./mountdata');

const COMPANIES = [
  {
    key: 'tidewatch', name: 'Tidewatch Concord', city: 'Saltreach',
    motto: 'The sea keeps no secrets from us.',
    bonus: 'Crowns from monsters +5%', effect: 'gold',
    mount: 'mount_7', mountName: 'Storm-Eye Whistle',
  },
  {
    key: 'ashfall', name: 'Ashfall Legion', city: 'Emberhall',
    motto: 'We are the wall the fire breaks on.',
    bonus: 'Battle experience +5%', effect: 'exp',
    mount: 'mount_5', mountName: 'Cinder Titan Whistle',
  },
  {
    key: 'thornwood', name: 'Thornwood Wardens', city: 'Thornhollow',
    motto: 'The forest remembers every oath.',
    bonus: 'Potion healing +15%', effect: 'heal',
    mount: 'mount_2', mountName: 'Elder Treant Whistle',
  },
];
const BY_KEY = Object.fromEntries(COMPANIES.map(c => [c.key, c]));

const RANKS = [
  'Recruit', 'Outrider', 'Scout', 'Sentry', 'Sergeant', 'Senior Sergeant',
  'Watch Sergeant', 'Banner Sergeant', 'Lieutenant', 'First Lieutenant', 'Captain', 'Commander',
];
const NEED = [2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 12000, 14000, 16000];
const MAX = [10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 80000, 90000, 90000];

const DELIVER_RANK = 6;
const CHANGE_RANK = 8;
const CHANGE_COST = 50000;
const MAX_MEMBERS = 512;

function memberCount(company) {
  return db.prepare('SELECT COUNT(*) AS n FROM gc_members WHERE company = ?').get(company).n;
}

function stockFor(company) {
  const m = BY_KEY[company];
  const legacy = MD.BY_KEY[m.mount];
  const mounts = MD.MOUNTS
    .filter(x => x.sourceType === 'gc' && x.gcCompany === company)
    .map(x => ({
      id: x.key, name: x.itemName, price: x.price, rank: x.rankReq,
      kind: 'mount', rarityName: x.rarityName, effectText: x.effectText,
    }));
  return [
    { id: 'small_heal', name: 'Minor Healing Draught', price: 50, rank: 0 },
    { id: 'heal', name: 'Healing Draught', price: 150, rank: 0 },
    { id: 'greater_heal', name: 'Greater Healing Draught', price: 400, rank: 2 },
    { id: m.mount, name: m.mountName, price: 5000, rank: 9, kind: 'mount', rarityName: legacy ? legacy.rarityName : '', effectText: legacy ? legacy.effectText : '' },
    { id: 'pet_mastiff', name: 'Company Mastiff Charm', price: 3000, rank: 4 },
    ...mounts,
  ];
}

function rowOf(userId, company) {
  return db.prepare('SELECT * FROM gc_members WHERE user_id = ? AND company = ?').get(userId, company) || null;
}

function mine(userId) {
  const char = getChar(userId);
  if (!char.gc) return null;
  const row = rowOf(userId, char.gc);
  if (!row) return null;
  return { ...row, company: char.gc, def: BY_KEY[char.gc] };
}

function addSeals(userId, amount) {
  const char = getChar(userId);
  if (!char || !char.gc) return;
  const row = rowOf(userId, char.gc);
  if (!row) return;
  let seals = Math.min(MAX[row.rank], row.seals + Math.max(0, Math.round(amount)));
  let rank = row.rank;
  while (rank < RANKS.length - 1 && seals >= NEED[rank]) rank++;
  db.prepare('UPDATE gc_members SET seals = ?, rank = ? WHERE user_id = ? AND company = ?')
    .run(seals, rank, userId, char.gc);
  if (rank === RANKS.length - 1 && !char.title) {
    db.prepare('UPDATE chars SET title = ? WHERE user_id = ?').run('Grand Champion', userId);
  }
  require('./titles').check(userId);
}

function bonus(userId, effect) {
  const m = mine(userId);
  if (!m) return 0;
  return m.def.effect === effect ? 1 : 0;
}

function join(userId, key) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  if (char.gc) return { error: 'You already serve an order.' };
  if (!BY_KEY[key]) return { error: 'No such order.' };
  if (memberCount(key) >= MAX_MEMBERS) return { error: `That order is full. It has ${MAX_MEMBERS} members.` };
  db.prepare('INSERT INTO gc_members (user_id,company,rank,seals,joined) VALUES (?,?,0,0,?)').run(userId, key, now());
  db.prepare('UPDATE chars SET gc = ? WHERE user_id = ?').run(key, userId);
  return { ok: true };
}

function change(userId, key) {
  const char = getChar(userId);
  if (!char.gc) return { error: 'Join an order first.' };
  if (key === char.gc) return { error: 'You already serve that order.' };
  if (!BY_KEY[key]) return { error: 'No such order.' };
  const current = rowOf(userId, char.gc);
  if (!current || current.rank < CHANGE_RANK) return { error: `You must reach ${RANKS[CHANGE_RANK]} to change order.` };
  if (memberCount(key) >= MAX_MEMBERS) return { error: `That order is full. It has ${MAX_MEMBERS} members.` };
  const changes = char.gc_changes || 0;
  const cost = changes === 0 ? 0 : CHANGE_COST;
  if (char.gold < cost) return { error: `That change costs ${(cost / 1e6).toFixed(2)}p Crowns.` };
  if (!rowOf(userId, key)) {
    db.prepare('INSERT INTO gc_members (user_id,company,rank,seals,joined) VALUES (?,?,0,0,?)').run(userId, key, now());
  }
  db.prepare('UPDATE chars SET gc = ?, gold = gold - ?, gc_changes = ? WHERE user_id = ?')
    .run(key, cost, changes + 1, userId);
  return { ok: true, cost };
}

function buy(userId, itemId) {
  const m = mine(userId);
  if (!m) return { error: 'Join an order first.' };
  const item = stockFor(m.company).find(s => s.id === itemId);
  if (!item) return { error: 'The quartermaster does not sell that.' };
  if (m.rank < item.rank) return { error: `${RANKS[item.rank]} rank is needed for that.` };
  if (m.seals < item.price) return { error: `That costs ${item.price} seals.` };
  if (item.kind === 'mount' && db.prepare('SELECT 1 FROM items WHERE owner = ? AND item_id = ? LIMIT 1').get(userId, item.id)) {
    return { error: 'You already own that mount.' };
  }
  db.prepare('UPDATE gc_members SET seals = seals - ? WHERE user_id = ? AND company = ?').run(item.price, userId, m.company);
  addItem(userId, item.id);
  return { ok: true };
}

function deliver(userId, invId) {
  const m = mine(userId);
  if (!m) return { error: 'Join an order first.' };
  if (m.rank < DELIVER_RANK) return { error: `Gear delivery unlocks at ${RANKS[DELIVER_RANK]}.` };
  const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, userId);
  if (!row) return { error: 'Item not found.' };
  if (row.equipped) return { error: 'Unequip that first.' };
  const { ITEMS } = require('./seed');
  const def = ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return { error: 'Only gear can be delivered.' };
  const seals = Math.round(10 + (def.reqLevel || 1) * 4 + (row.rarity || 0) * 60 + (row.upgrade || 0) * 15);
  removeInvId(userId, invId, 1);
  addSeals(userId, seals);
  return { ok: true, seals };
}

function view(userId) {
  const m = mine(userId);
  const char = getChar(userId);
  const companies = COMPANIES.map(c => ({
    ...c,
    served: !!rowOf(userId, c.key),
    current: char.gc === c.key,
    members: memberCount(c.key),
    full: memberCount(c.key) >= MAX_MEMBERS,
  }));
  if (!m) return { companies, mine: null, maxMembers: MAX_MEMBERS };
  return {
    companies,
    mine: {
      key: m.company, name: m.def.name, city: m.def.city, bonus: m.def.bonus, mountName: m.def.mountName,
      rank: m.rank, rankName: RANKS[m.rank], seals: m.seals,
      next: m.rank < RANKS.length - 1 ? NEED[m.rank] : 0,
      max: MAX[m.rank], top: m.rank >= RANKS.length - 1,
      canDeliver: m.rank >= DELIVER_RANK, canChange: m.rank >= CHANGE_RANK,
      title: char.title || null,
    },
    maxMembers: MAX_MEMBERS,
    stock: stockFor(m.company).map(s => ({ ...s, owned: m.seals >= s.price && m.rank >= s.rank })),
    ranks: RANKS.map((name, i) => ({ name, need: NEED[i], max: MAX[i], rank: i })),
    changeCost: (char.gc_changes || 0) === 0 ? 0 : CHANGE_COST,
  };
}

module.exports = { COMPANIES, RANKS, NEED, BY_KEY, MAX_MEMBERS, memberCount, addSeals, bonus, join, change, buy, deliver, view, mine };
