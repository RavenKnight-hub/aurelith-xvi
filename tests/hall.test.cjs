'use strict';
// Integration test for Home & Hall: home showcase, guestbooks, home visits and
// the guild hall. Starts its own server on a free port, uses fixture accounts
// and a fixture guild, and removes all fixture rows at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar } = require('../server/db');
const WD = require('../server/worlddata');
const MD = require('../server/mountdata');

const ROOT = path.join(__dirname, '..');
const USERNAMES = ['HallCheckA', 'HallCheckB', 'HallCheckC'];
const GUILD_NAME = 'HallCheckGuild';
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
  const names = USERNAMES.map((n) => n.toLowerCase());
  const ids = db.prepare(`SELECT id FROM users WHERE username_lc IN (?, ?, ?)`).all(...names).map((r) => r.id);
  const guildIds = db.prepare('SELECT id FROM guilds WHERE name = ?').all(GUILD_NAME).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'author_id', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const uid of ids) {
      if (tables.includes('hall_guestbook')) db.prepare('DELETE FROM hall_guestbook WHERE author_id = ? OR (hall_type = ? AND owner_id = ?)').run(uid, 'home', uid);
      if (tables.includes('hall_showcase')) db.prepare('DELETE FROM hall_showcase WHERE user_id = ?').run(uid);
      if (tables.includes('world_housing')) db.prepare('DELETE FROM world_housing WHERE user_id = ?').run(uid);
    }
    for (const gid of guildIds) {
      if (tables.includes('hall_guestbook')) db.prepare('DELETE FROM hall_guestbook WHERE hall_type = ? AND owner_id = ?').run('guild', gid);
      if (tables.includes('hall_guild')) db.prepare('DELETE FROM hall_guild WHERE guild_id = ?').run(gid);
      if (tables.includes('guilds')) db.prepare('DELETE FROM guilds WHERE id = ?').run(gid);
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
  db.prepare('UPDATE chars SET level = 20, area_id = 1, exp = 0 WHERE user_id = ?').run(uid);
  return { id: uid, token, username };
}

function addHome(uid, name) {
  const region = WD.REGIONS[0];
  const t = Date.now();
  db.prepare(`INSERT INTO world_housing (user_id, continent_id, region_id, name, style, level, garden_json, visitors, created, updated)
    VALUES (?,?,?,?,?,1,?,0,?,?)`).run(uid, region.continentId, region.id, name, 'Timber Cottage', '[]', t, t);
}

function setupFixture() {
  const a = setupUser(USERNAMES[0]);
  const b = setupUser(USERNAMES[1]);
  const c = setupUser(USERNAMES[2]);
  const t = Date.now();
  addHome(a.id, 'HallCheck Cottage');
  addHome(b.id, 'HallCheck Lodge');
  const guildInfo = db.prepare('INSERT INTO guilds (name, tag, leader, level, exp, dp, created, credits, land, crest) VALUES (?,?,?,?,0,0,?,50000,1,?)')
    .run(GUILD_NAME, 'HCG', a.id, 6, t, JSON.stringify({ symbol: '⚜', color: '#c8a44a' }));
  const guildId = Number(guildInfo.lastInsertRowid);
  db.prepare("UPDATE chars SET guild_id = ?, guild_rank = 'Leader' WHERE user_id = ?").run(guildId, a.id);
  db.prepare("UPDATE chars SET guild_id = ?, guild_rank = 'Member' WHERE user_id = ?").run(guildId, b.id);
  // Showcase items for A: equipped title, active mount and active pet.
  const mountKey = Object.keys(MD.BY_KEY)[0];
  db.prepare('UPDATE chars SET title = ?, mount = ?, pet_key = ?, pet_level = 5, pet_exp = 0 WHERE user_id = ?').run('Hall Warden', mountKey, 'wolf', a.id);
  db.prepare('INSERT OR IGNORE INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES (?,?,?,?,?,?)')
    .run(a.id, 'wolf', 5, 0, t, 'Test pet');
  return { a, b, c, guildId, mountKey };
}

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await res.text();
  let data = {};
  try { data = JSON.parse(raw); } catch { /* no body */ }
  return { status: res.status, data, raw };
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
    const { a, b, c, guildId } = setupFixture();

    const steps = [
      ['hall: view shows my home, showcase items and guild hall', async () => {
        const d = await read(a.token, '/api/hall');
        assert.ok(d.myHome, 'A owns a home');
        assert.equal(d.myHome.name, 'HallCheck Cottage');
        assert.equal(d.myHome.ownerName, a.username);
        assert.ok(d.myHome.regionName && d.myHome.regionName !== WD.REGIONS[0].id, 'region name is shown');
        assert.equal(d.myHome.showcase.title, 'Hall Warden');
        assert.ok(d.myHome.showcase.mount, 'active mount shows');
        assert.equal(d.myHome.showcase.pet, 'Wolf Pup');
        assert.equal(d.myHome.showcase.petLevel, 5);
        assert.ok(Array.isArray(d.trophies) && d.trophies.length >= 3, 'trophy list exists');
        assert.ok(d.myGuildHall, 'guild hall is shown');
        assert.equal(d.myGuildHall.name, GUILD_NAME);
        assert.equal(d.myGuildHall.land, true);
        assert.equal(d.myGuildHall.isLeader, true);
        assert.equal(d.myGuildHall.crest.symbol, '⚜');
        assert.equal(d.myGuildHall.members, 2);
        assert.equal(d.myGuildHall.leaderName, a.username);
        const dc = await read(c.token, '/api/hall');
        assert.equal(dc.myHome, null, 'C owns no home');
        assert.equal(dc.myGuildHall, null, 'C is in no guild');
      }],
      ['hall: owner saves quote and trophy, invalid trophy rejected', async () => {
        const trophy = 'Boss Slayer';
        const r = await ok(a.token, 'POST', '/api/hall/showcase', { quote: 'Welcome to my hall!', trophy });
        assert.equal(r.showcase.quote, 'Welcome to my hall!');
        assert.equal(r.showcase.trophy, trophy);
        assert.equal(r.view.myHome.showcase.quote, 'Welcome to my hall!');
        const bad = await call(a.token, 'POST', '/api/hall/showcase', { quote: 'x', trophy: 'Not A Trophy' });
        assert.equal(bad.status, 400);
        const after = await read(a.token, '/api/hall');
        assert.equal(after.myHome.showcase.trophy, trophy);
      }],
      ['hall: B cannot change A showcase through own save', async () => {
        await ok(b.token, 'POST', '/api/hall/showcase', { quote: 'B was here', trophy: '' });
        const da = await read(a.token, '/api/hall');
        assert.equal(da.myHome.showcase.quote, 'Welcome to my hall!');
        const db2 = await read(b.token, '/api/hall');
        assert.equal(db2.myHome.showcase.quote, 'B was here');
      }],
      ['hall: B visits A home, visitor count rises, no private data leaks', async () => {
        const before = (await read(a.token, '/api/hall')).myHome.visitors;
        const r = await call(b.token, 'GET', `/api/hall/visit?name=${encodeURIComponent(a.username)}`);
        assert.equal(r.status, 200, r.raw.slice(0, 180));
        assert.equal(r.data.home.ownerName, a.username);
        assert.equal(r.data.home.showcase.quote, 'Welcome to my hall!');
        assert.equal(r.data.canSign, true);
        assert.ok(Array.isArray(r.data.home.guestbook));
        assert.equal(r.data.home.visitors, before + 1);
        const raw = r.raw.toLowerCase();
        for (const secret of [`${a.username.toLowerCase()}@test.local`, 'test:invalid', a.token, b.token]) {
          assert.equal(raw.includes(secret), false, `response must not include ${secret.slice(0, 6)}…`);
        }
        const own = await call(a.token, 'GET', `/api/hall/visit?name=${encodeURIComponent(a.username)}`);
        assert.equal(own.status, 400, 'cannot visit own home through search');
        const missing = await call(b.token, 'GET', '/api/hall/visit?name=NoSuchHallPlayer');
        assert.equal(missing.status, 400);
      }],
      ['hall: B signs A guestbook; empty and own-home signs rejected; rate limit works', async () => {
        const empty = await call(b.token, 'POST', '/api/hall/guestbook', { targetType: 'home', name: a.username, message: '   ' });
        assert.equal(empty.status, 400);
        const ownSign = await call(a.token, 'POST', '/api/hall/guestbook', { targetType: 'home', name: a.username, message: 'Hello me' });
        assert.equal(ownSign.status, 400, 'owner cannot sign own guestbook');
        const r = await call(b.token, 'POST', '/api/hall/guestbook', { targetType: 'home', name: a.username, message: 'Lovely home!' });
        assert.equal(r.status, 200, r.raw.slice(0, 180));
        assert.equal(r.data.ok, true);
        const raw = r.raw.toLowerCase();
        for (const secret of [`${a.username.toLowerCase()}@test.local`, `${b.username.toLowerCase()}@test.local`, 'test:invalid', b.token, a.token]) {
          assert.equal(raw.includes(secret), false, 'guestbook response must not include private data');
        }
        const da = await read(a.token, '/api/hall');
        const entry = da.myHome.guestbook.find((e) => e.message === 'Lovely home!');
        assert.ok(entry, 'A sees B entry');
        assert.equal(entry.authorName, b.username);
        const again = await call(b.token, 'POST', '/api/hall/guestbook', { targetType: 'home', name: a.username, message: 'Too soon' });
        assert.equal(again.status, 400, 'rate limit stops a second sign');
        assert.match(again.data.error, /Wait/i);
      }],
      ['hall: A deletes B guestbook entry; B cannot delete guild entries posted by others', async () => {
        const da = await read(a.token, '/api/hall');
        const entry = da.myHome.guestbook.find((e) => e.message === 'Lovely home!');
        const del = await call(a.token, 'POST', '/api/hall/guestbook/delete', { id: entry.id });
        assert.equal(del.status, 200, del.raw.slice(0, 180));
        const after = await read(a.token, '/api/hall');
        assert.equal(after.myHome.guestbook.some((e) => e.id === entry.id), false, 'entry removed');
        const missing = await call(a.token, 'POST', '/api/hall/guestbook/delete', { id: 99999999 });
        assert.equal(missing.status, 400);
      }],
      ['hall: guild quote is leader-only and saved', async () => {
        const no = await call(b.token, 'POST', '/api/hall/guild/quote', { quote: 'B tries' });
        assert.equal(no.status, 400);
        assert.match(no.data.error, /leader/i);
        const yes = await ok(a.token, 'POST', '/api/hall/guild/quote', { quote: 'Together we stand.' });
        assert.equal(yes.view.myGuildHall.quote, 'Together we stand.');
        const db2 = await read(b.token, '/api/hall');
        assert.equal(db2.myGuildHall.quote, 'Together we stand.');
        assert.equal(db2.myGuildHall.isLeader, false);
      }],
      ['hall: guild guestbook allows members only and leader can remove entries', async () => {
        const outsider = await call(c.token, 'POST', '/api/hall/guestbook', { targetType: 'guild', name: GUILD_NAME, message: 'Let me in' });
        assert.equal(outsider.status, 400, 'non-member cannot post guild guestbook');
        const r = await call(b.token, 'POST', '/api/hall/guestbook', { targetType: 'guild', name: GUILD_NAME, message: 'For the guild!' });
        assert.equal(r.status, 200, r.raw.slice(0, 180));
        const da = await read(a.token, '/api/hall');
        const bEntry = da.myGuildHall.guestbook.find((e) => e.message === 'For the guild!');
        assert.ok(bEntry, 'guild hall shows B entry');
        assert.equal(bEntry.authorName, b.username);
        // A posts a guild entry. B cannot delete A's entry, A can.
        const r2 = await call(a.token, 'POST', '/api/hall/guestbook', { targetType: 'guild', name: GUILD_NAME, message: 'Leader note' });
        assert.equal(r2.status, 200, r2.raw.slice(0, 180));
        const db2 = await read(b.token, '/api/hall');
        const aEntry = db2.myGuildHall.guestbook.find((e) => e.message === 'Leader note');
        assert.ok(aEntry, 'guild hall shows A entry');
        const blocked = await call(b.token, 'POST', '/api/hall/guestbook/delete', { id: aEntry.id });
        assert.equal(blocked.status, 400, 'member cannot delete leader entry');
        const removed = await call(a.token, 'POST', '/api/hall/guestbook/delete', { id: aEntry.id });
        assert.equal(removed.status, 200, removed.raw.slice(0, 180));
        const da2 = await read(a.token, '/api/hall');
        assert.equal(da2.myGuildHall.guestbook.some((e) => e.id === aEntry.id), false);
        assert.ok(da2.myGuildHall.guestbook.some((e) => e.message === 'For the guild!'));
      }],
    ];

    for (const [name, fn] of steps) {
      try {
        await fn();
        passed++;
        console.log(`  ok  ${name}`);
      } catch (err) {
        failed++;
        console.error(`  FAIL ${name}: ${err.message}`);
      }
    }
    console.log(`\nHall: ${passed} passed, ${failed} failed`);
    if (failed) process.exitCode = 1;
  } catch (err) {
    failed++;
    console.error('Test setup failed:', err.message);
    process.exitCode = 1;
  } finally {
    cleanupFixtures();
    await stopServer(child);
  }
})();
