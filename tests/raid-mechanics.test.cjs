'use strict';
// Permanent integration test for deeper boss fights: phases, turn prompts for
// stack and spread markers, interrupt and soak checks, and the enrage timer.
// Starts its own server on a free port, creates one fixture account in the
// local database, checks the rules, and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');
const { SLOTS, gearId } = require('../server/seed');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'RaidCheckA';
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
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, gold = 1000, rtokens = 0, exp = 0 WHERE user_id = ?').run(uid);
  return { id: uid, token };
}

function resetHealth(uid) {
  db.prepare('UPDATE chars SET health_now = 1000000, hp_at = 0 WHERE user_id = ?').run(uid);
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

async function queueRoulette(token, roulette) {
  await ok(token, 'POST', '/api/dutyfinder/join', { roulette, fill: true });
  return waitForRun(token);
}

function expireMech(runId) {
  const row = db.prepare('SELECT mech FROM raid_runs WHERE id = ?').get(runId);
  assert.ok(row && row.mech, 'run has no active prompt to expire');
  const mech = JSON.parse(row.mech);
  mech.ends = Date.now() - 1000;
  db.prepare('UPDATE raid_runs SET mech = ? WHERE id = ?').run(JSON.stringify(mech), runId);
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
      ['raid: starts a two-phase Savage duty with NPC fill', async () => {
        const run = await queueRoulette(A, 'expert');
        assert.equal(run.mode, 'savage');
        assert.equal(run.phase, 1);
        assert.equal(run.phaseCount, 2);
        assert.equal(run.phaseName, 'Opening');
        assert.equal(run.turns, 0);
        const p = await read(A, '/api/party');
        assert.equal(p.party.members.length, 8);
        const npcs = db.prepare(`SELECT COUNT(*) c FROM party_members pm JOIN users u ON u.id = pm.user_id
          WHERE pm.party_id = ? AND u.npc = 1`).get(p.party.id).c;
        assert.equal(npcs, 7);
        db.prepare('UPDATE raid_runs SET hp = 1000000, max_hp = 1000000, turns = 1 WHERE id = ?').run(run.id);
      }],
      ['raid: turn 2 stack prompt locks attacks until every member answers', async () => {
        const runId = [...TRACKED_RUNS][0];
        const a1 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(a1.run.turns, 2);
        assert.ok(a1.run.mech, 'stack prompt should start on turn 2');
        assert.equal(a1.run.mech.key, 'stack');
        assert.equal(a1.run.mech.kind, 'marker');
        assert.equal(a1.run.mech.rule, 'all');
        assert.equal(a1.run.mech.turn, 2);
        assert.equal(a1.run.mech.answered, 7, 'seven NPCs answer stack markers');
        assert.match(a1.lines.join(' '), /turn prompt: Stack Marker/);
        const locked = await call(A, 'POST', '/api/raid/attack', {});
        assert.equal(locked.status, 400);
        assert.match(locked.data.error, /Resolve the turn prompt first/);
        const r1 = await ok(A, 'POST', '/api/raid/respond', { action: 'Stack' });
        assert.equal(r1.run.mech, null);
        assert.match(r1.lines.join(' '), /Stack Marker resolves\. The party is safe/);
        const rows = db.prepare("SELECT mech FROM raid_runs WHERE id = ?").get(runId);
        assert.equal(rows.mech, '');
      }],
      ['raid: turn 4 spread prompt resolves for the party', async () => {
        const runId = [...TRACKED_RUNS][0];
        db.prepare('UPDATE raid_runs SET turns = 3 WHERE id = ?').run(runId);
        const a2 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.ok(a2.run.mech, 'spread prompt should start on turn 4');
        assert.equal(a2.run.mech.key, 'spread');
        assert.equal(a2.run.mech.turn, 4);
        assert.equal(a2.run.mech.rule, 'all');
        assert.equal(a2.run.mech.answered, 7);
        const r2 = await ok(A, 'POST', '/api/raid/respond', { action: 'Spread' });
        assert.equal(r2.run.mech, null);
        assert.match(r2.lines.join(' '), /Spread Marker resolves\. The party is safe/);
      }],
      ['raid: interrupt and soak checks need one player answer', async () => {
        const runId = [...TRACKED_RUNS][0];
        db.prepare('UPDATE raid_runs SET turns = 5 WHERE id = ?').run(runId);
        const a3 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(a3.run.mech.key, 'interrupt');
        assert.equal(a3.run.mech.kind, 'check');
        assert.equal(a3.run.mech.rule, 'any');
        assert.equal(a3.run.mech.turn, 6);
        assert.equal(a3.run.mech.answered, 0, 'NPCs do not answer interrupt checks');
        const r3 = await ok(A, 'POST', '/api/raid/respond', { action: 'Interrupt' });
        assert.equal(r3.run.mech, null);
        assert.match(r3.lines.join(' '), /Interrupt Check resolves\. The party is safe/);
        db.prepare('UPDATE raid_runs SET turns = 7 WHERE id = ?').run(runId);
        const a4 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(a4.run.mech.key, 'soak');
        assert.equal(a4.run.mech.kind, 'check');
        assert.equal(a4.run.mech.rule, 'any');
        assert.equal(a4.run.mech.answered, 0, 'NPCs do not answer soak checks');
        const r4 = await ok(A, 'POST', '/api/raid/respond', { action: 'Soak' });
        assert.equal(r4.run.mech, null);
        assert.match(r4.lines.join(' '), /Soak Check resolves\. The party is safe/);
      }],
      ['raid: crosses to phase 2 at half health and clears the duty', async () => {
        const runId = [...TRACKED_RUNS][0];
        db.prepare('UPDATE raid_runs SET hp = 500001, max_hp = 1000000, turns = 9 WHERE id = ?').run(runId);
        const a5 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(a5.run.phase, 2);
        assert.equal(a5.run.phaseName, 'Pressure');
        assert.equal(a5.run.phaseCount, 2);
        assert.match(a5.lines.join(' '), /enters phase 2\/2: Pressure/);
        assert.ok(a5.run.mech, 'phase 2 should have a prompt');
        assert.equal(a5.run.mech.key, 'spread');
        assert.equal(a5.run.mech.turn, 10);
        assert.equal(a5.run.mech.phase, 2);
        const r5 = await ok(A, 'POST', '/api/raid/respond', { action: 'Spread' });
        assert.equal(r5.run.mech, null);
        db.prepare('UPDATE raid_runs SET hp = 1, max_hp = 1000000, turns = 11 WHERE id = ?').run(runId);
        const win = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(win.status, 'won');
        assert.match(win.lines.join(' '), /You clear/);
        assert.equal(db.prepare('SELECT 1 FROM party_members WHERE user_id = ?').get(uid), undefined);
      }],
      ['raid: failed interrupt and soak checks damage the party on Normal', async () => {
        resetHealth(uid);
        const run = await queueRoulette(A, 'leveling');
        assert.equal(run.mode, 'normal');
        assert.equal(run.phaseCount, 1);
        assert.equal(run.phaseName, 'Opening');
        db.prepare('UPDATE raid_runs SET hp = 1000000, max_hp = 1000000, turns = 5 WHERE id = ?').run(run.id);
        const b1 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(b1.run.mech.key, 'interrupt');
        assert.equal(b1.run.mech.rule, 'any');
        const hpBefore = db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now;
        expireMech(run.id);
        const f1 = await ok(A, 'POST', '/api/raid/respond', { action: 'Interrupt' });
        assert.equal(f1.status, 'open');
        assert.equal(f1.run.mech, null);
        assert.match(f1.lines.join(' '), /Interrupt Check is not resolved/);
        const hpAfter = db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now;
        assert.ok(hpAfter < hpBefore, 'failed interrupt should damage the party');
        db.prepare('UPDATE raid_runs SET turns = 7 WHERE id = ?').run(run.id);
        const b2 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(b2.run.mech.key, 'soak');
        assert.equal(b2.run.mech.rule, 'any');
        const hpBefore2 = db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now;
        expireMech(run.id);
        const f2 = await ok(A, 'POST', '/api/raid/respond', { action: 'Soak' });
        assert.equal(f2.status, 'open');
        assert.equal(f2.run.mech, null);
        assert.match(f2.lines.join(' '), /Soak Check is not resolved/);
        const hpAfter2 = db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now;
        assert.ok(hpAfter2 < hpBefore2, 'failed soak should damage the party');
      }],
      ['raid: enrage timer expiry fails the duty and releases the party', async () => {
        const runId = [...TRACKED_RUNS].at(-1);
        db.prepare('UPDATE raid_runs SET enrage = ?, ends = ? WHERE id = ?').run(Date.now() - 1000, Date.now() + 600000, runId);
        const enr = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(enr.status, 'lost');
        assert.match(enr.lines.join(' '), /enrage timer runs out\. The boss wipes the party/);
        assert.equal(db.prepare('SELECT 1 FROM party_members WHERE user_id = ?').get(uid), undefined);
        assert.equal(db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now, 0);
      }],
      ['raid: failed check wipes a body-check duty in Savage', async () => {
        resetHealth(uid);
        const run = await queueRoulette(A, 'expert');
        assert.equal(run.mode, 'savage');
        db.prepare('UPDATE raid_runs SET hp = 1000000, max_hp = 1000000, turns = 5 WHERE id = ?').run(run.id);
        const c1 = await ok(A, 'POST', '/api/raid/attack', {});
        assert.equal(c1.run.mech.key, 'interrupt');
        expireMech(run.id);
        const fail = await ok(A, 'POST', '/api/raid/respond', { action: 'Dodge' });
        assert.equal(fail.status, 'lost');
        assert.match(fail.lines.join(' '), /body check wipes the party/);
        assert.equal(db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now, 0);
        assert.equal(db.prepare('SELECT 1 FROM party_members WHERE user_id = ?').get(uid), undefined);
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
