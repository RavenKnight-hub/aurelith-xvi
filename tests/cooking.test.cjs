'use strict';
// Integration test for Cooking: recipes, cooking, eating and the active buff.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem, countItem } = require('../server/db');
const COOKING = require('../server/cooking');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'CookCheckA';
let BASE = '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function bootServer() {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${log.slice(-800)}`);
    try {
      if ((await fetch(`${BASE}/api/site`)).ok) return child;
    } catch { /* server still starting */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`Server did not start in 20s: ${log.slice(-800)}`);
}

async function stopServer(child) {
  if (!child) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function cleanupFixtures() {
  const ids = db.prepare('SELECT id FROM users WHERE username_lc = ?').all(USERNAME.toLowerCase()).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const uid of ids) {
      for (const t of tables) {
        if (t === 'users') continue;
        const cols = colsOf(t);
        for (const col of ownerCols) if (cols.includes(col)) db.prepare(`DELETE FROM ${t} WHERE ${col} = ?`).run(uid);
      }
    }
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  })();
}

function setupFixture() {
  const t = Date.now();
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(USERNAME, USERNAME.toLowerCase(), `${USERNAME.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  return { id: uid, token };
}

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function ok(token, method, pathname, body) {
  const r = await call(token, method, pathname, body);
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 180)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token, pathname) {
  const r = await call(token, 'GET', pathname);
  assert.equal(r.status, 200, `GET ${pathname} returned ${r.status}: ${r.data.error || ''}`);
  return r.data;
}

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  try {
    cleanupFixtures();
    child = await bootServer();
    const fixture = setupFixture();
    const A = fixture.token;
    const uid = fixture.id;

    const steps = [
      ['cooking: view lists recipes and starts with no buff', async () => {
        const d = await read(A, '/api/cooking');
        assert.equal(d.level, 1);
        assert.equal(d.buff, null);
        assert.ok(d.recipes.length >= 6, 'at least six recipes');
        assert.equal(d.foods.length, 0);
        const first = d.recipes.find((r) => r.reqLevel === 1);
        assert.ok(first && first.canCook === false && first.haveAll === false);
        assert.ok(first.ingredients.length > 0);
      }],
      ['cooking: cooking without materials fails', async () => {
        const r = await call(A, 'POST', '/api/cooking/cook', { recipe: 'grilled_river_fish' });
        assert.equal(r.status, 400);
        assert.match(r.data.error, /need/i);
      }],
      ['cooking: a locked recipe fails', async () => {
        const d = await read(A, '/api/cooking');
        const locked = d.recipes.find((r) => r.reqLevel > 1);
        assert.ok(locked);
        const r = await call(A, 'POST', '/api/cooking/cook', { recipe: locked.id });
        assert.equal(r.status, 400);
        assert.match(r.data.error, /level/i);
      }],
      ['cooking: cooking a tier 1 recipe makes food and gives exp', async () => {
        addItem(uid, 'fish_0', 5);
        addItem(uid, 'herb_0', 5);
        const before = countItem(uid, 'grilled_river_fish');
        const r = await ok(A, 'POST', '/api/cooking/cook', { recipe: 'grilled_river_fish' });
        assert.equal(r.itemId, 'grilled_river_fish');
        assert.equal(r.qty, 2);
        assert.ok(r.exp > 0);
        assert.equal(countItem(uid, 'grilled_river_fish'), before + 2);
        assert.equal(countItem(uid, 'fish_0'), 3);
        assert.equal(countItem(uid, 'herb_0'), 4);
        assert.ok(r.view.exp > 0);
        assert.equal(r.view.foods.length, 1);
        assert.equal(r.view.foods[0].qty, 2);
        assert.equal(r.state.user.username, USERNAME);
      }],
      ['cooking: eating food starts a buff that game hooks can read', async () => {
        const d = await read(A, '/api/cooking');
        const food = d.foods.find((f) => f.itemId === 'grilled_river_fish');
        assert.ok(food);
        const r = await ok(A, 'POST', '/api/cooking/eat', { invId: food.invId });
        assert.equal(r.buff.name, 'Grilled River Fish');
        assert.ok(r.buff.ends > Date.now());
        assert.match(r.text, /attack power/);
        assert.equal(countItem(uid, 'grilled_river_fish'), 1);
        const b = COOKING.activeBuff(uid);
        assert.ok(b, 'activeBuff returns the meal');
        assert.equal(b.name, 'Grilled River Fish');
        assert.equal(b.attackPct, 6);
        assert.equal(b.healthPct, 0);
        assert.equal(b.expPct, 0);
        assert.equal(b.goldPct, 0);
        assert.equal(typeof b.ends, 'number');
        const after = await read(A, '/api/cooking');
        assert.ok(after.buff);
        assert.match(after.buffText, /\+6% attack power/);
      }],
      ['cooking: eating a second meal replaces the first buff', async () => {
        addItem(uid, 'meadow_herb_omelette', 1);
        const d = await read(A, '/api/cooking');
        const food = d.foods.find((f) => f.itemId === 'meadow_herb_omelette');
        assert.ok(food);
        const r = await ok(A, 'POST', '/api/cooking/eat', { invId: food.invId });
        assert.equal(r.buff.name, 'Meadow Herb Omelette');
        const b = COOKING.activeBuff(uid);
        assert.equal(b.attackPct, 0);
        assert.equal(b.healthPct, 8);
        assert.equal(db.prepare('SELECT COUNT(*) c FROM cooking_buffs WHERE user_id = ?').get(uid).c, 1);
      }],
      ['cooking: an expired buff is ignored', async () => {
        db.prepare('UPDATE cooking_buffs SET ends = ? WHERE user_id = ?').run(Date.now() - 1000, uid);
        assert.equal(COOKING.activeBuff(uid), null);
        const d = await read(A, '/api/cooking');
        assert.equal(d.buff, null);
      }],
      ['cooking: non-food items cannot be eaten', async () => {
        addItem(uid, 'fish_0', 1);
        const row = db.prepare("SELECT id FROM items WHERE owner = ? AND item_id = 'fish_0' LIMIT 1").get(uid);
        const r = await call(A, 'POST', '/api/cooking/eat', { invId: row.id });
        assert.equal(r.status, 400);
        assert.match(r.data.error, /not food/i);
      }],
    ];

    for (const [name, fn] of steps) {
      try { await fn(); passed++; console.log('  ok  ' + name); }
      catch (e) { failed++; console.error('  FAIL ' + name + '\n       ' + (e.message || e)); }
    }
  } catch (e) {
    failed++;
    console.error('Test setup failed:', e.message || e);
  } finally {
    try { cleanupFixtures(); } catch (e) { console.error('Cleanup failed:', e.message || e); }
    await stopServer(child);
  }
  console.log(`\nCooking tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
