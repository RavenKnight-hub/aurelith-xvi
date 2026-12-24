'use strict';
// Monthly Token Chest. Tokens are rare monster drops. They count for one
// calendar month (UTC). At the first request after the next month starts, all
// held Tokens are converted into one chest by count. The chest opens
// automatically and grants resources. More Tokens give a better rarity, from
// Common to Mystic.
const { db, seed, addItem, removeItem, countItem, log } = require('./db');
const G = require('./game');
const now = () => Date.now();
const fmt = G.fmt;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Chest tiers. `min` and `max` are Token counts collected in one month.
const TIERS = [
  {
    key: 'common', name: 'Common', min: 1, max: 2,
    gold: 7500, jade: 10, gems: 2,
    items: [['gem', 2], ['jade', 2]],
  },
  {
    key: 'uncommon', name: 'Uncommon', min: 3, max: 5,
    gold: 20000, jade: 25, gems: 3,
    items: [['gem', 4], ['jade', 3], ['orb_basic', 1]],
  },
  {
    key: 'rare', name: 'Rare', min: 6, max: 9,
    gold: 50000, jade: 60, gems: 5,
    items: [['gem', 6], ['jade', 5], ['orb_basic', 1], ['rare_star_sand', 1], ['rare_moon_silk', 1]],
  },
  {
    key: 'epic', name: 'Epic', min: 10, max: 14,
    gold: 120000, jade: 120, gems: 8,
    items: [['gem', 10], ['jade', 8], ['gem_t2', 1], ['orb_greater', 1], ['rare_star_sand', 2], ['rare_moon_silk', 2], ['rare_dragon_amber', 2]],
  },
  {
    key: 'legendary', name: 'Legendary', min: 15, max: 24,
    gold: 300000, jade: 250, gems: 12,
    items: [['gem', 16], ['jade', 12], ['gem_t2', 2], ['jade_t2', 2], ['orb_master', 1], ['rare_void_pearl', 3], ['rare_sun_crystal', 3], ['rare_dragon_amber', 3]],
  },
  {
    key: 'mystic', name: 'Mystic', min: 25, max: null,
    gold: 750000, jade: 500, gems: 20,
    items: [['gem', 25], ['jade', 20], ['gem_t2', 3], ['jade_t2', 3], ['orb_legendary', 1], ['rare_frost_iron', 5], ['rare_sun_crystal', 5], ['rare_void_pearl', 5]],
  },
];

db.exec(`CREATE TABLE IF NOT EXISTS token_months (
  user_id INTEGER PRIMARY KEY,
  month_key TEXT NOT NULL,
  updated INTEGER NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS token_chests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  month_key TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  rarity TEXT NOT NULL,
  rewards TEXT NOT NULL,
  created INTEGER NOT NULL
)`);

function monthKey(at = now()) {
  const d = new Date(at);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthName(key) {
  const parts = String(key).split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  return `${MONTHS[Math.max(0, Math.min(11, m - 1))]} ${y}`;
}

// The chest opens when the next month starts, at 00:00 UTC on day 1.
function nextResetAt(at = now()) {
  const d = new Date(at);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

function tierFor(tokens) {
  const n = Math.max(0, Math.floor(Number(tokens) || 0));
  if (n < 1) return null;
  return TIERS.find((t) => n >= t.min && (t.max == null || n <= t.max)) || TIERS[TIERS.length - 1];
}

function itemName(id) {
  return seed.ITEMS[id] ? seed.ITEMS[id].name : id;
}

function labelsFor(tier) {
  const out = [];
  if (tier.gold) out.push(`${fmt(tier.gold)} Crowns`);
  if (tier.jade) out.push(`${fmt(tier.jade)} Temple Spiritstone`);
  if (tier.gems) out.push(`${fmt(tier.gems)} pouch gemstone${tier.gems === 1 ? '' : 's'}`);
  for (const [id, qty] of tier.items) out.push(`${fmt(qty)} x ${itemName(id)}`);
  return out;
}

function applyRewards(userId, tier) {
  if (tier.gold) db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(tier.gold, userId);
  if (tier.jade) db.prepare('UPDATE chars SET jade = jade + ? WHERE user_id = ?').run(tier.jade, userId);
  if (tier.gems) G.addGems(userId, tier.gems);
  for (const [id, qty] of tier.items) addItem(userId, id, qty);
}

function chestView(row) {
  return {
    id: row.id,
    monthKey: row.month_key,
    monthName: monthName(row.month_key),
    tokens: row.tokens,
    rarity: row.rarity,
    rewards: row.rewards,
    created: row.created,
  };
}

// Convert the Tokens held from an earlier month into one chest. Safe to call
// on every request: it only acts when the stored month is not the current one.
function settle(userId, at = now()) {
  const cur = monthKey(at);
  const row = db.prepare('SELECT * FROM token_months WHERE user_id = ?').get(userId);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO token_months (user_id, month_key, updated) VALUES (?,?,?)').run(userId, cur, at);
    return null;
  }
  if (row.month_key === cur) return null;
  const oldKey = row.month_key;
  const tokens = countItem(userId, 'token');
  let chest = null;
  db.transaction(() => {
    db.prepare('UPDATE token_months SET month_key = ?, updated = ? WHERE user_id = ?').run(cur, at, userId);
    if (tokens < 1) return;
    const tier = tierFor(tokens);
    if (!tier) return;
    removeItem(userId, 'token', tokens);
    applyRewards(userId, tier);
    const labels = labelsFor(tier);
    const info = db.prepare('INSERT INTO token_chests (user_id, month_key, tokens, rarity, rewards, created) VALUES (?,?,?,?,?,?)')
      .run(userId, oldKey, tokens, tier.name, labels.join(', '), now());
    chest = chestView({
      id: Number(info.lastInsertRowid), month_key: oldKey, tokens, rarity: tier.name,
      rewards: labels.join(', '), created: now(),
    });
    log(userId, `Monthly Token Chest opened: ${tier.name} Token Chest from ${fmt(tokens)} Token${tokens === 1 ? '' : 's'} (${monthName(oldKey)}). Rewards: ${labels.join(', ')}.`);
  })();
  return chest;
}

// Give one Token to a player and post the global find message.
function awardToken(userId) {
  settle(userId);
  addItem(userId, 'token', 1);
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  const name = u ? u.username : 'An adventurer';
  const line = `${name} found a Token! Tokens become a Monthly Token Chest (Common to Mystic).`;
  db.prepare(`INSERT INTO chat (user_id, username, channel, message, created, mount, area_id, target, system, milestone)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(0, 'Realm Watch', 'global', line, now(), '', 0, null, 1, 1);
  db.prepare('DELETE FROM chat WHERE id < (SELECT MAX(id) - 400 FROM chat)').run();
  log(userId, 'Rare find: a Token! Tokens are counted at the start of next month for a Monthly Token Chest.');
  return line;
}

function view(userId, at = now()) {
  const cur = monthKey(at);
  const opened = settle(userId, at);
  const row = db.prepare('SELECT month_key FROM token_months WHERE user_id = ?').get(userId);
  if (!row) db.prepare('INSERT OR IGNORE INTO token_months (user_id, month_key, updated) VALUES (?,?,?)').run(userId, cur, at);
  const count = countItem(userId, 'token');
  const tier = tierFor(count);
  const history = db.prepare('SELECT * FROM token_chests WHERE user_id = ? ORDER BY id DESC LIMIT 6').all(userId).map(chestView);
  return {
    monthKey: cur,
    monthName: monthName(cur),
    count,
    nextResetAt: nextResetAt(at),
    currentTier: tier ? tier.name : null,
    opened: opened || null,
    tiers: TIERS.map((t) => ({
      key: t.key, name: t.name, min: t.min, max: t.max,
      range: t.max == null ? `${t.min}+` : `${t.min}-${t.max}`,
      rewards: labelsFor(t).join(', '),
      current: !!tier && tier.key === t.key,
    })),
    lastChest: history[0] || null,
    history,
  };
}

function register(app, helpers) {
  const { auth } = helpers;
  app.get('/api/tokens', auth, (req, res) => res.json(view(req.userId)));
}

module.exports = {
  register, view, settle, awardToken, tierFor, monthKey, monthName, nextResetAt, labelsFor, TIERS,
};
