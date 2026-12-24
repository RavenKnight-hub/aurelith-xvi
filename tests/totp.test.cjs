'use strict';
// Integration test for the free authenticator app login approval.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(ROOT, 'data', `test-totp-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar } = require('../server/db');
const TOTP = require('../server/totp');

const USER = 'TotpPlayer';
const PASS = 'secret123';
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
    cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${out.slice(-800)}`);
    try { if ((await fetch(`${BASE}/api/site`)).ok) return child; } catch { /* starting */ }
    await sleep(120);
  }
  child.kill('SIGKILL');
  throw new Error(`Server did not start in 20s: ${out.slice(-800)}`);
}

async function stopServer(child) {
  if (!child) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function call(token, method, pathname, body) {
  const headers = {};
  if (token) headers.cookie = `aurelith_session=${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  const rawCookie = res.headers.get('set-cookie') || '';
  const m = /aurelith_session=([^;]+)/.exec(rawCookie);
  return { status: res.status, data, token: m ? m[1] : null, setCookie: rawCookie };
}

function setupUser() {
  const t = Date.now();
  const salt = 'testsalt';
  const pass = `${salt}:${crypto.scryptSync(PASS, salt, 32).toString('hex')}`;
  const info = db.prepare(`INSERT INTO users (username, username_lc, email, pass, gender, ip, created, last_seen, verified)
    VALUES (?, ?, ?, ?, 'Male', '10.1.0.1', ?, ?, 1)`).run(USER, USER.toLowerCase(), 'totp@test.local', pass, t, t);
  createChar(Number(info.lastInsertRowid), null, 'Gladiator');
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
    setupUser();
    child = await bootServer();

    await check('authenticator: login without setup works and setup returns a setup key', async () => {
      assert.match(TOTP.generateCode('JBSWY3DPEHPK3PXP', 59000), /^\d{6}$/);
      const login = await call(null, 'POST', '/api/login', { username: USER, password: PASS });
      assert.equal(login.status, 200);
      assert.equal(login.data.ok, true);
      assert.ok(login.token);
      const status = await call(login.token, 'GET', '/api/security/authenticator');
      assert.equal(status.status, 200);
      assert.equal(status.data.enabled, false);
      const setup = await call(login.token, 'POST', '/api/security/authenticator/setup', {});
      assert.equal(setup.status, 200);
      assert.match(setup.data.secret, /^[A-Z2-7]{32}$/);
      assert.ok(setup.data.otpauthUrl.startsWith('otpauth://totp/Aurelith%20XVI%3A%20Echoes%20of%20the%20Astral%20Tide:TotpPlayer?'));
      assert.ok(setup.data.otpauthUrl.includes(setup.data.secret));
    });

    let secret = '';
    let recoveryCodes = [];
    let sessionToken = '';

    await check('authenticator: enable needs a valid code and returns recovery codes', async () => {
      const login = await call(null, 'POST', '/api/login', { username: USER, password: PASS });
      sessionToken = login.token;
      const setup = await call(sessionToken, 'POST', '/api/security/authenticator/setup', {});
      secret = setup.data.secret;
      const wrong = await call(sessionToken, 'POST', '/api/security/authenticator/enable', { code: '000000' });
      assert.equal(wrong.status, 400);
      const code = TOTP.generateCode(secret, Date.now());
      const ok = await call(sessionToken, 'POST', '/api/security/authenticator/enable', { code });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      recoveryCodes = ok.data.recoveryCodes;
      assert.equal(recoveryCodes.length, 8);
      assert.ok(recoveryCodes.every((c) => /^[A-F0-9]{5}-[A-F0-9]{5}$/.test(c)), 'recovery code format');
      const status = await call(sessionToken, 'GET', '/api/security/authenticator');
      assert.equal(status.data.enabled, true);
      assert.equal(status.data.recoveryCodesLeft, 8);
    });

    await check('authenticator: password alone and wrong codes do not create a session', async () => {
      const noCode = await call(null, 'POST', '/api/login', { username: USER, password: PASS });
      assert.equal(noCode.status, 200);
      assert.equal(noCode.data.twoFactor, true);
      assert.equal(noCode.token, null, 'no session cookie without the code');
      const wrong = await call(null, 'POST', '/api/login', { username: USER, password: PASS, code: '000000' });
      assert.equal(wrong.status, 200);
      assert.equal(wrong.data.twoFactor, true);
      assert.equal(wrong.token, null, 'no session cookie for a wrong code');
    });

    let newToken = '';
    await check('authenticator: valid app code creates a session; used recovery code cannot be reused', async () => {
      const goodCode = TOTP.generateCode(secret, Date.now() + 30000);
      const good = await call(null, 'POST', '/api/login', { username: USER, password: PASS, code: goodCode });
      assert.equal(good.status, 200, JSON.stringify(good.data));
      assert.equal(good.data.ok, true);
      assert.ok(good.token, 'session created after valid code');
      newToken = good.token;
      const status = await call(newToken, 'GET', '/api/security/authenticator');
      assert.equal(status.status, 200);
      assert.equal(status.data.enabled, true);

      const rec = await call(null, 'POST', '/api/login', { username: USER, password: PASS, code: recoveryCodes[0] });
      assert.equal(rec.status, 200, JSON.stringify(rec.data));
      assert.equal(rec.data.ok, true);
      assert.ok(rec.token, 'session created with recovery code');
      const after = await call(rec.token, 'GET', '/api/security/authenticator');
      assert.equal(after.data.recoveryCodesLeft, 7);
      const reused = await call(null, 'POST', '/api/login', { username: USER, password: PASS, code: recoveryCodes[0] });
      assert.equal(reused.status, 200);
      assert.equal(reused.data.twoFactor, true);
      assert.equal(reused.token, null, 'reused recovery code gives no session');
      newToken = rec.token;
    });

    await check('authenticator: turn off needs a valid code and then password alone works again', async () => {
      const bad = await call(newToken, 'POST', '/api/security/authenticator/disable', { code: 'not-a-code' });
      assert.equal(bad.status, 400);
      const off = await call(newToken, 'POST', '/api/security/authenticator/disable', { code: recoveryCodes[1] });
      assert.equal(off.status, 200, JSON.stringify(off.data));
      const status = await call(newToken, 'GET', '/api/security/authenticator');
      assert.equal(status.data.enabled, false);
      assert.equal(status.data.recoveryCodesLeft, 0);
      const plain = await call(null, 'POST', '/api/login', { username: USER, password: PASS });
      assert.equal(plain.status, 200);
      assert.equal(plain.data.ok, true);
      assert.ok(plain.token, 'password login works after turning off the authenticator');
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
