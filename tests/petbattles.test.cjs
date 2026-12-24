'use strict';
// Permanent integration test for pet battles: solo turn-based duels against
// wild NPC pets. It starts its own server, creates one fixture account, checks
// the rules and removes every fixture row at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar } = require('../server/db');

const ROOT = path.join(__dirname, '..');
const USER_PREFIX = 'PetBattleCheck';
const USERNAME = `${USER_PREFIX}A`;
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
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  })();
}

function setupFixture() {
  const t = Date.now();
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(USERNAME, USERNAME.toLowerCase(), `${USERNAME.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 10000, health_now = 10000, hp_at = 0, gold = 5000 WHERE user_id = ?').run(uid);
  // Two owned pets. Wolf Pup is the active pet (duel exp goes to it).
  db.prepare('INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES (?,?,?,?,?,?)').run(uid, 'wolf', 5, 0, t, 'Test');
  db.prepare('INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES (?,?,?,?,?,?)').run(uid, 'lamb', 3, 0, t + 1, 'Test');
  db.prepare('UPDATE chars SET pet_key = ?, pet_level = 5, pet_exp = 0 WHERE user_id = ?').run('wolf', uid);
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

function activeBattle(uid) {
  const row = db.prepare('SELECT battle_json FROM pet_battle_active WHERE user_id = ?').get(uid);
  return row ? JSON.parse(row.battle_json) : null;
}

function setBattle(uid, battle) {
  db.prepare('UPDATE pet_battle_active SET battle_json = ?, updated = ? WHERE user_id = ?')
    .run(JSON.stringify(battle), Date.now(), uid);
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
    const fx = setupFixture();
    const A = fx.token;
    const uid = fx.id;
    child = await bootServer();

    await check('pet battles: view lists owned pets, active pet and reward rules', async () => {
      const d = await read(A, '/api/petbattles');
      assert.equal(d.pets.length, 2);
      const wolf = d.pets.find((p) => p.key === 'wolf');
      assert.ok(wolf && wolf.level === 5 && wolf.active === true);
      assert.ok(wolf.special && wolf.special.name);
      assert.equal(d.activePetKey, 'wolf');
      assert.equal(d.duel, null);
      assert.equal(d.stats.dailyCap, 10);
      assert.equal(d.rules.specialCooldown, 3);
      assert.ok(d.resetsAt > Date.now(), 'daily reset time is in the future');
    });

    await check('pet battles: cannot start with an unowned pet, a valid start creates one duel', async () => {
      const badStart = await call(A, 'POST', '/api/petbattles/start', { petKey: 'dragon' });
      assert.equal(badStart.status, 400);
      const started = await ok(A, 'POST', '/api/petbattles/start', { petKey: 'wolf' });
      assert.ok(started.duel && started.duel.pet.name && started.duel.enemy.name);
      assert.equal(started.duel.pet.hp, started.duel.pet.maxHp);
      assert.equal(started.duel.enemy.hp, started.duel.enemy.maxHp);
      assert.ok(started.duel.enemy.level >= 1);
      assert.ok(started.view && started.state, 'start returns view and state');
      const again = await call(A, 'POST', '/api/petbattles/start', { petKey: 'lamb' });
      assert.equal(again.status, 400, 'a second duel is rejected while one is active');
    });

    await check('pet battles: special move starts a 3-turn cooldown and invalid moves are rejected', async () => {
      const b = activeBattle(uid);
      assert.ok(b, 'active duel is saved');
      b.enemy.hp = 99999;
      b.enemy.atk = 1;
      b.petLevel = 5;
      setBattle(uid, b);
      const badMove = await call(A, 'POST', '/api/petbattles/move', { move: 'dance' });
      assert.equal(badMove.status, 400);
      const first = await ok(A, 'POST', '/api/petbattles/move', { move: 'special' });
      assert.equal(first.finished, false);
      assert.equal(first.duel.specialCd, 3);
      assert.ok(first.duel.enemy.hp < 99999, 'special deals damage');
      const blocked = await call(A, 'POST', '/api/petbattles/move', { move: 'special' });
      assert.equal(blocked.status, 400, 'special is blocked during cooldown');
      const attack = await ok(A, 'POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(attack.duel.specialCd, 2);
      const guard = await ok(A, 'POST', '/api/petbattles/move', { move: 'guard' });
      assert.equal(guard.duel.specialCd, 1);
      const attack2 = await ok(A, 'POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(attack2.duel.specialCd, 0);
      assert.ok(attack2.duel.rounds >= 4);
      const ready = await ok(A, 'POST', '/api/petbattles/move', { move: 'special' });
      assert.equal(ready.finished, false);
      assert.equal(ready.duel.specialCd, 3, 'special can be used again after the cooldown');
      assert.ok(ready.duel.log.length >= 5, 'round log is kept');
    });

    await check('pet battles: forfeit ends the duel and counts as a loss only', async () => {
      const before = await read(A, '/api/petbattles');
      const f = await ok(A, 'POST', '/api/petbattles/forfeit', {});
      assert.ok(/counts as a loss/i.test(f.text));
      assert.equal(f.view.duel, null);
      assert.equal(f.view.stats.losses, before.stats.losses + 1);
      assert.equal(activeBattle(uid), null, 'active duel is cleared after forfeit');
      const noDuel = await call(A, 'POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(noDuel.status, 400, 'no move works without an active duel');
      const noForfeit = await call(A, 'POST', '/api/petbattles/forfeit', {});
      assert.equal(noForfeit.status, 400);
    });

    await check('pet battles: a win pays Crowns, trains the active pet and updates the record', async () => {
      const before = await read(A, '/api/petbattles');
      const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
      const expBefore = db.prepare("SELECT exp FROM user_pets WHERE user_id = ? AND pet_key = 'wolf'").get(uid).exp;
      await ok(A, 'POST', '/api/petbattles/start', { petKey: 'wolf' });
      const b = activeBattle(uid);
      b.enemy.hp = 1;
      setBattle(uid, b);
      const r = await ok(A, 'POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(r.finished, true);
      assert.equal(r.won, true);
      assert.ok(r.result && r.result.rewardText);
      assert.equal(r.reward.gold, 20 + 5 * 4, 'gold reward scales with pet level');
      assert.equal(r.reward.capped, false);
      assert.ok(r.reward.exp > 0, 'active pet gains pet exp');
      assert.equal(r.view.duel, null, 'active duel is cleared after the win');
      assert.equal(r.view.stats.wins, before.stats.wins + 1);
      assert.equal(r.view.stats.streak, before.stats.streak + 1);
      const goldAfter = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
      assert.equal(goldAfter, goldBefore + r.reward.gold, 'Crowns are paid once');
      const expAfter = db.prepare("SELECT exp FROM user_pets WHERE user_id = ? AND pet_key = 'wolf'").get(uid).exp;
      assert.notEqual(expAfter, expBefore, 'pet exp is saved on the active pet');
      assert.equal(r.view.history[0].result, 'win');
    });

    await check('pet battles: daily Crown cap stops rewards after 10 rewarded wins', async () => {
      const day = new Date().toISOString().slice(0, 10);
      const stats = db.prepare('SELECT * FROM pet_battle_stats WHERE user_id = ?').get(uid);
      db.prepare('UPDATE pet_battle_stats SET rewarded_day = ?, rewarded_wins = 10 WHERE user_id = ?').run(day, uid);
      await ok(A, 'POST', '/api/petbattles/start', { petKey: 'wolf' });
      const b = activeBattle(uid);
      b.enemy.hp = 1;
      setBattle(uid, b);
      const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
      const r = await ok(A, 'POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(r.won, true);
      assert.equal(r.reward.gold, 0, 'no Crowns after the daily cap');
      assert.equal(r.reward.capped, true);
      assert.ok(r.reward.exp > 0, 'pet exp still applies after the Crown cap');
      assert.match(r.text, /Daily Crowns limit reached/i);
      const goldAfter = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
      assert.equal(goldAfter, goldBefore, 'no Crowns are paid after the cap');
      const after = db.prepare('SELECT * FROM pet_battle_stats WHERE user_id = ?').get(uid);
      assert.equal(after.wins, stats.wins + 1);
      assert.equal(after.rewarded_wins, 10, 'rewarded count stays capped');
    });

    await check('pet battles: a loss resets the streak and gives no reward', async () => {
      const before = await read(A, '/api/petbattles');
      await ok(A, 'POST', '/api/petbattles/start', { petKey: 'lamb' });
      const b = activeBattle(uid);
      assert.equal(b.petLevel, 3, 'duel uses the chosen pet level');
      b.hp = 1;
      b.enemy.hp = 99999;
      b.enemy.atk = 99999;
      setBattle(uid, b);
      const r = await ok(A, 'POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(r.finished, true);
      assert.equal(r.won, false);
      assert.equal(r.reward.gold, 0);
      assert.equal(r.view.stats.losses, before.stats.losses + 1);
      assert.equal(r.view.stats.streak, 0, 'a loss resets the streak');
      assert.equal(r.view.duel, null);
      assert.equal(r.view.history[0].result, 'loss');
    });

    await check('pet battles: a duel resolves by normal moves until it ends', async () => {
      await ok(A, 'POST', '/api/petbattles/start', { petKey: 'wolf' });
      let last = null;
      for (let i = 0; i < 80; i++) {
        last = await ok(A, 'POST', '/api/petbattles/move', { move: 'attack' });
        if (last.finished) break;
      }
      assert.ok(last && last.finished, 'duel ends within 80 attacks');
      assert.equal(typeof last.won, 'boolean');
      const d = await read(A, '/api/petbattles');
      assert.equal(d.duel, null);
      assert.equal(d.history.length >= 4, true);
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
