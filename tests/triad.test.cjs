'use strict';
// Integration test for Triad Warfront: 3-team 72-player queue, muster lock,
// all five campaign types, weather effects, knockouts, War Zeal, respawn ward,
// threshold victory, rewards, team chat and campaign rotation. Uses a temporary database.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(ROOT, 'data', `test-triad-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar } = require('../server/db');
const USER_PREFIX = 'TriadCheck';
const CLASSES = [
  'Paladin', 'Warrior', 'White Mage', 'Scholar', 'Dragoon',
  'Monk', 'Dark Knight', 'Gunbreaker', 'Sage', 'Bard',
];
const PLAYERS = 72;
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

async function bootServer(extraEnv) {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv, PORT: String(port) },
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

function fixtureIds() {
  return db.prepare('SELECT id FROM users WHERE username_lc LIKE ?').all(`${USER_PREFIX.toLowerCase()}%`).map((r) => r.id);
}

function cleanupFixtures() {
  const ids = fixtureIds();
  if (!ids.length) return;
  const marks = ids.map(() => '?').join(',');
  const hasTriad = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='triad_participants'").get();
  const matchIds = hasTriad
    ? db.prepare(`SELECT DISTINCT match_id FROM triad_participants WHERE user_id IN (${marks})`).all(...ids).map((r) => r.match_id)
    : [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    if (hasTriad) {
      if (matchIds.length) {
        const mm = matchIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM triad_chat WHERE match_id IN (${mm})`).run(...matchIds);
        db.prepare(`DELETE FROM triad_participants WHERE match_id IN (${mm})`).run(...matchIds);
        db.prepare(`DELETE FROM triad_matches WHERE id IN (${mm})`).run(...matchIds);
      }
      db.prepare(`DELETE FROM triad_queue WHERE user_id IN (${marks})`).run(...ids);
      db.prepare(`DELETE FROM triad_records WHERE user_id IN (${marks})`).run(...ids);
    }
    for (const uid of ids) {
      for (const t of tables) {
        if (t === 'users' || t.startsWith('triad_')) continue;
        const cols = colsOf(t);
        for (const col of ownerCols) if (cols.includes(col)) db.prepare(`DELETE FROM ${t} WHERE ${col} = ?`).run(uid);
      }
    }
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  })();
}

function setupFixtures() {
  const t = Date.now();
  const out = [];
  for (let i = 0; i < PLAYERS; i++) {
    const username = `${USER_PREFIX}${i + 1}`;
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, CLASSES[i % CLASSES.length]);
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    db.prepare('UPDATE chars SET level = 35, area_id = 1, gold = 5000, tokens = 0, base_health = 100000, health_now = 1000000, hp_at = 0 WHERE user_id = ?').run(uid);
    out.push({ id: uid, username, token, className: CLASSES[i % CLASSES.length] });
  }
  const lowName = `${USER_PREFIX}Low`;
  const lowInfo = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(lowName, lowName.toLowerCase(), `${lowName.toLowerCase()}@test.local`, 'test:invalid', 'Female', t, t);
  const lowId = Number(lowInfo.lastInsertRowid);
  createChar(lowId, null, 'Gladiator');
  const lowToken = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(lowToken, lowId, t);
  db.prepare('UPDATE chars SET level = 20, area_id = 1, gold = 5000, tokens = 0, base_health = 100000, health_now = 1000000, hp_at = 0 WHERE user_id = ?').run(lowId);
  out.push({ id: lowId, username: lowName, token: lowToken, className: 'Gladiator', low: true });
  return out;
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

async function read(token) {
  return ok(token, 'GET', '/api/triad');
}

async function waitFor(token, predicate, timeout = 4000, interval = 25) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await read(token);
    if (predicate(last)) return last;
    await sleep(interval);
  }
  const lm = last && (last.match || last.lastMatch);
  throw new Error(`waitFor timed out; last phase=${lm ? lm.phase : 'none'} round=${lm ? lm.round : '-'} id=${lm ? lm.id : '-'} scoreA=${lm ? lm.scores.aurora : '-'} log=${lm ? JSON.stringify(lm.log.slice(-3)) : '-'}`);
}

function playerIn(view, username) {
  return [...view.match.teams.aurora, ...view.match.teams.crimson, ...view.match.teams.amber]
    .find((p) => p.username === username);
}

const BASE_ENV = {
  TRIAD_CAMPAIGN: 'sunken_ruins',
  TRIAD_PREP_MS: '1200',
  TRIAD_MATCH_MS: '15000',
  TRIAD_ROUND_MS: '1000',
  TRIAD_RESPAWN_MS: '250',
  TRIAD_WARD_MS: '500',
  TRIAD_SCORE_TICK_MS: '100',
  TRIAD_SITE_MS: '500',
  TRIAD_ROTATE_MS: '1000',
  TRIAD_THRESHOLD: '20',
};

// Campaign checks use fast rounds and a high score threshold so each mechanic
// can be inspected before the match ends.
const CAMPAIGN_ENV = {
  ...BASE_ENV,
  TRIAD_PREP_MS: '200',
  TRIAD_MATCH_MS: '6000',
  TRIAD_ROUND_MS: '400',
  TRIAD_SCORE_TICK_MS: '100',
  TRIAD_SITE_MS: '4000',
  TRIAD_THRESHOLD: '100000',
};

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`PASS ${name}`); }
    catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); }
  };
  try {
    child = await bootServer(BASE_ENV);
    cleanupFixtures();
    const fx = setupFixtures();
    const byName = Object.fromEntries(fx.map((f) => [f.username, f]));
    let matchId = 0;
    let liveView = null;
    let target = null;
    let targetFx = null;
    let teamPlan = '';
    let enemyPlan = '';

    const clearFixtureMatches = () => {
      const ids = fixtureIds();
      if (!ids.length) return;
      const marks = ids.map(() => '?').join(',');
      const matchIds = db.prepare(`SELECT DISTINCT match_id FROM triad_participants WHERE user_id IN (${marks})`).all(...ids).map((r) => r.match_id);
      db.transaction(() => {
        if (matchIds.length) {
          const mm = matchIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM triad_chat WHERE match_id IN (${mm})`).run(...matchIds);
          db.prepare(`DELETE FROM triad_participants WHERE match_id IN (${mm})`).run(...matchIds);
          db.prepare(`DELETE FROM triad_matches WHERE id IN (${mm})`).run(...matchIds);
        }
        db.prepare(`DELETE FROM triad_queue WHERE user_id IN (${marks})`).run(...ids);
      })();
    };

    const wardAll = (matchId) => {
      db.prepare('UPDATE triad_participants SET ward_until = ? WHERE match_id = ?').run(Date.now() + 60000, matchId);
    };

    const campaignServer = async (campaign, extra, fn) => {
      await stopServer(child);
      child = null;
      const c = await bootServer({ ...BASE_ENV, ...CAMPAIGN_ENV, TRIAD_CAMPAIGN: campaign, ...extra });
      try {
        for (let i = 0; i < PLAYERS; i++) await ok(fx[i].token, 'POST', '/api/triad/queue/join', {});
        const live = await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live', 5000);
        await fn({ matchId: live.match.id, live });
      } finally {
        await stopServer(c);
        clearFixtureMatches();
      }
    };

    await check('triad: view shows 3x24 real-player rules, campaigns, level gate and queue needs 72', async () => {
      const v = await read(fx[0].token);
      assert.equal(v.rules.teamSize, 24);
      assert.equal(v.rules.matchSize, 72);
      assert.equal(v.rules.teamCount, 3);
      assert.equal(v.rules.minLevel, 30);
      assert.equal(v.campaign.id, 'sunken_ruins');
      assert.equal(v.campaign.kind, 'secure');
      assert.equal(v.campaign.threshold, 20, 'threshold override applies');
      assert.equal(v.campaigns.length, 5);
      assert.equal(v.campaigns.filter((c) => c.active).length, 1);
      assert.equal(v.canQueue, true);
      assert.equal(v.queue.count, 0);
      assert.equal(v.queue.needed, 72);
      assert.equal(v.record.played, 0);
      assert.equal(v.match, null);

      const low = await call(fx[72].token, 'POST', '/api/triad/queue/join', {});
      assert.equal(low.status, 400);
      assert.match(low.data.error, /level 30/i);

      for (let i = 0; i < 71; i++) await ok(fx[i].token, 'POST', '/api/triad/queue/join', {});
      await sleep(150);
      const waiting = await read(fx[0].token);
      assert.equal(waiting.match, null, '71 players must not start a 72-player match');
      assert.equal(waiting.queue.queued, true);
      assert.equal(waiting.queue.count, 71);
      assert.equal(waiting.queue.needed, 1);
    });

    await check('triad: 72nd player starts a 3-team match and muster locks actions', async () => {
      const last = await ok(fx[71].token, 'POST', '/api/triad/queue/join', {});
      const m = last.view.match;
      assert.ok(m, 'match starts at 72 players');
      assert.equal(m.phase, 'waiting');
      assert.equal(m.campaign.id, 'sunken_ruins');
      assert.equal(m.scores.aurora, 0);
      assert.equal(m.scores.crimson, 0);
      assert.equal(m.scores.amber, 0);
      matchId = m.id;
      const all = [...m.teams.aurora, ...m.teams.crimson, ...m.teams.amber];
      assert.equal(m.teams.aurora.length, 24);
      assert.equal(m.teams.crimson.length, 24);
      assert.equal(m.teams.amber.length, 24);
      assert.equal(all.length, 72);
      assert.equal(new Set(all.map((p) => p.username)).size, 72);
      assert.ok(all.every((p) => p.username.startsWith(USER_PREFIX)), 'all fighters are fixture players');
      assert.equal(all.filter((p) => p.you).length, 1);
      assert.equal(all.filter((p) => p.isAi).length, 0, 'no AI fighters');
      assert.equal(last.view.queue.queued, false);
      assert.equal(last.view.queue.count, 0);

      const locked = await call(fx[0].token, 'POST', '/api/triad/action', { matchId, action: 'strike' });
      assert.equal(locked.status, 400);
      assert.match(locked.data.error, /muster/i);

      const sender = byName[m.teams.aurora[0].username];
      const teammate = byName[m.teams.aurora[1].username];
      const crimson = byName[m.teams.crimson[0].username];
      const amber = byName[m.teams.amber[0].username];
      teamPlan = 'Hold west! Do not split. Focus the pylon <3';
      enemyPlan = 'Crimson pushes east';
      const sent = await ok(sender.token, 'POST', '/api/triad/chat', { matchId, text: teamPlan });
      const ownChat = sent.view.match.chat;
      assert.equal(ownChat.length, 1);
      assert.equal(ownChat[0].text, teamPlan, 'team chat accepts free text');
      assert.equal(ownChat[0].username, sender.username);
      assert.equal(ownChat[0].team, 'aurora');
      assert.equal(ownChat[0].you, true);

      const mateView = await read(teammate.token);
      assert.ok(mateView.match.chat.some((c) => c.text === teamPlan && c.username === sender.username && c.you === false), 'teammate sees team chat');
      const crimsonView = await read(crimson.token);
      assert.equal(crimsonView.match.chat.some((c) => c.text === teamPlan), false, 'Crimson cannot see Aurora chat');
      assert.equal(JSON.stringify(crimsonView).includes(teamPlan), false, 'Aurora chat does not leak in the Crimson API view');
      const amberView = await read(amber.token);
      assert.equal(amberView.match.chat.some((c) => c.text === teamPlan), false, 'Amber cannot see Aurora chat');
      assert.equal(JSON.stringify(amberView).includes(teamPlan), false, 'Aurora chat does not leak in the Amber API view');

      const enemySent = await ok(crimson.token, 'POST', '/api/triad/chat', { matchId, text: enemyPlan });
      assert.ok(enemySent.view.match.chat.some((c) => c.text === enemyPlan && c.you === true), 'enemy team sees its own chat');
      const senderAgain = await read(sender.token);
      assert.ok(senderAgain.match.chat.some((c) => c.text === teamPlan), 'own team keeps its chat');
      assert.equal(senderAgain.match.chat.some((c) => c.text === enemyPlan), false, 'Aurora cannot see Crimson chat');
      assert.equal(JSON.stringify(senderAgain).includes(enemyPlan), false, 'Crimson chat does not leak in the Aurora API view');

      const empty = await call(sender.token, 'POST', '/api/triad/chat', { matchId, text: '   ' });
      assert.equal(empty.status, 400);
      assert.match(empty.data.error, /Type a message/i);

      liveView = await waitFor(fx[0].token, (d) => d.match && d.match.phase === 'live', 3000);
      assert.equal(liveView.match.canAct, true);
      assert.equal(liveView.match.actions.length, 3);
      assert.ok(liveView.match.actions.some((a) => a.id === 'objective' && /Capture Banner/.test(a.name)));
      assert.equal(liveView.match.objectives.length, 9);
      assert.ok(liveView.match.objectives.every((s) => s.owner === null));
      assert.equal(liveView.match.teams.aurora.length, 24);
    });

    await check('triad: knockouts award War Zeal, swing score and respawn with a ward', async () => {
      const view = liveView || await read(fx[0].token);
      target = view.match.teams.amber[0];
      targetFx = byName[target.username];
      assert.ok(target && targetFx);

      // Aurora strikes, everyone else guards. Only the 1-health target is open to Aurora.
      db.prepare("UPDATE triad_participants SET action = CASE WHEN team = 'aurora' THEN 'strike' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
      db.prepare('UPDATE triad_participants SET ward_until = ? WHERE match_id = ? AND team <> ? AND id <> ?')
        .run(Date.now() + 60000, matchId, 'aurora', target.id);
      db.prepare("UPDATE triad_participants SET hp = 1, battle_high = 40, action = 'guard', acted = 1 WHERE id = ?").run(target.id);

      const expectedAttackers = view.match.teams.aurora.filter((p) => p.role !== 'Healer').length;
      assert.ok(expectedAttackers > 1, 'Aurora has several non-Healer attackers');

      const afterRound = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 2, 3000);
      const all = [...afterRound.match.teams.aurora, ...afterRound.match.teams.crimson, ...afterRound.match.teams.amber];
      const fallen = all.filter((p) => !p.alive);
      assert.equal(fallen.length, 1, 'only the 1-health target falls');
      const dead = fallen[0];
      assert.equal(dead.username, target.username);
      assert.equal(dead.hp, 0);
      assert.equal(dead.deaths, 1);
      assert.ok(dead.respawnInMs > 0 && dead.respawnInMs <= 250, `respawn timer should be set, got ${dead.respawnInMs}`);
      assert.equal(all.reduce((sum, p) => sum + p.kills, 0), 1, 'one knockout is recorded');
      assert.ok(all.reduce((sum, p) => sum + p.assists, 0) >= expectedAttackers - 1, 'other attackers get assists');
      assert.ok(all.some((p) => p.battleHigh >= 4), 'War Zeal builds from the knockout');
      assert.equal(afterRound.match.scores.aurora, 10, 'knockout adds the campaign swing');
      assert.equal(afterRound.match.scores.amber, 0, 'victim score cannot fall below zero');
      assert.ok(afterRound.match.log.some((l) => l.includes(`${target.username} is knocked out by `)));

      const back = await waitFor(targetFx.token, (d) => {
        const p = d.match && playerIn(d, target.username);
        return !!p && p.alive && p.hp === p.maxHp;
      }, 3000);
      const revived = playerIn(back, target.username);
      assert.equal(revived.respawnInMs, 0);
      assert.equal(revived.deaths, 1);
      assert.equal(revived.battleHigh, 40, 'War Zeal stays after a knockout');
      assert.ok(revived.wardMs > 0 && revived.wardMs <= 500, 'respawn ward is active');
      assert.equal(back.match.youAlive, true);
      assert.equal(back.match.canAct, true, 'fighter can act after respawn');
      const acted = await ok(targetFx.token, 'POST', '/api/triad/action', { matchId, action: 'guard' });
      assert.equal(acted.ok, true);
    });

    await check('triad: banners capture, held banners score and the threshold ends the match', async () => {
      db.prepare(`UPDATE triad_participants SET action = CASE WHEN team = 'aurora' THEN 'objective' ELSE 'guard' END, acted = 1
        WHERE match_id = ? AND id <> ?`).run(matchId, target.id);
      const captured = await waitFor(fx[0].token, (d) => d.match && d.match.round >= 3, 3000);
      const owned = captured.match.objectives.filter((s) => s.owner === 'aurora');
      assert.equal(owned.length, 2, `round ${captured.match.round} owned=[${owned.map((s) => s.name).join(', ')}] log=${captured.match.log.slice(-6).join(' | ')}`);
      assert.ok(captured.match.log.some((l) => /Aurora captures /.test(l)));
      const scored = await waitFor(fx[0].token, (d) => {
        const mm = d.match && d.match.id === matchId ? d.match : (d.lastMatch && d.lastMatch.id === matchId ? d.lastMatch : null);
        return !!mm && mm.scores.aurora >= 4;
      }, 1500);
      assert.ok((scored.match || scored.lastMatch).scores.aurora >= 4, 'held banners add rating on the score tick');

      const done = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === matchId, 6000);
      const last = done.lastMatch;
      assert.equal(last.phase, 'done');
      assert.equal(last.winner, 'aurora');
      assert.equal(last.endReason, 'threshold');
      assert.equal(last.place, 1);
      assert.equal(last.yourReward.place, 1);
      assert.equal(last.yourReward.xp, 1000);
      assert.equal(last.yourReward.seriesXp, 1500);
      assert.equal(last.yourReward.marks, 1000);
      assert.equal(last.yourReward.levelPct, 0.12);
      assert.ok(last.yourReward.levelExp > 0);
      assert.equal(done.record.firsts, 1);
      assert.equal(done.record.played, 1);
      assert.equal(done.record.marks, 1000);
      assert.equal(done.record.thirdBonusStacks, 0);
      assert.equal(done.recent.length, 1);
      assert.equal(done.recent[0].place, 1);
      assert.equal(done.recent[0].campaignName, 'Sunken Ruins');

      const loser = await read(targetFx.token);
      assert.equal(loser.match, null);
      assert.equal(loser.lastMatch.place, 2);
      assert.equal(loser.lastMatch.yourReward.place, 2);
      assert.equal(loser.lastMatch.yourReward.xp, 750);
      assert.equal(loser.record.seconds, 1);
      assert.equal(loser.record.firsts, 0);
      assert.equal(loser.record.marks, 750);
      const finalTarget = [...loser.lastMatch.teams.aurora, ...loser.lastMatch.teams.crimson, ...loser.lastMatch.teams.amber]
        .find((p) => p.username === target.username);
      assert.equal(finalTarget.battleHigh, 40, 'final view keeps War Zeal');

      assert.ok(last.chat.some((c) => c.text === teamPlan), 'final view keeps own team chat');
      assert.equal(last.chat.some((c) => c.text === enemyPlan), false, 'final view hides enemy team chat');
      assert.equal(JSON.stringify(last).includes(enemyPlan), false, 'final API view does not leak enemy team chat');
      const finishedChat = await call(fx[0].token, 'POST', '/api/triad/chat', { matchId, text: 'gg' });
      assert.equal(finishedChat.status, 400);
      assert.match(finishedChat.data.error, /already finished/i);
    });

    await stopServer(child);
    child = null;

    await check('triad: campaigns rotate in order on the rotation timer', async () => {
      child = await bootServer({ ...BASE_ENV, TRIAD_CAMPAIGN: '', TRIAD_ROTATE_MS: '1000' });
      const first = await read(fx[0].token);
      assert.equal(first.campaign.rotateMs, 1000);
      const ids = [...first.campaigns].sort((a, b) => a.order - b.order).map((c) => c.id);
      assert.equal(ids.length, 5);
      const expected = (at) => ids[Math.floor(at / 1000) % ids.length];
      assert.equal(first.campaign.id, expected(first.serverNow), 'active campaign matches the current slot');
      assert.deepEqual(first.campaigns.filter((c) => c.active).map((c) => c.id), [first.campaign.id]);
      const rotated = await waitFor(fx[0].token, (d) => d.campaign.id !== first.campaign.id, 3000);
      const nextId = ids[(ids.indexOf(first.campaign.id) + 1) % ids.length];
      assert.equal(rotated.campaign.id, nextId, 'campaign moves to the next campaign in order');
      assert.equal(rotated.campaign.id, expected(rotated.serverNow));
      assert.deepEqual(rotated.campaigns.filter((c) => c.active).map((c) => c.id), [nextId]);
    });

    await check('triad: Driftrock Isle memory pylons build pressure, change control and drain for score', async () => {
      await campaignServer('driftrock_isle', {}, async ({ live, matchId }) => {
        const m = live.match;
        assert.equal(m.campaign.id, 'driftrock_isle');
        assert.equal(m.campaign.kind, 'seize');
        assert.equal(m.campaign.objectiveLabel, 'Memory Pylon');
        assert.equal(m.weather, '');
        assert.equal(m.weatherLabel, '');
        assert.ok(m.actions.some((a) => a.id === 'objective' && /Work Memory Pylon/.test(a.name)));
        assert.equal(m.objectives.length, 6);
        const ranks = m.objectives.reduce((acc, s) => { acc[s.rank] = (acc[s.rank] || 0) + 1; return acc; }, {});
        assert.deepEqual(ranks, { B: 2, A: 2, S: 2 });
        const active = m.objectives.filter((s) => s.state === 'active');
        assert.equal(active.length, 3);
        assert.ok(active.every((s) => s.pool === s.maxPool && s.drain > 0 && s.owner === null));
        assert.deepEqual(active.map((s) => s.rank).sort(), ['A', 'B', 'B']);

        wardAll(matchId);
        const startRound = m.round;
        db.prepare("UPDATE triad_participants SET action = CASE WHEN team = 'aurora' THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
        const controlled = await waitFor(fx[0].token, (d) => d.match && d.match.round > startRound
          && d.match.scores.aurora >= 7 && d.match.objectives.some((s) => s.owner === 'aurora'), 3000);
        const activeAfter = controlled.match.objectives.filter((s) => s.state === 'active');
        assert.equal(activeAfter.length, 3);
        assert.ok(activeAfter.every((s) => s.owner === 'aurora'), 'Aurora takes the three active pylons');
        assert.ok(activeAfter.every((s) => s.pool < s.maxPool), 'owned pylons drain');
        assert.equal(activeAfter.reduce((sum, s) => sum + s.drain, 0), 7, 'drain is 3 for A rank and 2 for B rank');
        assert.ok(controlled.match.log.some((l) => l.includes('Aurora takes control of the A-rank Memory Pylon North Pylon.')));

        const roundTwo = controlled.match.round;
        db.prepare("UPDATE triad_participants SET action = CASE WHEN team = 'crimson' THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
        const flipped = await waitFor(fx[0].token, (d) => d.match && d.match.round > roundTwo
          && d.match.scores.crimson >= 7 && d.match.objectives.some((s) => s.owner === 'crimson'), 3000);
        const activeFlipped = flipped.match.objectives.filter((s) => s.state === 'active');
        assert.equal(activeFlipped.length, 3);
        assert.ok(activeFlipped.every((s) => s.owner === 'crimson'), 'Crimson takes control with the most work at the score tick');
        assert.ok(flipped.match.log.some((l) => l.includes('Crimson takes control of the A-rank Memory Pylon North Pylon.')));
      });
    });

    await check('triad: Frostfield Basin relics take damage and share data by damage when broken', async () => {
      await campaignServer('frostfield_basin', {}, async ({ live, matchId }) => {
        const m = live.match;
        assert.equal(m.campaign.id, 'frostfield_basin');
        assert.equal(m.campaign.kind, 'shatter');
        assert.equal(m.campaign.objectiveLabel, 'Frozen Relic');
        assert.equal(m.weather, '');
        assert.equal(m.weatherLabel, '');
        assert.ok(m.actions.some((a) => a.id === 'objective' && /Strike Frozen Relic/.test(a.name)));
        assert.equal(m.objectives.length, 6);
        const ranks = m.objectives.reduce((acc, s) => { acc[s.rank] = (acc[s.rank] || 0) + 1; return acc; }, {});
        assert.deepEqual(ranks, { S: 2, A: 2, B: 2 });
        const active = m.objectives.filter((s) => s.state === 'active');
        assert.equal(active.length, 3);
        assert.deepEqual(active.map((s) => s.rank).sort(), ['A', 'S', 'S']);
        assert.ok(active.every((s) => s.hp === s.maxHp && s.data === (s.rank === 'S' ? 200 : 100)));

        wardAll(matchId);
        const startRound = m.round;
        db.prepare("UPDATE triad_participants SET battle_high = CASE WHEN team = 'aurora' THEN 100 ELSE battle_high END, action = CASE WHEN team = 'aurora' THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
        const hit = await waitFor(fx[0].token, (d) => d.match && d.match.round > startRound
          && d.match.objectives.some((s) => s.state === 'active' && s.hp < s.maxHp), 3000);
        const damaged = hit.match.objectives.filter((s) => s.state === 'active');
        assert.equal(damaged.length, 3);
        assert.ok(damaged.every((s) => s.maxHp - s.hp === 240), '24 Aurora workers at War Zeal V deal 240 damage to each active relic');
        assert.ok(damaged.every((s) => s.damage.aurora === 240 && s.damage.crimson === 0 && s.damage.amber === 0));
        assert.equal(hit.match.scores.aurora, 0, 'no data is paid until a relic breaks');

        const roundTwo = hit.match.round;
        const auroraWorkers = db.prepare("SELECT id FROM triad_participants WHERE match_id = ? AND team = 'aurora' AND alive = 1 AND abandoned = 0 ORDER BY slot ASC LIMIT 12").all(matchId).map((r) => r.id);
        assert.equal(auroraWorkers.length, 12);
        const marks = auroraWorkers.map(() => '?').join(',');
        db.prepare(`UPDATE triad_participants SET action = CASE WHEN team = 'crimson' THEN 'objective' WHEN id IN (${marks}) THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?`).run(...auroraWorkers, matchId);
        const broken = await waitFor(fx[0].token, (d) => d.match && d.match.round > roundTwo
          && d.match.scores.aurora === 345 && d.match.scores.crimson === 155
          && d.match.objectives.some((s) => s.name === 'East Relic' && s.state === 'active'), 3000);
        assert.equal(broken.match.scores.aurora, 345, 'Aurora gets 138 + 138 + 69 data');
        assert.equal(broken.match.scores.crimson, 155, 'Crimson gets 62 + 62 + 31 data');
        assert.equal(broken.match.scores.amber, 0);
        assert.ok(broken.match.log.some((l) => l.includes('Aurora breaks the S-rank Frozen Relic North Relic. 200 data is shared by damage.')));
        assert.ok(broken.match.log.some((l) => l.includes('Aurora breaks the S-rank Frozen Relic South Relic. 200 data is shared by damage.')));
        assert.ok(broken.match.log.some((l) => l.includes('Aurora breaks the A-rank Frozen Relic West Relic. 100 data is shared by damage.')));
        const fresh = broken.match.objectives.filter((s) => s.state === 'active');
        assert.deepEqual(fresh.map((s) => s.name).sort(), ['East Relic', 'Far Relic', 'Low Relic']);
        assert.ok(fresh.every((s) => s.hp === s.maxHp && s.damage.aurora === 0 && s.damage.crimson === 0));
      });
    });

    await check('triad: Highsteppe Grounds oathstone claims pay rating and cannot be taken while held', async () => {
      await campaignServer('highsteppe_grounds', {}, async ({ live, matchId }) => {
        const m = live.match;
        assert.equal(m.campaign.id, 'highsteppe_grounds');
        assert.equal(m.campaign.kind, 'naadam');
        assert.equal(m.campaign.objectiveLabel, 'Oathstone');
        assert.equal(m.weather, '');
        assert.equal(m.weatherLabel, '');
        assert.ok(m.actions.some((a) => a.id === 'objective' && /Claim Oathstone/.test(a.name)));
        assert.equal(m.objectives.length, 6);
        const ranks = m.objectives.reduce((acc, s) => { acc[s.rank] = (acc[s.rank] || 0) + 1; return acc; }, {});
        assert.deepEqual(ranks, { B: 2, A: 2, S: 2 });
        for (const s of m.objectives) {
          const cfg = s.rank === 'S' ? { claim: 200, rate: 20 } : s.rank === 'A' ? { claim: 100, rate: 10 } : { claim: 50, rate: 5 };
          assert.equal(s.claim, cfg.claim);
          assert.equal(s.rate, cfg.rate);
        }
        const active = m.objectives.filter((s) => s.state === 'active');
        assert.equal(active.length, 3);
        assert.ok(active.every((s) => s.work.aurora === 0 && s.owner === null));

        wardAll(matchId);
        const startRound = m.round;
        db.prepare("UPDATE triad_participants SET action = CASE WHEN team = 'aurora' THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
        const worked = await waitFor(fx[0].token, (d) => d.match && d.match.round > startRound
          && d.match.objectives.filter((s) => s.state === 'active').every((s) => s.work.aurora === 8), 3000);
        assert.equal(worked.match.objectives.filter((s) => s.state === 'claimed').length, 0, 'claim work under 10 does not claim');
        assert.equal(worked.match.scores.aurora, 0);

        const roundTwo = worked.match.round;
        db.prepare("UPDATE triad_participants SET action = CASE WHEN team = 'aurora' THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
        const claimed = await waitFor(fx[0].token, (d) => d.match && d.match.round > roundTwo
          && d.match.objectives.filter((s) => s.state === 'claimed').length === 3, 3000);
        const held = claimed.match.objectives.filter((s) => s.state === 'claimed');
        assert.ok(held.every((s) => s.owner === 'aurora'), 'Aurora claims all three oathstones');
        assert.ok(claimed.match.scores.aurora >= 200, 'claims pay 100 for A rank and 50 for each B rank');
        assert.ok(claimed.match.log.some((l) => l.includes('Aurora claims the A-rank Oathstone Wind Stone (+100).')));
        assert.ok(claimed.match.log.some((l) => l.includes('Aurora claims the B-rank Oathstone Dawn Stone (+50).')));
        assert.ok(claimed.match.log.some((l) => l.includes('Aurora claims the B-rank Oathstone River Stone (+50).')));

        const roundThree = claimed.match.round;
        const heldScore = claimed.match.scores.aurora;
        db.prepare("UPDATE triad_participants SET action = CASE WHEN team = 'crimson' THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?").run(matchId);
        const defended = await waitFor(fx[0].token, (d) => d.match && d.match.round > roundThree
          && d.match.objectives.filter((s) => s.state === 'claimed').length === 3, 3000);
        assert.ok(defended.match.objectives.filter((s) => s.state === 'claimed').every((s) => s.owner === 'aurora'), 'claimed oathstones cannot be taken');
        assert.equal(defended.match.scores.crimson, 0, 'enemy work does not score on claimed oathstones');
        assert.ok(defended.match.scores.aurora > heldScore, 'claimed oathstones keep paying rating on score ticks');
      });
    });

    await check('triad: Snowspine Pass crests use snow barriers, aurora-boosted work and time finish', async () => {
      await campaignServer('snowspine_pass', { TRIAD_MATCH_MS: '6000', TRIAD_ROUND_MS: '800' }, async ({ live, matchId }) => {
        const m = live.match;
        assert.equal(m.campaign.id, 'snowspine_pass');
        assert.equal(m.campaign.kind, 'triumph');
        assert.equal(m.campaign.objectiveLabel, 'Crest');
        assert.equal(m.weather, '');
        assert.equal(m.weatherLabel, 'Clear');
        assert.ok(m.actions.some((a) => a.id === 'objective' && /Claim Crest/.test(a.name)));
        assert.equal(m.objectives.length, 6);
        const ranks = m.objectives.reduce((acc, s) => { acc[s.rank] = (acc[s.rank] || 0) + 1; return acc; }, {});
        assert.deepEqual(ranks, { B: 2, A: 2, S: 2 });
        const active = m.objectives.filter((s) => s.state === 'active');
        assert.equal(active.length, 3);
        assert.deepEqual(active.map((s) => s.name).sort(), ['East Crest', 'Frost Crest', 'West Crest']);

        wardAll(matchId);
        const snow = await waitFor(fx[0].token, (d) => d.match && d.match.weather === 'snow', 4000);
        assert.equal(snow.match.weatherLabel, 'Snow');
        assert.ok(snow.match.log.includes('Snow falls over the pass. Every living fighter gains a 25-point snow barrier.'));
        const allAtSnow = [...snow.match.teams.aurora, ...snow.match.teams.crimson, ...snow.match.teams.amber];
        const livingAtSnow = allAtSnow.filter((p) => p.alive && !p.abandoned);
        assert.equal(livingAtSnow.length, 72);
        assert.ok(livingAtSnow.every((p) => p.barrier === 25), 'every living fighter gets a 25-point snow barrier');

        const aurora = await waitFor(fx[0].token, (d) => d.match && d.match.weather === 'aurora', 5000);
        assert.equal(aurora.match.weatherLabel, 'Aurora');
        assert.ok(aurora.match.log.includes('Auroras light the sky. Objective work is 50% stronger.'));

        const startRound = aurora.match.round;
        const workers = db.prepare("SELECT id FROM triad_participants WHERE match_id = ? AND team = 'aurora' AND alive = 1 AND abandoned = 0 ORDER BY slot ASC LIMIT 19").all(matchId).map((r) => r.id);
        assert.equal(workers.length, 19);
        const marks = workers.map(() => '?').join(',');
        db.prepare(`UPDATE triad_participants SET action = CASE WHEN id IN (${marks}) THEN 'objective' ELSE 'guard' END, acted = 1 WHERE match_id = ?`).run(...workers, matchId);
        const claimed = await waitFor(fx[0].token, (d) => d.match && d.match.round > startRound
          && d.match.objectives.filter((s) => s.state === 'claimed' && s.owner === 'aurora').length === 2
          && d.match.scores.aurora >= 150, 3000);
        const west = claimed.match.objectives.find((s) => s.name === 'West Crest');
        const east = claimed.match.objectives.find((s) => s.name === 'East Crest');
        const frost = claimed.match.objectives.find((s) => s.name === 'Frost Crest');
        assert.equal(west.state, 'claimed');
        assert.equal(west.owner, 'aurora');
        assert.equal(east.state, 'claimed');
        assert.equal(east.owner, 'aurora');
        assert.equal(frost.state, 'active');
        assert.equal(frost.owner, null);
        assert.equal(frost.work.aurora, 9, '19 workers at 50% boost make 29 work');
        assert.ok(claimed.match.log.some((l) => l.includes('Aurora claims the A-rank Crest West Crest (+100).')));
        assert.ok(claimed.match.log.some((l) => l.includes('Aurora claims the B-rank Crest East Crest (+50).')));
        assert.ok(claimed.match.scores.aurora >= 150);

        const finished = await waitFor(fx[0].token, (d) => !d.match && d.lastMatch && d.lastMatch.id === matchId, 8000);
        const last = finished.lastMatch;
        assert.equal(last.phase, 'done');
        assert.equal(last.endReason, 'time');
        assert.equal(last.winner, 'aurora');
        assert.equal(last.campaign.id, 'snowspine_pass');
        assert.equal(last.weather, 'aurora');
        assert.equal(last.weatherLabel, 'Aurora');
        assert.ok(last.scores.aurora >= 150);
        assert.ok(last.objectives.filter((s) => s.owner === 'aurora').length >= 2);
      });
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e);
  } finally {
    await stopServer(child);
    cleanupFixtures();
    try { db.close(); } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* ignore */ }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
