'use strict';
// Integration test for retainers/ventures and the company workshop/submersibles.
// Starts its own server on a free port, uses two fixture accounts and a fixture
// guild, and removes all fixture rows at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem, countItem } = require('../server/db');
require('../server/professions');
const { gearId } = require('../server/seed');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'RetainerWorkCheck';
const USERNAME2 = 'RetainerWorkCheck2';
const GUILD_NAME = 'RetainerWorkCheckGuild';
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
    env: {
      ...process.env, PORT: String(port), DF_FILL_WAIT_MS: '200',
      RETAINER_VENTURE_MS: '150', SUBMERSIBLE_TRIP_MS: '150',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${out.slice(-800)}`);
    try {
      if ((await fetch(`${BASE}/api/site`)).ok) return child;
    } catch { /* server still starting */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`Server did not start in 20s: ${out.slice(-800)}`);
}

async function stopServer(child) {
  if (!child) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function cleanupFixtures() {
  const names = [USERNAME, USERNAME2].map((n) => n.toLowerCase());
  const ids = db.prepare(`SELECT id FROM users WHERE username_lc IN (?, ?)`).all(...names).map((r) => r.id);
  const guildIds = db.prepare('SELECT id FROM guilds WHERE name = ?').all(GUILD_NAME).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const gid of guildIds) {
      for (const t of ['workshop_projects', 'workshop_contributions', 'workshop_submersibles', 'workshop_trips']) {
        if (tables.includes(t)) db.prepare(`DELETE FROM ${t} WHERE guild_id = ?`).run(gid);
      }
      if (tables.includes('guild_expeditions')) db.prepare('DELETE FROM guild_expeditions WHERE guild_id = ?').run(gid);
      if (tables.includes('guild_donations')) db.prepare('DELETE FROM guild_donations WHERE guild_id = ?').run(gid);
      if (tables.includes('guilds')) db.prepare('DELETE FROM guilds WHERE id = ?').run(gid);
    }
    for (const uid of ids) {
      for (const t of ['retainer_roster', 'retainer_storage', 'retainer_ventures', 'workshop_contributions']) {
        if (tables.includes(t)) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(uid);
      }
      if (tables.includes('workshop_submersibles')) db.prepare('DELETE FROM workshop_submersibles WHERE built_by = ?').run(uid);
      if (tables.includes('workshop_trips')) db.prepare('DELETE FROM workshop_trips WHERE started_by = ? OR claimed_by = ?').run(uid, uid);
      if (tables.includes('mail_attachments')) db.prepare('DELETE FROM mail_attachments WHERE mail_id IN (SELECT id FROM mail WHERE sender_id = ? OR recipient_id = ?)').run(uid, uid);
      if (tables.includes('support_ticket_messages')) db.prepare('DELETE FROM support_ticket_messages WHERE author_id = ? OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)').run(uid, uid);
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

function setupUser(username) {
  const t = Date.now();
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, gold = 100000, rtokens = 0, exp = 0 WHERE user_id = ?').run(uid);
  return { id: uid, token };
}

function setupFixture() {
  const a = setupUser(USERNAME);
  const b = setupUser(USERNAME2);
  const t = Date.now();
  addItem(a.id, 'ore_0', 10);
  const equipInfo = addItem(a.id, gearId('body', 1, 'Gladiator'), 1, { equipped: true });
  const gearInfo = db.prepare('INSERT INTO items (owner, item_id, upgrade, rarity, equipped, qty, augment) VALUES (?,?,?,?,0,1,?)')
    .run(a.id, gearId('weapon', 1, 'Gladiator'), 2, 1, 2);
  const guildInfo = db.prepare('INSERT INTO guilds (name, tag, leader, level, exp, dp, created, credits) VALUES (?,?,?,?,0,0,?,?)')
    .run(GUILD_NAME, 'RWC', a.id, 5, t, 50000);
  const guildId = Number(guildInfo.lastInsertRowid);
  db.prepare("UPDATE chars SET guild_id = ?, guild_rank = 'Leader' WHERE user_id = ?").run(guildId, a.id);
  return { a, b, guildId, equipInvId: Number(equipInfo), gearInvId: Number(gearInfo.lastInsertRowid) };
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
    const { a, b, guildId, equipInvId, gearInvId } = setupFixture();

    const steps = [
      ['retainers: view creates two starter retainers and lists routes and bag items', async () => {
        const d = await read(a.token, '/api/retainers');
        assert.equal(d.retainers.length, 2);
        assert.equal(d.maxRetainers, 4);
        assert.equal(d.canHire, true);
        assert.equal(d.hireCost, 5000);
        assert.ok(d.routes.some((r) => r.id === 'errand'));
        assert.equal(d.bag.find((i) => i.itemId === 'ore_0').qty, 10);
        assert.ok(d.bag.some((i) => i.invId === gearInvId));
        assert.ok(d.retainers.every((r) => r.storage.length === 0));
      }],

      ['retainers: store stackable goods and gear, reject equipped gear', async () => {
        const d = await read(a.token, '/api/retainers');
        const retId = d.retainers[0].id;
        const oreInv = d.bag.find((i) => i.itemId === 'ore_0').invId;
        const stored = await ok(a.token, 'POST', '/api/retainers/store', { invId: oreInv, retainerId: retId, qty: 2 });
        assert.match(stored.text, /Stored 2 x/);
        assert.equal(countItem(a.id, 'ore_0'), 8);
        const gearStored = await ok(a.token, 'POST', '/api/retainers/store', { invId: gearInvId, retainerId: retId });
        assert.match(gearStored.text, /Stored 1 x/);
        const after = await read(a.token, '/api/retainers');
        const storage = after.retainers.find((r) => r.id === retId).storage;
        assert.equal(storage.find((s) => s.itemId === 'ore_0').qty, 2);
        const gearStoredRow = storage.find((s) => s.itemId.startsWith('weapon_'));
        assert.ok(gearStoredRow);
        assert.equal(gearStoredRow.upgrade, 2);
        assert.equal(gearStoredRow.rarity, 1);
        assert.equal(gearStoredRow.augment, 2);
        const bad = await call(a.token, 'POST', '/api/retainers/store', { invId: equipInvId, retainerId: retId });
        assert.equal(bad.status, 400);
        assert.match(bad.data.error, /Unequip/);
      }],

      ['retainers: withdraw keeps gear quality and blocks another player', async () => {
        const d = await read(a.token, '/api/retainers');
        const retId = d.retainers[0].id;
        const storage = d.retainers.find((r) => r.id === retId).storage;
        const gearRow = storage.find((s) => s.itemId.startsWith('weapon_'));
        const oreRow = storage.find((s) => s.itemId === 'ore_0');
        const other = await read(b.token, '/api/retainers');
        assert.equal(other.retainers.length, 2, 'second player gets own starter retainers');
        const steal = await call(b.token, 'POST', '/api/retainers/withdraw', { storageId: gearRow.id });
        assert.equal(steal.status, 400);
        assert.match(steal.data.error, /not found/i);
        const back = await ok(a.token, 'POST', '/api/retainers/withdraw', { storageId: gearRow.id });
        assert.match(back.text, /Took back 1 x/);
        const inv = db.prepare('SELECT * FROM items WHERE owner = ? AND item_id = ? AND upgrade = 2').get(a.id, gearRow.itemId);
        assert.ok(inv, 'gear returns to inventory');
        assert.equal(inv.rarity, 1);
        assert.equal(inv.upgrade, 2);
        assert.equal(inv.augment, 2);

        const sellBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold;
        const sold = await ok(a.token, 'POST', '/api/retainers/sell', { storageId: oreRow.id, qty: 1 });
        assert.match(sold.text, /Sold 1 x/);
        const sellAfter = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold;
        assert.ok(sellAfter > sellBefore);
        const after = await read(a.token, '/api/retainers');
        assert.equal(after.retainers.find((r) => r.id === retId).storage.find((s) => s.id === oreRow.id).qty, 1);
      }],

      ['retainers: start, wait and claim a venture once', async () => {
        const d = await read(a.token, '/api/retainers');
        const retId = d.retainers[0].id;
        const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold;
        const started = await ok(a.token, 'POST', '/api/retainers/venture/start', { retainerId: retId, routeId: 'errand' });
        assert.equal(db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold, goldBefore - 100);
        const early = await call(a.token, 'POST', '/api/retainers/venture/claim', { ventureId: started.ventureId });
        assert.equal(early.status, 400);
        assert.match(early.data.error, /still away/);
        const busy = await call(a.token, 'POST', '/api/retainers/venture/start', { retainerId: retId, routeId: 'errand' });
        assert.equal(busy.status, 400);
        assert.match(busy.data.error, /already away/);
        await sleep(350);
        const ready = await read(a.token, '/api/retainers');
        assert.equal(ready.completed.length, 1);
        assert.equal(ready.completed[0].status, 'done');
        const beforeItems = db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ?').get(a.id).c;
        const claimed = await ok(a.token, 'POST', '/api/retainers/venture/claim', { ventureId: started.ventureId });
        assert.ok(claimed.reward.gold > 0);
        assert.ok(Array.isArray(claimed.reward.items) && claimed.reward.items.length === 1);
        assert.ok(claimed.reward.level >= 1);
        assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ?').get(a.id).c, beforeItems + 1);
        const again = await call(a.token, 'POST', '/api/retainers/venture/claim', { ventureId: started.ventureId });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
        const row = db.prepare('SELECT status FROM retainer_ventures WHERE id = ?').get(started.ventureId);
        assert.equal(row.status, 'claimed');
      }],

      ['retainers: hire a third retainer and enforce Crowns', async () => {
        const before = await read(a.token, '/api/retainers');
        assert.equal(before.retainers.length, 2);
        const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold;
        const hired = await ok(a.token, 'POST', '/api/retainers/hire', {});
        assert.match(hired.text, /joins your roster/);
        assert.equal(db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold, goldBefore - before.hireCost);
        const after = await read(a.token, '/api/retainers');
        assert.equal(after.retainers.length, 3);
        assert.equal(after.hireCost, 12000);
        db.prepare('UPDATE chars SET gold = 0 WHERE user_id = ?').run(a.id);
        const broke = await call(a.token, 'POST', '/api/retainers/hire', {});
        assert.equal(broke.status, 400);
        assert.match(broke.data.error, /costs/);
        db.prepare('UPDATE chars SET gold = 100000 WHERE user_id = ?').run(a.id);
      }],

      ['workshop: no-guild view and blocked actions', async () => {
        const d = await read(b.token, '/api/workshop');
        assert.equal(d.guild, null);
        assert.equal(d.projects.length, 0);
        const blocked = await call(b.token, 'POST', '/api/workshop/contribute', { projectKey: 'hull', qty: 1 });
        assert.equal(blocked.status, 400);
        assert.match(blocked.data.error, /guild/i);
      }],

      ['workshop: view lists guild projects and routes; contribute and claim once', async () => {
        const d = await read(a.token, '/api/workshop');
        assert.equal(d.guild.id, guildId);
        assert.equal(d.guild.credits, 50000);
        assert.equal(d.canManage, true);
        assert.equal(d.projects.length, 3);
        const hull = d.projects.find((p) => p.key === 'hull');
        assert.equal(hull.status, 'open');
        assert.equal(hull.need, 5);
        assert.equal(hull.remaining, 5);
        assert.ok(d.routes.some((r) => r.id === 'shallows'));
        const c1 = await ok(a.token, 'POST', '/api/workshop/contribute', { projectKey: 'hull', qty: 2 });
        assert.equal(c1.progress, 2);
        assert.equal(c1.complete, false);
        const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold;
        const c2 = await ok(a.token, 'POST', '/api/workshop/contribute', { projectKey: 'hull', qty: 4 });
        assert.equal(c2.complete, true);
        assert.equal(c2.qty, 3, 'extra material beyond the goal is not taken');
        assert.equal(db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold, goldBefore, 'contributing costs materials, not Crowns');
        assert.equal(db.prepare('SELECT credits FROM guilds WHERE id = ?').get(guildId).credits, 50300);
        const after = await read(a.token, '/api/workshop');
        const done = after.projects.find((p) => p.key === 'hull');
        assert.equal(done.status, 'done');
        assert.equal(done.myContribution, 5);
        assert.equal(done.canClaim, true);
        const claim = await ok(a.token, 'POST', '/api/workshop/project/claim', { projectKey: 'hull' });
        assert.match(claim.text, /You claim/);
        assert.equal(db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold, goldBefore + 900);
        const again = await call(a.token, 'POST', '/api/workshop/project/claim', { projectKey: 'hull' });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
        const noHelp = await call(b.token, 'POST', '/api/workshop/project/claim', { projectKey: 'hull' });
        assert.equal(noHelp.status, 400);
      }],

      ['workshop: build, send, wait and claim a submersible trip once', async () => {
        const built = await ok(a.token, 'POST', '/api/workshop/submersible/build', {});
        assert.match(built.name, /^Deep Runner/);
        assert.equal(db.prepare('SELECT credits FROM guilds WHERE id = ?').get(guildId).credits, 42300);
        const d = await read(a.token, '/api/workshop');
        assert.equal(d.submersibles.length, 1);
        const sub = d.submersibles[0];
        assert.equal(sub.tier, 1);
        const lockedRoute = await call(a.token, 'POST', '/api/workshop/submersible/send', { subId: sub.id, routeId: 'trench' });
        assert.equal(lockedRoute.status, 400);
        assert.match(lockedRoute.data.error, /tier 2/);
        const sent = await ok(a.token, 'POST', '/api/workshop/submersible/send', { subId: sub.id, routeId: 'shallows' });
        const early = await call(a.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
        assert.equal(early.status, 400);
        assert.match(early.data.error, /still away/);
        await sleep(350);
        const ready = await read(a.token, '/api/workshop');
        assert.equal(ready.completedTrips.length, 1);
        assert.equal(ready.completedTrips[0].status, 'done');
        const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold;
        const claimed = await ok(a.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
        assert.ok(claimed.reward.gold > 0);
        assert.ok(claimed.reward.credits === 60);
        assert.equal(db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(a.id).gold, goldBefore + claimed.reward.gold);
        assert.equal(db.prepare('SELECT credits FROM guilds WHERE id = ?').get(guildId).credits, 42300 + 60);
        const again = await call(a.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
        const other = await call(b.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
        assert.equal(other.status, 400);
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
