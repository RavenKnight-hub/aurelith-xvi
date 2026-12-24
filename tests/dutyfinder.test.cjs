'use strict';
// Permanent integration test for Duty Finder roulettes, role matching, NPC
// fill, daily role bonuses, and level and gear rules.
// Starts its own server on a free port, creates three fixture accounts in the
// local database, checks the rules, and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');
const { SLOTS, gearId } = require('../server/seed');
const { roleInNeed, dutyDayKey } = require('../server/raids');

const ROOT = path.join(__dirname, '..');
const USERS = { A: 'DFCheckA', B: 'DFCheckB', C: 'DFCheckC' };
const NEED = roleInNeed(dutyDayKey());
const CLASS_BY_ROLE = { Tank: 'Gladiator', Healer: 'Conjurer', DPS: 'Pugilist' };
const OTHER_ROLE = NEED === 'Tank' ? 'Healer' : 'Tank';
let BASE = '';
const TRACKED_PARTIES = new Set();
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
    env: { ...process.env, PORT: String(port), DF_FILL_WAIT_MS: '250' },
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
  const names = Object.values(USERS).map((u) => u.toLowerCase());
  const ids = db.prepare('SELECT id FROM users WHERE username_lc IN (?, ?, ?)').all(...names).map((r) => r.id);
  if (!ids.length) return;
  const ph = ids.map(() => '?').join(',');
  const partyIds = new Set([
    ...TRACKED_PARTIES,
    ...db.prepare(`SELECT DISTINCT party_id FROM party_members WHERE user_id IN (${ph})`).all(...ids).map((r) => r.party_id),
    ...db.prepare(`SELECT id FROM parties WHERE leader IN (${ph})`).all(...ids).map((r) => r.id),
  ]);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const pid of partyIds) {
      db.prepare('DELETE FROM raid_hits WHERE run_id IN (SELECT id FROM raid_runs WHERE party_id = ?)').run(pid);
      db.prepare('DELETE FROM raid_runs WHERE party_id = ?').run(pid);
      for (const t of tables) if (t !== 'raid_runs' && colsOf(t).includes('party_id')) db.prepare(`DELETE FROM ${t} WHERE party_id = ?`).run(pid);
      db.prepare('DELETE FROM parties WHERE id = ?').run(pid);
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

function setupFixtures() {
  const t = Date.now();
  const out = {};
  const plan = { A: NEED, B: OTHER_ROLE, C: 'DPS' };
  for (const [key, username] of Object.entries(USERS)) {
    const cls = CLASS_BY_ROLE[plan[key]];
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, cls);
    equipSet(uid, cls, 2);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    db.prepare('UPDATE chars SET level = 20, area_id = 1, gold = 1000, rtokens = 0, exp = 0 WHERE user_id = ?').run(uid);
    out[key] = { id: uid, token, cls };
  }
  return out;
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

async function waitForRun(token, timeout = 7000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const d = await read(token, '/api/dutyfinder');
    if (d.run) return d;
    await sleep(100);
  }
  throw new Error('Duty Finder did not start a duty in time');
}

async function queuePair(f) {
  await ok(f.A.token, 'POST', '/api/dutyfinder/join', { roulette: 'leveling', fill: true });
  await ok(f.B.token, 'POST', '/api/dutyfinder/join', { roulette: 'leveling', fill: true });
  const d = await waitForRun(f.A.token);
  const p = await read(f.A.token, '/api/party');
  if (p.party) TRACKED_PARTIES.add(p.party.id);
  assert.equal(d.run.roulette, 'leveling');
  assert.equal(d.run.rouletteName, 'Leveling Roulette');
  assert.equal(d.run.mode, 'normal');
  return d.run;
}

async function clearRun(token, runId) {
  db.prepare('UPDATE raid_runs SET hp = 1 WHERE id = ?').run(runId);
  return ok(token, 'POST', '/api/raid/attack', {});
}

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  let fixtures = null;
  try {
    cleanupFixtures();
    child = await bootServer();
    fixtures = setupFixtures();
    const f = { A: { token: fixtures.A.token }, B: { token: fixtures.B.token }, C: { token: fixtures.C.token } };
    const ids = Object.values(fixtures).map((x) => x.id);

    const steps = [
      ['duty finder: exposes three roulettes, daily bonus rates and Role in Need', async () => {
        const d = await read(f.A.token, '/api/dutyfinder');
        assert.equal(d.roulettes.length, 3);
        assert.deepEqual(d.roulettes.map((r) => r.id), ['leveling', 'expert', 'trial']);
        assert.equal(d.roleInNeed, NEED);
        assert.equal(d.role, NEED);
        assert.equal(d.dailyPct, 50);
        assert.equal(d.rolePct, 25);
        assert.equal(d.roleBonusReady, true);
        assert.equal(d.roleBonusDone, false);
        const leveling = d.roulettes.find((r) => r.id === 'leveling');
        assert.equal(leveling.eligible, true);
        assert.ok(leveling.duties.length >= 1);
        const b = await read(f.B.token, '/api/dutyfinder');
        assert.equal(b.role, OTHER_ROLE);
        assert.equal(b.roleBonusReady, false);
      }],
      ['duty finder: blocks a roulette when the character level is too low', async () => {
        db.prepare('UPDATE chars SET level = 1 WHERE user_id = ?').run(fixtures.C.id);
        const r = await call(f.C.token, 'POST', '/api/dutyfinder/join', { roulette: 'trial', fill: true });
        assert.equal(r.status, 400);
        assert.match(r.data.error, /needs level 6/);
        const d = await read(f.C.token, '/api/dutyfinder');
        const trial = d.roulettes.find((x) => x.id === 'trial');
        assert.equal(trial.eligible, false);
        assert.match(trial.reason, /needs level 6/);
      }],
      ['duty finder: blocks a direct duty when the item level is too low', async () => {
        db.prepare('UPDATE chars SET level = 20 WHERE user_id = ?').run(fixtures.C.id);
        db.prepare('DELETE FROM items WHERE owner = ?').run(fixtures.C.id);
        const r = await call(f.C.token, 'POST', '/api/dutyfinder/join', { mode: 'ultimate', floor: 1, fill: true });
        assert.equal(r.status, 400);
        assert.match(r.data.error, /needs item level 16/);
        const d = await read(f.C.token, '/api/dutyfinder');
        assert.equal(d.ilvl, 0);
        const trial = d.roulettes.find((x) => x.id === 'trial');
        assert.equal(trial.eligible, false);
        assert.match(trial.reason, /needs item level 6/);
      }],
      ['duty finder: matches two real roles and fills six NPC slots', async () => {
        const run = await queuePair(f);
        const p = await read(f.A.token, '/api/party');
        if (p.party) TRACKED_PARTIES.add(p.party.id);
        assert.equal(p.party.members.length, 8);
        const counts = { Tank: 0, Healer: 0, DPS: 0 };
        for (const m of p.party.members) counts[m.role]++;
        assert.deepEqual(counts, { Tank: 2, Healer: 2, DPS: 4 });
        assert.ok(p.party.members.some((m) => m.userId === fixtures.A.id));
        assert.ok(p.party.members.some((m) => m.userId === fixtures.B.id));
        const npcs = db.prepare(`SELECT COUNT(*) c FROM party_members pm JOIN users u ON u.id = pm.user_id
          WHERE pm.party_id = ? AND u.npc = 1`).get(p.party.id).c;
        assert.equal(npcs, 6);
        assert.equal(run.roulette, 'leveling');
        assert.equal(run.level > 0, true);
        assert.ok(run.name && run.name.length > 0);
      }],
      ['duty finder: pays the daily roulette and Role in Need bonuses once', async () => {
        const beforeA = db.prepare('SELECT rtokens, gold FROM chars WHERE user_id = ?').get(fixtures.A.id);
        const beforeB = db.prepare('SELECT rtokens, gold FROM chars WHERE user_id = ?').get(fixtures.B.id);
        assert.equal(beforeA.rtokens, 0);
        assert.equal(beforeB.rtokens, 0);
        const d = await read(f.A.token, '/api/dutyfinder');
        const runId = d.run.id;
        const res = await clearRun(f.A.token, runId);
        assert.equal(res.status, 'won');
        assert.match(res.lines.join(' '), /Duty Finder bonus/);
        assert.match(res.lines.join(' '), /Role in Need/);
        const rowsA = db.prepare('SELECT kind FROM duty_daily_rewards WHERE user_id = ? AND day_key = ?').all(fixtures.A.id, dutyDayKey()).map((r) => r.kind).sort();
        const rowsB = db.prepare('SELECT kind FROM duty_daily_rewards WHERE user_id = ? AND day_key = ?').all(fixtures.B.id, dutyDayKey()).map((r) => r.kind);
        assert.deepEqual(rowsA, ['role', 'roulette:leveling']);
        assert.deepEqual(rowsB, ['roulette:leveling']);
        const afterA = db.prepare('SELECT rtokens, gold FROM chars WHERE user_id = ?').get(fixtures.A.id);
        const afterB = db.prepare('SELECT rtokens, gold FROM chars WHERE user_id = ?').get(fixtures.B.id);
        assert.equal(afterA.rtokens - beforeA.rtokens, 4, 'Role in Need gets base 2 tokens + roulette 1 + role 1');
        assert.equal(afterB.rtokens - beforeB.rtokens, 3, 'other role gets base 2 tokens + roulette 1');
        assert.ok(afterA.gold - beforeA.gold > afterB.gold - beforeB.gold, 'Role in Need gold bonus is larger');
        for (const id of ids.slice(0, 2)) {
          const member = db.prepare('SELECT 1 FROM party_members WHERE user_id = ?').get(id);
          assert.equal(member, undefined, 'Duty Finder party should release members after the clear');
        }
        const npcMembers = db.prepare('SELECT COUNT(*) c FROM party_members pm JOIN users u ON u.id = pm.user_id WHERE u.npc = 1').get().c;
        assert.equal(npcMembers, 0);
        const view = await read(f.A.token, '/api/dutyfinder');
        assert.equal(view.party, false);
        assert.equal(view.roleBonusDone, true);
        assert.equal(view.roulettes.find((r) => r.id === 'leveling').dailyDone, true);
      }],
      ['duty finder: does not pay daily bonuses twice on the same day', async () => {
        const beforeA = db.prepare('SELECT rtokens FROM chars WHERE user_id = ?').get(fixtures.A.id).rtokens;
        const beforeB = db.prepare('SELECT rtokens FROM chars WHERE user_id = ?').get(fixtures.B.id).rtokens;
        const run = await queuePair(f);
        const res = await clearRun(f.A.token, run.id);
        assert.equal(res.status, 'won');
        assert.doesNotMatch(res.lines.join(' '), /Duty Finder bonus/);
        const afterA = db.prepare('SELECT rtokens FROM chars WHERE user_id = ?').get(fixtures.A.id).rtokens;
        const afterB = db.prepare('SELECT rtokens FROM chars WHERE user_id = ?').get(fixtures.B.id).rtokens;
        assert.equal(afterA - beforeA, 2, 'second clear pays only the base Normal tokens');
        assert.equal(afterB - beforeB, 2, 'second clear pays only the base Normal tokens');
        const countA = db.prepare('SELECT COUNT(*) c FROM duty_daily_rewards WHERE user_id = ? AND day_key = ?').get(fixtures.A.id, dutyDayKey()).c;
        const countB = db.prepare('SELECT COUNT(*) c FROM duty_daily_rewards WHERE user_id = ? AND day_key = ?').get(fixtures.B.id, dutyDayKey()).c;
        assert.equal(countA, 2);
        assert.equal(countB, 1);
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
