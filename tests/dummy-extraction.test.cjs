'use strict';
// Permanent integration test for the Training Dummy challenge and Materia
// Extraction / gear breaking. Starts its own server, creates one fixture
// account, checks the rules and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem, countItem } = require('../server/db');
const { gearId } = require('../server/seed');
require('../server/professions');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'DummyExtractCheck';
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
  if (!ids.length) return;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const uid of ids) {
      db.prepare('DELETE FROM mail_attachments WHERE mail_id IN (SELECT id FROM mail WHERE sender_id = ? OR recipient_id = ?)').run(uid, uid);
      db.prepare('DELETE FROM support_ticket_messages WHERE author_id = ? OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)').run(uid, uid);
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
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, gold = 50000, gems = 0, gems_json = \'{}\', exp = 0 WHERE user_id = ?').run(uid);

  db.prepare('DELETE FROM items WHERE owner = ?').run(uid);
  const equippedBody = addItem(uid, gearId('body', 2, 'Gladiator'), 1, { equipped: true });
  db.prepare('UPDATE items SET upgrade = 200 WHERE id = ?').run(equippedBody);
  addItem(uid, gearId('weapon', 2, 'Gladiator'), 1, { equipped: true });

  const nonFull = addItem(uid, gearId('helmet', 2, 'Gladiator'), 1);
  const fullUpgrade = addItem(uid, gearId('ring', 2, 'Gladiator'), 1);
  db.prepare('UPDATE items SET upgrade = 200 WHERE id = ?').run(fullUpgrade);
  db.prepare('INSERT OR REPLACE INTO item_sockets (inv_id, user_id, gems, updated) VALUES (?, ?, ?, ?)')
    .run(fullUpgrade, uid, JSON.stringify(['diamond', 'ruby']), t);

  const fullAugment = addItem(uid, gearId('legs', 2, 'Gladiator'), 1);
  db.prepare('UPDATE items SET augment = 5 WHERE id = ?').run(fullAugment);

  const breakTarget = addItem(uid, gearId('boots', 2, 'Gladiator'), 1);
  return { id: uid, token, equippedBody, nonFull, fullUpgrade, fullAugment, breakTarget };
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
      ['dummy: view shows ranks, baseline and empty personal best', async () => {
        const d = await read(A, '/api/dummy');
        assert.equal(d.player.level, 20);
        assert.ok(d.player.power > 0);
        assert.equal(d.turns, 10);
        assert.ok(d.parDamage > 0);
        assert.deepEqual(d.ranks.map((r) => r.key), ['S', 'A', 'B', 'C', 'D']);
        assert.ok(d.ranks.every((r) => Number.isFinite(r.minDamage)));
        assert.equal(d.best, null);
        assert.deepEqual(d.recent, []);
        assert.ok(Array.isArray(d.leaderboard));
        assert.match(d.rules, /never attacks/i);
      }],
      ['dummy: test gives a valid rank, deals damage and never lowers health', async () => {
        const hpBefore = db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now;
        const itemsBefore = db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ?').get(uid).c;
        const r = await ok(A, 'POST', '/api/dummy/test', { turns: 10 });
        assert.ok(['S', 'A', 'B', 'C', 'D'].includes(r.rank));
        assert.equal(r.run.rank, r.rank);
        assert.equal(r.run.turns, 10);
        assert.ok(r.run.totalDamage > 0);
        assert.ok(r.run.dps > 0);
        assert.ok(r.run.maxHit > 0);
        assert.ok(r.run.hits >= 1);
        assert.equal(r.run.level, 20);
        assert.ok(r.best && r.best.id === r.run.id);
        assert.match(r.text, /rank/i);
        const hpAfter = db.prepare('SELECT health_now FROM chars WHERE user_id = ?').get(uid).health_now;
        assert.equal(hpAfter, hpBefore, 'dummy test must not change health');
        assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ?').get(uid).c, itemsBefore, 'dummy test must not use items');
        const d = await read(A, '/api/dummy');
        assert.equal(d.best.id, r.run.id);
        assert.equal(d.recent.length, 1);
        const board = d.leaderboard.find((x) => x.username === USERNAME);
        assert.ok(board, 'player appears on the leaderboard');
        assert.equal(board.totalDamage, r.run.totalDamage);
      }],
      ['dummy: personal best keeps the highest total after a second test', async () => {
        const first = await read(A, '/api/dummy');
        const second = await ok(A, 'POST', '/api/dummy/test', { turns: 10 });
        const after = await read(A, '/api/dummy');
        assert.equal(after.recent.length, 2);
        assert.ok(after.best.totalDamage >= first.best.totalDamage);
        assert.ok(after.best.totalDamage >= second.run.totalDamage);
        assert.equal(after.best.totalDamage, Math.max(first.best.totalDamage, second.run.totalDamage));
        assert.equal(db.prepare('SELECT COUNT(*) c FROM dummy_runs WHERE user_id = ?').get(uid).c, 2);
      }],
      ['extraction: view lists gear, fully upgraded status and reward previews', async () => {
        const d = await read(A, '/api/extraction');
        assert.equal(d.rules.upgradeMax, 200);
        assert.equal(d.augmentMax, 5);
        assert.equal(d.rules.augmentMax, 5);
        assert.ok(Array.isArray(d.items));
        const byId = new Map(d.items.map((i) => [i.id, i]));
        const full = byId.get(fixture.fullUpgrade);
        assert.ok(full, 'extract target is listed');
        assert.equal(full.fullyUpgraded, true);
        assert.equal(full.fullUpgrade, true);
        assert.equal(full.equipped, false);
        assert.equal(full.canExtract, true);
        assert.equal(full.socketCount, 2);
        assert.ok(full.rewards.extract.gems >= 4);
        assert.ok(full.rewards.extract.materials.length >= 1);
        const aug = byId.get(fixture.fullAugment);
        assert.equal(aug.fullyUpgraded, true);
        assert.equal(aug.fullAugment, true);
        assert.equal(aug.canExtract, true);
        const notFull = byId.get(fixture.nonFull);
        assert.equal(notFull.fullyUpgraded, false);
        assert.equal(notFull.canExtract, false);
        assert.equal(notFull.canBreak, true);
        const equipped = byId.get(fixture.equippedBody);
        assert.equal(equipped.equipped, true);
        assert.equal(equipped.canExtract, false);
        assert.equal(equipped.canBreak, false);
        assert.match(equipped.extractReason, /Unequip/);
      }],
      ['extraction: rejects non-full gear, equipped gear and unknown items', async () => {
        const bad1 = await call(A, 'POST', '/api/extraction/extract', { invId: fixture.nonFull });
        assert.equal(bad1.status, 400);
        assert.match(bad1.data.error, /not fully upgraded/i);
        const bad2 = await call(A, 'POST', '/api/extraction/extract', { invId: fixture.equippedBody });
        assert.equal(bad2.status, 400);
        assert.match(bad2.data.error, /Unequip/);
        const bad3 = await call(A, 'POST', '/api/extraction/extract', { invId: 999999 });
        assert.equal(bad3.status, 400);
        assert.match(bad3.data.error, /not found/i);
        const bad4 = await call(A, 'POST', '/api/extraction/break', { invId: fixture.equippedBody });
        assert.equal(bad4.status, 400);
        assert.match(bad4.data.error, /Unequip/);
        assert.ok(db.prepare('SELECT 1 FROM items WHERE id = ?').get(fixture.nonFull));
        assert.ok(db.prepare('SELECT 1 FROM items WHERE id = ?').get(fixture.equippedBody));
      }],
      ['extraction: fully upgraded gear gives gemstones and materials and is removed', async () => {
        const viewBefore = await read(A, '/api/extraction');
        const target = viewBefore.items.find((i) => i.id === fixture.fullUpgrade);
        assert.ok(target);
        const gemsBefore = db.prepare('SELECT gems FROM chars WHERE user_id = ?').get(uid).gems;
        const matBefore = Object.fromEntries(target.rewards.extract.materials.map((m) => [m.id, countItem(uid, m.id)]));
        const r = await ok(A, 'POST', '/api/extraction/extract', { invId: fixture.fullUpgrade });
        assert.equal(r.ok, true);
        assert.equal(r.action, 'extract');
        assert.equal(r.gems, target.rewards.extract.gems);
        assert.ok(Object.keys(r.addedGems).length > 0);
        assert.match(r.text, /Extracted/);
        assert.equal(db.prepare('SELECT 1 FROM items WHERE id = ?').get(fixture.fullUpgrade), undefined);
        assert.equal(db.prepare('SELECT 1 FROM item_sockets WHERE inv_id = ?').get(fixture.fullUpgrade), undefined);
        assert.equal(db.prepare('SELECT gems FROM chars WHERE user_id = ?').get(uid).gems, gemsBefore + r.gems);
        for (const m of r.materials) {
          assert.ok(countItem(uid, m.id) >= matBefore[m.id] + m.qty, `${m.id} should increase`);
        }
        const after = await read(A, '/api/extraction');
        assert.ok(after.history.some((h) => h.action === 'extract' && h.invId === fixture.fullUpgrade));
        const again = await call(A, 'POST', '/api/extraction/extract', { invId: fixture.fullUpgrade });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /not found/i);
      }],
      ['extraction: augmented gear also counts as fully upgraded', async () => {
        const viewBefore = await read(A, '/api/extraction');
        const target = viewBefore.items.find((i) => i.id === fixture.fullAugment);
        assert.ok(target);
        const gemsBefore = db.prepare('SELECT gems FROM chars WHERE user_id = ?').get(uid).gems;
        const r = await ok(A, 'POST', '/api/extraction/extract', { invId: fixture.fullAugment });
        assert.equal(r.action, 'extract');
        assert.ok(r.gems > 0);
        assert.equal(db.prepare('SELECT gems FROM chars WHERE user_id = ?').get(uid).gems, gemsBefore + r.gems);
        assert.equal(db.prepare('SELECT 1 FROM items WHERE id = ?').get(fixture.fullAugment), undefined);
      }],
      ['gear breaking: breaks unequipped gear into materials and removes it', async () => {
        const viewBefore = await read(A, '/api/extraction');
        const target = viewBefore.items.find((i) => i.id === fixture.breakTarget);
        assert.ok(target);
        assert.equal(target.canBreak, true);
        const matBefore = Object.fromEntries(target.rewards.break.materials.map((m) => [m.id, countItem(uid, m.id)]));
        const r = await ok(A, 'POST', '/api/extraction/break', { invId: fixture.breakTarget });
        assert.equal(r.action, 'break');
        assert.equal(r.gems, 0);
        assert.match(r.text, /Broke down/);
        assert.equal(db.prepare('SELECT 1 FROM items WHERE id = ?').get(fixture.breakTarget), undefined);
        for (const m of r.materials) {
          assert.ok(countItem(uid, m.id) >= matBefore[m.id] + m.qty, `${m.id} should increase`);
        }
        const after = await read(A, '/api/extraction');
        assert.ok(after.history.some((h) => h.action === 'break' && h.invId === fixture.breakTarget));
        const again = await call(A, 'POST', '/api/extraction/break', { invId: fixture.breakTarget });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /not found/i);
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
