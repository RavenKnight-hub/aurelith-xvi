'use strict';
// Async Postgres data layer for the Neon migration (Phase 1, proof of concept).
// The SQLite version stays in server/db.js. This module is not wired into the
// Express app yet.
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Client, Pool, types } = require('pg');
const seed = require('../seed');

// Local development reads the env file that `neon deploy` / `neon env pull`
// writes. Hosted environments inject the variables directly.
function loadLocalEnv() {
  if (process.env.DATABASE_URL) return;
  for (const name of ['.env.local', '.env']) {
    const file = path.join(__dirname, '..', '..', name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
      const at = trimmed.indexOf('=');
      const key = trimmed.slice(0, at).trim();
      let value = trimmed.slice(at + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
    if (process.env.DATABASE_URL) return;
  }
}
loadLocalEnv();

// Postgres sends BIGINT (int8) columns to JS as strings by default. The game
// stores millisecond timestamps and ids in BIGINT columns and does math on them,
// so convert safe integers to numbers. Unsafe values stay as strings.
types.setTypeParser(20, (value) => {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
});

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
  application_name: 'aurelith-xvi',
});

// Holds the active transaction client and the ledger context for one request
// or one transaction. Code inside transaction() can call get/all/run without
// passing the client around.
const requestStore = new AsyncLocalStorage();
let savepointSeq = 0;
let initPromise = null;

const now = () => Date.now();

function assertConfigured() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set. Set it to the Neon connection string.');
  }
}

function activeClient() {
  const store = requestStore.getStore();
  if (store && store.client) return store.client;
  assertConfigured();
  return pool;
}

function activeStore() {
  return requestStore.getStore() || null;
}

async function query(sql, params = []) {
  return activeClient().query(sql, params);
}

// Same shape as better-sqlite3 .get(): one row, or undefined.
async function get(sql, params = []) {
  const result = await query(sql, params);
  return result.rows[0];
}

async function all(sql, params = []) {
  const result = await query(sql, params);
  return result.rows;
}

// Same main fields as better-sqlite3 .run(): changes and lastInsertRowid.
// lastInsertRowid works only when the statement has RETURNING id.
async function run(sql, params = []) {
  const result = await query(sql, params);
  return {
    changes: result.rowCount,
    rowCount: result.rowCount,
    rows: result.rows,
    lastInsertRowid: result.rows[0] && result.rows[0].id !== undefined ? result.rows[0].id : null,
  };
}

function normalizeLedger(ctx = {}) {
  return {
    source: String(ctx.source || 'Game').slice(0, 80),
    actorId: ctx.actorId ?? null,
    actorName: String(ctx.actorName || '').slice(0, 60),
    targetId: ctx.targetId ?? null,
    targetName: String(ctx.targetName || '').slice(0, 60),
    note: String(ctx.note || '').slice(0, 160),
  };
}

async function applyLedgerContext(client, ledger) {
  if (!ledger.actorName && ledger.actorId != null) {
    const result = await client.query('SELECT username FROM users WHERE id = $1', [ledger.actorId]);
    ledger.actorName = result.rows[0] ? String(result.rows[0].username).slice(0, 60) : '';
  }
  await client.query(
    `SELECT set_config('app.source', $1, true),
            set_config('app.actor_id', $2, true),
            set_config('app.actor_name', $3, true),
            set_config('app.target_id', $4, true),
            set_config('app.target_name', $5, true),
            set_config('app.note', $6, true)`,
    [
      ledger.source,
      ledger.actorId == null ? '' : String(ledger.actorId),
      ledger.actorName,
      ledger.targetId == null ? '' : String(ledger.targetId),
      ledger.targetName,
      ledger.note,
    ],
  );
}

// Set the ledger context for the current transaction. Ledger triggers will
// read it with current_setting('app.*', true). It must be called inside
// transaction() so the values live on the same client and end at commit.
async function setLedgerContext(ctx = {}) {
  const store = activeStore();
  if (!store || !store.client) {
    throw new Error('setLedgerContext() must be called inside transaction().');
  }
  store.ledger = normalizeLedger(ctx);
  await applyLedgerContext(store.client, store.ledger);
  return { ...store.ledger };
}

async function resetLedgerContext() {
  return setLedgerContext({});
}

function currentLedgerContext() {
  const store = activeStore();
  return store && store.ledger ? { ...store.ledger } : null;
}

// Run fn inside a transaction. Every query inside fn uses the same client.
// Nested calls use savepoints. The ledger context resets at commit/rollback.
async function transaction(fn, ctx) {
  const outer = activeStore();
  if (outer && outer.client) {
    const name = `aurelith_sp_${++savepointSeq}`;
    await outer.client.query(`SAVEPOINT ${name}`);
    try {
      if (ctx) {
        outer.ledger = normalizeLedger(ctx);
        await applyLedgerContext(outer.client, outer.ledger);
      }
      const out = await fn();
      await outer.client.query(`RELEASE SAVEPOINT ${name}`);
      return out;
    } catch (error) {
      await outer.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await outer.client.query(`RELEASE SAVEPOINT ${name}`);
      throw error;
    }
  }

  assertConfigured();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const store = { client, ledger: normalizeLedger(ctx || {}) };
    await applyLedgerContext(client, store.ledger);
    const out = await requestStore.run(store, async () => fn());
    await client.query('COMMIT');
    return out;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch { /* connection may be gone */ }
    throw error;
  } finally {
    client.release();
  }
}

// Migrations need the direct (unpooled) URL: PgBouncer transaction pooling
// does not keep session state. App queries use the pooled DATABASE_URL.
async function runMigrations() {
  assertConfigured();
  const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  const client = new Client({ connectionString, application_name: 'aurelith-xvi-migrations' });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('aurelith_xvi_migrations'))");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at BIGINT NOT NULL
    )`);
    const done = new Set((await client.query('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [file, Date.now()]);
    }
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch { /* connection may be gone */ }
    throw error;
  } finally {
    await client.end();
  }
}

// Connect and apply pending SQL migrations. Call once at server startup,
// before the HTTP server starts listening.
function init() {
  if (!initPromise) {
    initPromise = runMigrations().catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

// --- Shared database helpers (async port of server/db.js) -------------------

const START_SLOTS = ['weapon', 'shield', 'helmet', 'body', 'gauntlets', 'legs', 'boots', 'cape', 'earring', 'amulet', 'bracelet', 'ring'];

const getChar = (userId) => get('SELECT * FROM chars WHERE user_id = $1', [userId]);

// One welcome letter from the Courier Station for each real player.
async function sendWelcomeMail(userId) {
  const user = await get('SELECT username, npc FROM users WHERE id = $1', [userId]);
  if (!user || user.npc) return;
  if (!(await getChar(userId))) return;
  const exists = await get(
    "SELECT 1 FROM mail WHERE recipient_id = $1 AND sender_name = 'Courier Station' AND subject = 'Welcome to Courier Station'",
    [userId],
  );
  if (exists) return;
  await run(
    `INSERT INTO mail (sender_id, sender_name, recipient_id, recipient_name, subject, body, crowns, is_read, is_claimed, created)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      null, 'Courier Station', userId, user.username, 'Welcome to Courier Station',
      'Welcome to Aurelith XVI: Echoes of the Astral Tide.\n\nThe Courier Station is open. Use this desk to send letters to other adventurers and claim gifts. Letters wait here until you read them.\n\nYou can attach Crowns or an item to a letter. Open a letter and press Claim Attachments to take what is inside.',
      0, 0, 1, now(),
    ],
  );
}

// Every character starts with a full set of level 1 gear, one piece per slot.
// The ref lookup now reads users.id (the SQLite query asked for users.user_id,
// a column that does not exist).
async function createChar(userId, refCode, className = 'Gladiator') {
  return transaction(async () => {
    const t = now();
    await run('INSERT INTO chars (user_id, class, last_seen, created, quest_id) VALUES ($1, $2, $3, $4, 0)', [userId, className, t, t]);
    for (const slot of START_SLOTS) {
      await run('INSERT INTO items (owner, item_id, equipped) VALUES ($1, $2, 1)', [userId, seed.gearId(slot, 0, className)]);
    }
    await run('INSERT INTO items (owner, item_id, qty) VALUES ($1, $2, 5)', [userId, 'small_heal']);
    if (refCode) {
      const refId = Number(refCode);
      const ref = Number.isSafeInteger(refId) ? await get('SELECT id FROM users WHERE id = $1', [refId]) : null;
      if (ref) {
        await run('UPDATE chars SET tokens = tokens + 5, jade = jade + 50 WHERE user_id = $1', [ref.id]);
        await run('UPDATE chars SET jade = jade + 25, gold = gold + 5000 WHERE user_id = $1', [userId]);
      }
    }
    await sendWelcomeMail(userId);
  });
}

async function addItem(userId, itemId, qty = 1, opts = {}) {
  const def = seed.ITEMS[itemId];
  if (!def) return null;
  if (def.kind === 'gear') {
    const info = await run(
      'INSERT INTO items (owner, item_id, upgrade, rarity, equipped) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [userId, itemId, opts.upgrade || 0, opts.rarity || 0, opts.equipped ? 1 : 0],
    );
    return info.lastInsertRowid;
  }
  const row = await get(
    'SELECT id, qty FROM items WHERE owner = $1 AND item_id = $2 AND upgrade = 0 AND rarity = 0 AND equipped = 0 ORDER BY id LIMIT 1',
    [userId, itemId],
  );
  if (row) {
    await run('UPDATE items SET qty = qty + $1 WHERE id = $2', [qty, row.id]);
    return row.id;
  }
  const info = await run('INSERT INTO items (owner, item_id, qty) VALUES ($1, $2, $3) RETURNING id', [userId, itemId, qty]);
  return info.lastInsertRowid;
}

async function removeItem(userId, itemId, qty = 1) {
  let left = qty;
  const rows = await all(
    'SELECT id, qty FROM items WHERE owner = $1 AND item_id = $2 AND equipped = 0 ORDER BY qty DESC',
    [userId, itemId],
  );
  for (const row of rows) {
    if (left <= 0) break;
    const take = Math.min(left, row.qty);
    left -= take;
    if (take === row.qty) await run('DELETE FROM items WHERE id = $1', [row.id]);
    else await run('UPDATE items SET qty = qty - $1 WHERE id = $2', [take, row.id]);
  }
  return left === 0;
}

async function countItem(userId, itemId) {
  const row = await get(
    'SELECT COALESCE(SUM(qty), 0)::bigint AS c FROM items WHERE owner = $1 AND item_id = $2',
    [userId, itemId],
  );
  return row.c;
}

async function removeInvId(userId, id, qty = 1) {
  const row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [id, userId]);
  if (!row) return null;
  if (row.qty <= qty) {
    await run('DELETE FROM items WHERE id = $1', [id]);
    return { ...row, qty: row.qty };
  }
  await run('UPDATE items SET qty = qty - $1 WHERE id = $2', [qty, id]);
  return { ...row, qty };
}

async function onlineCount() {
  const row = await get('SELECT COUNT(*)::int AS c FROM users WHERE last_seen > $1 AND banned = 0', [now() - 5 * 60000]);
  return row.c;
}

async function log(userId, line) {
  await run('INSERT INTO logs (user_id, line, created) VALUES ($1, $2, $3)', [userId, line, now()]);
}

async function recentLogs(userId, limit = 40) {
  const rows = await all('SELECT line FROM logs WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [userId, limit]);
  return rows.map((r) => r.line).reverse();
}

function ledgerSourceFor(method, pathname) {
  const p = String(pathname || '');
  const rules = [
    [/^\/api\/mail\/send/, 'Mail sent'], [/^\/api\/mail\/claim/, 'Mail claim'],
    [/^\/api\/market\/buy/, 'Market purchase'], [/^\/api\/market\/list/, 'Market listing'], [/^\/api\/market\/cancel/, 'Market cancel'],
    [/^\/api\/shop\/buy/, 'Shop purchase'], [/^\/api\/shop\/sell/, 'Shop sale'],
    [/commissions/, 'Commission'], [/\/shops\/buy/, 'Player shop purchase'], [/\/shops\//, 'Player shop'],
    [/marketdesk\/buyorder/, 'Market buy order'], [/marketdesk\/fill/, 'Market trade'], [/marketdesk\/cancel/, 'Market order cancel'],
    [/\/api\/market\//, 'Market'], [/\/api\/quest\/handin/, 'Quest reward'], [/\/api\/quest/, 'Quest'],
    [/\/api\/story/, 'Story'], [/\/api\/fight|\/api\/auto/, 'Combat'], [/\/dungeon/, 'Dungeon'], [/\/raid/, 'Raid'],
    [/\/boss/, 'Boss'], [/\/fates/, 'FATE'], [/\/professions/, 'Profession'], [/\/guild/, 'Guild'], [/\/company/, 'Grand Company'],
    [/\/casino/, 'Casino'], [/\/racing/, 'Racing'], [/\/cards/, 'Cards'], [/\/hunts/, 'Hunt'], [/\/stickers/, 'Sticker book'],
    [/\/exploration/, 'Deep zone'], [/\/extraction/, 'Extraction'], [/\/endgame/, 'Endgame'], [/\/workshop/, 'Workshop'],
    [/\/retainers/, 'Retainer'], [/\/relic/, 'Relic'], [/\/pvp/, 'PvP'], [/\/vanguard/, 'Crystal Vanguard'], [/\/triad/, 'Triad Warfront'],
    [/\/temple/, 'Spiritstone Temple'], [/\/boosts/, 'Boost purchase'], [/\/qol/, 'QoL/ViP purchase'], [/\/pet/, 'Pet'], [/\/upgrade/, 'Gear upgrade'],
    [/\/orb/, 'Orb upgrade'], [/\/item\/use/, 'Item use'], [/\/heal/, 'Potion use'], [/\/gather/, 'Gathering'],
    [/\/events?/, 'Live event'], [/\/world\//, 'World'], [/\/travel/, 'Travel'],
  ];
  for (const [re, label] of rules) if (re.test(p)) return label;
  const words = p.replace(/^\/api\//, '').split('/').filter(Boolean).map((s) => s.replace(/[-_]/g, ' ')).join(' ');
  if (!words) return 'Game';
  return words.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 80);
}

async function close() {
  await pool.end();
}

module.exports = {
  pool, init, close, query, get, all, run, transaction,
  setLedgerContext, resetLedgerContext, currentLedgerContext,
  seed, getChar, createChar, addItem, removeItem, countItem, removeInvId,
  onlineCount, log, recentLogs, now, ledgerSourceFor,
};
