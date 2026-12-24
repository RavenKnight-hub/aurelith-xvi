'use strict';
// Permanent integration test for daily hunts, elite marks, the weekly Hunt
// Book and the weekly Duty Finder sticker book. Starts its own server, creates
// one fixture account, checks the rules and removes all fixture data.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');
const { SLOTS, gearId } = require('../server/seed');
const STICKERS = require('../server/stickers');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'HuntStickerCheck';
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

function tableExists(name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function cleanupFixtures() {
  const ids = db.prepare('SELECT id FROM users WHERE username_lc = ?').all(USERNAME.toLowerCase()).map((r) => r.id);
  if (!ids.length) return;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const t of ['sticker_line_claims', 'sticker_boards', 'hunt_book_claims', 'hunt_elite_claims', 'hunt_daily_claims', 'hunt_weekly']) {
      if (tableExists(t)) {
        for (const uid of ids) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(uid);
      }
    }
    if (tableExists('chat')) {
      db.prepare("DELETE FROM chat WHERE message LIKE ?").run(`%${USERNAME} %`);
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

function equipSet(uid, cls, tier) {
  db.prepare('DELETE FROM items WHERE owner = ?').run(uid);
  for (const slot of SLOTS) addItem(uid, gearId(slot.key, tier, cls), 1, { equipped: true });
}

function setupFixture() {
  const t = Date.now();
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(USERNAME, USERNAME.toLowerCase(), `${USERNAME.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  equipSet(uid, 'Gladiator', 2);
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, base_attack = 800, base_defence = 100, base_accuracy = 100, base_evasion = 100, gold = 50000, exp = 0 WHERE user_id = ?').run(uid);
  // Mark milestones the fixture already meets, like the startup backfill does,
  // so the first experience gain does not pay old milestone Crown rewards.
  require('../server/world').checkMilestones(uid, { announce: false });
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
      ['hunts: view shows daily hunts, elite marks and the weekly reward book', async () => {
        const d = await read(A, '/api/hunts');
        assert.equal(d.daily.length, 3);
        assert.equal(d.elite.length, 4);
        assert.equal(d.points, 0);
        assert.equal(d.bookTiers.length, 3);
        assert.ok(d.daily.every((t) => t.kind === 'daily' && t.repeatable && !t.killedToday));
        assert.ok(d.elite.every((t) => t.kind === 'elite' && !t.defeated));
        assert.deepEqual(d.bookTiers.map((t) => t.threshold), [30, 90, 160]);
        const dailyReset = new Date(d.dayResetsAt);
        assert.equal(dailyReset.getUTCHours(), 0);
        assert.equal(dailyReset.getUTCMinutes(), 0);
        assert.ok(d.dayResetsAt > Date.now(), 'daily reset is in the future');
        assert.ok(d.dayResetsAt - Date.now() <= 24 * 3600000, 'daily reset is within a day');
        const weeklyReset = new Date(d.resetsAt);
        assert.equal(weeklyReset.getUTCDay(), 1);
        assert.equal(weeklyReset.getUTCHours(), 0);
        assert.ok(d.resetsAt > Date.now());
        assert.equal(d.bookTiers[0].canClaim, false);
      }],
      ['hunts: daily target is repeatable, but weekly progress counts once per target per day', async () => {
        const d = await read(A, '/api/hunts');
        const target = d.daily[0];
        const before = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        const first = await ok(A, 'POST', '/api/hunts/attack', { kind: 'daily', id: target.id });
        assert.equal(first.ok, true);
        assert.equal(first.won, true);
        assert.equal(first.bookProgress, true);
        assert.equal(first.points, 10);
        assert.match(first.text, /Hunt Book \+10 points/);
        const mid = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        assert.equal(mid, before + target.reward.gold);
        const second = await ok(A, 'POST', '/api/hunts/attack', { kind: 'daily', id: target.id });
        assert.equal(second.won, true);
        assert.equal(second.bookProgress, false);
        assert.equal(second.points, 10);
        assert.match(second.text, /already claimed/);
        const after = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        assert.equal(after, mid + target.reward.gold, 'daily target pays again on repeat');
        const fresh = await read(A, '/api/hunts');
        assert.equal(fresh.daily.find((t) => t.id === target.id).killedToday, true);
        assert.equal(fresh.points, 10);
      }],
      ['hunts: daily hunts and elite marks add weekly points; elite marks are weekly', async () => {
        const d = await read(A, '/api/hunts');
        for (const t of d.daily.slice(1)) {
          const r = await ok(A, 'POST', '/api/hunts/attack', { kind: 'daily', id: t.id });
          assert.equal(r.bookProgress, true);
        }
        let afterDaily = await read(A, '/api/hunts');
        assert.equal(afterDaily.points, 30);
        const elite = afterDaily.elite[0];
        const eliteGold = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        const er = await ok(A, 'POST', '/api/hunts/attack', { kind: 'elite', id: elite.id });
        assert.equal(er.won, true);
        assert.equal(er.bookProgress, true);
        assert.equal(er.points, 60);
        const newGold = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        assert.equal(newGold, eliteGold + elite.reward.gold);
        const blocked = await call(A, 'POST', '/api/hunts/attack', { kind: 'elite', id: elite.id });
        assert.equal(blocked.status, 400);
        assert.match(blocked.data.error, /already defeated this week/);
        const bad = await call(A, 'POST', '/api/hunts/attack', { kind: 'daily', id: 'daily:nope' });
        assert.equal(bad.status, 400);
        const view = await read(A, '/api/hunts');
        assert.equal(view.points, 60);
        assert.equal(view.eliteKills, 1);
        assert.equal(view.dailyKills, 3);
        assert.equal(view.elite.find((t) => t.id === elite.id).defeated, true);
      }],
      ['hunts: weekly Hunt Book tiers require points and claim once per week', async () => {
        const d = await read(A, '/api/hunts');
        assert.equal(d.bookTiers[0].canClaim, true);
        assert.equal(d.bookTiers[1].canClaim, false);
        const gold0 = db.prepare('SELECT gold, gems_json, jade FROM chars WHERE user_id = ?').get(uid);
        const low = await call(A, 'POST', '/api/hunts/book/claim', { tier: 2 });
        assert.equal(low.status, 400);
        assert.match(low.data.error, /needs 90 Hunt Book points/);
        const claim = await ok(A, 'POST', '/api/hunts/book/claim', { tier: 1 });
        assert.match(claim.text, /Bronze Hunt Book/);
        assert.match(claim.text, /1,200 Crowns/);
        const gold1 = db.prepare('SELECT gold, gems_json, jade FROM chars WHERE user_id = ?').get(uid);
        assert.equal(gold1.gold, gold0.gold + 1200);
        assert.ok(JSON.parse(gold1.gems_json || '{}') && Object.values(JSON.parse(gold1.gems_json || '{}')).reduce((a, b) => a + b, 0) > Object.values(JSON.parse(gold0.gems_json || '{}')).reduce((a, b) => a + b, 0), 'gems added');
        const again = await call(A, 'POST', '/api/hunts/book/claim', { tier: 1 });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
        db.prepare('UPDATE hunt_weekly SET points = 200 WHERE user_id = ?').run(uid);
        const maxed = await read(A, '/api/hunts');
        assert.ok(maxed.bookTiers.every((t) => t.canClaim || t.claimed));
        await ok(A, 'POST', '/api/hunts/book/claim', { tier: 2 });
        const gold2 = db.prepare('SELECT gold, jade FROM chars WHERE user_id = ?').get(uid);
        const claim3 = await ok(A, 'POST', '/api/hunts/book/claim', { tier: 3 });
        assert.match(claim3.text, /Gold Hunt Book/);
        const gold3 = db.prepare('SELECT gold, jade FROM chars WHERE user_id = ?').get(uid);
        assert.equal(gold3.gold, gold2.gold + 9000);
        assert.equal(gold3.jade, gold2.jade + 15);
        const end = await read(A, '/api/hunts');
        assert.ok(end.bookTiers.every((t) => t.claimed));
      }],
      ['stickers: duty clears fill the 3x3 weekly board and complete lines', async () => {
        const empty = await read(A, '/api/stickers');
        assert.equal(empty.cells.length, 9);
        assert.equal(empty.filled, 0);
        assert.equal(empty.completedLines.length, 0);
        assert.equal(empty.pool.length, STICKERS.STICKERS.length);
        const reset = new Date(empty.resetsAt);
        assert.equal(reset.getUTCDay(), 1);
        assert.equal(reset.getUTCHours(), 0);
        const texts = [];
        for (let i = 0; i < 3; i++) texts.push(STICKERS.onDutyClear(uid, { mode: 'normal', name: 'Test Duty' }));
        assert.ok(texts.every((t) => /^Sticker book: got /.test(t)), 'duty clear returns sticker text');
        const mid = await read(A, '/api/stickers');
        assert.equal(mid.filled, 3);
        assert.equal(mid.completedLines.length, 1, 'first row completed');
        assert.equal(mid.lines.find((l) => l.id === 'row-0').complete, true);
        assert.equal(mid.lines.find((l) => l.id === 'row-0').canClaim, true);
        const gold0 = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        const claim = await ok(A, 'POST', '/api/stickers/claim', { lineId: 'row-0' });
        assert.match(claim.text, /Top Row/);
        assert.match(claim.text, /500 Crowns/);
        const gold1 = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        assert.equal(gold1, gold0 + 500);
        const again = await call(A, 'POST', '/api/stickers/claim', { lineId: 'row-0' });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
        const incomplete = await call(A, 'POST', '/api/stickers/claim', { lineId: 'col-2' });
        assert.equal(incomplete.status, 400);
        assert.match(incomplete.data.error, /not complete/);
        for (let i = 0; i < 6; i++) assert.ok(STICKERS.onDutyClear(uid, { mode: 'normal' }));
        assert.equal(STICKERS.onDutyClear(uid, { mode: 'normal' }), null, 'full board gives no more stickers');
        const full = await read(A, '/api/stickers');
        assert.equal(full.filled, 9);
        assert.equal(full.full, true);
        assert.equal(full.completedLines.length, 8);
        assert.equal(full.lines.find((l) => l.id === 'row-0').claimed, true);
        assert.equal(full.lines.find((l) => l.id === 'diag-0').canClaim, true);
        const gold2 = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        const diag = await ok(A, 'POST', '/api/stickers/claim', { lineId: 'diag-0' });
        assert.match(diag.text, /Main Diagonal/);
        const gold3 = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        assert.equal(gold3, gold2 + 1200);
        assert.equal(await STICKERS.onDutyClear(null, { mode: 'normal' }), null);
      }],
    ];

    for (const [name, fn] of steps) {
      try {
        await fn();
        passed++;
        console.log(`PASS ${name}`);
      } catch (err) {
        failed++;
        console.log(`FAIL ${name}\n  ${String(err.message || err).split('\n')[0]}`);
      }
    }
  } catch (err) {
    failed++;
    console.log(`ERROR ${err.message || err}`);
  } finally {
    try { cleanupFixtures(); } catch (err) { console.log(`CLEANUP ERROR ${err.message || err}`); failed++; }
    await stopServer(child);
    try { db.close(); } catch { /* already closed */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
