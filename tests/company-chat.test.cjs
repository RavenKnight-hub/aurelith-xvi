'use strict';
// Integration test for Grand Company chat isolation and membership rules.
// Uses a temporary database so real player data and chat are never changed.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(ROOT, 'data', `test-company-chat-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar } = require('../server/db');

const NAMES = { A: 'GcChatA', B: 'GcChatB', C: 'GcChatC' };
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
    try { if ((await fetch(`${BASE}/api/site`)).ok) return child; } catch { /* starting */ }
    await sleep(120);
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

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function ok(token, method, pathname, body) {
  const r = await call(token, method, pathname, body);
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 200)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token, pathname) {
  return ok(token, 'GET', pathname);
}

function setupFixtures() {
  const t = Date.now();
  const out = {};
  for (const [key, username] of Object.entries(NAMES)) {
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen, verified) VALUES (?, ?, ?, ?, ?, ?, ?, 1)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Female', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, 'Gladiator');
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    out[key] = { id: uid, username, token };
  }
  return out;
}

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`PASS ${name}`); }
    catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); }
  };
  try {
    const fx = setupFixtures();
    child = await bootServer();

    await check('company chat: players with no Grand Company cannot see or use the channel', async () => {
      const st = await read(fx.C.token, '/api/state');
      assert.equal(st.user.company, null);
      const chat = await read(fx.C.token, '/api/chat?channel=company');
      assert.equal(chat.channel, 'company');
      assert.equal(chat.messages.filter((m) => m.channel === 'company').length, 0);
      const post = await call(fx.C.token, 'POST', '/api/chat', { channel: 'company', message: 'No company here' });
      assert.equal(post.status, 400);
      assert.match(post.data.error, /Grand Company/i);
    });

    await check('company chat: each company sees only its own messages', async () => {
      await ok(fx.A.token, 'POST', '/api/company/join', { company: 'tidewatch' });
      await ok(fx.B.token, 'POST', '/api/company/join', { company: 'ashfall' });
      const stA = await read(fx.A.token, '/api/state');
      const stB = await read(fx.B.token, '/api/state');
      assert.equal(stA.user.company.name, 'Tidewatch Concord');
      assert.equal(stB.user.company.name, 'Ashfall Legion');
      await ok(fx.A.token, 'POST', '/api/chat', { channel: 'company', message: 'Tidewatch roll call' });
      await ok(fx.B.token, 'POST', '/api/chat', { channel: 'company', message: 'Ashfall muster' });
      const chatA = await read(fx.A.token, '/api/chat?channel=company');
      const listA = chatA.messages.filter((m) => m.channel === 'company');
      assert.equal(listA.some((m) => m.message === 'Tidewatch roll call'), true, 'Tidewatch member sees Tidewatch chat');
      assert.equal(listA.some((m) => m.message === 'Ashfall muster'), false, 'Tidewatch member cannot see Ashfall chat');
      const chatB = await read(fx.B.token, '/api/chat?channel=company');
      const listB = chatB.messages.filter((m) => m.channel === 'company');
      assert.equal(listB.some((m) => m.message === 'Ashfall muster'), true, 'Ashfall member sees Ashfall chat');
      assert.equal(listB.some((m) => m.message === 'Tidewatch roll call'), false, 'Ashfall member cannot see Tidewatch chat');
      const chatC = await read(fx.C.token, '/api/chat?channel=company');
      assert.equal(chatC.messages.filter((m) => m.channel === 'company').length, 0, 'no-company player sees no company chat');
      const shout = await read(fx.A.token, '/api/chat?channel=shout');
      assert.equal(shout.messages.some((m) => m.channel === 'company'), false, 'company chat never leaks into Shout');
    });

    await check('company chat: changing Grand Company switches the visible channel', async () => {
      db.prepare('UPDATE gc_members SET rank = 8 WHERE user_id = ? AND company = ?').run(fx.A.id, 'tidewatch');
      await ok(fx.A.token, 'POST', '/api/company/change', { company: 'ashfall' });
      const chat = await read(fx.A.token, '/api/chat?channel=company');
      const list = chat.messages.filter((m) => m.channel === 'company');
      assert.equal(list.some((m) => m.message === 'Ashfall muster'), true, 'new company chat is visible after changing');
      assert.equal(list.some((m) => m.message === 'Tidewatch roll call'), false, 'old company chat is hidden after changing');
    });

    await check('staff chat: only staff can see and use the channel', async () => {
      const playerSt = await read(fx.B.token, '/api/state');
      assert.equal(playerSt.user.staff, 'player');
      const denied = await call(fx.B.token, 'POST', '/api/chat', { channel: 'staff', message: 'Player in staff chat' });
      assert.equal(denied.status, 400);
      assert.match(denied.data.error, /staff/i);
      const playerRead = await read(fx.B.token, '/api/chat?channel=staff');
      assert.equal(playerRead.messages.filter((m) => m.channel === 'staff').length, 0);
      db.prepare("UPDATE users SET role = 'moderator' WHERE id = ?").run(fx.C.id);
      const staffSt = await read(fx.C.token, '/api/state');
      assert.equal(staffSt.user.staff, 'moderator');
      await ok(fx.C.token, 'POST', '/api/chat', { channel: 'staff', message: 'Staff briefing' });
      const staffRead = await read(fx.C.token, '/api/chat?channel=staff');
      assert.ok(staffRead.messages.some((m) => m.channel === 'staff' && m.message === 'Staff briefing'), 'staff can read staff chat');
      const playerAgain = await read(fx.B.token, '/api/chat?channel=staff');
      assert.equal(playerAgain.messages.some((m) => m.channel === 'staff'), false, 'player cannot read staff chat after a staff post');
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e.message);
  } finally {
    await stopServer(child);
    try { db.close(); } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* ignore */ }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
