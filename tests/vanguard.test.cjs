'use strict';
// Permanent integration test for Crystal Vanguard: 5v5 real-player queue,
// rotating arena data, crystal movement, checkpoints, overtime constants,
// casual and ranked rewards, leave penalties, custom rooms and cleanup.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Use a temporary database so a running dev server cannot tick these short matches.
const TEST_DB = path.join(__dirname, '..', 'data', `test-vanguard-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar } = require('../server/db');

const ROOT = path.join(__dirname, '..');
const USER_PREFIX = 'VanguardCheck';
const PLAYERS = 12;
const ENV = {
  VANGUARD_START_MS: '200',
  VANGUARD_BOUND_MS: '300',
  VANGUARD_MATCH_MS: '6000',
  VANGUARD_OVERTIME_MS: '800',
  VANGUARD_ROUND_MS: '1500',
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
const CLASSES = [
  'Gladiator', 'Gladiator', 'Marauder', 'Paladin', 'Warrior', 'Dark Knight',
  'Gunbreaker', 'Conjurer', 'White Mage', 'Scholar', 'Gladiator', 'Marauder',
];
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
    env: { ...process.env, ...ENV, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${log.slice(-800)}`);
    try { if ((await fetch(`${BASE}/api/site`)).ok) return child; } catch { /* starting */ }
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

function fixtureIds() {
  return db.prepare('SELECT id FROM users WHERE username_lc LIKE ?').all(`${USER_PREFIX.toLowerCase()}%`).map((r) => r.id);
}

function cleanupFixtures() {
  const ids = fixtureIds();
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  const matchIds = db.prepare(`SELECT DISTINCT match_id FROM cv_participants WHERE user_id IN (${marks})`).all(...ids).map((r) => r.match_id);
  const roomIds = db.prepare(`SELECT DISTINCT id FROM cv_custom_rooms WHERE host_id IN (${marks}) ${matchIds.length ? `OR match_id IN (${matchIds.map(() => '?').join(',')})` : ''}`)
    .all(...ids, ...matchIds).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    if (roomIds.length) {
      const rm = roomIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM cv_custom_members WHERE room_id IN (${rm})`).run(...roomIds);
      db.prepare(`DELETE FROM cv_custom_rooms WHERE id IN (${rm})`).run(...roomIds);
    }
    if (matchIds.length) {
      const mm = matchIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM cv_chat WHERE match_id IN (${mm})`).run(...matchIds);
    }
    for (const uid of ids) {
      for (const t of tables) {
        if (t === 'users') continue;
        const cols = colsOf(t);
        for (const col of ownerCols) if (cols.includes(col)) db.prepare(`DELETE FROM ${t} WHERE ${col} = ?`).run(uid);
      }
    }
    for (const mid of matchIds) db.prepare('DELETE FROM cv_matches WHERE id = ?').run(mid);
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  })();
}

function setupFixtures() {
  const t = Date.now();
  const out = [];
  for (let i = 0; i < PLAYERS; i++) {
    const username = `${USER_PREFIX}${i + 1}`;
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, CLASSES[i]);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    const level = i === 11 ? 20 : 35;
    db.prepare('UPDATE chars SET level = ?, area_id = 1, gold = 5000, tokens = 0, base_health = 100000, health_now = 1000000, hp_at = 0 WHERE user_id = ?').run(level, uid);
    out.push({ id: uid, username, token, className: CLASSES[i], level });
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
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 200)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token) {
  return ok(token, 'GET', '/api/vanguard');
}

async function waitFor(token, predicate, timeout = 4000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await read(token);
    if (predicate(last)) return last;
    await sleep(25);
  }
  throw new Error(`waitFor timed out; last phase=${last && last.match ? last.match.phase : 'none'} round=${last && last.match ? last.match.round : '-'}`);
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
    cleanupFixtures();
    const fx = setupFixtures();
    const byName = Object.fromEntries(fx.map((f) => [f.username, f]));
    child = await bootServer();

    await check('vanguard: view exposes 5v5 rules, arenas, ranks and level gate', async () => {
      const d = await read(fx[0].token);
      assert.equal(d.rules.teamSize, 5);
      assert.equal(d.rules.matchSize, 10);
      assert.equal(d.rules.minLevel, 30);
      assert.equal(d.canQueue, true);
      assert.equal(d.arena.id, 'emberfall_crater');
      assert.equal(d.arenas.length, 7);
      assert.equal(d.arenas.filter((a) => a.active).length, 1);
      assert.ok(d.arenas.some((a) => a.features.includes('sprint')));
      assert.ok(d.arenas.some((a) => a.features.includes('jump')));
      assert.equal(d.arena.features.includes('sprint'), true);
      assert.equal(d.arena.event, 'eruption');
      assert.equal(d.queue.counts.casual, 0);
      assert.equal(d.queue.counts.ranked, 0);
      assert.equal(d.match, null);
      assert.equal(d.record.tierName, 'Quartz');
      assert.equal(d.record.stars, 0);
      assert.ok(d.season.number >= 1);
      assert.ok(d.rules.victory.some((t) => /overtime/i.test(t)));
      assert.ok(d.rules.crystal.some((t) => /checkpoint/i.test(t)));
      assert.equal(d.rules.tiers.length, 8);
    });

    await check('vanguard: queue checks level, class limit, duplicate join and leave, then starts with 10', async () => {
      const low = await call(fx[11].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      assert.equal(low.status, 400);
      assert.match(low.data.error, /level 30/i);

      const first = await ok(fx[0].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      assert.equal(first.view.queue.queued, true);
      assert.equal(first.view.queue.count, 1);
      assert.equal(first.view.queue.needed, 9);
      assert.equal(first.view.match, null);

      await ok(fx[1].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      const third = await call(fx[10].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      assert.equal(third.status, 400);
      assert.match(third.data.error, /two Gladiator/i);

      const dup = await call(fx[0].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      assert.equal(dup.status, 400);
      assert.match(dup.data.error, /already/i);

      const left = await ok(fx[0].token, 'POST', '/api/vanguard/queue/leave', {});
      assert.equal(left.view.queue.queued, false);
      assert.equal(left.view.queue.counts.casual, 1);

      await ok(fx[0].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      for (let i = 2; i < 9; i++) {
        const r = await ok(fx[i].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
        assert.equal(r.view.match, null, 'match must wait for all ten players');
      }
      const last = await ok(fx[9].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      assert.ok(last.view.match, 'tenth player starts the match');
      assert.equal(last.view.match.phase, 'waiting');
      assert.equal(last.view.match.mode, 'casual');
      assert.equal(last.view.queue.queued, false);
      assert.equal(last.view.queue.entries.length, 0);
      const m = last.view.match;
      assert.equal(m.teams.aurora.length, 5);
      assert.equal(m.teams.crimson.length, 5);
      const all = [...m.teams.aurora, ...m.teams.crimson];
      assert.equal(all.length, 10);
      assert.equal(new Set(all.map((p) => p.username)).size, 10);
      for (const team of [m.teams.aurora, m.teams.crimson]) {
        const classes = team.map((p) => p.className);
        assert.equal(new Set(classes).size, classes.length, 'no duplicate class on one team');
      }
      const gladTeams = all.filter((p) => p.className === 'Gladiator').map((p) => p.team);
      assert.equal(new Set(gladTeams).size, 2, 'the two Gladiators are split across teams');
      assert.ok(m.remainingMs > 0);
      assert.equal(m.crystalBound, true);
      assert.equal(m.crystalPos, 0);
      assert.equal(m.youAlive, true);
    });

    let matchId = 0;
    let teamOf = {};
    await check('vanguard: warm-up starts the match, actions resolve, guard works and invalid actions fail', async () => {
      const startView = await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live');
      matchId = startView.match.id;
      const m = startView.match;
      assert.ok(m.started && m.liveEnds && m.liveEnds > m.started);
      assert.equal(m.round, 1);
      assert.equal(m.boundRemainingMs > 0, true);
      for (const p of [...m.teams.aurora, ...m.teams.crimson]) teamOf[p.username] = p.team;

      const badChat = await call(fx[0].token, 'POST', '/api/vanguard/chat', { matchId, text: 'free text' });
      assert.equal(badChat.status, 400);
      assert.match(badChat.data.error, /quick chat/i);
      await ok(fx[0].token, 'POST', '/api/vanguard/chat', { matchId, text: 'Push the crystal!' });

      const badGlyph = await call(fx[0].token, 'POST', '/api/vanguard/action', { matchId, action: 'glyph' });
      assert.equal(badGlyph.status, 400);
      assert.match(badGlyph.data.error, /jump glyph/i);
      const badMend = await call(fx[0].token, 'POST', '/api/vanguard/action', { matchId, action: 'mend' });
      assert.equal(badMend.status, 400);
      assert.match(badMend.data.error, /full health/i);
      const badSurge = await call(fx[0].token, 'POST', '/api/vanguard/action', { matchId, action: 'surge' });
      assert.equal(badSurge.status, 400);
      assert.match(badSurge.data.error, /not charged/i);

      for (const f of fx.slice(0, 10)) {
        const r = await ok(f.token, 'POST', '/api/vanguard/action', { matchId, action: 'guard' });
        assert.equal(r.ok, true);
      }
      const afterGuard = await waitFor(fx[0].token, (d) => d.match && d.match.round > 1);
      const all = [...afterGuard.match.teams.aurora, ...afterGuard.match.teams.crimson];
      assert.ok(all.some((p) => p.damageDone > 0), 'guard counters deal damage');
      assert.ok(all.every((p) => p.hp <= p.maxHp));
      assert.equal(afterGuard.match.canAct, true, 'actions reset for the next round');
    });

    await check('vanguard: ring control moves the crystal, checkpoint clears and goal wins the match', async () => {
      // Round with Aurora guarding in the ring and Crimson sprinting out of the ring.
      await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live' && d.match.round >= 2);
      for (const f of fx.slice(0, 10)) {
        const team = teamOf[f.username];
        await ok(f.token, 'POST', '/api/vanguard/action', { matchId, action: team === 'aurora' ? 'guard' : 'sprint' });
      }
      const afterMove = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 3);
      const mm = afterMove.match;
      assert.ok(mm.crystalPos > 50, `crystal should pass the checkpoint, got ${mm.crystalPos}`);
      assert.ok(mm.progressA >= 50);
      assert.equal(mm.checkpointA, 100, 'Aurora checkpoint should be cleared');
      assert.equal(mm.lastEvent, 'Eruption', 'arena event fires and grants cores');

      for (const f of fx.slice(0, 10)) {
        const team = teamOf[f.username];
        await ok(f.token, 'POST', '/api/vanguard/action', { matchId, action: team === 'aurora' ? 'guard' : 'sprint' });
      }
      const finished = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch, 4000);
      const last = finished.lastMatch;
      assert.equal(last.id, matchId);
      assert.equal(last.phase, 'done');
      assert.equal(last.winner, 'aurora');
      assert.equal(last.endReason, 'goal');
      assert.equal(last.mode, 'casual');
      const me = [...last.teams.aurora, ...last.teams.crimson].find((p) => p.you);
      assert.equal(me.username, fx[0].username);
      const won = me.team === last.winner;
      assert.equal(me.rewards.xp, won ? 500 : 250);
      assert.equal(me.rewards.marks, won ? 500 : 250);
      assert.equal(me.rewards.seriesXp, won ? 900 : 700);
      assert.equal(finished.record.wins, won ? 1 : 0);
      assert.equal(finished.record.losses, won ? 0 : 1);
      assert.equal(finished.record.stars, 0, 'casual match must not change ranked stars');
      assert.equal(finished.record.marks, won ? 500 : 250);
      assert.ok(finished.recent.some((r) => r.id === matchId && r.result === (won ? 'win' : 'loss')));
      const loser = await read(fx[9].token);
      const other = [...loser.lastMatch.teams.aurora, ...loser.lastMatch.teams.crimson].filter((p) => p.you)[0];
      const otherWon = other.team === loser.lastMatch.winner;
      assert.equal(other.rewards.xp, otherWon ? 500 : 250);
      assert.equal(other.rewards.marks, otherWon ? 500 : 250);
    });

    let rankedId = 0;
    await check('vanguard: ranked match awards a star and abandoning gives no reward and a queue penalty', async () => {
      for (const f of fx.slice(0, 10)) {
        await ok(f.token, 'POST', '/api/vanguard/queue/join', { mode: 'ranked' });
      }
      const rankedView = await waitFor(fx[0].token, (d) => d.match && d.match.mode === 'ranked');
      rankedId = rankedView.match.id;
      const teamFor = {};
      for (const p of [...rankedView.match.teams.aurora, ...rankedView.match.teams.crimson]) teamFor[p.username] = p.team;
      const crimson = Object.keys(teamFor).filter((name) => teamFor[name] === 'crimson');
      assert.equal(crimson.length, 5);
      for (const name of crimson) {
        const r = await ok(byName[name].token, 'POST', '/api/vanguard/leave', { matchId: rankedId });
        assert.match(r.text, /cannot queue/i);
      }
      const done = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === rankedId, 4000);
      assert.equal(done.lastMatch.mode, 'ranked');
      assert.equal(done.lastMatch.winner, 'aurora');
      assert.equal(done.lastMatch.endReason, 'abandon');
      assert.equal(done.record.stars, 1, 'ranked win gives one star');
      assert.equal(done.record.streak, 1);
      assert.equal(done.record.tierName, 'Quartz');
      assert.equal(done.record.riser, 1);
      const punished = await read(byName[crimson[0]].token);
      assert.ok(punished.record.penaltyMs > 0, 'leaving gives a queue penalty');
      const blocked = await call(byName[crimson[0]].token, 'POST', '/api/vanguard/queue/join', { mode: 'casual' });
      assert.equal(blocked.status, 400);
      assert.match(blocked.data.error, /cannot queue/i);
    });

    await check('vanguard: custom room create, join with code, team balance and start', async () => {
      const created = await ok(fx[0].token, 'POST', '/api/vanguard/custom/create', {});
      assert.equal(created.view.custom.host, true);
      const code = created.view.custom.code;
      assert.match(code, /^[A-Z0-9]{4,10}$/);
      for (let i = 1; i < 10; i++) {
        const r = await ok(fx[i].token, 'POST', '/api/vanguard/custom/join', { code });
        assert.equal(r.ok, true);
      }
      const room = (await read(fx[0].token)).custom;
      assert.equal(room.members.length, 10);
      assert.equal(room.counts.aurora, 5);
      assert.equal(room.counts.crimson, 5);
      assert.equal(room.canStart, true);
      const notHost = await call(fx[1].token, 'POST', '/api/vanguard/custom/start', {});
      assert.equal(notHost.status, 400);
      assert.match(notHost.data.error, /host/i);
      const started = await ok(fx[0].token, 'POST', '/api/vanguard/custom/start', {});
      assert.ok(started.view.match);
      assert.equal(started.view.match.mode, 'custom');
      assert.equal(started.view.match.teams.aurora.length, 5);
      assert.equal(started.view.match.teams.crimson.length, 5);
      assert.equal(started.view.custom, null);
      const customSay = await ok(fx[0].token, 'POST', '/api/vanguard/chat', { matchId: started.view.match.id, text: 'Hello arena' });
      assert.ok(customSay.view.match.chat.some((c) => c.text === 'Hello arena'), 'custom matches allow free text chat');
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e);
  } finally {
    await stopServer(child);
    cleanupFixtures();
    try { db.close(); } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* ignore */ }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
