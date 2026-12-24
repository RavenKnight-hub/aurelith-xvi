'use strict';
// Integration test for Postgres card battles, pet battles and exploration runs.
// Starts the real server on a free port, uses one Postgres-only fixture account,
// and removes every fixture row by user id at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const PDB = require('../server/pg/db');
require('../server/pg/professions');
const { gearId } = require('../server/seed');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = Date.now();
const letters = [...String(stamp).slice(-6)].map((d) => 'abcdefghij'[Number(d)]).join('');
const USERNAME = `PgFlowGames${letters}`;

let BASE = '';
let child = null;
let fixture = null;
let serverLog = '';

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
  child = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  serverLog = '';
  child.stdout.on('data', (d) => { log += d.toString(); serverLog += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); serverLog += d.toString(); });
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

async function stopServer() {
  if (!child) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  child = null;
}

async function cleanupFixtures() {
  if (!fixture) return;
  const ids = [fixture.id];
  const mailIds = (await PDB.all('SELECT id FROM mail WHERE recipient_id = ANY($1::bigint[]) OR sender_id = ANY($1::bigint[])', [ids])).map((r) => r.id);
  if (mailIds.length) {
    try { await PDB.run('DELETE FROM mail_attachments WHERE mail_id = ANY($1::bigint[])', [mailIds]); } catch { /* optional */ }
  }
  const cols = await PDB.all(`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name IN
    ('user_id','owner','requester','recipient','sender_id','recipient_id','mentor','mentee','host','author_id',
     'started_by','claimed_by','buyer','seller','leader','actor','reporter','summoned_by','built_by','crafter','target')`);
  for (const { table_name: table, column_name: col } of cols) {
    if (table === 'users' || table.startsWith('schema_migrations')) continue;
    try { await PDB.run(`DELETE FROM "${table}" WHERE "${col}" = ANY($1::bigint[])`, [ids]); } catch { /* wrong type or protected */ }
  }
  for (const uid of ids) {
    await PDB.run('DELETE FROM sessions WHERE user_id = $1', [uid]).catch(() => {});
    await PDB.run('DELETE FROM chars WHERE user_id = $1', [uid]).catch(() => {});
    await PDB.run('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
  }
  const left = await PDB.get('SELECT id FROM users WHERE id = $1', [fixture.id]).catch(() => null);
  assert.equal(left, undefined, 'fixture user was removed');
  fixture = null;
}

async function setupFixture() {
  const t = Date.now();
  const user = await PDB.run(
    'INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen, verified) VALUES ($1,$2,$3,$4,$5,$6,$7,1) RETURNING id',
    [USERNAME, USERNAME.toLowerCase(), `${USERNAME.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t],
  );
  const id = Number(user.lastInsertRowid);
  await PDB.createChar(id, null, 'Gladiator');
  const token = crypto.randomBytes(24).toString('hex');
  await PDB.run('INSERT INTO sessions (token, user_id, created) VALUES ($1,$2,$3)', [token, id, t]);
  await PDB.run(`UPDATE chars SET level = 60, area_id = 1, base_health = 1000000, health_now = 1000000,
    base_attack = 100000, base_defence = 50000, base_accuracy = 50000, base_evasion = 50000,
    hp_at = 0, gold = 50000, tokens = 0, exp = 0, pet_key = 'wolf', pet_level = 5, pet_exp = 0
    WHERE user_id = $1`, [id]);
  await PDB.run('DELETE FROM items WHERE owner = $1', [id]);
  const w2 = Number(await PDB.addItem(id, gearId('weapon', 2, 'Gladiator'), 1, { equipped: true }));
  const h2 = Number(await PDB.addItem(id, gearId('helmet', 2, 'Gladiator'), 1, { equipped: true }));
  const b2 = Number(await PDB.addItem(id, gearId('body', 2, 'Gladiator'), 1, { equipped: true }));
  const bt2 = Number(await PDB.addItem(id, gearId('boots', 2, 'Gladiator'), 1, { equipped: true }));
  const w3 = Number(await PDB.addItem(id, gearId('weapon', 3, 'Gladiator'), 1));
  const h3 = Number(await PDB.addItem(id, gearId('helmet', 3, 'Gladiator'), 1));
  await PDB.run("INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES ($1,'wolf',5,0,$2,'Test')", [id, t]);
  await PDB.run("INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES ($1,'lamb',3,0,$2,'Test')", [id, t + 1]);
  fixture = { id, username: USERNAME, token, gear: { w2, h2, b2, bt2, w3, h3 } };
  return fixture;
}

async function call(method, pathname, body) {
  const headers = { cookie: `aurelith_session=${fixture.token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function ok(method, pathname, body) {
  const r = await call(method, pathname, body);
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 180)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

(async () => {
  let failed = 0;
  let passed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`PASS ${name}`); }
    catch (e) {
      failed++;
      console.error(`FAIL ${name}: ${e.message}`);
      const lines = serverLog.split('\n').filter((l) => !/SECURITY WARNING|pg-connection-string|sslmode|libpq|prepare for this change|trace-warnings|DeprecationWarning/.test(l));
      console.error(lines.slice(-15).join('\n'));
    }
  };
  try {
    await PDB.init();
    const uid = (await setupFixture()).id;
    await bootServer();

    await check('cards: starter collection, win a match and persist rewards', async () => {
      const view = await ok('GET', '/api/cards');
      assert.ok(view.ownedCount >= 4, 'starter cards missing');
      assert.equal(view.collection.find((c) => c.key === 'boss_1').qty, 1);
      const goldBefore = (await PDB.getChar(uid)).gold;
      const started = await ok('POST', '/api/cards/challenge', { opponentId: 'old_tarrow' });
      const matchId = started.match.id;
      let last = null;
      for (const cardKey of ['boss_4', 'boss_3', 'boss_2']) {
        last = await ok('POST', '/api/cards/play', { matchId, cardKey });
        if (last.finished) break;
      }
      assert.equal(last.finished, true, 'match should finish');
      assert.equal(last.won, true, 'starter cards should beat old_tarrow');
      assert.equal(last.reward.card.key, 'npc_old_tarrow');
      assert.equal(last.reward.gold, 150);
      const row = await PDB.get('SELECT * FROM card_matches WHERE id = $1 AND user_id = $2', [matchId, uid]);
      assert.ok(row, 'match row in Postgres');
      assert.equal(row.status, 'done');
      assert.equal(Number(row.won), 1);
      const inventory = await PDB.get("SELECT qty FROM card_inventory WHERE user_id = $1 AND card_key = 'npc_old_tarrow'", [uid]);
      assert.equal(Number(inventory.qty), 1, 'first win card saved');
      assert.equal(JSON.parse(row.reward_json).gold, 150, 'card reward saved on match row');
      assert.ok((await PDB.getChar(uid)).gold >= goldBefore + 150, 'card Crowns saved (plus any milestone reward)');
    });

    await check('pet battles: win, reward, log and forfeit use Postgres', async () => {
      let view = await ok('GET', '/api/petbattles');
      assert.equal(view.pets.length, 2);
      assert.equal(view.activePetKey, 'wolf');
      assert.equal(view.duel, null);
      await ok('POST', '/api/petbattles/start', { petKey: 'wolf' });
      let active = await PDB.get('SELECT battle_json FROM pet_battle_active WHERE user_id = $1', [uid]);
      assert.ok(active, 'active duel row in Postgres');
      const battle = JSON.parse(active.battle_json);
      battle.enemy.hp = 1;
      await PDB.run('UPDATE pet_battle_active SET battle_json = $1, updated = $2 WHERE user_id = $3', [JSON.stringify(battle), Date.now(), uid]);
      const goldBefore = (await PDB.getChar(uid)).gold;
      const expBefore = (await PDB.get("SELECT exp FROM user_pets WHERE user_id = $1 AND pet_key = 'wolf'", [uid])).exp;
      const won = await ok('POST', '/api/petbattles/move', { move: 'attack' });
      assert.equal(won.finished, true);
      assert.equal(won.won, true);
      assert.equal(won.reward.gold, 40, 'level 5 win pays 40 Crowns');
      assert.ok(won.reward.exp > 0);
      assert.equal((await PDB.getChar(uid)).gold, goldBefore + 40);
      assert.notEqual((await PDB.get("SELECT exp FROM user_pets WHERE user_id = $1 AND pet_key = 'wolf'", [uid])).exp, expBefore);
      assert.equal(await PDB.get('SELECT user_id FROM pet_battle_active WHERE user_id = $1', [uid]), undefined);
      const log = await PDB.get("SELECT * FROM pet_battle_log WHERE user_id = $1 AND result = 'win' ORDER BY id DESC LIMIT 1", [uid]);
      assert.ok(log, 'win logged in Postgres');
      const stats = await PDB.get('SELECT * FROM pet_battle_stats WHERE user_id = $1', [uid]);
      assert.equal(Number(stats.wins), 1);
      // Start a second duel and forfeit it.
      await ok('POST', '/api/petbattles/start', { petKey: 'lamb' });
      const forfeit = await ok('POST', '/api/petbattles/forfeit', {});
      assert.match(forfeit.text, /counts as a loss/i);
      assert.equal(forfeit.view.duel, null);
      const statsAfter = await PDB.get('SELECT * FROM pet_battle_stats WHERE user_id = $1', [uid]);
      assert.equal(Number(statsAfter.losses), 1);
      assert.equal(await PDB.get('SELECT user_id FROM pet_battle_active WHERE user_id = $1', [uid]), undefined);
    });

    await check('exploration: enter, learn, equip, clear a run and leave', async () => {
      let view = await ok('GET', '/api/exploration');
      assert.match(view.zone.name, /Deep Zone/);
      assert.equal(view.stages.length, 6);
      assert.equal(view.maxActions, 3);
      assert.equal(view.run, null);
      assert.equal(view.progress.bestStage, 0);
      const entered = await ok('POST', '/api/exploration/enter', {});
      assert.ok(entered.runId > 0);
      assert.equal((await PDB.get("SELECT status FROM deep_zone_runs WHERE id = $1 AND user_id = $2", [entered.runId, uid])).status, 'active');
      await ok('POST', '/api/exploration/action', { actionId: 'ember_edge' });
      await ok('POST', '/api/exploration/action', { actionId: 'tide_veil' });
      await ok('POST', '/api/exploration/action', { actionId: 'gale_step' });
      const fourth = await ok('POST', '/api/exploration/action', { actionId: 'stone_heart' });
      assert.equal(fourth.learned, 'stone_heart');
      assert.equal(fourth.equipped, false);
      view = await ok('GET', '/api/exploration');
      assert.equal(view.run.learned.length, 4);
      assert.equal(view.run.equipped.length, 3);
      const full = await call('POST', '/api/exploration/equip', { actionId: 'stone_heart' });
      assert.equal(full.status, 400);
      const off = await ok('POST', '/api/exploration/equip', { actionId: 'ember_edge' });
      assert.equal(off.equipped, false);
      const on = await ok('POST', '/api/exploration/equip', { actionId: 'stone_heart' });
      assert.equal(on.equipped, true);
      const goldBefore = (await PDB.getChar(uid)).gold;
      let last = null;
      let advances = 0;
      while (advances < 80) {
        last = await ok('POST', '/api/exploration/advance', {});
        advances++;
        assert.ok(last.damage >= 1);
        assert.ok(Array.isArray(last.lines) && last.lines.length > 0);
        if (last.runCleared || last.runEnded) break;
      }
      assert.ok(last && last.runCleared, `run should clear; advances=${advances} status=${last && last.status}`);
      assert.equal(last.stageCleared, true);
      assert.equal(last.runEnded, true);
      assert.equal(last.status, 'cleared');
      assert.ok(last.rewards.gold > 0 && last.rewards.exp > 0 && last.rewards.gems > 0);
      view = await ok('GET', '/api/exploration');
      assert.equal(view.run, null);
      assert.equal(view.progress.clears, 1);
      assert.equal(view.progress.bestStage, 6);
      assert.equal(view.progress.bestBosses, 18);
      assert.ok((await PDB.getChar(uid)).gold > goldBefore, 'run Crowns saved');
      const row = await PDB.get("SELECT status, bosses_defeated FROM deep_zone_runs WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [uid]);
      assert.equal(row.status, 'cleared');
      assert.equal(Number(row.bosses_defeated), 18);
      const prog = await PDB.get('SELECT * FROM deep_zone_progress WHERE user_id = $1', [uid]);
      assert.equal(Number(prog.clears), 1);
      assert.equal(Number(prog.best_stage), 6);

      await ok('POST', '/api/exploration/enter', {});
      await ok('POST', '/api/exploration/action', { actionId: 'ember_edge' });
      const left = await ok('POST', '/api/exploration/leave', {});
      assert.match(left.text, /temporary lost actions end/);
      view = await ok('GET', '/api/exploration');
      assert.equal(view.run, null);
      const leaveAgain = await call('POST', '/api/exploration/leave', {});
      assert.equal(leaveAgain.status, 400);
      const abandoned = await PDB.get("SELECT status FROM deep_zone_runs WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [uid]);
      assert.equal(abandoned.status, 'abandoned');
    });

    assert.equal(passed, 3, 'all flow checks should pass');
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e);
  } finally {
    try { await stopServer(); } catch (e) { console.error('SERVER STOP FAILED:', e.message); failed++; }
    try { await cleanupFixtures(); } catch (e) { console.error('CLEANUP FAILED:', e.message); failed++; }
    try { await PDB.close(); } catch { /* already closed */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
