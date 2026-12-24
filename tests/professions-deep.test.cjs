'use strict';
// Permanent integration test for deeper professions: high-quality gathers and
// crafts, timed gathering nodes, area boss material drops and boss-forged
// Legendary gear recipes. Starts its own server, creates one fixture account,
// checks the rules and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem, countItem } = require('../server/db');
const { ITEMS } = require('../server/seed');
require('../server/professions');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'ProfCheckA';
let BASE = '';
const TEST_BOSSES = new Set();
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
    for (const bid of TEST_BOSSES) {
      db.prepare('DELETE FROM boss_hits WHERE boss_id = ?').run(bid);
      db.prepare('DELETE FROM bosses WHERE id = ?').run(bid);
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

function setupFixture() {
  const t = Date.now();
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(USERNAME, USERNAME.toLowerCase(), `${USERNAME.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, gold = 50000, gp = 200, gp_at = 0, exp = 0 WHERE user_id = ?').run(uid);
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
    let hqKind = '';
    let hqProf = '';
    let craftProf = '';
    let craftSlot = '';

    const steps = [
      ['professions: view shows high-quality mats, timed nodes and boss recipes', async () => {
        const d = await read(A, '/api/professions');
        assert.equal(d.timedGpCost, 20);
        assert.equal(d.gatherers.length, 3);
        for (const g of d.gatherers) {
          assert.ok(g.hqMatId.startsWith('hq_'), 'gatherer has a High-Quality material');
          assert.ok(g.hqChance > 0, 'gatherer has an HQ chance');
          assert.ok(g.timed && typeof g.timed.active === 'boolean');
          assert.ok(g.timed.name, 'timed node has a name');
          assert.equal(g.timed.gpCost, 20);
          assert.equal(g.timed.claimed, false);
        }
        const active = d.gatherers.find((g) => g.timed.active);
        const closed = d.gatherers.find((g) => !g.timed.active);
        assert.ok(active, 'one timed node is always open');
        assert.ok(closed, 'one timed node is always closed');
        assert.ok(active.timed.endsAt > Date.now(), 'active timed node shows a close time');
        assert.ok(closed.timed.startsAt > Date.now(), 'closed timed node shows the next open time');
        const bs = d.crafters.find((c) => c.key === 'blacksmith');
        assert.ok(bs.bossRecipes.length > 0, 'blacksmith has boss recipes');
        const bossR = bs.bossRecipes.find((r) => r.slot === 'weapon' && r.tier === 0);
        assert.ok(bossR, 'tier 1 blacksmith weapon boss recipe missing');
        assert.equal(bossR.rarity, 4);
        assert.ok(bossR.needs.some((n) => n.id === 'boss_mat_0' && n.boss), 'boss recipe needs the area 1 boss material');
        assert.ok(bossR.hqNeeds.some((n) => n.id === 'hq_ore_0' || n.id === 'hq_herb_0'), 'boss recipe needs a High-Quality material');
        const alch = d.crafters.find((c) => c.key === 'alchemist');
        assert.ok(alch.recipes[0].hqChance > 0);
        assert.ok(alch.recipes[0].hqNeeds.length > 0);
        assert.ok(alch.recipes[0].hqName.includes('High-Quality'));
      }],
      ['professions: regular gather gives materials and reports HQ chance', async () => {
        const before = countItem(uid, 'ore_0');
        const d = await ok(A, 'POST', '/api/professions/gather', { prof: 'miner' });
        assert.equal(d.itemId, 'ore_0');
        assert.ok(d.qty >= 1 && d.qty <= 3, 'normal gather gives 1 to 3 materials');
        assert.ok(d.hqChance > 0);
        assert.equal(typeof d.hq, 'boolean');
        assert.equal(countItem(uid, 'ore_0'), before + d.qty);
        assert.equal(countItem(uid, 'hq_ore_0'), d.hq ? 1 : 0);
        const gp = db.prepare('SELECT gp FROM chars WHERE user_id = ?').get(uid).gp;
        assert.ok(gp < 200, 'gather spends GP');
      }],
      ['professions: timed node gives one guaranteed High-Quality material per window', async () => {
        db.prepare('UPDATE chars SET gp = 200, gp_at = 0 WHERE user_id = ?').run(uid);
        const d = await read(A, '/api/professions');
        const active = d.gatherers.find((g) => g.timed.active);
        assert.ok(active);
        const normalBefore = countItem(uid, active.matId);
        const hqBefore = countItem(uid, active.hqMatId);
        const r = await ok(A, 'POST', '/api/professions/timed', { prof: active.key });
        assert.equal(r.timed, true);
        assert.equal(r.hq, true);
        assert.equal(r.qty, 3);
        assert.equal(r.itemId, active.matId);
        assert.equal(r.hqItemId, active.hqMatId);
        assert.equal(r.hqQty, 1);
        assert.equal(countItem(uid, active.matId), normalBefore + 3);
        assert.equal(countItem(uid, active.hqMatId), hqBefore + 1);
        assert.ok(db.prepare('SELECT 1 FROM timed_node_claims WHERE user_id = ? AND node_key = ?').get(uid, active.timed.key), 'timed node claim saved');
        hqProf = active.key;
        hqKind = active.matId.replace(/_\d+$/, '');
        const gp = db.prepare('SELECT gp FROM chars WHERE user_id = ?').get(uid).gp;
        assert.ok(gp < 200, 'timed gather spends GP');
        const again = await call(A, 'POST', '/api/professions/timed', { prof: active.key });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already gathered/i);
        const fresh = await read(A, '/api/professions');
        const closed = fresh.gatherers.find((g) => !g.timed.active);
        assert.ok(closed, 'one timed node should be closed');
        const shut = await call(A, 'POST', '/api/professions/timed', { prof: closed.key });
        assert.equal(shut.status, 400);
        assert.match(shut.data.error, /not open/i);
      }],
      ['professions: High-Quality material forces Fine gear', async () => {
        craftProf = hqKind === 'fish' ? 'armorer' : 'blacksmith';
        craftSlot = craftProf === 'armorer' ? 'body' : 'weapon';
        db.prepare('UPDATE professions SET level = 50 WHERE user_id = ? AND prof = ?').run(uid, craftProf);
        addItem(uid, 'ore_0', 12);
        addItem(uid, 'herb_0', 6);
        addItem(uid, 'fish_0', 6);
        const hqItemId = `hq_${hqKind}_0`;
        const hqBefore = countItem(uid, hqItemId);
        assert.ok(hqBefore >= 1, `need a gathered ${hqItemId}`);
        const r = await ok(A, 'POST', '/api/professions/craft', { prof: craftProf, slot: craftSlot, tier: 0, hq: true });
        assert.equal(r.hq, true);
        assert.equal(r.boss, false);
        assert.equal(r.rarity, 1);
        assert.equal(r.hqMaterialUsed, true);
        assert.match(r.itemName, /^Fine /);
        assert.ok(r.power > 0);
        assert.equal(countItem(uid, hqItemId), hqBefore - 1, 'HQ material is consumed');
        const row = db.prepare('SELECT * FROM items WHERE owner = ? AND item_id = ? ORDER BY id DESC').get(uid, r.itemId);
        assert.ok(row, 'crafted gear is in the inventory');
        assert.equal(row.rarity, 1);
        assert.equal(row.item_id, `${craftSlot}_0_gladiator`);
      }],
      ['professions: alchemist HQ craft makes a stronger high-quality draught', async () => {
        addItem(uid, 'herb_0', 2);
        addItem(uid, 'hq_herb_0', 1);
        const herbBefore = countItem(uid, 'herb_0');
        const hqHerbBefore = countItem(uid, 'hq_herb_0');
        const r = await ok(A, 'POST', '/api/professions/craft', { prof: 'alchemist', potion: 'small', hq: true });
        assert.equal(r.hq, true);
        assert.equal(r.itemId, 'hq_small_heal');
        assert.equal(r.itemName, 'High-Quality Minor Healing Draught');
        assert.equal(r.qty, 3);
        assert.equal(countItem(uid, 'hq_small_heal'), 3);
        assert.equal(countItem(uid, 'herb_0'), herbBefore - 2);
        assert.equal(countItem(uid, 'hq_herb_0'), hqHerbBefore - 1);
        assert.ok(ITEMS.hq_small_heal.heal > ITEMS.small_heal.heal, 'HQ draught heals more');
      }],
      ['professions: area boss drop and High-Quality material make Legendary boss gear', async () => {
        const t = Date.now();
        const info = db.prepare('INSERT INTO bosses (area_id, name, level, max_hp, hp, ends) VALUES (?,?,?,?,?,?)')
          .run(1, 'Profession Check Boss', 1, 1, 0, t + 3600000);
        const bossId = Number(info.lastInsertRowid);
        TEST_BOSSES.add(bossId);
        const hit = await ok(A, 'POST', '/api/boss/attack', {});
        assert.ok(hit.reward && hit.reward.bossMaterial, 'boss reward lists the boss material');
        assert.equal(hit.reward.bossMaterial.id, 'boss_mat_0');
        assert.ok(hit.reward.bossMaterial.qty >= 1 && hit.reward.bossMaterial.qty <= 3);
        const bossBefore = countItem(uid, 'boss_mat_0');
        assert.equal(bossBefore, hit.reward.bossMaterial.qty, 'boss material is in the inventory');

        addItem(uid, 'ore_0', 12);
        addItem(uid, 'herb_0', 6);
        addItem(uid, 'fish_0', 6);
        const hqItemId = `hq_${hqKind}_0`;
        addItem(uid, hqItemId, 1);
        const hqBefore = countItem(uid, hqItemId);

        db.prepare('UPDATE professions SET level = 1 WHERE user_id = ? AND prof = ?').run(uid, craftProf);
        const locked = await call(A, 'POST', '/api/professions/craft', { prof: craftProf, slot: craftSlot, tier: 0, boss: true });
        assert.equal(locked.status, 400);
        assert.match(locked.data.error, /level 5/);
        db.prepare('UPDATE professions SET level = 50 WHERE user_id = ? AND prof = ?').run(uid, craftProf);

        const r = await ok(A, 'POST', '/api/professions/craft', { prof: craftProf, slot: craftSlot, tier: 0, boss: true });
        assert.equal(r.boss, true);
        assert.equal(r.hq, true);
        assert.equal(r.rarity, 4);
        assert.equal(r.hqMaterialUsed, true);
        assert.match(r.itemName, /^Legendary /);
        assert.equal(r.itemId, `${craftSlot}_0_gladiator`);
        assert.ok(r.power >= ITEMS[r.itemId].power * 2, 'Legendary crafted gear has at least 2x base power');
        const row = db.prepare('SELECT * FROM items WHERE owner = ? AND item_id = ? ORDER BY id DESC').get(uid, r.itemId);
        assert.ok(row, 'boss-forged gear is in the inventory');
        assert.equal(row.rarity, 4);
        assert.equal(countItem(uid, 'boss_mat_0'), bossBefore - 1, 'boss material is consumed');
        assert.equal(countItem(uid, hqItemId), hqBefore - 1, 'HQ material is consumed');
        const masterworks = db.prepare("SELECT value FROM world_stats WHERE user_id = ? AND stat = 'masterworks'").get(uid);
        assert.equal(masterworks && masterworks.value, 1);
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
