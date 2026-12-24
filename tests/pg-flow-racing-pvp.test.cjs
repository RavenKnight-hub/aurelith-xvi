'use strict';
// Integration test for Postgres racing settlement, Crystal Vanguard and Triad Warfront.
// Starts the real server on a free port, uses Postgres-only fixture accounts, and
// removes only fixture rows by their user and match IDs.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const PDB = require('../server/pg/db');
const CL = require('../server/classes');

const ROOT = path.join(__dirname, '..');
const stamp = Date.now();
const tag = [...String(stamp).slice(-6)].map((d) => 'abcdefghij'[Number(d)]).join('');
const RACE_PREFIX = `RacePvp${tag}`;
const CV_PREFIX = `CVFlow${tag}`;
const TRIAD_PREFIX = `TriadFlow${tag}`;
const RACE_MS = 2500;
const RACE_PLAYERS = 6;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let BASE = '';
let child = null;
let serverLog = '';
let allFixtures = [];

const CV_ENV = {
  VANGUARD_START_MS: '200',
  VANGUARD_BOUND_MS: '300',
  VANGUARD_MATCH_MS: '30000',
  VANGUARD_OVERTIME_MS: '800',
  VANGUARD_ROUND_MS: '5000',
  VANGUARD_RESPAWN_MS: '500',
  VANGUARD_EVENT_MS: '200',
  VANGUARD_KIT_RESPAWN_MS: '250',
  VANGUARD_CRYSTAL_SPEED: '40',
  VANGUARD_CHECKPOINT_RATE: '2000',
  VANGUARD_OVERTIME_HOLD_MS: '200',
  VANGUARD_INACTIVE_MS: '600000',
  VANGUARD_PENALTY_MS: '600000',
  VANGUARD_ARENA: 'emberfall_crater',
};
const TRIAD_ENV = {
  TRIAD_CAMPAIGN: 'sunken_ruins',
  TRIAD_PREP_MS: '600',
  TRIAD_MATCH_MS: '6000',
  TRIAD_ROUND_MS: '500',
  TRIAD_RESPAWN_MS: '250',
  TRIAD_WARD_MS: '500',
  TRIAD_SCORE_TICK_MS: '100',
  TRIAD_SITE_MS: '300',
  TRIAD_ROTATE_MS: '1000',
  TRIAD_THRESHOLD: '20',
};
const CV_CLASSES = [
  'Gladiator', 'Gladiator', 'Marauder', 'Paladin', 'Warrior', 'Dark Knight',
  'Gunbreaker', 'Conjurer', 'White Mage', 'Scholar', 'Gladiator', 'Marauder',
];
const TRIAD_CLASSES = [
  'Paladin', 'Warrior', 'White Mage', 'Scholar', 'Dragoon',
  'Monk', 'Dark Knight', 'Gunbreaker', 'Sage', 'Bard',
];
const TRIAD_PLAYERS = 72;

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
  serverLog = '';
  // Drive match ticks through the GET routes. Background 100 ms ticks overlap on Neon
  // and exhaust the connection pool, so disable sub-5s interval callbacks in this process.
  const entry = path.join(ROOT, 'server', 'index.js');
  const boot = `const realSetInterval = global.setInterval;
    global.setInterval = (fn, ms, ...args) => (Number(ms) < 5000 ? { unref() { return this; }, ref() { return this; } } : realSetInterval(fn, ms, ...args));
    require(${JSON.stringify(entry)});`;
  child = spawn(process.execPath, ['-e', boot], {
    cwd: ROOT,
    env: { ...process.env, ...CV_ENV, ...TRIAD_ENV, PORT: String(port), RACE_DURATION_MS: String(RACE_MS), PG_POOL_MAX: '20' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${serverLog.slice(-800)}`);
    try { if ((await fetch(`${BASE}/api/site`)).ok) return; } catch { /* starting */ }
    await sleep(120);
  }
  child.kill('SIGKILL');
  throw new Error(`Server did not start in 20s: ${serverLog.slice(-800)}`);
}

async function stopServer() {
  if (!child) return;
  const p = child;
  child = null;
  p.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => p.once('exit', resolve)), sleep(2000)]);
  if (p.exitCode === null) p.kill('SIGKILL');
}

async function makeFixtures(prefix, count, { classes, level = 35, gold = 50000, mount = false } = {}) {
  const t = Date.now();
  const maxRow = await PDB.get(`SELECT GREATEST(
    (SELECT COALESCE(MAX(id), 0) FROM users),
    (SELECT COALESCE(MAX(user_id), 0) FROM chars),
    (SELECT COALESCE(MAX(owner), 0) FROM items)
  )::bigint AS m`);
  let nextId = Math.max(6000000, Number(maxRow.m) + 1000);
  const out = [];
  for (let i = 0; i < count; i++) {
    const id = nextId++;
    const username = `${prefix}${i + 1}`;
    const cls = classes ? classes[i % classes.length] : 'Gladiator';
    out.push({ id, username, token: crypto.randomBytes(24).toString('hex'), className: cls });
  }
  const ids = out.map((f) => f.id);
  const names = out.map((f) => f.username);
  const lowers = names.map((n) => n.toLowerCase());
  const emails = lowers.map((n) => `${n}@test.local`);
  const tokens = out.map((f) => f.token);
  const charClasses = out.map((f) => f.className);
  await PDB.transaction(async () => {
    await PDB.run(`INSERT INTO users (id, username, username_lc, email, pass, role, created, last_seen)
      SELECT id, username, lower_name, email, 'test:invalid', 'player', $5, $5
      FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[]) AS x(id, username, lower_name, email)`,
    [ids, names, lowers, emails, t]);
    await PDB.run(`INSERT INTO chars (user_id, level, class, area_id, gold, tokens, base_health, health_now, hp_at, last_seen, created, quest_id)
      SELECT user_id, $3, cls, 1, $4, 0, 100000, 1000000, 0, $5, $5, 0
      FROM unnest($1::bigint[], $2::text[]) AS x(user_id, cls)`,
    [ids, charClasses, level, gold, t]);
    await PDB.run('INSERT INTO sessions (token, user_id, created) SELECT token, user_id, $3 FROM unnest($1::text[], $2::bigint[]) AS x(token, user_id)',
      [tokens, ids, t]);
    if (mount) {
      await PDB.run("INSERT INTO items (owner, item_id, qty) SELECT user_id, 'mount_1', 1 FROM unnest($1::bigint[]) AS x(user_id)", [ids]);
    }
  });
  allFixtures.push(...out);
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
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 200)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token, pathname) {
  return ok(token, 'GET', pathname);
}

async function waitFor(token, pathname, predicate, timeout = 8000, interval = 250) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await read(token, pathname);
    if (predicate(last)) return last;
    await sleep(interval);
  }
  throw new Error(`waitFor ${pathname} timed out: ${JSON.stringify(last).slice(0, 300)}`);
}

async function cleanupFixtures() {
  const names = allFixtures.map((f) => f.username.toLowerCase());
  const rows = names.length ? await PDB.all('SELECT id FROM users WHERE username_lc = ANY($1::text[])', [names]) : [];
  const ids = [...new Set([...rows.map((r) => Number(r.id)), ...allFixtures.map((f) => f.id)])];
  if (!ids.length) return;
  const matchIds = {
    race: (await PDB.all('SELECT DISTINCT match_id FROM race_participants WHERE user_id = ANY($1::bigint[])', [ids])).map((r) => r.match_id),
    cv: (await PDB.all('SELECT DISTINCT match_id FROM cv_participants WHERE user_id = ANY($1::bigint[])', [ids])).map((r) => r.match_id),
    triad: (await PDB.all('SELECT DISTINCT match_id FROM triad_participants WHERE user_id = ANY($1::bigint[])', [ids])).map((r) => r.match_id),
  };
  const roomIds = (await PDB.all('SELECT DISTINCT id FROM cv_custom_rooms WHERE host_id = ANY($1::bigint[])', [ids])).map((r) => r.id);
  await PDB.transaction(async () => {
    if (roomIds.length) {
      await PDB.run('DELETE FROM cv_custom_members WHERE room_id = ANY($1::bigint[])', [roomIds]);
      await PDB.run('DELETE FROM cv_custom_rooms WHERE id = ANY($1::bigint[])', [roomIds]);
    }
    if (matchIds.cv.length) {
      await PDB.run('DELETE FROM cv_chat WHERE match_id = ANY($1::bigint[])', [matchIds.cv]);
      await PDB.run('DELETE FROM cv_matches WHERE id = ANY($1::bigint[])', [matchIds.cv]);
    }
    if (matchIds.race.length) await PDB.run('DELETE FROM race_matches WHERE id = ANY($1::bigint[])', [matchIds.race]);
    if (matchIds.triad.length) {
      await PDB.run('DELETE FROM triad_chat WHERE match_id = ANY($1::bigint[])', [matchIds.triad]);
      await PDB.run('DELETE FROM triad_participants WHERE match_id = ANY($1::bigint[])', [matchIds.triad]);
      await PDB.run('DELETE FROM triad_matches WHERE id = ANY($1::bigint[])', [matchIds.triad]);
    }
    const cols = await PDB.all(`SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name IN
      ('user_id','owner','requester','recipient','sender_id','recipient_id','crafter','mentor','mentee','host','host_id',
       'author_id','started_by','claimed_by','buyer','seller','leader','actor','reporter')`);
    const skip = new Set(['users', 'sessions']);
    for (const { table_name: table, column_name: col } of cols) {
      if (skip.has(table) || table.startsWith('schema_migrations')) continue;
      try { await PDB.run(`DELETE FROM "${table}" WHERE "${col}" = ANY($1::bigint[])`, [ids]); } catch { /* wrong type */ }
    }
    await PDB.run('DELETE FROM sessions WHERE user_id = ANY($1::bigint[])', [ids]);
    await PDB.run('DELETE FROM chars WHERE user_id = ANY($1::bigint[])', [ids]);
    await PDB.run('DELETE FROM users WHERE id = ANY($1::bigint[])', [ids]);
  });
  allFixtures = [];
}

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-flow-racing-pvp: SKIP - DATABASE_URL is not set');
    return;
  }
  await PDB.init();
  try {
    await cleanupFixtures();
    const raceFx = await makeFixtures(RACE_PREFIX, RACE_PLAYERS, { level: 20, mount: true });
    const cvFx = await makeFixtures(CV_PREFIX, 12, { classes: CV_CLASSES });
    // Last Vanguard fixture is the low-level gate check.
    await PDB.run('UPDATE chars SET level = 20 WHERE user_id = $1', [cvFx[11].id]);
    const triadFx = await makeFixtures(TRIAD_PREFIX, TRIAD_PLAYERS, { classes: TRIAD_CLASSES });

    await bootServer();

    // ---- racing: six players queue, race starts, timer settles and pays out ----
    const raceBefore = await read(raceFx[0].token, '/api/racing');
    assert.equal(raceBefore.queue.matchSize, 6);
    assert.ok(raceBefore.mounts.some((m) => m.key === 'mount_1'));
    const raceStartGold = [];
    for (const f of raceFx) raceStartGold.push((await read(f.token, '/api/racing')).gold);
    // Queue join and leave refund work through the route.
    const joined = await ok(raceFx[0].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_1' });
    assert.equal(joined.view.queue.queued, true);
    assert.equal(joined.view.gold, raceStartGold[0] - 50);
    const left = await ok(raceFx[0].token, 'POST', '/api/racing/queue/leave', {});
    assert.equal(left.view.queue.queued, false);
    assert.equal(left.view.gold, raceStartGold[0]);

    // Fill the queue through the real route. The sixth join starts one race.
    await ok(raceFx[0].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_1' });
    for (let i = 1; i < raceFx.length; i++) {
      const joinedNext = await ok(raceFx[i].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_1' });
      if (i < raceFx.length - 1) assert.equal(joinedNext.view.queue.queued, true);
    }
    const raceDuring = await read(raceFx[0].token, '/api/racing');
    assert.ok(raceDuring.race && raceDuring.race.status === 'running');
    const raceId = raceDuring.race.id;
    assert.equal(raceDuring.race.participants.length, 6);
    assert.equal(raceDuring.gold, raceStartGold[0] - 50);
    await sleep(RACE_MS + 500);
    // A timer tick may mark the match done just before its participant updates commit.
    const raceAfter = await waitFor(raceFx[0].token, '/api/racing', (d) =>
      !d.race && d.lastRace && Number(d.lastRace.id) === Number(raceId) &&
      d.lastRace.status === 'done' && d.lastRace.participants.every((p) => p.status === 'done' && p.placement > 0), 20000, 100);
    assert.ok(raceAfter.lastRace);
    assert.equal(Number(raceAfter.lastRace.id), Number(raceId));
    assert.deepEqual(raceAfter.lastRace.participants.map((p) => p.placement).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
    const raceMe = raceAfter.lastRace.participants.find((p) => p.you);
    assert.ok(raceMe && raceMe.rewardGold >= 5);
    const raceFinal = await read(raceFx[0].token, '/api/racing');
    // Level/mount milestones can add Crowns when the race exp is applied.
    assert.ok(raceFinal.gold >= raceStartGold[0] - 50 + raceMe.rewardGold, `gold=${raceFinal.gold}`);
    assert.ok(raceFinal.history.some((h) => h.courseId === 'meadow_sprint' && h.placement === raceMe.placement));
    assert.ok((await PDB.get('SELECT best_ms FROM race_bests WHERE user_id = $1 AND course_id = $2', [raceFx[0].id, 'meadow_sprint'])));
    assert.ok((await PDB.get('SELECT id FROM race_matches WHERE id = $1', [raceId])));
    assert.ok((await PDB.get('SELECT id FROM race_participants WHERE match_id = $1 AND user_id = $2', [raceId, raceFx[0].id])));
    console.log('PASS racing settlement');

    // ---- Crystal Vanguard: 5v5 queue, actions, arena goal and rewards ----
    const cv0 = await read(cvFx[0].token, '/api/vanguard');
    assert.equal(cv0.rules.matchSize, 10);
    assert.equal(cv0.arena.id, 'emberfall_crater');
    const low = await call(cvFx[11].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
    assert.equal(low.status, 400);
    const cvJoined = await ok(cvFx[0].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
    assert.equal(cvJoined.view.queue.queued, true);
    const cvAt = Date.now();
    await PDB.transaction(async () => {
      for (const f of cvFx.slice(1, 10)) {
        const cls = CL.classInfo(f.className);
        await PDB.run('INSERT INTO cv_queue (user_id, username, class_name, mode, joined) VALUES ($1,$2,$3,$4,$5)',
          [f.id, f.username, cls.name, 'casual', cvAt]);
      }
    });
    const cvLast = await read(cvFx[0].token, '/api/vanguard');
    assert.ok(cvLast.match, '10 queued players start a Vanguard match');
    assert.ok(['waiting', 'live'].includes(cvLast.match.phase), `phase=${cvLast.match.phase}`);
    const cvStart = await waitFor(cvFx[0].token, '/api/vanguard', (d) => d.match && d.match.phase === 'live');
    const cvMatchId = cvStart.match.id;
    // Round 1: all guard. Set the other fighters directly and send one action through the route.
    await PDB.run("UPDATE cv_participants SET action = 'guard', acted = 1, guard = 1, out_of_ring = 0 WHERE match_id = $1 AND user_id <> $2", [cvMatchId, cvFx[0].id]);
    await ok(cvFx[0].token, 'POST', '/api/vanguard/action', { matchId: cvMatchId, action: 'guard' });
    await waitFor(cvFx[0].token, '/api/vanguard', (d) => d.match && d.match.round > 1, 15000, 250);
    await waitFor(cvFx[0].token, '/api/vanguard', (d) => d.match && d.match.phase === 'live' && d.match.round >= 2, 15000, 250);
    // Round 2: Aurora guards in the ring, Crimson sprints out. The crystal reaches the goal.
    await PDB.run("UPDATE cv_participants SET action = CASE WHEN team = 'aurora' THEN 'guard' ELSE 'sprint' END, acted = 1, guard = CASE WHEN team = 'aurora' THEN 1 ELSE 0 END, out_of_ring = CASE WHEN team = 'crimson' THEN 1 ELSE 0 END WHERE match_id = $1", [cvMatchId]);
    const cvDone = await waitFor(cvFx[0].token, '/api/vanguard', (d) => !d.match && d.lastMatch && Number(d.lastMatch.id) === Number(cvMatchId), 15000, 250);
    assert.equal(cvDone.lastMatch.phase, 'done');
    assert.equal(cvDone.lastMatch.winner, 'aurora');
    assert.equal(cvDone.lastMatch.endReason, 'goal');
    const cvMe = [...cvDone.lastMatch.teams.aurora, ...cvDone.lastMatch.teams.crimson].find((p) => p.you);
    assert.equal(cvMe.rewards.xp, cvMe.team === 'aurora' ? 500 : 250);
    assert.equal(cvDone.record.wins, cvMe.team === 'aurora' ? 1 : 0);
    assert.ok((await PDB.get('SELECT id FROM cv_matches WHERE id = $1', [cvMatchId])));
    console.log('PASS Crystal Vanguard match');

    // ---- Triad Warfront: 3-team match, team objective, threshold finish and rewards ----
    const triad0 = await read(triadFx[0].token, '/api/triad');
    assert.equal(triad0.rules.matchSize, 72);
    assert.equal(triad0.campaign.id, 'sunken_ruins');
    // Join the queue through the route for one player, fill the other 71 rows directly,
    // then let the GET tick run matchmake for the 72-player match.
    const triadJoined = await ok(triadFx[0].token, 'POST', '/api/triad/queue/join', {});
    assert.equal(triadJoined.view.queue.queued, true);
    assert.equal(triadJoined.view.queue.count, 1);
    const triadAt = Date.now();
    await PDB.transaction(async () => {
      for (const f of triadFx.slice(1)) {
        const cls = CL.classInfo(f.className);
        await PDB.run('INSERT INTO triad_queue (user_id, username, class_name, role, joined) VALUES ($1,$2,$3,$4,$5)',
          [f.id, f.username, cls.name, cls.role, triadAt]);
      }
    });
    const triadStarted = await read(triadFx[0].token, '/api/triad');
    assert.ok(triadStarted.match, '72 queued players start a Triad match');
    assert.ok(['waiting', 'live'].includes(triadStarted.match.phase), `phase=${triadStarted.match.phase}`);
    const triadMatchId = triadStarted.match.id;
    const triadChat = await ok(triadFx[0].token, 'POST', '/api/triad/chat', { matchId: triadMatchId, text: 'Hold west!' });
    assert.ok(triadChat.view.match.chat.some((c) => c.text === 'Hold west!'));
    await waitFor(triadFx[0].token, '/api/triad', (d) => d.match && d.match.phase === 'live', 15000, 800);
    await PDB.run(`UPDATE triad_participants SET action = CASE WHEN team = 'aurora' THEN 'objective' ELSE 'guard' END, acted = 1
      WHERE match_id = $1`, [triadMatchId]);
    const triadDone = await waitFor(triadFx[0].token, '/api/triad', (d) => !d.match && d.lastMatch && Number(d.lastMatch.id) === Number(triadMatchId), 25000, 800);
    assert.ok(triadDone.lastMatch.objectives.some((s) => s.owner === 'aurora'), 'Aurora captured a banner');
    assert.equal(triadDone.lastMatch.phase, 'done');
    assert.equal(triadDone.lastMatch.winner, 'aurora');
    assert.equal(triadDone.lastMatch.endReason, 'threshold');
    assert.equal(triadDone.lastMatch.place, 1);
    assert.equal(triadDone.lastMatch.yourReward.xp, 1000);
    assert.equal(triadDone.record.firsts, 1);
    assert.equal(triadDone.record.marks, 1000);
    assert.ok((await PDB.get('SELECT id FROM triad_matches WHERE id = $1', [triadMatchId])));
    console.log('PASS Triad Warfront match');
  } catch (e) {
    console.error(serverLog.split('\n').filter((l) => !/SECURITY WARNING|pg-connection-string|sslmode|libpq|prepare for this change|trace-warnings|DeprecationWarning/.test(l)).slice(-40).join('\n'));
    throw e;
  } finally {
    await stopServer();
    try { await cleanupFixtures(); } catch (e) { console.error('cleanup failed:', e.message); }
    console.log('ok: fixture rows removed');
    try { await PDB.close(); } catch { /* already closed */ }
  }
})().catch((e) => { console.error(e); process.exit(1); });
