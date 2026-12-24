'use strict';
// Crystal Vanguard rule tests: medicine kits, Surge, jump glyphs, overtime
// (tie progress win, lead hold win, timeout draw), inactivity removal,
// knockouts and respawn, arena rotation and ranked demotion at zero stars.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

// Use a temporary database so a running dev server cannot tick these short matches.
const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(ROOT, 'data', `test-vanguard-rules-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar } = require('../server/db');
const USER_PREFIX = 'VanguardRule';
const CLASSES = [
  'Paladin', 'Warrior', 'White Mage', 'Scholar', 'Dragoon',
  'Monk', 'Dark Knight', 'Gunbreaker', 'Sage', 'Bard',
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

async function bootServer(extraEnv) {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv, PORT: String(port) },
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

function fixtureIds() {
  return db.prepare('SELECT id FROM users WHERE username_lc LIKE ?').all(`${USER_PREFIX.toLowerCase()}%`).map((r) => r.id);
}

function cleanupMatchData() {
  const ids = fixtureIds();
  if (!ids.length) return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cv_participants'").get()) return;
  const marks = ids.map(() => '?').join(',');
  const matchIds = db.prepare(`SELECT DISTINCT match_id FROM cv_participants WHERE user_id IN (${marks})`).all(...ids).map((r) => r.match_id);
  const roomIds = db.prepare(`SELECT DISTINCT id FROM cv_custom_rooms WHERE host_id IN (${marks}) ${matchIds.length ? `OR match_id IN (${matchIds.map(() => '?').join(',')})` : ''}`)
    .all(...ids, ...matchIds).map((r) => r.id);
  db.transaction(() => {
    if (roomIds.length) {
      const rm = roomIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM cv_custom_members WHERE room_id IN (${rm})`).run(...roomIds);
      db.prepare(`DELETE FROM cv_custom_rooms WHERE id IN (${rm})`).run(...roomIds);
    }
    if (matchIds.length) {
      const mm = matchIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM cv_chat WHERE match_id IN (${mm})`).run(...matchIds);
      db.prepare(`DELETE FROM cv_participants WHERE match_id IN (${mm})`).run(...matchIds);
      db.prepare(`DELETE FROM cv_matches WHERE id IN (${mm})`).run(...matchIds);
    }
    db.prepare(`DELETE FROM cv_queue WHERE user_id IN (${marks})`).run(...ids);
    db.prepare(`DELETE FROM cv_records WHERE user_id IN (${marks})`).run(...ids);
  })();
}

function cleanupFixtures() {
  const ids = fixtureIds();
  if (!ids.length) return;
  cleanupMatchData();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const uid of ids) {
      for (const t of tables) {
        if (t === 'users' || t.startsWith('cv_')) continue;
        const cols = colsOf(t);
        for (const col of ownerCols) if (cols.includes(col)) db.prepare(`DELETE FROM ${t} WHERE ${col} = ?`).run(uid);
      }
    }
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  })();
}

function setupFixtures() {
  const t = Date.now();
  const out = [];
  for (let i = 0; i < CLASSES.length; i++) {
    const username = `${USER_PREFIX}${i + 1}`;
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, CLASSES[i]);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    db.prepare('UPDATE chars SET level = 35, area_id = 1, gold = 5000, tokens = 0, base_health = 100000, health_now = 1000000, hp_at = 0 WHERE user_id = ?').run(uid);
    out.push({ id: uid, username, token, className: CLASSES[i] });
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

async function waitFor(token, predicate, timeout = 4000, interval = 25) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await read(token);
    if (predicate(last)) return last;
    await sleep(interval);
  }
  const lm = last && last.match;
  throw new Error(`waitFor timed out; last phase=${lm ? lm.phase : 'none'} round=${lm ? lm.round : '-'} id=${lm ? lm.id : '-'} remainingMs=${lm ? lm.remainingMs : '-'} liveEnds=${lm ? lm.liveEnds : '-'} serverNow=${last ? last.serverNow : '-'} log=${lm ? JSON.stringify(lm.log.slice(-3)) : '-'}`);
}

function playerIn(view, username) {
  return [...view.match.teams.aurora, ...view.match.teams.crimson].find((p) => p.username === username);
}

async function startCustomMatch(fx) {
  const created = await ok(fx[0].token, 'POST', '/api/vanguard/custom/create', {});
  const code = created.view.custom.code;
  for (let i = 1; i < 10; i++) await ok(fx[i].token, 'POST', '/api/vanguard/custom/join', { code });
  const started = await ok(fx[0].token, 'POST', '/api/vanguard/custom/start', {});
  assert.ok(started.view.match, 'custom match should start');
  return started.view.match;
}

async function withServer(env, fn) {
  let child = null;
  try {
    child = await bootServer(env);
    await fn();
  } finally {
    await stopServer(child);
    cleanupMatchData();
  }
}

const BASE_ENV = {
  VANGUARD_START_MS: '60',
  VANGUARD_BOUND_MS: '50',
  VANGUARD_MATCH_MS: '12000',
  VANGUARD_OVERTIME_MS: '2000',
  VANGUARD_RESPAWN_MS: '500',
  VANGUARD_EVENT_MS: '50',
  VANGUARD_KIT_RESPAWN_MS: '100000',
  VANGUARD_CRYSTAL_SPEED: '0.2',
  VANGUARD_CHECKPOINT_RATE: '2000',
  VANGUARD_OVERTIME_HOLD_MS: '300',
  VANGUARD_INACTIVE_MS: '600000',
  VANGUARD_PENALTY_MS: '600000',
};

(async () => {
  let failed = 0;
  let passed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`PASS ${name}`); }
    catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); }
  };
  try {
    cleanupFixtures();
    const fx = setupFixtures();
    // Teams for this fixture order: Aurora = 0,2,4,6,8; Crimson = 1,3,5,7,9.
    // Roles: fx0 Tank, fx2 Healer, fx4 DPS.

    await check('vanguard rules: medicine kits heal 50%, run out, reject use and respawn one at a time', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'sunlit_colosseum',
        VANGUARD_ROUND_MS: '8000', VANGUARD_MATCH_MS: '30000', VANGUARD_KIT_RESPAWN_MS: '1200',
      }, async () => {
        const started = await startCustomMatch(fx);
        const matchId = started.id;
        assert.equal(started.teams.aurora.map((p) => p.username).join(','), [fx[0], fx[2], fx[4], fx[6], fx[8]].map((f) => f.username).join(','));
        await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live');

        for (const f of [fx[0], fx[2], fx[4], fx[6]]) {
          db.prepare('UPDATE cv_participants SET hp = max_hp - 40 WHERE match_id = ? AND user_id = ?').run(matchId, f.id);
        }
        let view = await read(fx[0].token);
        assert.equal(view.match.kits, 4);
        assert.equal(playerIn(view, fx[0].username).hp, playerIn(view, fx[0].username).maxHp - 40);
        const mendAction = view.match.actions.find((a) => a.id === 'mend');
        assert.ok(mendAction && mendAction.enabled, 'mend should be enabled below full health');
        assert.equal(view.match.actions.find((a) => a.id === 'glyph'), undefined, 'sunlit arena has no jump glyphs');

        for (const f of [fx[0], fx[2], fx[4], fx[6]]) {
          const r = await ok(f.token, 'POST', '/api/vanguard/action', { matchId, action: 'mend' });
          assert.equal(r.ok, true);
        }
        view = await read(fx[0].token);
        assert.equal(view.match.kits, 0, 'four medicine kits should be used');
        assert.ok(view.match.nextKitAt > 0);
        for (const f of [fx[0], fx[2], fx[4], fx[6]]) {
          const p = playerIn(view, f.username);
          assert.equal(p.hp, p.maxHp, 'medicine kit should heal the wound');
          assert.equal(p.healingDone, 40, 'healed amount is recorded');
          assert.equal(p.action, 'mend');
          assert.equal(p.acted, true);
        }
        const noKits = await call(fx[1].token, 'POST', '/api/vanguard/action', { matchId, action: 'mend' });
        assert.equal(noKits.status, 400);
        assert.match(noKits.data.error, /No medicine kits/i);

        // Everyone else sprints so the round has no attacks and no guard counters.
        for (const i of [1, 3, 5, 7, 8, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'sprint' });
        }

        const full = await waitFor(fx[0].token, (d) => d.match && d.match.kits === 4, 7000);
        assert.equal(full.match.nextKitAt, null);
        const refillLogs = full.match.log.filter((line) => /fresh medicine kit/i.test(line));
        assert.equal(refillLogs.length, 4, 'all four kits return one at a time');
      });
    });

    await check('vanguard rules: Surge spends 100 charge and applies Bulwark, Renewal and Overdrive', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'sunlit_colosseum', VANGUARD_ROUND_MS: '1500',
      }, async () => {
        const started = await startCustomMatch(fx);
        const matchId = started.id;
        await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live');

        // Wound all Aurora fighters and charge the Tank, Healer and DPS on Aurora.
        db.prepare("UPDATE cv_participants SET hp = max_hp - 80 WHERE match_id = ? AND team = 'aurora'").run(matchId);
        for (const f of [fx[0], fx[2], fx[4]]) {
          db.prepare('UPDATE cv_participants SET surge = 100 WHERE match_id = ? AND user_id = ?').run(matchId, f.id);
        }
        const before = await read(fx[0].token);
        assert.equal(playerIn(before, fx[0].username).surge, 100);
        const surgeAction = before.match.actions.find((a) => a.id === 'surge');
        assert.ok(surgeAction && surgeAction.enabled, 'surge should be enabled at 100 charge');
        const baseHp = Object.fromEntries([...before.match.teams.aurora, ...before.match.teams.crimson].map((p) => [p.username, p.maxHp]));

        await ok(fx[0].token, 'POST', '/api/vanguard/action', { matchId, action: 'surge' }); // Bulwark
        await ok(fx[2].token, 'POST', '/api/vanguard/action', { matchId, action: 'surge' }); // Renewal
        await ok(fx[4].token, 'POST', '/api/vanguard/action', { matchId, action: 'surge' }); // Overdrive
        for (const i of [6, 8, 1, 3, 5, 7, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'sprint' });
        }

        const after = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 2, 4000);
        const tank = playerIn(after, fx[0].username);
        const healer = playerIn(after, fx[2].username);
        const dps = playerIn(after, fx[4].username);
        const otherTank = playerIn(after, fx[6].username);
        const otherHealer = playerIn(after, fx[8].username);

        // Bulwark heals the Tank 30, Renewal heals every Aurora ally 35, Overdrive hits one enemy for 45.
        assert.equal(tank.hp, baseHp[fx[0].username] - 80 + 65, 'Tank gets Bulwark 30 plus Renewal 35');
        assert.equal(tank.healingDone, 65);
        assert.equal(tank.damageDone, 70, 'Bulwark deals 14 to all five enemies');
        assert.equal(tank.surge, 26, 'charge is spent then rebuilt from damage');
        assert.equal(healer.hp, baseHp[fx[2].username] - 80 + 35);
        assert.equal(healer.healingDone, 35);
        assert.equal(healer.damageDone, 0);
        assert.equal(healer.surge, 8);
        assert.equal(dps.hp, baseHp[fx[4].username] - 80 + 35);
        assert.equal(dps.healingDone, 35);
        assert.equal(dps.damageDone, 45, 'Overdrive deals 45 damage');
        assert.equal(dps.surge, 19);
        assert.equal(otherTank.hp, baseHp[fx[6].username] - 80 + 35);
        assert.equal(otherHealer.hp, baseHp[fx[8].username] - 80 + 35);

        const enemies = after.match.teams.crimson;
        let totalLost = 0;
        let overdriveTargets = 0;
        for (const e of enemies) {
          const lost = e.maxHp - e.hp;
          totalLost += lost;
          if (lost === 59) overdriveTargets++;
          else assert.equal(lost, 14, 'every enemy takes 14 from Bulwark');
        }
        assert.equal(totalLost, 115, 'Bulwark 70 plus Overdrive 45 total damage');
        assert.equal(overdriveTargets, 1, 'exactly one enemy takes the extra 45');
        assert.ok(after.match.log.some((l) => l.includes('unleashes Bulwark.')));
        assert.ok(after.match.log.some((l) => l.includes('unleashes Renewal.')));
        assert.ok(after.match.log.some((l) => l.includes('unleashes Overdrive on ')));
      });
    });

    await check('vanguard rules: jump glyphs leave the ring, avoid attacks and turbulence, then expire', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'aether_deck',
        VANGUARD_ROUND_MS: '1500', VANGUARD_EVENT_MS: '50',
      }, async () => {
        const started = await startCustomMatch(fx);
        const matchId = started.id;
        const live = await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live');
        const glyphAction = live.match.actions.find((a) => a.id === 'glyph');
        assert.ok(glyphAction && glyphAction.enabled, 'jump glyph should be enabled on Aether Deck');

        // Round 1: Aurora uses jump glyphs, Crimson strikes. Aurora is evasive and out of the ring.
        for (const i of [0, 2, 4, 6, 8]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'glyph' });
        }
        for (const i of [1, 3, 5, 7, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'strike' });
        }
        const r2 = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 2, 4000);
        assert.equal(r2.match.lastEvent, 'Turbulence');
        for (const p of r2.match.teams.aurora) {
          assert.equal(p.hp, p.maxHp, 'jump glyph avoids enemy attacks and turbulence');
          assert.equal(p.damageDone, 0, 'jump glyph does not attack');
          assert.equal(p.outOfRing, false, 'ring state resets after the round');
        }
        for (const p of r2.match.teams.crimson) {
          assert.equal(p.hp, p.maxHp - 12, 'striking fighters are hit by turbulence for 12');
          assert.equal(p.outOfRing, false, 'turbulence ring state resets after the round');
        }
        assert.ok(r2.match.log.some((l) => /Turbulence!/.test(l)));
        assert.ok(r2.match.log.some((l) => /guards against the turbulence/.test(l)));

        // Round 2: Aurora strikes, Crimson guards. Glyph is gone, so damage lands again.
        for (const i of [0, 2, 4, 6, 8]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'strike' });
        }
        for (const i of [1, 3, 5, 7, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'guard' });
        }
        const r3 = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 3, 4000);
        assert.ok(r3.match.teams.aurora.every((p) => p.damageDone > 0), 'Aurora strikes land after glyph ends');
        assert.ok(r3.match.teams.aurora.every((p) => p.hp < p.maxHp), 'Aurora can be hurt again after glyph ends');
        assert.ok(r3.match.teams.crimson.every((p) => p.damageDone > 0), 'Crimson guard counters land');
      });
    });

    await check('vanguard rules: overtime covers tie progress win, lead ring hold win and timeout draw', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'sunlit_colosseum',
        VANGUARD_ROUND_MS: '3000', VANGUARD_MATCH_MS: '300',
        VANGUARD_OVERTIME_MS: '1200', VANGUARD_OVERTIME_HOLD_MS: '150',
        VANGUARD_CRYSTAL_SPEED: '20',
      }, async () => {
        // 1. Tie at time-out. Aurora takes ring control and gets progress first.
        const tieMatch = await startCustomMatch(fx);
        const otTie = await waitFor(fx[0].token, (d) => d.match && d.match.id === tieMatch.id && d.match.phase === 'overtime', 2500);
        assert.equal(otTie.match.overtimeLead, 'tie');
        assert.equal(otTie.match.progressA, 0);
        assert.equal(otTie.match.progressB, 0);
        assert.ok(otTie.match.overtimeEnds > otTie.match.started);
        assert.ok(otTie.match.log.some((l) => /Overtime begins! Both teams/.test(l)));
        for (const i of [1, 3, 5, 7, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId: tieMatch.id, action: 'sprint' });
        }
        const tieDone = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === tieMatch.id, 2000);
        assert.equal(tieDone.lastMatch.phase, 'done');
        assert.equal(tieDone.lastMatch.winner, 'aurora');
        assert.equal(tieDone.lastMatch.endReason, 'overtime_progress');

        // 2. Aurora leads when time expires. Crimson is still in the ring, so overtime starts.
        const leadMatch = await startCustomMatch(fx);
        await waitFor(fx[0].token, (d) => d.match && d.match.id === leadMatch.id && d.match.phase === 'live', 1500);
        db.prepare('UPDATE cv_matches SET progress_a = 12, crystal_pos = 0 WHERE id = ?').run(leadMatch.id);
        const otLead = await waitFor(fx[0].token, (d) => d.match && d.match.id === leadMatch.id && d.match.phase === 'overtime', 2500);
        assert.equal(otLead.match.overtimeLead, 'aurora');
        assert.ok(otLead.match.log.some((l) => /Overtime begins! Aurora leads/.test(l)));
        for (const i of [1, 3, 5, 7, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId: leadMatch.id, action: 'sprint' });
        }
        const leadDone = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === leadMatch.id, 2000);
        assert.equal(leadDone.lastMatch.winner, 'aurora');
        assert.equal(leadDone.lastMatch.endReason, 'overtime_hold');
        assert.ok(leadDone.lastMatch.log.some((l) => /cleared the ring!/.test(l)));

        // 3. Nobody meets a win condition before overtime ends, so the match is a draw.
        const drawMatch = await startCustomMatch(fx);
        const otDraw = await waitFor(fx[0].token, (d) => d.match && d.match.id === drawMatch.id && d.match.phase === 'overtime', 2500);
        assert.equal(otDraw.match.overtimeLead, 'tie');
        const drawDone = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === drawMatch.id, 3000);
        assert.equal(drawDone.lastMatch.winner, 'draw');
        assert.equal(drawDone.lastMatch.endReason, 'overtime_timeout');
        assert.ok(drawDone.lastMatch.log.some((l) => /Overtime ended with neither team meeting a victory condition/.test(l)));
      });
    });

    await check('vanguard rules: inactive players are removed after the limit without a queue penalty', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'sunlit_colosseum',
        VANGUARD_ROUND_MS: '3000', VANGUARD_MATCH_MS: '10000',
        VANGUARD_INACTIVE_MS: '450',
      }, async () => {
        const started = await startCustomMatch(fx);
        const matchId = started.id;
        const initial = await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live');
        assert.equal(playerIn(initial, fx[9].username).abandoned, false, 'idle player is still active at the start');
        const active = fx.slice(0, 9);
        const idleName = fx[9].username;
        const deadline = Date.now() + 3000;
        let view = initial;
        while (Date.now() < deadline) {
          // Keep the other nine players active while fx9 stays idle.
          for (const f of active) await read(f.token);
          view = await read(fx[0].token);
          const idle = playerIn(view, idleName);
          if (idle && idle.abandoned) break;
          await sleep(80);
        }
        const removed = playerIn(view, idleName);
        assert.equal(removed.abandoned, true, 'idle player should be removed');
        assert.equal(removed.alive, false);
        assert.equal(removed.hp, 0);
        assert.equal(view.match.phase, 'live', 'the match continues with nine active players');
        assert.ok(view.match.log.some((l) => l.includes(`${idleName} leaves the arena.`)));
        for (const f of active) {
          assert.equal(playerIn(view, f.username).abandoned, false, 'active players stay in the match');
        }
        const blocked = await call(fx[9].token, 'POST', '/api/vanguard/action', { matchId, action: 'guard' });
        assert.equal(blocked.status, 400);
        assert.match(blocked.data.error, /You left that match/i);
        const idleView = await read(fx[9].token);
        assert.equal(idleView.match, null, 'removed player is no longer in the active match');
        assert.equal(idleView.record.penaltyMs, 0, 'inactivity removal does not give a queue penalty');
      });
    });

    await check('vanguard rules: knockouts block actions until respawn at full health', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'aether_deck',
        VANGUARD_ROUND_MS: '1500', VANGUARD_RESPAWN_MS: '600', VANGUARD_MATCH_MS: '15000',
      }, async () => {
        const started = await startCustomMatch(fx);
        const matchId = started.id;
        await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live');

        // Crimson = fx1, fx3, fx5, fx7, fx9. Only fx1 can be hit: the others use jump glyphs.
        // fx1 guards at 1 health, so every Aurora strike knocks fx1 out.
        const target = fx[1];
        db.prepare('UPDATE cv_participants SET hp = 1, surge = 100, buff_damage = 1 WHERE match_id = ? AND user_id = ?')
          .run(matchId, target.id);
        for (const i of [0, 2, 4, 6, 8]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'strike' });
        }
        for (const i of [3, 5, 7, 9]) {
          await ok(fx[i].token, 'POST', '/api/vanguard/action', { matchId, action: 'glyph' });
        }
        await ok(target.token, 'POST', '/api/vanguard/action', { matchId, action: 'guard' });

        const afterRound = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 2, 4000);
        const fallen = [...afterRound.match.teams.aurora, ...afterRound.match.teams.crimson].filter((p) => !p.alive);
        assert.equal(fallen.length, 1, 'only the 1-health target is knocked out');
        const dead = fallen[0];
        assert.equal(dead.username, target.username);
        assert.equal(dead.hp, 0);
        assert.equal(dead.deaths, 1);
        assert.ok(dead.respawnInMs > 0 && dead.respawnInMs <= 600, `respawn timer should be set, got ${dead.respawnInMs}`);
        assert.ok(afterRound.match.log.some((l) => l.includes(`${target.username} is knocked out by `)), 'knockout log names the attacker');
        const all = [...afterRound.match.teams.aurora, ...afterRound.match.teams.crimson];
        assert.equal(all.reduce((sum, p) => sum + p.kills, 0), 1, 'the attacker gets one kill');

        const deadView = await read(target.token);
        assert.equal(deadView.match.youAlive, false);
        assert.equal(deadView.match.canAct, false);
        const blocked = await call(target.token, 'POST', '/api/vanguard/action', { matchId, action: 'guard' });
        assert.equal(blocked.status, 400);
        assert.match(blocked.data.error, /knocked out/i);

        const back = await waitFor(target.token, (d) => {
          const p = d.match && playerIn(d, target.username);
          return !!p && p.alive && p.hp === p.maxHp;
        }, 4000);
        const revived = playerIn(back, target.username);
        assert.equal(revived.respawnInMs, 0);
        assert.equal(revived.deaths, 1, 'death count stays after respawn');
        assert.equal(revived.surge, 0, 'surge resets on respawn');
        assert.equal(revived.buffDamage, false, 'damage buff resets on respawn');
        assert.equal(back.match.youAlive, true);
        assert.equal(back.match.canAct, true, 'fighter can act again after respawn');
        assert.ok(back.match.log.some((l) => l.includes(target.username) && /returns? to battle with full health\./.test(l)));
        const acted = await ok(target.token, 'POST', '/api/vanguard/action', { matchId, action: 'guard' });
        assert.equal(acted.ok, true, 'respawned fighter can choose an action');
      });
    });

    await check('vanguard rules: arenas rotate in order on the rotation timer', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: '', VANGUARD_ARENA_ROTATE_MS: '1000',
      }, async () => {
        const first = await read(fx[0].token);
        assert.equal(first.rules.arenaRotateMs, 1000);
        const ids = [...first.arenas].sort((a, b) => a.order - b.order).map((a) => a.id);
        assert.equal(ids.length, 7);
        assert.equal(first.arena.rotateMs, 1000);
        assert.ok(first.arena.rotatesInMs > 0 && first.arena.rotatesInMs <= 1000);
        const expected = (at) => ids[Math.floor(at / 1000) % ids.length];
        assert.equal(first.arena.id, expected(first.serverNow), 'active arena matches the current rotation slot');
        assert.deepEqual(first.arenas.filter((a) => a.active).map((a) => a.id), [first.arena.id]);

        const rotated = await waitFor(fx[0].token, (d) => d.arena.id !== first.arena.id, 3000);
        const nextId = ids[(ids.indexOf(first.arena.id) + 1) % ids.length];
        assert.equal(rotated.arena.id, nextId, 'arena moves to the next arena in order');
        assert.equal(rotated.arena.id, expected(rotated.serverNow), 'rotated arena matches the new slot');
        assert.ok(rotated.arena.rotatesInMs > 0 && rotated.arena.rotatesInMs <= 1000);
        assert.deepEqual(rotated.arenas.filter((a) => a.active).map((a) => a.id), [nextId]);
      });
    });

    await check('vanguard rules: ranked loss at zero stars demotes, but not at the rank floor', async () => {
      await withServer({
        ...BASE_ENV, VANGUARD_ARENA: 'sunlit_colosseum',
        VANGUARD_ROUND_MS: '10000', VANGUARD_MATCH_MS: '12000',
        VANGUARD_CRYSTAL_SPEED: '60', VANGUARD_CHECKPOINT_RATE: '5000',
      }, async () => {
        const season = (await read(fx[0].token)).season.number;
        const setRank = (tierIndex, riser, stars) => {
          db.prepare(`UPDATE cv_records SET tier_index = ?, riser = ?, stars = ?, credit = 0, streak = 0,
            season = ?, penalty_until = 0, updated = ? WHERE user_id = ?`)
            .run(tierIndex, riser, stars, season, Date.now(), fx[0].id);
        };
        const loseRanked = async () => {
          const before = await read(fx[0].token);
          for (const f of fx) await ok(f.token, 'POST', '/api/vanguard/queue/join', { mode: 'ranked' });
          const started = await waitFor(fx[0].token, (d) => d.match && d.match.mode === 'ranked' && d.match.phase === 'live', 4000);
          const matchId = started.match.id;
          const myTeam = started.match.yourTeam;
          for (const f of fx) {
            const p = playerIn(started, f.username);
            await ok(f.token, 'POST', '/api/vanguard/action', { matchId, action: p.team === myTeam ? 'sprint' : 'guard' });
          }
          const done = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === matchId, 8000);
          assert.notEqual(done.lastMatch.winner, myTeam, 'tested player must lose the ranked match');
          assert.equal(done.lastMatch.endReason, 'goal');
          assert.equal(done.record.losses, before.record.losses + 1);
          return done.record;
        };

        // Quartz 2 at 0 stars drops to Quartz 1 with 2 stars.
        setRank(0, 2, 0);
        let rec = await loseRanked();
        assert.equal(rec.tierName, 'Quartz');
        assert.equal(rec.riser, 1);
        assert.equal(rec.stars, 2);

        // Topaz 1 at 0 stars drops to Quartz 5 with 2 stars.
        setRank(1, 1, 0);
        rec = await loseRanked();
        assert.equal(rec.tierName, 'Quartz');
        assert.equal(rec.riser, 5);
        assert.equal(rec.stars, 2);

        // Quartz 1 at 0 stars is the floor and stays there.
        setRank(0, 1, 0);
        rec = await loseRanked();
        assert.equal(rec.tierName, 'Quartz');
        assert.equal(rec.riser, 1);
        assert.equal(rec.stars, 0);
        assert.equal(rec.maxStars, 3);
      });
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e);
  } finally {
    cleanupFixtures();
    try { db.close(); } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* ignore */ }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

