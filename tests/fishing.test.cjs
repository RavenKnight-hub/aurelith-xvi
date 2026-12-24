'use strict';
// Integration test for Fishing: timed casts, early strike rejection, catch
// rewards and loss when striking too late. Starts its own server with short
// timing overrides and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, countItem } = require('../server/db');
require('../server/fishing');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'FishCheckA';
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
    env: { ...process.env, PORT: String(port), FISH_WAIT_MS: '400', FISH_WINDOW_MS: '600' },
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
      db.prepare('DELETE FROM mail_attachments WHERE mail_id IN (SELECT id FROM mail WHERE sender_id = ? OR recipient_id = ?)').run(uid, uid);
      db.prepare('DELETE FROM support_ticket_messages WHERE author_id = ? OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)').run(uid, uid);
    }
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
  db.prepare('UPDATE chars SET level = 20, area_id = 1, gold = 5000 WHERE user_id = ?').run(uid);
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
      ['fishing: view shows tier, spots, stats and no active cast', async () => {
        const d = await read(A, '/api/fishing');
        assert.equal(d.tier, 0);
        assert.equal(d.fish.id, 'fish_0');
        assert.ok(d.spots.length >= 3, 'several fishing spots');
        assert.equal(d.cast, null);
        assert.equal(d.stats.catches, 0);
        assert.equal(d.stats.level, 1);
        assert.ok(d.stats.need > 0);
      }],
      ['fishing: strike without a cast is rejected', async () => {
        const r = await call(A, 'POST', '/api/fishing/strike', {});
        assert.equal(r.status, 400);
        assert.match(r.data.error, /line in the water/i);
      }],
      ['fishing: cast then early strike does not catch and keeps the cast', async () => {
        const c = await ok(A, 'POST', '/api/fishing/cast', { spot: 'reeds' });
        assert.equal(c.cast.spot, 'reeds');
        assert.ok(c.cast.biteAt > Date.now(), 'bite is still in the future');
        const before = countItem(uid, 'fish_0');
        const early = await call(A, 'POST', '/api/fishing/strike', {});
        assert.equal(early.status, 400);
        assert.match(early.data.error, /nothing is biting/i);
        assert.equal(countItem(uid, 'fish_0'), before, 'early strike gives no fish');
        const again = await call(A, 'POST', '/api/fishing/cast', { spot: 'pond' });
        assert.equal(again.status, 400, 'second cast while one is active is rejected');
        const d = await read(A, '/api/fishing');
        assert.ok(d.cast, 'cast is still active after early strike');
      }],
      ['fishing: strike inside the window catches fish and updates stats', async () => {
        const beforeMain = countItem(uid, 'fish_0');
        const beforeHq = countItem(uid, 'hq_fish_0');
        const beforeRare = countItem(uid, 'fish_1');
        await sleep(550);
        const r = await ok(A, 'POST', '/api/fishing/strike', {});
        assert.equal(r.caught, true);
        assert.ok(r.items.length >= 1, 'catch reports items');
        assert.ok(r.expGain > 0);
        assert.ok(countItem(uid, 'fish_0') > beforeMain, 'main fish added');
        assert.ok(countItem(uid, 'hq_fish_0') >= beforeHq);
        assert.ok(countItem(uid, 'fish_1') >= beforeRare);
        assert.equal(r.view.cast, null, 'cast is cleared after a catch');
        assert.equal(r.view.stats.catches, 1);
        assert.equal(r.view.stats.casts, 1);
        assert.ok(r.view.stats.best, 'best catch is saved');
        assert.ok(r.state && r.state.user, 'state is returned');
      }],
      ['fishing: late strike loses the cast and allows a new cast', async () => {
        const c = await ok(A, 'POST', '/api/fishing/cast', { spot: 'pool' });
        assert.ok(c.cast.expiresAt > c.cast.biteAt);
        await sleep(1250);
        const late = await ok(A, 'POST', '/api/fishing/strike', {});
        assert.equal(late.caught, false);
        assert.match(late.text, /got away/i);
        assert.equal(late.view.cast, null, 'cast is cleared after a miss');
        assert.equal(late.view.stats.catches, 1, 'miss does not add a catch');
        const c2 = await ok(A, 'POST', '/api/fishing/cast', { spot: 'bridge' });
        assert.equal(c2.cast.spot, 'bridge', 'can cast again after a miss');
      }],
      ['fishing: reel in clears an active cast', async () => {
        const r = await ok(A, 'POST', '/api/fishing/reel', {});
        assert.equal(r.view.cast, null);
        const none = await call(A, 'POST', '/api/fishing/reel', {});
        assert.equal(none.status, 400);
      }],
    ];

    for (const [name, fn] of steps) {
      try {
        await fn();
        passed++;
        console.log(`  ok ${passed + failed}. ${name}`);
      } catch (err) {
        failed++;
        console.error(`  FAIL ${passed + failed}. ${name}\n    ${err.message}`);
      }
    }
  } catch (err) {
    failed++;
    console.error('Test harness error:', err.message);
  } finally {
    await stopServer(child);
    cleanupFixtures();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
