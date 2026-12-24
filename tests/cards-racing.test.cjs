'use strict';
// Permanent integration test for the card minigame and mount racing.
// Mount racing uses a 6-player queue; tests create six fixture accounts and
// remove every fixture row at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');

const ROOT = path.join(__dirname, '..');
const USER_PREFIX = 'CardRaceCheck';
const RACE_MS = 1200;
const RACE_PLAYERS = 6;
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
    env: { ...process.env, PORT: String(port), RACE_DURATION_MS: String(RACE_MS) },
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

function cleanupFixtures() {
  const ids = db.prepare('SELECT id FROM users WHERE username_lc LIKE ?')
    .all(`${USER_PREFIX.toLowerCase()}%`).map((r) => r.id);
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  const matchIds = db.prepare(`SELECT DISTINCT match_id FROM race_participants WHERE user_id IN (${marks})`)
    .all(...ids).map((r) => r.match_id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const uid of ids) {
      for (const t of tables) {
        if (t === 'users') continue;
        const cols = colsOf(t);
        for (const col of ownerCols) if (cols.includes(col)) db.prepare(`DELETE FROM ${t} WHERE ${col} = ?`).run(uid);
      }
    }
    for (const mid of matchIds) db.prepare('DELETE FROM race_matches WHERE id = ?').run(mid);
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  })();
}

function setupFixtures() {
  const t = Date.now();
  const out = [];
  for (let i = 1; i <= RACE_PLAYERS; i++) {
    const username = `${USER_PREFIX}${i}`;
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, 'Gladiator');
    addItem(uid, 'mount_1', 1);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    db.prepare('UPDATE chars SET level = 20, area_id = 1, gold = 5000, tokens = 0, base_health = 10000, health_now = 10000, hp_at = 0 WHERE user_id = ?').run(uid);
    out.push({ id: uid, username, token });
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

async function winOldTarrow(token) {
  const started = await ok(token, 'POST', '/api/cards/challenge', { opponentId: 'old_tarrow' });
  const m = started.match;
  let last = null;
  for (const cardKey of ['boss_4', 'boss_3', 'boss_2']) {
    last = await ok(token, 'POST', '/api/cards/play', { matchId: m.id, cardKey });
    if (last.finished) break;
  }
  return last;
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
    child = await bootServer();

    await check('starter collection and boss hook', async () => {
      const view = await read(fx[0].token, '/api/cards');
      assert.ok(view.ownedCount >= 4, 'starter cards missing');
      assert.equal(view.collection.find((c) => c.key === 'boss_1').qty, 1);
      const cards = require('../server/cards');
      const got = cards.onBossKill(fx[0].id, 1);
      assert.ok(got && got.key === 'boss_1');
      const after = await read(fx[0].token, '/api/cards');
      assert.equal(after.collection.find((c) => c.key === 'boss_1').qty, 2);
    });

    await check('card match win gives first-win card and repeat limit', async () => {
      const first = await winOldTarrow(fx[0].token);
      assert.equal(first.finished, true);
      assert.equal(first.won, true);
      assert.equal(first.reward.card.key, 'npc_old_tarrow');
      assert.equal(first.reward.gold, 150);
      const afterFirst = await read(fx[0].token, '/api/cards');
      assert.equal(afterFirst.collection.find((c) => c.key === 'npc_old_tarrow').qty, 1);
      assert.equal(afterFirst.opponents.find((o) => o.id === 'old_tarrow').cardClaimedToday, true);

      const second = await winOldTarrow(fx[0].token);
      assert.equal(second.won, true);
      assert.equal(second.reward.fullReward, false);
      assert.ok(second.reward.gold > 0 && second.reward.gold < 150, 'repeat reward should be smaller');
      const afterSecond = await read(fx[0].token, '/api/cards');
      assert.equal(afterSecond.collection.find((c) => c.key === 'npc_old_tarrow').qty, 1, 'repeat win must not add the card again');

      await winOldTarrow(fx[0].token);
      const fourth = await winOldTarrow(fx[0].token);
      assert.equal(fourth.won, true);
      assert.equal(fourth.reward.gold, 0, 'fourth win should be over the daily limit');
      assert.equal(fourth.reward.card, null);
    });

    await check('card challenge blocks a second active match', async () => {
      await ok(fx[0].token, 'POST', '/api/cards/challenge', { opponentId: 'corin' });
      const r = await call(fx[0].token, 'POST', '/api/cards/challenge', { opponentId: 'old_tarrow' });
      assert.equal(r.status, 400);
      const view = await read(fx[0].token, '/api/cards');
      assert.ok(view.match && view.match.opponentId === 'corin');
    });

    let startGold = [];
    let raceId = 0;

    await check('racing: view shows 6-player queue and queue leave refunds entry fee', async () => {
      const before = await read(fx[0].token, '/api/racing');
      assert.equal(before.rules.queueSize, 6);
      assert.equal(before.queue.matchSize, 6);
      assert.equal(before.queue.queued, false);
      assert.equal(before.race, null);
      assert.equal(before.lastRace, null);
      assert.ok(before.mounts.some((m) => m.key === 'mount_1'), 'owned mount missing');
      const course = before.courses.find((c) => c.id === 'meadow_sprint');
      assert.ok(course && course.unlocked);
      assert.equal(course.raceSize, 6);
      assert.equal(course.queued, 0);
      assert.equal(course.needed, 6);

      const joined = await ok(fx[0].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_1' });
      assert.equal(joined.view.queue.queued, true);
      assert.equal(joined.view.queue.count, 1);
      assert.equal(joined.view.queue.needed, 5);
      assert.equal(joined.view.race, null);
      assert.equal(joined.view.gold, before.gold - course.entryFee);

      const dup = await call(fx[0].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_1' });
      assert.equal(dup.status, 400, 'double queue join should be blocked');

      const left = await ok(fx[0].token, 'POST', '/api/racing/queue/leave', {});
      assert.equal(left.view.queue.queued, false);
      assert.equal(left.view.queue.count, 0);
      assert.equal(left.view.gold, before.gold);

      const badMount = await call(fx[0].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_bahamut' });
      assert.equal(badMount.status, 400);
      assert.match(badMount.data.error, /own/i);
    });

    await check('racing: sixth player fills the queue and starts a race for all six', async () => {
      for (const f of fx) startGold.push((await read(f.token, '/api/racing')).gold);
      for (let i = 0; i < RACE_PLAYERS; i++) {
        const r = await ok(fx[i].token, 'POST', '/api/racing/queue/join', { courseId: 'meadow_sprint', mountKey: 'mount_1' });
        if (i < RACE_PLAYERS - 1) {
          assert.equal(r.view.race, null, 'race must wait for six players');
          assert.equal(r.view.queue.queued, true);
          assert.equal(r.view.queue.count, i + 1);
          assert.equal(r.view.queue.needed, RACE_PLAYERS - (i + 1));
          assert.equal(r.view.courses.find((c) => c.id === 'meadow_sprint').queued, i + 1);
        } else {
          assert.equal(r.view.queue.queued, false, 'queue empties when the race starts');
          assert.equal(r.view.queue.entries.length, 0);
          assert.ok(r.view.race, 'race starts when six players are queued');
          raceId = r.view.race.id;
          assert.equal(r.view.race.status, 'running');
          assert.equal(r.view.race.courseId, 'meadow_sprint');
          assert.equal(r.view.race.participants.length, 6);
          const names = r.view.race.participants.map((p) => p.username).sort();
          assert.deepEqual(names, fx.map((f) => f.username).sort());
          assert.ok(r.view.race.participants.every((p) => p.mountName && p.mountKey === 'mount_1'));
          assert.equal(r.view.race.participants.filter((p) => p.you).length, 1);
          assert.ok(r.view.race.participants.find((p) => p.you).username === fx[i].username);
          assert.ok(r.view.race.ends > r.view.race.started);
          assert.ok(r.view.race.remainingMs > 0);
          assert.ok(r.view.race.participants.every((p) => p.finishMs > 0));
          assert.equal(r.view.race.participants.every((p) => p.placement === 0), true, 'places wait for the finish');
          assert.equal(r.view.gold, startGold[i] - 50);
        }
      }
    });

    await check('racing: race stays live until the timer ends and pays out after', async () => {
      const during = await read(fx[0].token, '/api/racing');
      assert.ok(during.race && during.race.id === raceId);
      assert.equal(during.race.status, 'running');
      assert.equal(during.lastRace, null);
      assert.equal(during.gold, startGold[0] - 50, 'no prize before the race ends');

      await sleep(RACE_MS + 300);
      const after = await read(fx[0].token, '/api/racing');
      assert.equal(after.race, null);
      assert.ok(after.lastRace && after.lastRace.id === raceId, 'finished race is shown in results');
      assert.equal(after.lastRace.status, 'done');
      assert.equal(after.lastRace.participants.length, 6);
      const places = after.lastRace.participants.map((p) => p.placement).sort((a, b) => a - b);
      assert.deepEqual(places, [1, 2, 3, 4, 5, 6]);
      for (const p of after.lastRace.participants) {
        assert.ok(['S', 'A', 'B', 'C'].includes(p.rank), `unexpected rank ${p.rank}`);
        assert.ok(p.finishMs > 0);
        assert.ok(p.rewardGold >= 5);
      }
      const you = after.lastRace.participants.find((p) => p.you);
      assert.ok(you && you.username === fx[0].username);
      assert.equal(after.gold, startGold[0] - 50 + you.rewardGold, 'prize is paid once');
      const course = after.courses.find((c) => c.id === 'meadow_sprint');
      assert.ok(course.best && course.best.bestMs === you.finishMs, 'personal best is saved');
      assert.ok(after.history.some((h) => h.courseId === 'meadow_sprint' && h.placement === you.placement && h.finishMs === you.finishMs));
      const other = await read(fx[5].token, '/api/racing');
      assert.ok(other.lastRace && other.lastRace.id === raceId, 'all racers see the same result');
      assert.equal(other.lastRace.participants.filter((p) => p.you).length, 1);
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e);
  } finally {
    await stopServer(child);
    cleanupFixtures();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
