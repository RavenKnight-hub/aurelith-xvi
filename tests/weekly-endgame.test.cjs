'use strict';
// Permanent integration test for the weekly endgame loop: capped Raid Tokens,
// Raid Token and Crown gear augments, Savage/Ultimate/Chaotic weekly lockouts
// and the first-clear reward chest. Starts its own server, creates one fixture
// account, checks the rules and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');
const { SLOTS, gearId } = require('../server/seed');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'EndgameCheckA';
let BASE = '';
const TRACKED_PARTIES = new Set();
const TRACKED_RUNS = new Set();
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
    env: { ...process.env, PORT: String(port), DF_FILL_WAIT_MS: '200' },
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
  const partyIds = new Set([
    ...TRACKED_PARTIES,
    ...(ids.length ? db.prepare(`SELECT DISTINCT party_id FROM party_members WHERE user_id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => r.party_id) : []),
    ...(ids.length ? db.prepare(`SELECT id FROM parties WHERE leader IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => r.id) : []),
  ]);
  const runIds = new Set(TRACKED_RUNS);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const pid of partyIds) {
      for (const r of db.prepare('SELECT id FROM raid_runs WHERE party_id = ?').all(pid)) runIds.add(r.id);
      for (const t of tables) if (t !== 'raid_runs' && colsOf(t).includes('party_id')) db.prepare(`DELETE FROM ${t} WHERE party_id = ?`).run(pid);
      db.prepare('DELETE FROM raid_runs WHERE party_id = ?').run(pid);
      db.prepare('DELETE FROM parties WHERE id = ?').run(pid);
    }
    for (const rid of runIds) {
      db.prepare('DELETE FROM raid_hits WHERE run_id = ?').run(rid);
      db.prepare('DELETE FROM raid_runs WHERE id = ?').run(rid);
    }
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
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, gold = 50000, rtokens = 100, exp = 0 WHERE user_id = ?').run(uid);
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

async function waitForRun(token, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const d = await read(token, '/api/dutyfinder');
    if (d.run) {
      TRACKED_RUNS.add(d.run.id);
      const p = await read(token, '/api/party');
      if (p.party) TRACKED_PARTIES.add(p.party.id);
      return d.run;
    }
    await sleep(100);
  }
  throw new Error('Duty Finder did not start a duty in time');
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
      ['weekly: view shows the cap, reset time, hard modes and gear augments', async () => {
        const d = await read(A, '/api/endgame');
        assert.equal(d.cap, 450);
        assert.equal(d.earned, 0);
        assert.equal(d.left, 450);
        assert.equal(d.capped, false);
        assert.equal(d.balance, 100);
        assert.equal(d.augmentMax, 5);
        assert.equal(d.augmentPowerPct, 8);
        assert.deepEqual(d.chests, []);
        assert.deepEqual(d.cleared, []);
        assert.deepEqual(d.modes.map((m) => m.id).sort(), ['chaotic', 'savage', 'ultimate']);
        assert.ok(d.modes.every((m) => m.weeklyLockout));
        const reset = new Date(d.resetsAt);
        assert.equal(reset.getUTCDay(), 1);
        assert.equal(reset.getUTCHours(), 0);
        assert.equal(reset.getUTCMinutes(), 0);
        assert.ok(d.resetsAt > Date.now());
        assert.ok(d.resetsAt - Date.now() <= 7 * 86400000);
        const target = d.gear.find((g) => g.slot === 'weapon' && g.equipped) || d.gear[0];
        assert.ok(target, 'fixture has gear');
        assert.equal(target.augment, 0);
        assert.equal(target.next.tokens, 10);
        assert.equal(target.next.crowns, 1000);
        assert.equal(target.next.canAfford, true);
      }],
      ['weekly: Raid Tokens and Crowns buy gear augments that raise item level', async () => {
        const before = await read(A, '/api/endgame');
        const target = before.gear.find((g) => g.slot === 'weapon' && g.equipped) || before.gear[0];
        const up = await ok(A, 'POST', '/api/endgame/upgrade', { invId: target.id });
        assert.equal(up.augment, 1);
        assert.ok(up.power > target.power, 'augment raises item level');
        assert.match(up.itemName, /Augment 1/);
        const ch = db.prepare('SELECT rtokens, gold FROM chars WHERE user_id = ?').get(uid);
        assert.equal(ch.rtokens, 90);
        assert.equal(ch.gold, 49000);
        const after = await read(A, '/api/endgame');
        const updated = after.gear.find((g) => g.id === target.id);
        assert.equal(updated.augment, 1);
        assert.equal(updated.name, up.itemName);
        assert.equal(updated.next.tokens, 20);
        assert.equal(updated.next.crowns, 2500);
        assert.ok(updated.next.canAfford);
        assert.equal(db.prepare('SELECT augment FROM items WHERE id = ?').get(target.id).augment, 1);
      }],
      ['weekly: an augment fails when the player lacks Raid Tokens', async () => {
        const d = await read(A, '/api/endgame');
        const target = d.gear.find((g) => g.augment === 1);
        db.prepare('UPDATE chars SET rtokens = 0 WHERE user_id = ?').run(uid);
        const fail = await call(A, 'POST', '/api/endgame/upgrade', { invId: target.id });
        assert.equal(fail.status, 400);
        assert.match(fail.data.error, /costs 20 Raid Tokens/);
        assert.equal(db.prepare('SELECT augment FROM items WHERE id = ?').get(target.id).augment, 1);
      }],
      ['weekly: first Savage clear hits the token cap, locks the duty and gives a chest', async () => {
        const before = await read(A, '/api/endgame');
        db.prepare('UPDATE endgame_weekly SET tokens_earned = 449 WHERE user_id = ? AND week_key = ?').run(uid, before.weekKey);
        db.prepare('UPDATE chars SET rtokens = 0, gold = 50000 WHERE user_id = ?').run(uid);
        await ok(A, 'POST', '/api/dutyfinder/join', { mode: 'savage', floor: 1, fill: true });
        const run = await waitForRun(A);
        assert.equal(run.mode, 'savage');
        assert.equal(run.floor, 1);
        db.prepare('UPDATE raid_runs SET hp = 1 WHERE id = ?').run(run.id);
        const win = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(win.status, 'won');
        const lines = win.lines.join(' ');
        assert.match(lines, /You clear/);
        assert.match(lines, /weekly cap/);
        assert.match(lines, /First-clear chest ready: Savage First-Clear Chest/);
        assert.equal(db.prepare('SELECT rtokens FROM chars WHERE user_id = ?').get(uid).rtokens, 1, 'only 1 token fits under the cap');
        assert.equal(db.prepare('SELECT tokens_earned FROM endgame_weekly WHERE user_id = ? AND week_key = ?').get(uid, before.weekKey).tokens_earned, 450);
        const lock = db.prepare('SELECT * FROM endgame_lockouts WHERE user_id = ? AND week_key = ?').get(uid, before.weekKey);
        assert.ok(lock);
        assert.equal(lock.mode, 'savage');
        assert.equal(lock.floor, 1);
        const d = await read(A, '/api/endgame');
        assert.equal(d.earned, 450);
        assert.equal(d.left, 0);
        assert.equal(d.capped, true);
        assert.equal(d.chests.length, 1);
        assert.equal(d.chests[0].name, 'Savage First-Clear Chest');
        assert.equal(d.chests[0].reward.tokens, 20);
        assert.equal(d.cleared.length, 1);
        assert.equal(d.cleared[0].mode, 'savage');
        assert.equal(d.cleared[0].floor, 1);
        assert.ok(d.cleared[0].name.length > 0);
        const df = await read(A, '/api/dutyfinder');
        assert.equal(df.duties.find((x) => x.mode === 'savage' && x.floor === 1).weeklyLocked, true);
        assert.equal(df.roulettes.find((r) => r.id === 'expert').eligible, true, 'other Savage floors are still open');
        const blocked = await call(A, 'POST', '/api/dutyfinder/join', { mode: 'savage', floor: 1, fill: false });
        assert.equal(blocked.status, 400);
        assert.match(blocked.data.error, /locked for this week/);
      }],
      ['weekly: first-clear chest opens once and its tokens obey the cap', async () => {
        const before = await read(A, '/api/endgame');
        const chest = before.chests[0];
        const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        const itemsBefore = db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ?').get(uid).c;
        const open = await ok(A, 'POST', '/api/endgame/chest/claim', { id: chest.id });
        assert.match(open.text, /Opened Savage First-Clear Chest/);
        assert.match(open.text, /weekly cap/);
        assert.equal(open.tokensAdded, 0);
        const ch = db.prepare('SELECT gold, rtokens FROM chars WHERE user_id = ?').get(uid);
        assert.ok(ch.gold > goldBefore, 'chest pays Crowns');
        assert.equal(ch.rtokens, 1, 'capped chest adds no tokens');
        assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ?').get(uid).c, itemsBefore + 1, 'chest gives a gear piece');
        assert.equal(db.prepare('SELECT claimed FROM endgame_chests WHERE id = ?').get(chest.id).claimed, 1);
        const after = await read(A, '/api/endgame');
        assert.equal(after.chests.length, 0);
        assert.equal(after.earned, 450);
        const again = await call(A, 'POST', '/api/endgame/chest/claim', { id: chest.id });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /not available/);
      }],
      ['weekly: all locked Savage floors are removed from the Expert Roulette', async () => {
        const d = await read(A, '/api/endgame');
        for (const floor of [2, 3, 4]) {
          const key = `1:savage:${floor}`;
          db.prepare('INSERT OR IGNORE INTO endgame_lockouts (user_id, week_key, duty_key, area_id, mode, floor, duty_name, cleared_at) VALUES (?,?,?,?,?,?,?,?)')
            .run(uid, d.weekKey, key, 1, 'savage', floor, `Savage Floor ${floor}`, Date.now());
        }
        const df = await read(A, '/api/dutyfinder');
        for (const floor of [1, 2, 3, 4]) assert.equal(df.duties.find((x) => x.mode === 'savage' && x.floor === floor).weeklyLocked, true);
        const expert = df.roulettes.find((r) => r.id === 'expert');
        assert.equal(expert.eligible, false);
        assert.match(expert.reason, /locked for this week/);
        const blocked = await call(A, 'POST', '/api/dutyfinder/join', { roulette: 'expert', fill: true });
        assert.equal(blocked.status, 400);
        assert.match(blocked.data.error, /locked for this week/);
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
