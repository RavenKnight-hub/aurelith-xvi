'use strict';
// Guild projects: shared upgrades that every guild member helps fund.
// Each level gives a small bonus to every member of the guild.
const { db, seed, getChar, removeItem, countItem, log, now } = require('./db');

const MAX_LEVEL = 5;
const PER_LEVEL = 2;
const COSTS = [5000, 12000, 25000, 45000, 80000];

const PROJECTS = [
  {
    key: 'kitchen', name: 'Guild Kitchen', bonusKey: 'gold', bonusLabel: 'Crowns from kills',
    desc: 'A warm kitchen for every member. Each level adds +2% Crowns from monster kills.',
    action: 'Cook a feast for the guild.',
  },
  {
    key: 'library', name: 'Guild Library', bonusKey: 'exp', bonusLabel: 'battle experience',
    desc: 'Old tomes and field notes. Each level adds +2% battle experience for all members.',
    action: 'Stock the library shelves.',
  },
  {
    key: 'shrine', name: 'Guild Shrine', bonusKey: 'attack', bonusLabel: 'attack power',
    desc: 'A quiet shrine for sharpening focus. Each level adds +2% attack power for all members.',
    action: 'Tend the guild shrine.',
  },
  {
    key: 'ward', name: 'Guild Ward', bonusKey: 'health', bonusLabel: 'maximum health',
    desc: 'Protective charms over the guild hall. Each level adds +2% maximum health for all members.',
    action: 'Renew the guild wards.',
  },
];
const BY_KEY = Object.fromEntries(PROJECTS.map((p) => [p.key, p]));
const BY_BONUS = Object.fromEntries(PROJECTS.map((p) => [p.bonusKey, p.key]));

db.exec(`
CREATE TABLE IF NOT EXISTS guild_upgrades (
  guild_id INTEGER NOT NULL,
  project_key TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, project_key)
);
CREATE TABLE IF NOT EXISTS guild_upgrade_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id INTEGER NOT NULL,
  project_key TEXT NOT NULL,
  user_id INTEGER,
  username TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'give',
  amount INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS guild_upgrade_log_guild ON guild_upgrade_log (guild_id, id DESC);
`);

function memberOf(userId) {
  const char = getChar(userId);
  if (!char || !char.guild_id) return { char, guild: null };
  const guild = db.prepare('SELECT * FROM guilds WHERE id = ?').get(char.guild_id) || null;
  return { char, guild };
}

function ensureProjects(guildId) {
  const ins = db.prepare('INSERT OR IGNORE INTO guild_upgrades (guild_id, project_key, points, level, updated) VALUES (?,?,0,0,?)');
  const t = now();
  for (const p of PROJECTS) ins.run(guildId, p.key, t);
}

// Percent bonus for one member. key: 'gold', 'exp', 'attack' or 'health'.
function bonus(userId, key) {
  const projectKey = BY_BONUS[String(key || '')];
  if (!projectKey) return 0;
  const row = db.prepare(`SELECT p.level FROM guild_upgrades p
    JOIN chars c ON c.guild_id = p.guild_id
    WHERE c.user_id = ? AND p.project_key = ?`).get(userId, projectKey);
  if (!row) return 0;
  const level = Math.max(0, Math.min(MAX_LEVEL, Number(row.level) || 0));
  return level * PER_LEVEL;
}

function costFor(level) {
  return level >= MAX_LEVEL ? null : COSTS[level];
}

function bonusText(def, level) {
  return level > 0 ? `+${level * PER_LEVEL}% ${def.bonusLabel}` : `No bonus yet (+0% ${def.bonusLabel})`;
}

function ownedMaterials(userId) {
  const rows = db.prepare(`SELECT item_id, SUM(qty) qty FROM items
    WHERE owner = ? AND equipped = 0 AND qty > 0 GROUP BY item_id`).all(userId);
  const out = [];
  for (const r of rows) {
    const def = seed.ITEMS[r.item_id];
    if (!def || def.kind !== 'material') continue;
    const value = Math.max(1, Math.round(Number(def.price) || 0));
    if (!value) continue;
    out.push({ itemId: r.item_id, name: def.name, qty: Math.round(r.qty), value, points: value });
  }
  out.sort((a, b) => (b.value - a.value) || a.name.localeCompare(b.name));
  return out.slice(0, 40);
}

function view(userId) {
  const { char, guild } = memberOf(userId);
  if (!char) return null;
  if (!guild) {
    return {
      guild: null, projects: [], ownedMaterials: [], log: [],
      message: 'Join a guild to help with guild projects.',
    };
  }
  ensureProjects(guild.id);
  const rows = db.prepare('SELECT * FROM guild_upgrades WHERE guild_id = ?').all(guild.id);
  const byKey = new Map(rows.map((r) => [r.project_key, r]));
  const projects = PROJECTS.map((def) => {
    const row = byKey.get(def.key) || { points: 0, level: 0 };
    const level = Math.max(0, Math.min(MAX_LEVEL, Number(row.level) || 0));
    const points = Math.max(0, Number(row.points) || 0);
    const need = costFor(level);
    const maxed = level >= MAX_LEVEL;
    return {
      key: def.key, name: def.name, desc: def.desc, action: def.action,
      level, maxLevel: MAX_LEVEL, points, need,
      remaining: need === null ? 0 : Math.max(0, need - points),
      ready: !maxed && need !== null && points >= need,
      maxed, nextCost: need,
      bonusNow: level * PER_LEVEL,
      bonusNext: maxed ? level * PER_LEVEL : (level + 1) * PER_LEVEL,
      bonusText: bonusText(def, level),
      nextBonusText: maxed ? 'Maximum level reached.' : bonusText(def, level + 1),
    };
  });
  const logRows = db.prepare('SELECT id, project_key, username, kind, amount, detail, created FROM guild_upgrade_log WHERE guild_id = ? ORDER BY id DESC LIMIT 30').all(guild.id)
    .map((r) => ({
      id: r.id, projectKey: r.project_key,
      projectName: BY_KEY[r.project_key] ? BY_KEY[r.project_key].name : r.project_key,
      username: r.username, kind: r.kind, amount: r.amount, detail: r.detail, created: r.created,
    }));
  return {
    guild: { id: guild.id, name: guild.name, tag: guild.tag, level: guild.level, leader: guild.leader },
    projects,
    ownedMaterials: ownedMaterials(userId),
    log: logRows,
    crowns: char.gold,
    maxLevel: MAX_LEVEL,
    perLevel: PER_LEVEL,
  };
}

function addLog(guildId, projectKey, userId, kind, amount, detail) {
  const user = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  db.prepare('INSERT INTO guild_upgrade_log (guild_id, project_key, user_id, username, kind, amount, detail, created) VALUES (?,?,?,?,?,?,?,?)')
    .run(guildId, projectKey, userId, user ? user.username : 'Member', kind, amount, detail, now());
}

function contribute(userId, body = {}) {
  const { char, guild } = memberOf(userId);
  if (!guild) return { error: 'You must be in a guild to work on guild projects.' };
  const def = BY_KEY[String(body.key || '')];
  if (!def) return { error: 'Pick a guild project.' };
  ensureProjects(guild.id);
  const row = db.prepare('SELECT * FROM guild_upgrades WHERE guild_id = ? AND project_key = ?').get(guild.id, def.key);
  const level = Math.max(0, Math.min(MAX_LEVEL, Number(row.level) || 0));
  if (level >= MAX_LEVEL) return { error: `${def.name} is already at its highest level.` };
  const need = COSTS[level];
  const points = Math.max(0, Number(row.points) || 0);
  const remaining = Math.max(0, need - points);
  if (remaining <= 0) return { error: `${def.name} has all the points it needs. Press Finish project to raise its level.` };

  const gold = Math.floor(Number(body.gold) || 0);
  if (gold < 0) return { error: 'Crowns must be a positive number.' };
  const itemId = String(body.itemId || '');
  const qty = Math.max(1, Math.min(9999, parseInt(body.qty, 10) || 1));

  let itemDef = null;
  if (itemId) {
    itemDef = seed.ITEMS[itemId];
    if (!itemDef || itemDef.kind !== 'material') return { error: 'Only materials can be given to a guild project.' };
  }
  if (gold <= 0 && !itemDef) return { error: 'Give Crowns or materials to the project.' };
  if (gold > 0 && char.gold < gold) return { error: `You do not have ${gold.toLocaleString('en-GB')} Crowns.` };

  let itemPoints = 0;
  if (itemDef) {
    const have = countItem(userId, itemId);
    if (have < qty) return { error: `You need ${qty} x ${itemDef.name}. You have ${have}.` };
    const unit = Math.max(1, Math.round(Number(itemDef.price) || 0));
    itemPoints = unit * qty;
  }
  const added = gold + itemPoints;
  if (added > remaining) {
    return { error: `That is more than ${def.name} needs for this level. It needs ${Math.round(remaining)} more points.` };
  }

  const t = now();
  db.transaction(() => {
    if (gold > 0) db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(gold, userId);
    if (itemDef) removeItem(userId, itemId, qty);
    db.prepare('UPDATE guild_upgrades SET points = points + ?, updated = ? WHERE guild_id = ? AND project_key = ?')
      .run(added, t, guild.id, def.key);
    if (gold > 0) addLog(guild.id, def.key, userId, 'crowns', gold, `${gold.toLocaleString('en-GB')} Crowns`);
    if (itemDef) addLog(guild.id, def.key, userId, 'item', itemPoints, `${qty} x ${itemDef.name}`);
  })();

  const total = Math.min(need, points + added);
  const ready = total >= need;
  const parts = [];
  if (gold > 0) parts.push(`${gold.toLocaleString('en-GB')} Crowns`);
  if (itemDef) parts.push(`${qty} x ${itemDef.name}`);
  const text = `You give ${parts.join(' and ')} to ${def.name}. Progress: ${Math.round(total).toLocaleString('en-GB')}/${need.toLocaleString('en-GB')}.${ready ? ' The project is ready to finish.' : ''}`;
  return { ok: true, text, points: total, need, ready };
}

function complete(userId, body = {}) {
  const { guild } = memberOf(userId);
  if (!guild) return { error: 'You must be in a guild to finish guild projects.' };
  const def = BY_KEY[String(body.key || '')];
  if (!def) return { error: 'Pick a guild project.' };
  ensureProjects(guild.id);
  const row = db.prepare('SELECT * FROM guild_upgrades WHERE guild_id = ? AND project_key = ?').get(guild.id, def.key);
  const level = Math.max(0, Math.min(MAX_LEVEL, Number(row.level) || 0));
  if (level >= MAX_LEVEL) return { error: `${def.name} is already at its highest level.` };
  const need = COSTS[level];
  const points = Math.max(0, Number(row.points) || 0);
  if (points < need) return { error: `${def.name} still needs ${Math.round(need - points).toLocaleString('en-GB')} more points.` };
  const nextLevel = level + 1;
  db.transaction(() => {
    db.prepare('UPDATE guild_upgrades SET level = ?, points = 0, updated = ? WHERE guild_id = ? AND project_key = ?')
      .run(nextLevel, now(), guild.id, def.key);
    addLog(guild.id, def.key, userId, 'finish', nextLevel, `Level ${nextLevel} built`);
  })();
  log(userId, `Guild project finished: ${def.name} is now level ${nextLevel}.`);
  const text = `${def.name} is now level ${nextLevel}. All members gain ${bonusText(def, nextLevel)}.`;
  return { ok: true, text, level: nextLevel };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { console.error('Guild project route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/guildprojects', auth, safe((req, res) => res.json(view(req.userId))));
  app.post('/api/guildprojects/contribute', auth, safe((req, res) => {
    const r = contribute(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/guildprojects/complete', auth, safe((req, res) => {
    const r = complete(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
}

module.exports = {
  register, bonus, view, contribute, complete, PROJECTS, MAX_LEVEL, PER_LEVEL, COSTS,
};
