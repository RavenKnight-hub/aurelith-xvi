'use strict';
// Async Postgres port of server/gc.js. The SQLite module stays in server/.
// Grand Companies: three orders, twelve ranks, Company Seals, a quartermaster
// and gear delivery. Each order gives one useful bonus.
const { get, all, run, transaction, getChar, addItem, removeInvId, seed, now } = require('./db');
const MD = require('../mountdata');
const GC_DATA = require('../gcdata');
const TITLES = require('./titles');

const COMPANIES = GC_DATA.COMPANIES;
const BY_KEY = GC_DATA.BY_KEY;
const RANKS = GC_DATA.RANKS;
const NEED = [2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 12000, 14000, 16000];
const MAX = [10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 80000, 90000, 90000];

const DELIVER_RANK = 6;
const CHANGE_RANK = 8;
const CHANGE_COST = 50000;
const MAX_MEMBERS = 512;

async function memberCount(company) {
  return (await get('SELECT COUNT(*)::int AS n FROM gc_members WHERE company = $1', [company])).n;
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

async function rowOf(userId, company) {
  return await get('SELECT * FROM gc_members WHERE user_id = $1 AND company = $2', [userId, company]) || null;
}

async function mine(userId) {
  const char = await getChar(userId);
  if (!char || !char.gc) return null;
  const row = await rowOf(userId, char.gc);
  if (!row) return null;
  return { ...row, company: char.gc, def: BY_KEY[char.gc] };
}

async function addSeals(userId, amount) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char || !char.gc) return;
    const row = await get('SELECT * FROM gc_members WHERE user_id = $1 AND company = $2 FOR UPDATE', [userId, char.gc]);
    if (!row) return;
    let seals = Math.min(MAX[row.rank], row.seals + Math.max(0, Math.round(amount)));
    let rank = row.rank;
    while (rank < RANKS.length - 1 && seals >= NEED[rank]) rank++;
    await run('UPDATE gc_members SET seals = $1, rank = $2 WHERE user_id = $3 AND company = $4',
      [seals, rank, userId, char.gc]);
    if (rank === RANKS.length - 1 && !char.title) {
      await run('UPDATE chars SET title = $1 WHERE user_id = $2', ['Grand Champion', userId]);
    }
    await TITLES.check(userId);
  });
}

async function bonus(userId, effect) {
  const m = await mine(userId);
  if (!m) return 0;
  return m.def.effect === effect ? 1 : 0;
}

async function join(userId, key) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return { error: 'No character.' };
    if (char.gc) return { error: 'You already serve an order.' };
    if (!BY_KEY[key]) return { error: 'No such order.' };
    if (await memberCount(key) >= MAX_MEMBERS) return { error: `That order is full. It has ${MAX_MEMBERS} members.` };
    await run('INSERT INTO gc_members (user_id,company,rank,seals,joined) VALUES ($1,$2,0,0,$3)', [userId, key, now()]);
    await run('UPDATE chars SET gc = $1 WHERE user_id = $2', [key, userId]);
    return { ok: true };
  });
}

async function change(userId, key) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char || !char.gc) return { error: 'Join an order first.' };
    if (key === char.gc) return { error: 'You already serve that order.' };
    if (!BY_KEY[key]) return { error: 'No such order.' };
    const current = await rowOf(userId, char.gc);
    if (!current || current.rank < CHANGE_RANK) return { error: `You must reach ${RANKS[CHANGE_RANK]} to change order.` };
    if (await memberCount(key) >= MAX_MEMBERS) return { error: `That order is full. It has ${MAX_MEMBERS} members.` };
    const changes = char.gc_changes || 0;
    const cost = changes === 0 ? 0 : CHANGE_COST;
    if (char.gold < cost) return { error: `That change costs ${(cost / 1e6).toFixed(2)}p Crowns.` };
    if (!await rowOf(userId, key)) {
      await run('INSERT INTO gc_members (user_id,company,rank,seals,joined) VALUES ($1,$2,0,0,$3)', [userId, key, now()]);
    }
    await run('UPDATE chars SET gc = $1, gold = gold - $2, gc_changes = $3 WHERE user_id = $4',
      [key, cost, changes + 1, userId]);
    return { ok: true, cost };
  });
}

async function buy(userId, itemId) {
  return transaction(async () => {
    await get('SELECT 1 AS x FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    const m = await mine(userId);
    if (!m) return { error: 'Join an order first.' };
    const item = stockFor(m.company).find(s => s.id === itemId);
    if (!item) return { error: 'The quartermaster does not sell that.' };
    const member = await get('SELECT * FROM gc_members WHERE user_id = $1 AND company = $2 FOR UPDATE', [userId, m.company]);
    if (!member) return { error: 'Join an order first.' };
    const rank = member.rank;
    const seals = member.seals;
    if (rank < item.rank) return { error: `${RANKS[item.rank]} rank is needed for that.` };
    if (seals < item.price) return { error: `That costs ${item.price} seals.` };
    if (item.kind === 'mount' && await get('SELECT 1 AS x FROM items WHERE owner = $1 AND item_id = $2 LIMIT 1', [userId, item.id])) {
      return { error: 'You already own that mount.' };
    }
    await run('UPDATE gc_members SET seals = seals - $1 WHERE user_id = $2 AND company = $3',
      [item.price, userId, m.company]);
    await addItem(userId, item.id);
    return { ok: true };
  });
}

async function deliver(userId, invId) {
  return transaction(async () => {
    await get('SELECT 1 AS x FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    const m = await mine(userId);
    if (!m) return { error: 'Join an order first.' };
    if (m.rank < DELIVER_RANK) return { error: `Gear delivery unlocks at ${RANKS[DELIVER_RANK]}.` };
    const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, userId]);
    if (!row) return { error: 'Item not found.' };
    if (row.equipped) return { error: 'Unequip that first.' };
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') return { error: 'Only gear can be delivered.' };
    const seals = Math.round(10 + (def.reqLevel || 1) * 4 + (row.rarity || 0) * 60 + (row.upgrade || 0) * 15);
    await removeInvId(userId, invId, 1);
    await addSeals(userId, seals);
    return { ok: true, seals };
  });
}

async function view(userId) {
  const m = await mine(userId);
  const char = await getChar(userId);
  const companies = [];
  for (const c of COMPANIES) {
    const members = await memberCount(c.key);
    companies.push({
      ...c,
      served: !!await rowOf(userId, c.key),
      current: !!char && char.gc === c.key,
      members,
      full: members >= MAX_MEMBERS,
    });
  }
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

module.exports = {
  COMPANIES, RANKS, NEED, BY_KEY, MAX_MEMBERS, memberCount, addSeals, bonus,
  join, change, buy, deliver, view, mine,
};
