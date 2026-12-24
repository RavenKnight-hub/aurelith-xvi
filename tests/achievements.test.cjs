'use strict';
// Integration test for the expanded achievement catalog, RavenKnight-only
// secret achievements, and green global chat milestone announcements.
// Uses a temporary database so real player data and chat are never changed.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(ROOT, 'data', `test-achievements-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar } = require('../server/db');
const { MOBS } = require('../server/seed');

const NAMES = { A: 'AchCheckA', B: 'AchCheckB', R: 'RavenKnight' };
const PUBLIC_TOTAL = 241;
const SECRET_TOTAL = 20;
const MILESTONE_TOTAL = 156;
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
    await sleep(120);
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

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function ok(token, method, pathname, body) {
  const r = await call(token, method, pathname, body);
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 200)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token, pathname) {
  return ok(token, 'GET', pathname);
}

function setupFixtures() {
  const t = Date.now();
  const out = {};
  for (const [key, username] of Object.entries(NAMES)) {
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', key === 'R' ? 'Male' : 'Female', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, 'Gladiator');
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    db.prepare('UPDATE chars SET area_id = 1, gold = 5000, tokens = 0, base_attack = 5000, base_health = 50000, health_now = 50000, hp_at = 0 WHERE user_id = ?').run(uid);
    if (key === 'A') {
      db.prepare('UPDATE chars SET level = 9, exp = 0, kills = 24, quests_done = 0 WHERE user_id = ?').run(uid);
    } else if (key === 'B') {
      db.prepare('UPDATE chars SET level = 1, exp = 0, kills = 0, quests_done = 0 WHERE user_id = ?').run(uid);
    } else {
      db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(uid);
      db.prepare('UPDATE chars SET level = 100, exp = 0, kills = 0, quests_done = 0 WHERE user_id = ?').run(uid);
    }
    out[key] = { id: uid, username, token };
  }
  return out;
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
    setupFixtures();
    child = await bootServer();
    const fx = Object.fromEntries(
      Object.entries(NAMES).map(([key, username]) => [key, {
        username,
        id: db.prepare('SELECT id FROM users WHERE username_lc = ?').get(username.toLowerCase()).id,
        token: db.prepare('SELECT token FROM sessions WHERE user_id = (SELECT id FROM users WHERE username_lc = ?)').get(username.toLowerCase()).token,
      }]),
    );

    await check('achievements: catalog has 241 public entries and 156 milestones, with no secrets shown to normal players', async () => {
      const ach = await read(fx.A.token, '/api/world/achievements');
      assert.equal(ach.keeper, false);
      assert.equal(ach.total, PUBLIC_TOTAL);
      assert.equal(ach.list.length, PUBLIC_TOTAL);
      assert.equal(ach.milestones.length, MILESTONE_TOTAL);
      assert.equal(ach.milestoneTotal, MILESTONE_TOTAL);
      assert.ok(ach.list.every((a) => !a.secret), 'normal players must not receive secret achievement entries');
      assert.ok(ach.milestones.every((m) => m.kind === 'Milestone' && m.metric && m.message));
      assert.ok(ach.milestones.every((m) => m.reward && m.reward.gold > 0 && m.reward.jade > 0), 'every milestone shows a Crowns and Spiritstone reward');
      const killMilestones = ach.milestones.filter((m) => m.metric === 'kills').sort((a, b) => a.need - b.need);
      assert.ok(killMilestones.length >= 10);
      for (let i = 1; i < killMilestones.length; i++) {
        assert.ok(killMilestones[i].reward.gold > killMilestones[i - 1].reward.gold, 'higher kill milestones pay more Crowns');
        assert.ok(killMilestones[i].reward.jade > killMilestones[i - 1].reward.jade, 'higher kill milestones pay more Spiritstone');
      }
      const raw = JSON.stringify(ach);
      assert.equal(raw.includes('secret_level_100'), false, 'secret keys must stay hidden');
      assert.equal(raw.includes("Keeper's Ascent"), false, 'secret names must stay hidden');
      const world = await read(fx.A.token, '/api/world');
      assert.equal(world.achievements.total, PUBLIC_TOTAL);
      assert.equal(world.achievements.milestoneTotal, MILESTONE_TOTAL);
      const hidden = await call(fx.A.token, 'POST', '/api/world/achievements/claim', { key: 'secret_level_100' });
      assert.equal(hidden.status, 400);
      assert.match(hidden.data.error, /No such achievement/i, 'hidden keys must look unknown before any progress check');
    });

    await check('achievements: RavenKnight sees and claims secret achievements and they stay off the public profile', async () => {
      const r = await read(fx.R.token, '/api/world/achievements');
      assert.equal(r.keeper, true);
      assert.equal(r.total, PUBLIC_TOTAL + SECRET_TOTAL);
      const secrets = r.list.filter((a) => a.secret);
      assert.equal(secrets.length, SECRET_TOTAL);
      assert.ok(secrets.every((a) => a.category === 'Secret' && a.reward.item === 'orb_basic'), 'secret achievements give only the basic orb');
      const hidden = r.list.find((a) => a.key === 'secret_level_100');
      assert.ok(hidden, 'RavenKnight sees secret_level_100');
      assert.equal(hidden.name, "Keeper's Ascent");
      assert.equal(hidden.done, true, 'RavenKnight level 100 meets the secret requirement');
      assert.ok(r.list.some((a) => a.category !== 'Secret'));
      const claim = await ok(fx.R.token, 'POST', '/api/world/achievements/claim', { key: 'secret_level_100' });
      assert.equal(claim.reward.gold, 5000);
      assert.equal(claim.reward.jade, 10);
      const prof = await ok(fx.R.token, 'POST', '/api/world/profile', { bio: 'Keeper card', favorite: 'valenmark', showcase: ['secret_level_100'] });
      assert.deepEqual(prof.card.showcase, [], 'secret achievement cannot be put on the showcase card');
      const pub = await read(fx.A.token, `/api/profile?name=${encodeURIComponent('RavenKnight')}`);
      const raw = JSON.stringify(pub);
      assert.equal(raw.includes("Keeper's Ascent"), false, 'secret achievement name must not leak on the public profile');
      assert.equal(raw.includes('secret_level_100'), false, 'secret achievement key must not leak on the public profile');
    });

    await check('milestones: reaching level 10 posts one green global chat message', async () => {
      await ok(fx.A.token, 'POST', '/api/world/continent', { continentId: 'valenmark' });
      for (const siteId of ['valenmark:r1:s1', 'valenmark:r1:s2', 'valenmark:r1:s3']) {
        await ok(fx.A.token, 'POST', '/api/world/explore', { siteId });
      }
      const st = await read(fx.A.token, '/api/state');
      assert.ok(st.user.level >= 10, `A should reach level 10, got ${st.user.level}`);
      const chat = await read(fx.B.token, '/api/chat?channel=shout');
      const msgs = chat.messages.filter((m) => m.message.includes('AchCheckA reached level 10!'));
      assert.equal(msgs.length, 1, 'level 10 milestone should post one message');
      const msg = msgs[0];
      assert.match(msg.message, /^Milestone: /);
      assert.equal(msg.channel, 'global');
      assert.equal(msg.system, 1);
      assert.equal(msg.milestone, 1, 'milestone flag lets the UI draw green text');
      assert.equal(msg.user_id, 0);
      assert.equal(msg.username, 'Realm Watch');
      const levelReward = (await read(fx.A.token, '/api/world/achievements')).milestones.find((m) => m.key === 'ms_level_10').reward;
      assert.ok(msg.message.endsWith(`Reward: ${levelReward.gold.toLocaleString('en-GB')} Crowns and ${levelReward.jade.toLocaleString('en-GB')} Spiritstone.`), `level message must state the reward: ${msg.message}`);
      assert.equal(chat.messages.some((m) => m.message.includes('AchCheckA reached level 5!')), false, 'old seeded milestones must not post at startup');
      await ok(fx.A.token, 'POST', '/api/world/explore', { siteId: 'valenmark:r1:s4' });
      const chatAgain = await read(fx.B.token, '/api/chat?channel=shout');
      assert.equal(chatAgain.messages.filter((m) => m.message.includes('AchCheckA reached level 10!')).length, 1, 'level milestone announces only once');
    });

    await check('milestones: defeating the 25th monster posts a global milestone message', async () => {
      db.prepare('UPDATE chars SET kills = 24, base_attack = 9999, base_health = 99999, health_now = 99999, hp_at = 0 WHERE user_id = ?').run(fx.A.id);
      const before = await read(fx.A.token, '/api/state');
      const mob = MOBS.find((m) => m.areaId === 1);
      assert.ok(mob, 'area 1 has a monster');
      const fight = await ok(fx.A.token, 'POST', '/api/fight', { mobId: mob.id });
      assert.equal(fight.won, true, 'boosted fixture should win the battle');
      const st = await read(fx.A.token, '/api/state');
      assert.equal(st.user.kills, 25);
      const fightMilestones = (await read(fx.A.token, '/api/world/achievements')).milestones;
      const killReward = fightMilestones.find((m) => m.key === 'ms_kills_25').reward;
      const winReward = fightMilestones.find((m) => m.key === 'ms_wins_1').reward;
      assert.equal(st.user.gold, before.user.gold + fight.goldGain + killReward.gold + winReward.gold, 'kill and first-win milestones pay Crowns');
      assert.ok(st.user.jade >= before.user.jade + killReward.jade + winReward.jade, 'kill and first-win milestones pay Spiritstone');
      const chat = await read(fx.B.token, '/api/chat?channel=shout');
      const msgs = chat.messages.filter((m) => m.message.includes('AchCheckA defeated 25 monsters!'));
      assert.equal(msgs.length, 1, 'kill 25 milestone should post one message');
      assert.equal(msgs[0].channel, 'global');
      assert.equal(msgs[0].system, 1);
      assert.equal(msgs[0].milestone, 1);
      assert.ok(msgs[0].message.endsWith(`Reward: ${killReward.gold.toLocaleString('en-GB')} Crowns and ${killReward.jade.toLocaleString('en-GB')} Spiritstone.`), `kill message must state the reward: ${msgs[0].message}`);
    });

    await check('milestones: handing in the first quest posts a global milestone message', async () => {
      db.prepare('UPDATE chars SET quest_id = 1, quest_progress = 9999 WHERE user_id = ?').run(fx.A.id);
      const before = await read(fx.A.token, '/api/state');
      const handin = await ok(fx.A.token, 'POST', '/api/quest/handin', {});
      assert.ok(handin.reward && handin.reward.exp > 0);
      const st = await read(fx.A.token, '/api/state');
      assert.equal(st.user.questsDone, 1);
      const questReward = (await read(fx.A.token, '/api/world/achievements')).milestones.find((m) => m.key === 'ms_quests_1').reward;
      assert.equal(st.user.gold, before.user.gold + handin.reward.gold + questReward.gold, 'first quest milestone pays Crowns');
      const chat = await read(fx.B.token, '/api/chat?channel=shout');
      const msgs = chat.messages.filter((m) => m.message.includes('AchCheckA completed 1 quest!'));
      assert.equal(msgs.length, 1, 'first quest milestone should post one message');
      assert.equal(msgs[0].channel, 'global');
      assert.equal(msgs[0].system, 1);
      assert.equal(msgs[0].milestone, 1);
      assert.ok(msgs[0].message.endsWith(`Reward: ${questReward.gold.toLocaleString('en-GB')} Crowns and ${questReward.jade.toLocaleString('en-GB')} Spiritstone.`), `quest message must state the reward: ${msgs[0].message}`);
      assert.ok(db.prepare("SELECT 1 FROM user_milestones WHERE user_id = ? AND key = 'ms_quests_1'").get(fx.A.id), 'milestone row is stored');
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e);
  } finally {
    await stopServer(child);
    try { db.close(); } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* ignore */ }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
