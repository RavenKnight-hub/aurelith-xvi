'use strict';
// Permanent integration test for the Exploration Zone and Gear Loadouts /
// Glamour Plates. Starts its own server, creates one fixture account, checks
// the rules and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');
const { gearId } = require('../server/seed');
require('../server/exploration');
require('../server/loadouts');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'ExploreLoadoutCheck';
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

function cleanupFixtures() {
  const ids = db.prepare('SELECT id FROM users WHERE username_lc = ?').all(USERNAME.toLowerCase()).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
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

function setupFixture() {
  const t = Date.now();
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(USERNAME, USERNAME.toLowerCase(), `${USERNAME.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  db.prepare('DELETE FROM items WHERE owner = ?').run(uid);
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  db.prepare(`UPDATE chars SET level = 60, area_id = 1, base_health = 1000000, health_now = 1000000, base_attack = 100000,
    base_defence = 50000, base_accuracy = 50000, base_evasion = 50000, hp_at = 0, gold = 50000, exp = 0 WHERE user_id = ?`).run(uid);
  const w2 = Number(addItem(uid, gearId('weapon', 2, 'Gladiator'), 1, { equipped: true }));
  const h2 = Number(addItem(uid, gearId('helmet', 2, 'Gladiator'), 1, { equipped: true }));
  const b2 = Number(addItem(uid, gearId('body', 2, 'Gladiator'), 1, { equipped: true }));
  const bt2 = Number(addItem(uid, gearId('boots', 2, 'Gladiator'), 1, { equipped: true }));
  const w3 = Number(addItem(uid, gearId('weapon', 3, 'Gladiator'), 1));
  const h3 = Number(addItem(uid, gearId('helmet', 3, 'Gladiator'), 1));
  return { id: uid, token, w2, h2, b2, bt2, w3, h3 };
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
      ['exploration: view shows the zone, stages, actions and progress', async () => {
        const d = await read(A, '/api/exploration');
        assert.match(d.zone.name, /Deep Zone/);
        assert.equal(d.minLevel, 5);
        assert.equal(d.maxActions, 3);
        assert.equal(d.stages.length, 6);
        assert.ok(d.stages.every((s) => s.bosses.length === 3));
        assert.ok(d.actions.length >= 6);
        assert.ok(d.actions.every((a) => typeof a.unlocked === 'boolean' && typeof a.learned === 'boolean'));
        assert.equal(d.run, null);
        assert.equal(d.progress.bestStage, 0);
        assert.equal(d.progress.clears, 0);
        const enter = await call(A, 'POST', '/api/exploration/advance', {});
        assert.equal(enter.status, 400);
      }],
      ['exploration: enter starts a run and checks action rules', async () => {
        const entered = await ok(A, 'POST', '/api/exploration/enter', {});
        assert.ok(entered.runId > 0);
        const d = await read(A, '/api/exploration');
        assert.equal(d.run.status, 'active');
        assert.equal(d.run.stageIndex, 0);
        assert.equal(d.run.bossIndex, 0);
        assert.equal(d.run.boss.name, 'Gale Serpent');
        assert.ok(d.run.hp > 0 && d.run.maxHp > 0);
        assert.equal(d.run.learned.length, 0);
        assert.equal(d.run.levels.length, 6);
        const again = await call(A, 'POST', '/api/exploration/enter', {});
        assert.equal(again.status, 400);

        const locked = await call(A, 'POST', '/api/exploration/action', { actionId: 'storm_surge' });
        assert.equal(locked.status, 400);
        assert.match(locked.data.error, /level 2/);
        const bad = await call(A, 'POST', '/api/exploration/action', { actionId: 'nope' });
        assert.equal(bad.status, 400);

        await ok(A, 'POST', '/api/exploration/action', { actionId: 'ember_edge' });
        await ok(A, 'POST', '/api/exploration/action', { actionId: 'tide_veil' });
        await ok(A, 'POST', '/api/exploration/action', { actionId: 'gale_step' });
        const fourth = await ok(A, 'POST', '/api/exploration/action', { actionId: 'stone_heart' });
        assert.equal(fourth.learned, 'stone_heart');
        assert.equal(fourth.equipped, false);
        let view = await read(A, '/api/exploration');
        assert.equal(view.run.learned.length, 4);
        assert.equal(view.run.equipped.length, 3);
        assert.ok(view.run.learnedActions.find((a) => a.id === 'stone_heart'));
        const full = await call(A, 'POST', '/api/exploration/equip', { actionId: 'stone_heart' });
        assert.equal(full.status, 400);
        assert.match(full.data.error, /equip 3/);
        const off = await ok(A, 'POST', '/api/exploration/equip', { actionId: 'ember_edge' });
        assert.equal(off.equipped, false);
        const on = await ok(A, 'POST', '/api/exploration/equip', { actionId: 'stone_heart' });
        assert.equal(on.equipped, true);
        view = await read(A, '/api/exploration');
        assert.equal(view.run.equipped.length, 3);
        assert.ok(view.run.equipped.includes('stone_heart'));
        assert.ok(!view.run.equipped.includes('ember_edge'));
      }],
      ['exploration: boss train advances, levels rise and rewards pay out', async () => {
        let last = null;
        let advances = 0;
        while (advances < 80) {
          last = await ok(A, 'POST', '/api/exploration/advance', {});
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
        assert.ok(advances >= 18, 'three bosses in six stages');
        for (const el of Object.keys(last.levels)) assert.ok(last.levels[el] > 1, `${el} level rose`);
        const d = await read(A, '/api/exploration');
        assert.equal(d.run, null);
        assert.equal(d.progress.clears, 1);
        assert.equal(d.progress.bestStage, 6);
        assert.equal(d.progress.bestBosses, 18);
        const ch = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid);
        assert.ok(ch.gold > 50000, 'Crowns paid for zone progress');
      }],
      ['exploration: enter again and leave clears the run and temporary powers', async () => {
        await ok(A, 'POST', '/api/exploration/enter', {});
        await ok(A, 'POST', '/api/exploration/action', { actionId: 'ember_edge' });
        let d = await read(A, '/api/exploration');
        assert.equal(d.run.status, 'active');
        assert.ok(d.run.learned.includes('ember_edge'));
        const left = await ok(A, 'POST', '/api/exploration/leave', {});
        assert.match(left.text, /temporary lost actions end/);
        d = await read(A, '/api/exploration');
        assert.equal(d.run, null);
        const leaveAgain = await call(A, 'POST', '/api/exploration/leave', {});
        assert.equal(leaveAgain.status, 400);
      }],
      ['loadouts: save and list the current gear set', async () => {
        const before = await read(A, '/api/loadouts');
        assert.equal(before.loadouts.length, 0);
        assert.equal(before.plates.length, 0);
        assert.equal(before.maxLoadouts, 10);
        const eq = before.outfit.find((o) => o.slot === 'weapon');
        assert.equal(eq.equipped.itemId, gearId('weapon', 2, 'Gladiator'));
        assert.ok(before.outfit.find((o) => o.slot === 'helmet' && o.equipped));
        const empty = await call(A, 'POST', '/api/loadouts/save', { name: '   ' });
        assert.equal(empty.status, 400);
        const saved = await ok(A, 'POST', '/api/loadouts/save', { name: 'Main Set' });
        assert.equal(saved.slots, 4);
        const after = await read(A, '/api/loadouts');
        const loadout = after.loadouts.find((l) => l.name === 'Main Set');
        assert.ok(loadout);
        assert.equal(loadout.items.length, 4);
        assert.ok(loadout.items.every((i) => i.available));
        assert.ok(loadout.items.find((i) => i.slot === 'weapon' && i.invId === fixture.w2));
        const badEquip = await call(A, 'POST', '/api/loadouts/equip', { id: 999999 });
        assert.equal(badEquip.status, 400);
        fixture.loadoutId = loadout.id;
      }],
      ['loadouts: equip restores the saved gear set', async () => {
        db.prepare('UPDATE items SET equipped = 0 WHERE owner = ?').run(uid);
        db.prepare('UPDATE items SET equipped = 1 WHERE id = ?').run(fixture.w3);
        db.prepare('UPDATE items SET equipped = 1 WHERE id = ?').run(fixture.h3);
        let equipped = db.prepare('SELECT item_id FROM items WHERE owner = ? AND equipped = 1 ORDER BY item_id').all(uid).map((r) => r.item_id);
        assert.ok(equipped.includes(gearId('weapon', 3, 'Gladiator')));
        const res = await ok(A, 'POST', '/api/loadouts/equip', { id: fixture.loadoutId });
        assert.equal(res.equipped, 4);
        equipped = db.prepare('SELECT item_id FROM items WHERE owner = ? AND equipped = 1 ORDER BY item_id').all(uid).map((r) => r.item_id);
        assert.deepEqual(equipped.sort(), [
          gearId('boots', 2, 'Gladiator'), gearId('body', 2, 'Gladiator'),
          gearId('helmet', 2, 'Gladiator'), gearId('weapon', 2, 'Gladiator'),
        ].sort());
        const weapon3 = db.prepare('SELECT equipped FROM items WHERE id = ?').get(fixture.w3);
        assert.equal(weapon3.equipped, 0);
        fixture.loadoutId = res.view.loadouts.find((l) => l.name === 'Main Set').id;
      }],
      ['glamour plates: save, switch looks without changing stats, then delete', async () => {
        const saved = await ok(A, 'POST', '/api/loadouts/plate/save', { name: 'Travel Look' });
        assert.equal(saved.slots, 4);
        let d = await read(A, '/api/loadouts');
        const plate = d.plates.find((p) => p.name === 'Travel Look');
        assert.ok(plate);
        assert.equal(plate.looks.length, 4);
        fixture.plateId = plate.id;

        db.prepare('UPDATE items SET equipped = 0 WHERE owner = ?').run(uid);
        db.prepare('UPDATE items SET equipped = 1 WHERE id = ?').run(fixture.w3);
        db.prepare('UPDATE items SET equipped = 1 WHERE id = ?').run(fixture.h3);
        const stateBefore = await read(A, '/api/state');
        const invBefore = db.prepare('SELECT id, equipped FROM items WHERE owner = ? ORDER BY id').all(uid);
        const applied = await ok(A, 'POST', '/api/loadouts/plate/apply', { id: plate.id });
        assert.ok(applied.applied >= 4);
        assert.match(applied.text, /Stats do not change/);
        const wLook = db.prepare('SELECT item_id FROM wardrobe_looks WHERE user_id = ? AND slot = ?').get(uid, 'weapon');
        const hLook = db.prepare('SELECT item_id FROM wardrobe_looks WHERE user_id = ? AND slot = ?').get(uid, 'helmet');
        assert.equal(wLook.item_id, gearId('weapon', 2, 'Gladiator'));
        assert.equal(hLook.item_id, gearId('helmet', 2, 'Gladiator'));
        const invAfter = db.prepare('SELECT id, equipped FROM items WHERE owner = ? ORDER BY id').all(uid);
        assert.deepEqual(invAfter, invBefore, 'plate changes no equipped gear');
        const stateAfter = await read(A, '/api/state');
        assert.equal(stateAfter.user.character.attackPower, stateBefore.user.character.attackPower);
        d = await read(A, '/api/loadouts');
        assert.equal(d.plates.find((p) => p.id === plate.id).active, true);
        assert.ok(d.currentLooks.find((l) => l.slot === 'weapon' && l.itemId === gearId('weapon', 2, 'Gladiator')));
        const badApply = await call(A, 'POST', '/api/loadouts/plate/apply', { id: 999999 });
        assert.equal(badApply.status, 400);

        const delPlate = await ok(A, 'POST', '/api/loadouts/plate/delete', { id: plate.id });
        assert.match(delPlate.text, /Deleted glamour plate/);
        d = await read(A, '/api/loadouts');
        assert.ok(!d.plates.some((p) => p.id === plate.id));
        assert.equal(d.activePlateId, null);
        const delLoadout = await ok(A, 'POST', '/api/loadouts/delete', { id: fixture.loadoutId });
        assert.match(delLoadout.text, /Deleted the loadout/);
        d = await read(A, '/api/loadouts');
        assert.equal(d.loadouts.length, 0);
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
