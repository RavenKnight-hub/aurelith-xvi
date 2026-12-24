'use strict';
// Integration test for Guild Projects: shared guild upgrades funded with
// Crowns and materials. Starts its own server, creates two fixture accounts
// and a fixture guild, checks the rules and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem, countItem } = require('../server/db');
require('../server/professions');
const GP = require('../server/guildprojects');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'ProjCheckA';
const USERNAME2 = 'ProjCheckB';
const GUILD_NAME = 'ProjCheckGuild';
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
  const names = [USERNAME, USERNAME2].map((n) => n.toLowerCase());
  const ids = db.prepare('SELECT id FROM users WHERE username_lc IN (?, ?)').all(...names).map((r) => r.id);
  const guildIds = db.prepare('SELECT id FROM guilds WHERE name = ?').all(GUILD_NAME).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const gid of guildIds) {
      for (const t of ['guild_upgrade_log', 'guild_upgrades']) {
        if (tables.includes(t)) db.prepare(`DELETE FROM ${t} WHERE guild_id = ?`).run(gid);
      }
      if (tables.includes('guilds')) db.prepare('DELETE FROM guilds WHERE id = ?').run(gid);
    }
    for (const uid of ids) {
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
  db.prepare('UPDATE chars SET level = 20, area_id = 1, base_health = 100000, health_now = 1000000, hp_at = 0, gold = 100000, exp = 0 WHERE user_id = ?').run(uid);
  return { id: uid, token };
}

function setupFixture() {
  const a = setupUser(USERNAME);
  const b = setupUser(USERNAME2);
  const t = Date.now();
  addItem(a.id, 'ore_0', 20);
  const guildInfo = db.prepare('INSERT INTO guilds (name, tag, leader, level, exp, dp, created, credits) VALUES (?,?,?,?,0,0,?,0)')
    .run(GUILD_NAME, 'PCG', a.id, 5, t);
  const guildId = Number(guildInfo.lastInsertRowid);
  db.prepare("UPDATE chars SET guild_id = ?, guild_rank = 'Leader' WHERE user_id = ?").run(guildId, a.id);
  return { a, b, guildId };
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

const goldOf = (uid) => db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  try {
    cleanupFixtures();
    child = await bootServer();
    const { a, b, guildId } = setupFixture();

    const steps = [
      ['guild projects: player without a guild sees no projects and cannot give', async () => {
        const d = await read(b.token, '/api/guildprojects');
        assert.equal(d.guild, null);
        assert.deepEqual(d.projects, []);
        assert.match(d.message, /Join a guild/);
        const r = await call(b.token, 'POST', '/api/guildprojects/contribute', { key: 'kitchen', gold: 100 });
        assert.equal(r.status, 400);
        assert.match(r.data.error, /must be in a guild/);
        const c = await call(b.token, 'POST', '/api/guildprojects/complete', { key: 'kitchen' });
        assert.equal(c.status, 400);
        assert.equal(GP.bonus(b.id, 'gold'), 0);
      }],

      ['guild projects: member view lists four projects with costs and no bonus yet', async () => {
        const d = await read(a.token, '/api/guildprojects');
        assert.equal(d.guild.id, guildId);
        assert.equal(d.guild.name, GUILD_NAME);
        assert.equal(d.projects.length, 4);
        assert.deepEqual(d.projects.map((p) => p.key), ['kitchen', 'library', 'shrine', 'ward']);
        for (const p of d.projects) {
          assert.equal(p.level, 0);
          assert.equal(p.points, 0);
          assert.equal(p.maxLevel, 5);
          assert.equal(p.need, 5000);
          assert.equal(p.ready, false);
          assert.equal(p.maxed, false);
          assert.equal(p.bonusNow, 0);
          assert.equal(p.bonusNext, 2);
        }
        assert.ok(Array.isArray(d.ownedMaterials));
        const ore = d.ownedMaterials.find((m) => m.itemId === 'ore_0');
        assert.ok(ore);
        assert.equal(ore.qty, 20);
        assert.equal(ore.value, 20);
        for (const key of ['gold', 'exp', 'attack', 'health']) assert.equal(GP.bonus(a.id, key), 0);
      }],

      ['guild projects: giving Crowns fills points and takes Crowns; overfill is rejected', async () => {
        const before = goldOf(a.id);
        const r = await ok(a.token, 'POST', '/api/guildprojects/contribute', { key: 'kitchen', gold: 5000 });
        assert.equal(r.points, 5000);
        assert.equal(r.need, 5000);
        assert.equal(r.ready, true);
        assert.match(r.text, /ready to finish/i);
        assert.equal(goldOf(a.id), before - 5000);
        assert.equal(GP.bonus(a.id, 'gold'), 0, 'bonus starts after the project is finished');
        const extra = await call(a.token, 'POST', '/api/guildprojects/contribute', { key: 'kitchen', gold: 100 });
        assert.equal(extra.status, 400);
        assert.match(extra.data.error, /Finish project/i);
        assert.equal(goldOf(a.id), before - 5000);
        const view = await read(a.token, '/api/guildprojects');
        const kitchen = view.projects.find((p) => p.key === 'kitchen');
        assert.equal(kitchen.points, 5000);
        assert.equal(kitchen.ready, true);
        const over = await call(a.token, 'POST', '/api/guildprojects/contribute', { key: 'library', gold: 12001 });
        assert.equal(over.status, 400);
        assert.match(over.data.error, /more than/);
        assert.equal(goldOf(a.id), before - 5000, 'rejected gift takes no Crowns');
        const nothing = await call(a.token, 'POST', '/api/guildprojects/contribute', { key: 'library' });
        assert.equal(nothing.status, 400);
      }],

      ['guild projects: finish raises the level and gives the member bonus', async () => {
        const r = await ok(a.token, 'POST', '/api/guildprojects/complete', { key: 'kitchen' });
        assert.equal(r.level, 1);
        assert.match(r.text, /now level 1/);
        assert.equal(GP.bonus(a.id, 'gold'), 2);
        assert.equal(GP.bonus(a.id, 'exp'), 0);
        const view = await read(a.token, '/api/guildprojects');
        const kitchen = view.projects.find((p) => p.key === 'kitchen');
        assert.equal(kitchen.level, 1);
        assert.equal(kitchen.points, 0);
        assert.equal(kitchen.nextCost, 12000);
        assert.equal(kitchen.bonusNow, 2);
        assert.equal(kitchen.bonusNext, 4);
        assert.ok(view.log.some((l) => l.kind === 'finish' && l.projectKey === 'kitchen' && l.amount === 1));
        const early = await call(a.token, 'POST', '/api/guildprojects/complete', { key: 'library' });
        assert.equal(early.status, 400);
        assert.match(early.data.error, /still needs/);
      }],

      ['guild projects: materials add their value in points and leave the bag', async () => {
        const oreBefore = countItem(a.id, 'ore_0');
        const r = await ok(a.token, 'POST', '/api/guildprojects/contribute', { key: 'library', itemId: 'ore_0', qty: 2 });
        assert.equal(r.points, 40);
        assert.equal(r.need, 5000);
        assert.equal(r.ready, false);
        assert.equal(countItem(a.id, 'ore_0'), oreBefore - 2);
        const short = await call(a.token, 'POST', '/api/guildprojects/contribute', { key: 'library', itemId: 'ore_0', qty: 999 });
        assert.equal(short.status, 400);
        assert.match(short.data.error, /You need 999/);
        const wrongKind = await call(a.token, 'POST', '/api/guildprojects/contribute', { key: 'library', itemId: 'small_heal', qty: 1 });
        assert.equal(wrongKind.status, 400);
        assert.match(wrongKind.data.error, /Only materials/);
        const view = await read(a.token, '/api/guildprojects');
        const library = view.projects.find((p) => p.key === 'library');
        assert.equal(library.points, 40);
        assert.ok(view.log.some((l) => l.kind === 'item' && l.projectKey === 'library' && /Rusty Scrap/.test(l.detail)));
      }],

      ['guild projects: max level caps the bonus and blocks more work', async () => {
        db.prepare("UPDATE guild_upgrades SET level = 5, points = 0 WHERE guild_id = ? AND project_key = 'ward'").run(guildId);
        assert.equal(GP.bonus(a.id, 'health'), 10);
        const view = await read(a.token, '/api/guildprojects');
        const ward = view.projects.find((p) => p.key === 'ward');
        assert.equal(ward.maxed, true);
        assert.equal(ward.need, null);
        assert.equal(ward.bonusText, '+10% maximum health');
        assert.equal(ward.nextBonusText, 'Maximum level reached.');
        const give = await call(a.token, 'POST', '/api/guildprojects/contribute', { key: 'ward', gold: 100 });
        assert.equal(give.status, 400);
        assert.match(give.data.error, /highest level/);
        const fin = await call(a.token, 'POST', '/api/guildprojects/complete', { key: 'ward' });
        assert.equal(fin.status, 400);
        assert.match(fin.data.error, /highest level/);
        assert.equal(GP.bonus(a.id, 'health'), 10);
      }],

      ['guild projects: another member shares the bonus and shows in the log', async () => {
        db.prepare('UPDATE chars SET guild_id = ?, guild_rank = ? WHERE user_id = ?').run(guildId, 'Member', b.id);
        assert.equal(GP.bonus(b.id, 'gold'), 2, 'all members get finished kitchen bonus');
        const r = await ok(b.token, 'POST', '/api/guildprojects/contribute', { key: 'kitchen', gold: 1000 });
        assert.equal(r.points, 1000);
        const view = await read(a.token, '/api/guildprojects');
        assert.equal(view.projects.find((p) => p.key === 'kitchen').points, 1000);
        const top = view.log[0];
        assert.equal(top.username, USERNAME2);
        assert.equal(top.kind, 'crowns');
        assert.equal(top.amount, 1000);
        assert.equal(top.projectKey, 'kitchen');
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
