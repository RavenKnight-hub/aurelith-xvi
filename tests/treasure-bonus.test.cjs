'use strict';
// Integration test for treasure map drops from fights, bonus chamber guardians
// and the combat hooks for Cooking buffs and Guild Upgrades. Starts its own
// server, creates fixture users, checks the rules and removes all fixtures.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, countItem } = require('../server/db');
const G = require('../server/game');
require('../server/professions');
const WORLD = require('../server/world');
const GUILDPROJECTS = require('../server/guildprojects');
const COOKING = require('../server/cooking');

const ROOT = path.join(__dirname, '..');
const USERNAME = 'TreasureHookA';
const GUILD_NAME = 'TreasureHookGuild';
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
    env: { ...process.env, PORT: String(port), TREASURE_GUARDIAN_CHANCE: '1', TREASURE_DROP_CHANCE: '1' },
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
  const ids = db.prepare('SELECT id FROM users WHERE username_lc = ?').all(USERNAME.toLowerCase()).map((r) => r.id);
  const guildIds = db.prepare('SELECT id FROM guilds WHERE name = ?').all(GUILD_NAME).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const gid of guildIds) {
      for (const t of tables) {
        if (colsOf(t).includes('guild_id')) db.prepare(`DELETE FROM ${t} WHERE guild_id = ?`).run(gid);
      }
      if (tables.includes('guild_guestbook')) db.prepare("DELETE FROM guild_guestbook WHERE hall_type = 'guild' AND owner_id = ?").run(gid);
      if (tables.includes('hall_guild')) db.prepare('DELETE FROM hall_guild WHERE guild_id = ?').run(gid);
      db.prepare('DELETE FROM guilds WHERE id = ?').run(gid);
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
      ['treasure: dropped map function makes a level-fit map with a clue', async () => {
        const before = db.prepare('SELECT COUNT(*) c FROM treasure_maps WHERE user_id = ?').get(uid).c;
        const map = WORLD.grantDroppedMap(uid);
        assert.ok(map && map.id, 'map returned');
        assert.ok(typeof map.clue === 'string' && map.clue.length > 10, 'clue text exists');
        assert.ok(map.tier >= 1 && map.tier <= 5, 'tier in range');
        assert.ok(map.regionId, 'map has a region');
        const after = db.prepare('SELECT COUNT(*) c FROM treasure_maps WHERE user_id = ?').get(uid).c;
        assert.equal(after, before + 1, 'map row saved');
      }],
      ['hooks: a cooking buff raises attack and health in state', async () => {
        const base = await ok(A, 'GET', '/api/state');
        const baseAtk = base.user.stats.attack;
        const baseHp = base.user.stats.health;
        db.prepare('INSERT INTO cooking_buffs (user_id, buff_json, ends, updated) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET buff_json = excluded.buff_json, ends = excluded.ends, updated = excluded.updated')
          .run(uid, JSON.stringify({ name: 'Test Stew', desc: 'Test buff', attackPct: 10, healthPct: 10, expPct: 0, goldPct: 0 }), Date.now() + 600000, Date.now());
        assert.ok(COOKING.activeBuff(uid), 'activeBuff reads the row');
        const buffed = await ok(A, 'GET', '/api/state');
        assert.ok(buffed.user.stats.attack > baseAtk, 'attack rises with the food buff');
        assert.ok(buffed.user.stats.health > baseHp, 'health rises with the food buff');
        assert.equal(buffed.user.stats.food && buffed.user.stats.food.name, 'Test Stew');
        db.prepare('DELETE FROM cooking_buffs WHERE user_id = ?').run(uid);
        const plain = await ok(A, 'GET', '/api/state');
        assert.equal(plain.user.stats.attack, baseAtk, 'attack returns to normal');
        assert.equal(plain.user.stats.health, baseHp, 'health returns to normal');
      }],
      ['hooks: guild upgrade levels raise attack and health in state', async () => {
        const base = await ok(A, 'GET', '/api/state');
        const t = Date.now();
        const gi = db.prepare('INSERT INTO guilds (name, tag, leader, level, exp, created) VALUES (?,?,?,1,0,?)')
          .run(GUILD_NAME, 'THK', uid, t);
        const gid = Number(gi.lastInsertRowid);
        db.prepare("UPDATE chars SET guild_id = ?, guild_rank = 'Leader' WHERE user_id = ?").run(gid, uid);
        db.prepare('INSERT INTO guild_upgrades (guild_id, project_key, points, level, updated) VALUES (?,?,0,5,?)').run(gid, 'shrine', t);
        db.prepare('INSERT INTO guild_upgrades (guild_id, project_key, points, level, updated) VALUES (?,?,0,5,?)').run(gid, 'ward', t);
        assert.equal(GUILDPROJECTS.bonus(uid, 'attack'), 10);
        assert.equal(GUILDPROJECTS.bonus(uid, 'health'), 10);
        assert.equal(GUILDPROJECTS.bonus(uid, 'gold'), 0);
        const boosted = await ok(A, 'GET', '/api/state');
        assert.ok(boosted.user.stats.attack > base.user.stats.attack, 'attack rises with the guild shrine');
        assert.ok(boosted.user.stats.health > base.user.stats.health, 'health rises with the guild ward');
      }],
      ['treasure: a winning fight can drop a world treasure map', async () => {
        const mob = G.MOBS.find((m) => m.areaId === 1);
        assert.ok(mob, 'area 1 has a monster');
        const before = db.prepare('SELECT COUNT(*) c FROM treasure_maps WHERE user_id = ? AND dug = 0').get(uid).c;
        const r = await ok(A, 'POST', '/api/fight', { mobId: mob.id });
        assert.equal(r.won, true, 'fixture wins the fight');
        assert.ok(r.drops.includes('Treasure Map'), `drops list the map: ${r.drops.join(', ')}`);
        assert.ok(r.lines.some((l) => l.includes('Treasure map found:')), 'log line explains the map drop');
        const after = db.prepare('SELECT COUNT(*) c FROM treasure_maps WHERE user_id = ? AND dug = 0').get(uid).c;
        assert.equal(after, before + 1, 'new undug map row saved');
      }],
      ['treasure: digging can wake a guardian bonus chamber and the fight pays out', async () => {
        const beforeGold = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        const bought = await ok(A, 'POST', '/api/world/treasure/buy', {});
        const dig = await ok(A, 'POST', '/api/world/treasure/dig', { id: bought.map.id });
        assert.ok(dig.guardian && dig.guardian.name, 'guardian wakes on dig');
        assert.ok(dig.guardian.waiting, 'guardian waits for a fight');
        const list = await ok(A, 'GET', '/api/world/treasure');
        const map = (list.maps || []).find((m) => m.id === bought.map.id);
        assert.ok(map && map.guardian && map.guardian.waiting, 'map list shows the waiting guardian');
        const fight = await ok(A, 'POST', '/api/world/treasure/guardian/fight', { id: dig.guardian.id });
        assert.equal(fight.won, true, 'fixture clears the bonus chamber');
        assert.ok(Array.isArray(fight.lines) && fight.lines.length >= 2, 'fight reports rounds');
        assert.ok(fight.reward && fight.reward.gold > 0, 'bonus chamber pays Crowns');
        assert.equal(fight.guardian.defeated, true, 'guardian is marked cleared');
        const afterGold = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
        assert.ok(afterGold >= beforeGold + fight.reward.gold, 'Crowns were added');
        const again = await call(A, 'POST', '/api/world/treasure/guardian/fight', { id: dig.guardian.id });
        assert.equal(again.status, 400, 'a cleared chamber cannot be fought again');
        const other = await call(A, 'POST', '/api/world/treasure/guardian/fight', { id: 99999999 });
        assert.equal(other.status, 400, 'unknown chamber is rejected');
      }],
      ['hooks: cooking buff and Guild Kitchen/Library raise real fight Crowns and exp', async () => {
        const mob = G.MOBS.find((m) => m.id === '1_20');
        assert.ok(mob, 'level 20 area 1 monster exists');
        const guild = db.prepare('SELECT id FROM guilds WHERE name = ?').get(GUILD_NAME);
        assert.ok(guild, 'fixture guild exists');
        const setProject = db.prepare(`INSERT INTO guild_upgrades (guild_id, project_key, points, level, updated) VALUES (?,?,0,?,?)
          ON CONFLICT(guild_id, project_key) DO UPDATE SET points = 0, level = excluded.level, updated = excluded.updated`);
        const resetBonuses = () => {
          db.prepare('DELETE FROM cooking_buffs WHERE user_id = ?').run(uid);
          setProject.run(guild.id, 'kitchen', 0, Date.now());
          setProject.run(guild.id, 'library', 0, Date.now());
        };
        resetBonuses();
        db.prepare('UPDATE chars SET health_now = base_health, hp_at = 0 WHERE user_id = ?').run(uid);
        try {
          // Baseline fight with no food buff and no Kitchen or Library levels.
          await sleep(2100);
          const base = await ok(A, 'POST', '/api/fight', { mobId: mob.id });
          assert.equal(base.won, true, 'fixture wins the baseline fight');
          assert.ok(base.expGain > 0 && base.goldGain > 0, 'baseline fight pays exp and Crowns');

          // Cooking buff with +10% experience and +10% Crowns.
          db.prepare('INSERT INTO cooking_buffs (user_id, buff_json, ends, updated) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET buff_json = excluded.buff_json, ends = excluded.ends, updated = excluded.updated')
            .run(uid, JSON.stringify({ name: 'Test Stew', desc: 'Test buff', attackPct: 0, healthPct: 0, expPct: 10, goldPct: 10 }), Date.now() + 600000, Date.now());
          await sleep(2100);
          const meal = await ok(A, 'POST', '/api/fight', { mobId: mob.id });
          assert.equal(meal.won, true, 'fixture wins the fight with a cooking buff');
          assert.equal(meal.expGain, Math.floor(base.expGain * 1.1), 'cooking buff raises fight exp by 10%');
          assert.equal(meal.goldGain, Math.floor(base.goldGain * 1.1), 'cooking buff raises fight Crowns by 10%');
          assert.ok(meal.expGain > base.expGain && meal.goldGain > base.goldGain, 'cooking buff raises both rewards');

          // Guild Kitchen and Guild Library at level 5 (+10% Crowns and +10% exp each).
          db.prepare('DELETE FROM cooking_buffs WHERE user_id = ?').run(uid);
          setProject.run(guild.id, 'kitchen', 5, Date.now());
          setProject.run(guild.id, 'library', 5, Date.now());
          assert.equal(GUILDPROJECTS.bonus(uid, 'gold'), 10);
          assert.equal(GUILDPROJECTS.bonus(uid, 'exp'), 10);
          await sleep(2100);
          const upgraded = await ok(A, 'POST', '/api/fight', { mobId: mob.id });
          assert.equal(upgraded.won, true, 'fixture wins the fight with guild upgrades');
          assert.equal(upgraded.expGain, Math.floor(base.expGain * 1.1), 'Guild Library raises fight exp by 10%');
          assert.equal(upgraded.goldGain, Math.floor(base.goldGain * 1.1), 'Guild Kitchen raises fight Crowns by 10%');
          assert.ok(upgraded.expGain > base.expGain && upgraded.goldGain > base.goldGain, 'guild upgrades raise both rewards');
        } finally {
          resetBonuses();
        }
      }],
      ['treasure: another player cannot fight someone else\'s guardian', async () => {
        const t = Date.now();
        const name = 'TreasureHookB';
        const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(name, name.toLowerCase(), `${name.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
        const uidB = Number(info.lastInsertRowid);
        createChar(uidB, null, 'Gladiator');
        const tokB = crypto.randomBytes(24).toString('hex');
        db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(tokB, uidB, t);
        db.prepare('UPDATE chars SET level = 20, area_id = 1, gold = 50000 WHERE user_id = ?').run(uidB);
        try {
          const bought = await ok(tokB, 'POST', '/api/world/treasure/buy', {});
          const dig = await ok(tokB, 'POST', '/api/world/treasure/dig', { id: bought.map.id });
          const steal = await call(A, 'POST', '/api/world/treasure/guardian/fight', { id: dig.guardian.id });
          assert.equal(steal.status, 400, 'another user cannot fight the guardian');
        } finally {
          const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
          const colsOf = (t2) => db.prepare(`PRAGMA table_info(${t2})`).all().map((c) => c.name);
          const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'leader'];
          for (const t2 of tables) {
            if (t2 === 'users') continue;
            for (const col of ownerCols) if (colsOf(t2).includes(col)) db.prepare(`DELETE FROM ${t2} WHERE ${col} = ?`).run(uidB);
          }
          db.prepare('DELETE FROM users WHERE id = ?').run(uidB);
        }
      }],
    ];

    for (const [name, fn] of steps) {
      try { await fn(); passed++; console.log(`ok ${passed}. ${name}`); }
      catch (e) { failed++; console.error(`FAIL ${name}: ${e && e.stack ? e.stack : e}`); }
    }
  } finally {
    try { cleanupFixtures(); } catch (e) { console.error('cleanup failed', e); }
    await stopServer(child);
  }
  const leftUsers = db.prepare('SELECT COUNT(*) c FROM users WHERE username_lc IN (?,?)').get(USERNAME.toLowerCase(), 'treasurehookb').c;
  console.log(`\n${passed} passed, ${failed} failed, leftover fixture users: ${leftUsers}`);
  process.exit(failed || leftUsers ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
