'use strict';
// Guild projects, async port of server/guildprojects.js for the Postgres layer.
// Shared upgrades that every guild member helps fund. Tables come from
// server/pg/migrations/001_schema.sql.
const {
  seed, getChar, removeItem, countItem, log, now,
  get, all, run, transaction,
} = require('./db');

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

async function memberOf(userId) {
  const char = await getChar(userId);
  if (!char || !char.guild_id) return { char, guild: null };
  const guild = await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id]);
  return { char, guild: guild || null };
}

async function ensureProjects(guildId) {
  const t = now();
  for (const p of PROJECTS) {
    await run(
      `INSERT INTO guild_upgrades (guild_id, project_key, points, level, updated)
       VALUES ($1, $2, 0, 0, $3)
       ON CONFLICT (guild_id, project_key) DO NOTHING`,
      [guildId, p.key, t],
    );
  }
}

// Percent bonus for one member. key: 'gold', 'exp', 'attack' or 'health'.
async function bonus(userId, key) {
  const projectKey = BY_BONUS[String(key || '')];
  if (!projectKey) return 0;
  const row = await get(
    `SELECT p.level FROM guild_upgrades p
       JOIN chars c ON c.guild_id = p.guild_id
      WHERE c.user_id = $1 AND p.project_key = $2`,
    [userId, projectKey],
  );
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

async function ownedMaterials(userId) {
  const rows = await all(
    `SELECT item_id, SUM(qty)::bigint AS qty FROM items
      WHERE owner = $1 AND equipped = 0 AND qty > 0 GROUP BY item_id`,
    [userId],
  );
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

async function view(userId) {
  const { char, guild } = await memberOf(userId);
  if (!char) return null;
  if (!guild) {
    return {
      guild: null, projects: [], ownedMaterials: [], log: [],
      message: 'Join a guild to help with guild projects.',
    };
  }
  await ensureProjects(guild.id);
  const rows = await all('SELECT * FROM guild_upgrades WHERE guild_id = $1', [guild.id]);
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
  const logRows = (await all(
    'SELECT id, project_key, username, kind, amount, detail, created FROM guild_upgrade_log WHERE guild_id = $1 ORDER BY id DESC LIMIT 30',
    [guild.id],
  )).map((r) => ({
    id: r.id, projectKey: r.project_key,
    projectName: BY_KEY[r.project_key] ? BY_KEY[r.project_key].name : r.project_key,
    username: r.username, kind: r.kind, amount: r.amount, detail: r.detail, created: r.created,
  }));
  return {
    guild: { id: guild.id, name: guild.name, tag: guild.tag, level: guild.level, leader: guild.leader },
    projects,
    ownedMaterials: await ownedMaterials(userId),
    log: logRows,
    crowns: char.gold,
    maxLevel: MAX_LEVEL,
    perLevel: PER_LEVEL,
  };
}

async function addLog(guildId, projectKey, userId, kind, amount, detail) {
  const user = await get('SELECT username FROM users WHERE id = $1', [userId]);
  await run(
    'INSERT INTO guild_upgrade_log (guild_id, project_key, user_id, username, kind, amount, detail, created) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [guildId, projectKey, userId, user ? user.username : 'Member', kind, amount, detail, now()],
  );
}

async function contribute(userId, body = {}) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    const guild = char && char.guild_id
      ? await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id])
      : null;
    if (!guild) return { error: 'You must be in a guild to work on guild projects.' };
    const def = BY_KEY[String(body.key || '')];
    if (!def) return { error: 'Pick a guild project.' };
    await ensureProjects(guild.id);
    const row = await get(
      'SELECT * FROM guild_upgrades WHERE guild_id = $1 AND project_key = $2 FOR UPDATE',
      [guild.id, def.key],
    );
    const level = Math.max(0, Math.min(MAX_LEVEL, Number(row.level) || 0));
    if (level >= MAX_LEVEL) return { error: `${def.name} is already at its highest level.` };
    const need = COSTS[level];
    const points = Math.max(0, Number(row.points) || 0);
    const remaining = Math.max(0, need - points);
    if (remaining <= 0) {
      return { error: `${def.name} has all the points it needs. Press Finish project to raise its level.` };
    }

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
      const have = await countItem(userId, itemId);
      if (have < qty) return { error: `You need ${qty} x ${itemDef.name}. You have ${have}.` };
      const unit = Math.max(1, Math.round(Number(itemDef.price) || 0));
      itemPoints = unit * qty;
    }
    const added = gold + itemPoints;
    if (added > remaining) {
      return { error: `That is more than ${def.name} needs for this level. It needs ${Math.round(remaining)} more points.` };
    }

    const t = now();
    if (gold > 0) await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [gold, userId]);
    if (itemDef) await removeItem(userId, itemId, qty);
    await run(
      'UPDATE guild_upgrades SET points = points + $1, updated = $2 WHERE guild_id = $3 AND project_key = $4',
      [added, t, guild.id, def.key],
    );
    if (gold > 0) await addLog(guild.id, def.key, userId, 'crowns', gold, `${gold.toLocaleString('en-GB')} Crowns`);
    if (itemDef) await addLog(guild.id, def.key, userId, 'item', itemPoints, `${qty} x ${itemDef.name}`);

    const total = Math.min(need, points + added);
    const ready = total >= need;
    const parts = [];
    if (gold > 0) parts.push(`${gold.toLocaleString('en-GB')} Crowns`);
    if (itemDef) parts.push(`${qty} x ${itemDef.name}`);
    const text = `You give ${parts.join(' and ')} to ${def.name}. Progress: ${Math.round(total).toLocaleString('en-GB')}/${need.toLocaleString('en-GB')}.${ready ? ' The project is ready to finish.' : ''}`;
    return { ok: true, text, points: total, need, ready };
  });
}

async function complete(userId, body = {}) {
  return transaction(async () => {
    const { guild } = await memberOf(userId);
    if (!guild) return { error: 'You must be in a guild to finish guild projects.' };
    const def = BY_KEY[String(body.key || '')];
    if (!def) return { error: 'Pick a guild project.' };
    await ensureProjects(guild.id);
    const row = await get(
      'SELECT * FROM guild_upgrades WHERE guild_id = $1 AND project_key = $2 FOR UPDATE',
      [guild.id, def.key],
    );
    const level = Math.max(0, Math.min(MAX_LEVEL, Number(row.level) || 0));
    if (level >= MAX_LEVEL) return { error: `${def.name} is already at its highest level.` };
    const need = COSTS[level];
    const points = Math.max(0, Number(row.points) || 0);
    if (points < need) {
      return { error: `${def.name} still needs ${Math.round(need - points).toLocaleString('en-GB')} more points.` };
    }
    const nextLevel = level + 1;
    await run(
      'UPDATE guild_upgrades SET level = $1, points = 0, updated = $2 WHERE guild_id = $3 AND project_key = $4',
      [nextLevel, now(), guild.id, def.key],
    );
    await addLog(guild.id, def.key, userId, 'finish', nextLevel, `Level ${nextLevel} built`);
    await log(userId, `Guild project finished: ${def.name} is now level ${nextLevel}.`);
    const text = `${def.name} is now level ${nextLevel}. All members gain ${bonusText(def, nextLevel)}.`;
    return { ok: true, text, level: nextLevel };
  });
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('Guild project route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/guildprojects', auth, safe(async (req, res) => res.json(await view(req.userId))));
  app.post('/api/guildprojects/contribute', auth, safe(async (req, res) => {
    const r = await contribute(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: await stateFor(req.userId) });
  }));
  app.post('/api/guildprojects/complete', auth, safe(async (req, res) => {
    const r = await complete(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: await stateFor(req.userId) });
  }));
}

module.exports = {
  register, bonus, view, contribute, complete, PROJECTS, MAX_LEVEL, PER_LEVEL, COSTS,
};
