'use strict';
// Integration test for the PvP battlefield and seasonal events/fashion contests.
// Starts its own server with short matchmaking and round timers, creates two
// fixture accounts, checks the rules and removes all fixture data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem } = require('../server/db');
const { gearId } = require('../server/seed');

const ROOT = path.join(__dirname, '..');
const USERNAMES = ['PvpEventCheckA', 'PvpEventCheckB', 'PvpEventCheckC', 'PvpEventCheckD', 'PvpEventCheckE', 'PvpEventCheckF'];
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
    env: { ...process.env, PORT: String(port), PVP_ROUND_MS: '220' },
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
  const lc = USERNAMES.map((n) => n.toLowerCase());
  const ids = db.prepare(`SELECT id FROM users WHERE username_lc IN (${lc.map(() => '?').join(',')})`).all(...lc).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader', 'voter_id', 'created_by'];
  db.transaction(() => {
    if (ids.length) {
      const ph = ids.map(() => '?').join(',');
      const matchIds = db.prepare(`SELECT DISTINCT match_id FROM pvp_participants WHERE user_id IN (${ph})`).all(...ids).map((r) => r.match_id);
      for (const mid of matchIds) {
        db.prepare('DELETE FROM pvp_participants WHERE match_id = ?').run(mid);
        db.prepare('DELETE FROM pvp_matches WHERE id = ?').run(mid);
      }
      const entryIds = db.prepare(`SELECT id FROM liveevent_entries WHERE user_id IN (${ph})`).all(...ids).map((r) => r.id);
      for (const eid of entryIds) db.prepare('DELETE FROM liveevent_votes WHERE entry_id = ?').run(eid);
      db.prepare(`DELETE FROM liveevent_votes WHERE voter_id IN (${ph})`).run(...ids);
      db.prepare(`DELETE FROM liveevent_entries WHERE user_id IN (${ph})`).run(...ids);
      for (const t of ['pvp_queue', 'pvp_records', 'pvp_daily', 'liveevent_progress', 'liveevent_task_log', 'liveevent_claims']) {
        db.prepare(`DELETE FROM ${t} WHERE user_id IN (${ph})`).run(...ids);
      }
      for (const uid of ids) {
        db.prepare('DELETE FROM mail_attachments WHERE mail_id IN (SELECT id FROM mail WHERE sender_id = ? OR recipient_id = ?)').run(uid, uid);
        db.prepare('DELETE FROM support_ticket_messages WHERE author_id = ? OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)').run(uid, uid);
      }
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

function setupFixture(name) {
  const t = Date.now();
  const lc = name.toLowerCase();
  db.prepare('DELETE FROM users WHERE username_lc = ?').run(lc);
  const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(name, lc, `${lc}@test.local`, 'test:invalid', 'Female', t, t);
  const uid = Number(info.lastInsertRowid);
  createChar(uid, null, 'Gladiator');
  addItem(uid, gearId('body', 1, 'Gladiator'), 1, { equipped: true });
  addItem(uid, gearId('cape', 0, 'Gladiator'), 1, { equipped: true });
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
  db.prepare('UPDATE chars SET level = 20, area_id = 1, gold = 1000, base_health = 10000, health_now = 10000, hp_at = 0 WHERE user_id = ?').run(uid);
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

async function waitForMatch(token, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const v = await read(token, '/api/pvp');
    if (v.match) return v;
    await sleep(70);
  }
  throw new Error('PvP match did not start in time');
}

async function queueAll(tokens) {
  for (const token of tokens) await ok(token, 'POST', '/api/pvp/queue/join', {});
}

async function playPvpMatch(players) {
  const { token, id: uid } = players[0];
  const goldBefore = db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold;
  await queueAll(players.map((p) => p.token));
  let v = await waitForMatch(token);
  assert.ok(v.match, 'match started');
  const actions = ['strike', 'guard', 'focus'];
  let idx = 0;
  let matchId = v.match.id;
  for (let i = 0; i < 40; i++) {
    v = await read(token, '/api/pvp');
    if (!v.match) break;
    if (v.match.canAct) {
      const res = await ok(token, 'POST', '/api/pvp/action', { matchId: v.match.id, action: actions[idx++ % actions.length] });
      assert.equal(res.ok, true);
      if (res.match && res.match.status === 'done') break;
    } else {
      await sleep(90);
    }
  }
  const after = await read(token, '/api/pvp');
  assert.equal(after.match, null, 'match is no longer open');
  const rec = after.recent.find((m) => m.id === matchId);
  assert.ok(rec, 'finished match appears in recent list');
  return { view: after, matchId, goldBefore, goldAfter: db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(uid).gold, record: after.record };
}

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  try {
    cleanupFixtures();
    child = await bootServer();
    const players = USERNAMES.map(setupFixture);
    const [A, B] = players;
    let aEntry = null;
    let bEntry = null;

    const steps = [
      ['pvp: view shows fixed-stat rules, reward cap and empty record', async () => {
        const v = await read(A.token, '/api/pvp');
        assert.equal(v.queued, false);
        assert.equal(v.match, null);
        assert.equal(v.rules.teamSize, 3);
        assert.equal(v.rules.maxHp, 100);
        assert.equal(v.rules.fixedStats, true);
        assert.equal(v.rewards.dailyCap, 3);
        assert.equal(v.record.played, 0);
        assert.ok(Array.isArray(v.leaderboard));
      }],
      ['pvp: queue waits for real players and fills a 3v3 match with no AI', async () => {
        await ok(A.token, 'POST', '/api/pvp/queue/join', {});
        await sleep(300);
        const waiting = await read(A.token, '/api/pvp');
        assert.equal(waiting.match, null, 'one player does not start a match');
        assert.equal(waiting.queued, true);
        assert.equal(waiting.queue.count, 1);
        assert.equal(waiting.queue.needed, 5);
        await ok(B.token, 'POST', '/api/pvp/queue/join', {});
        await ok(players[2].token, 'POST', '/api/pvp/queue/join', {});
        await ok(players[3].token, 'POST', '/api/pvp/queue/join', {});
        await ok(players[4].token, 'POST', '/api/pvp/queue/join', {});
        await ok(players[5].token, 'POST', '/api/pvp/queue/join', {});
        const v = await waitForMatch(A.token);
        const all = [...v.match.teams.dawn, ...v.match.teams.dusk];
        assert.equal(v.match.teams.dawn.length, 3);
        assert.equal(v.match.teams.dusk.length, 3);
        assert.equal(all.length, 6);
        assert.ok(all.every((p) => p.maxHp === 100 && p.hp === 100));
        assert.equal(all.filter((p) => p.you).length, 1);
        assert.equal(all.filter((p) => p.isAi).length, 0, 'no AI fighters fill the match');
        assert.ok(all.every((p) => USERNAMES.includes(p.username)));
        assert.equal(v.queued, false);
      }],
      ['pvp: actions resolve rounds and finish a match with fixed rewards', async () => {
        const actions = ['strike', 'guard', 'focus'];
        let idx = 0;
        for (let i = 0; i < 40; i++) {
          const v = await read(A.token, '/api/pvp');
          if (!v.match) break;
          if (v.match.canAct) {
            await ok(A.token, 'POST', '/api/pvp/action', { matchId: v.match.id, action: actions[idx++ % actions.length] });
          } else {
            await sleep(90);
          }
        }
        const after = await read(A.token, '/api/pvp');
        assert.equal(after.match, null);
        assert.ok(after.recent.length >= 1);
        assert.ok(['win', 'loss', 'draw'].includes(after.recent[0].result));
        assert.equal(after.record.played, 1);
        assert.equal(after.rewards.dailyUsed, 1);
        assert.ok(after.record.marks >= 1, 'winner or loser gets PvP Marks');
        assert.ok(after.lastResult, 'last result is shown');
        assert.equal(after.lastResult.capped, false);
        assert.ok(after.lastResult.crowns > 0);
        assert.ok(db.prepare('SELECT gold FROM chars WHERE user_id = ?').get(A.id).gold > 1000);
        const finishedId = after.recent[0].id;
        const again = await call(A.token, 'POST', '/api/pvp/action', { matchId: finishedId, action: 'strike' });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /finished/);
      }],
      ['pvp: daily reward cap stops Crowns and PvP Marks after 3 matches', async () => {
        db.prepare('INSERT INTO pvp_daily (user_id, day_key, matches) VALUES (?, ?, 3) ON CONFLICT(user_id, day_key) DO UPDATE SET matches = 3')
          .run(A.id, new Date().toISOString().slice(0, 10));
        const marksBefore = db.prepare('SELECT marks FROM pvp_records WHERE user_id = ?').get(A.id).marks;
        const result = await playPvpMatch(players);
        assert.equal(result.goldAfter, result.goldBefore, 'capped match pays no Crowns');
        assert.equal(db.prepare('SELECT marks FROM pvp_records WHERE user_id = ?').get(A.id).marks, marksBefore);
        assert.equal(result.record.lastReward.capped, true);
        assert.equal(result.record.lastReward.crowns, 0);
        assert.equal(result.record.lastReward.marks, 0);
        assert.equal(result.record.played, 2);
      }],
      ['events: active seasonal event shows tasks, tokens and cosmetic rewards', async () => {
        const v = await read(A.token, '/api/events');
        assert.ok(v.event && v.event.name.length > 0);
        assert.ok(v.event.ends > v.now);
        assert.equal(v.event.tokens, 0);
        assert.equal(v.event.tokenThreshold, 2);
        assert.equal(v.event.tasks.length, 2);
        assert.ok(v.event.tasks.every((t) => !t.doneToday));
        assert.ok(v.event.rewards.festival.itemId.startsWith('event_'));
        assert.ok(v.event.rewards.fashion.itemId.startsWith('event_'));
        assert.equal(v.contest.entries.length, 0);
        assert.equal(v.contest.myEntry, null);
      }],
      ['events: daily tasks grant tokens once and festival cosmetic claims once', async () => {
        const taskId = (await read(A.token, '/api/events')).event.tasks[0].key;
        const secondId = (await read(A.token, '/api/events')).event.tasks[1].key;
        const first = await ok(A.token, 'POST', '/api/events/task', { taskId });
        assert.match(first.text, /\+1 event token/);
        assert.equal(first.view.event.tokens, 1);
        const repeat = await call(A.token, 'POST', '/api/events/task', { taskId });
        assert.equal(repeat.status, 400);
        assert.match(repeat.data.error, /already did that task today/);
        const second = await ok(A.token, 'POST', '/api/events/task', { taskId: secondId });
        assert.equal(second.view.event.tokens, 2);
        const itemId = second.view.event.rewards.festival.itemId;
        const claim = await ok(A.token, 'POST', '/api/events/reward/claim', {});
        assert.equal(claim.item.id, itemId);
        assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ? AND item_id = ?').get(A.id, itemId).c, 1);
        assert.equal(claim.view.event.festivalClaimed, true);
        assert.equal(claim.view.event.canClaimFestival, false);
        const again = await call(A.token, 'POST', '/api/events/reward/claim', {});
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
      }],
      ['events: two players enter the fashion contest and voting rules apply', async () => {
        const entered = await ok(A.token, 'POST', '/api/events/fashion/enter', { title: 'Lantern Garb', note: 'Golden light' });
        aEntry = entered.view.contest.myEntry;
        assert.ok(aEntry && aEntry.id > 0);
        assert.equal(aEntry.votes, 0);
        assert.ok(Array.isArray(aEntry.look) && aEntry.look.length > 0);
        assert.match(aEntry.lookText, /Cape|Rusty|Adventurer/);
        const enteredB = await ok(B.token, 'POST', '/api/events/fashion/enter', { title: 'Winter Lantern Cloak', note: 'Bright blue' });
        bEntry = enteredB.view.contest.myEntry;
        assert.ok(bEntry && bEntry.id > 0);
        const self = await call(A.token, 'POST', '/api/events/fashion/vote', { entryId: aEntry.id });
        assert.equal(self.status, 400);
        assert.match(self.data.error, /own entry/);
        const voted = await ok(B.token, 'POST', '/api/events/fashion/vote', { entryId: aEntry.id });
        const votedEntry = voted.view.contest.entries.find((e) => e.id === aEntry.id);
        assert.equal(votedEntry.votes, 1);
        assert.equal(voted.view.contest.hasVoted, true);
        const repeat = await call(B.token, 'POST', '/api/events/fashion/vote', { entryId: aEntry.id });
        assert.equal(repeat.status, 400);
        assert.match(repeat.data.error, /already voted/);
        await ok(A.token, 'POST', '/api/events/fashion/vote', { entryId: bEntry.id });
        const locked = await call(A.token, 'POST', '/api/events/fashion/enter', { title: 'Changed Title', note: '' });
        assert.equal(locked.status, 400);
        assert.match(locked.data.error, /already has votes/);
      }],
      ['events: fashion contest cosmetic claims once for a voted entry', async () => {
        const before = await read(A.token, '/api/events');
        assert.equal(before.contest.myEntry.votes, 1);
        assert.equal(before.contest.canClaimFashion, true);
        const itemId = before.event.rewards.fashion.itemId;
        const claim = await ok(A.token, 'POST', '/api/events/fashion/claim', { entryId: aEntry.id });
        assert.equal(claim.item.id, itemId);
        assert.equal(db.prepare('SELECT COUNT(*) c FROM items WHERE owner = ? AND item_id = ?').get(A.id, itemId).c, 1);
        assert.equal(claim.view.contest.fashionClaimed, true);
        assert.equal(claim.view.contest.canClaimFashion, false);
        const again = await call(A.token, 'POST', '/api/events/fashion/claim', { entryId: aEntry.id });
        assert.equal(again.status, 400);
        assert.match(again.data.error, /already claimed/);
        const bView = await read(B.token, '/api/events');
        assert.equal(bView.contest.myEntry.votes, 1);
        assert.equal(bView.contest.myEntry.canVote, false);
        assert.equal(bView.contest.canClaimFashion, true);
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
