'use strict';
// Checks for the async Postgres ports of server/pg/pvp.js and server/pg/hall.js.
// Runs inside one transaction on the migration-test branch and rolls it back.
process.env.PVP_DISABLE_TIMER = '1';
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const PVP = require('../server/pg/pvp');
const HALL = require('../server/pg/hall');
const MD = require('../server/mountdata');
const { PETS: PET_DEFS } = require('../server/petdata');
const WD = require('../server/worlddata');

const ROLLBACK = new Error('ROLLBACK_PVP_HALL_TEST');
const TABLES = [
  'users', 'chars', 'items', 'mail', 'logs', 'everwatch_changes', 'everwatch_progress',
  'pvp_queue', 'pvp_matches', 'pvp_participants', 'pvp_records', 'pvp_daily',
  'hall_showcase', 'hall_guestbook', 'hall_guild', 'world_housing', 'user_pets', 'guilds',
];

function makeApp() {
  const routes = new Map();
  const add = (method) => (path, ...handlers) => routes.set(`${method} ${path}`, handlers);
  return { routes, get: add('GET'), post: add('POST') };
}

function makeHelpers() {
  return {
    auth: (req, res, next) => { if (next) next(); },
    bad: (res, message, status = 400) => { res.statusCode = status; res.body = { error: message }; },
    stateFor: async (userId) => ({ userId }),
    clean: (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max),
  };
}

async function callRoute(app, key, userId, args = {}) {
  const handlers = app.routes.get(key);
  assert.ok(handlers, `missing route ${key}`);
  const req = { userId, body: args.body || {}, query: args.query || {} };
  const res = { headersSent: false, statusCode: 200, body: undefined, json(body) { this.body = body; } };
  await handlers[handlers.length - 1](req, res);
  return res;
}

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-pvp-hall: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();

  const baseline = {};
  for (const table of TABLES) baseline[table] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;

  const stamp = Date.now();
  const tag = String(stamp).slice(-8);
  const createdUsers = [];
  const createdGuilds = [];
  const matchIds = [];

  const makePlainUser = async (label, role = 'player') => {
    const username = `${label}${tag}`;
    const row = await db.run(
      'INSERT INTO users (username, username_lc, email, pass, role, created, last_seen) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', role, stamp, stamp],
    );
    createdUsers.push(row.lastInsertRowid);
    return { id: row.lastInsertRowid, username };
  };

  const makeCharUser = async (label, className = 'Gladiator') => {
    const user = await makePlainUser(label);
    await db.createChar(user.id, null, className);
    return { ...user, char: await db.getChar(user.id) };
  };

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'ModuleTest' });

      // ---- pvp.js -----------------------------------------------------------
      assert.equal(PVP.TEAM_SIZE, 3);
      assert.equal(PVP.MAX_HP, 100);
      assert.equal(PVP.MAX_ROUNDS, 8);
      assert.equal(PVP.DAILY_REWARD_CAP, 3);
      assert.deepEqual(PVP.ACTIONS, ['strike', 'guard', 'focus']);
      assert.deepEqual(PVP.REWARDS, {
        win: { crowns: 180, marks: 2 }, loss: { crowns: 50, marks: 1 }, draw: { crowns: 90, marks: 1 },
      });
      assert.equal(PVP.ROUND_MS, Math.max(100, Number(process.env.PVP_ROUND_MS) || 15000));
      assert.equal(typeof PVP.register, 'function');

      const pvpApp = makeApp();
      PVP.register(pvpApp, makeHelpers());

      const noChar = await makePlainUser('PvNC');
      const queuer = await makeCharUser('PvQ');
      let res = await callRoute(pvpApp, 'POST /api/pvp/queue/join', noChar.id);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'No character.');

      res = await callRoute(pvpApp, 'POST /api/pvp/queue/join', queuer.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.text, 'You join the PvP queue. 5 more real players needed for a 3v3 match.');
      assert.equal(res.body.view.queued, true);
      assert.deepEqual(res.body.view.queue, { count: 1, position: 1, waited: res.body.view.queue.waited, needed: 5, matchSize: 6 });
      assert.equal(res.body.view.queue.waited >= 0, true);
      assert.equal(res.body.view.match, null);
      assert.deepEqual(res.body.state, { userId: queuer.id });
      assert.equal(res.body.view.record.username, queuer.username);
      assert.equal(res.body.view.record.played, 0);

      res = await callRoute(pvpApp, 'POST /api/pvp/queue/join', queuer.id);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'You are already in the PvP queue.');

      res = await callRoute(pvpApp, 'POST /api/pvp/queue/leave', queuer.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.text, 'You leave the PvP queue.');
      assert.equal(res.body.view.queued, false);
      assert.equal(res.body.view.queue.count, 0);

      res = await callRoute(pvpApp, 'POST /api/pvp/queue/leave', queuer.id);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'You are not in the PvP queue.');

      res = await callRoute(pvpApp, 'GET /api/pvp', queuer.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.rules.teamSize, 3);
      assert.equal(res.body.rules.maxHp, 100);
      assert.equal(res.body.rules.maxRounds, 8);
      assert.equal(res.body.rules.fixedStats, true);
      assert.deepEqual(res.body.rules.actions.map((a) => a.id), ['strike', 'guard', 'focus']);
      assert.deepEqual(res.body.rewards, {
        win: { crowns: 180, marks: 2 }, loss: { crowns: 50, marks: 1 }, draw: { crowns: 90, marks: 1 },
        dailyCap: 3, dailyUsed: 0, dailyLeft: 3,
      });
      assert.equal(res.body.match, null);
      assert.deepEqual(res.body.recent, []);
      assert.deepEqual(res.body.lastResult, null);
      console.log('ok: pvp register() queues and leaves players, rejects a missing character and returns rules view');

      const players = [];
      for (const label of ['PvA', 'PvB', 'PvC', 'PvD', 'PvE', 'PvF']) {
        const player = await makeCharUser(label);
        assert.equal(player.char.gold, 1500);
        players.push(player);
      }
      const [A, B, C, D, E, F] = players;
      const joinResults = [];
      for (const p of players) {
        const r = await callRoute(pvpApp, 'POST /api/pvp/queue/join', p.id);
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        joinResults.push(r);
      }
      assert.equal(joinResults[0].body.text, 'You join the PvP queue. 5 more real players needed for a 3v3 match.');
      assert.equal(joinResults[0].body.view.queue.count, 1);
      assert.equal(joinResults[0].body.view.queue.needed, 5);
      assert.equal(joinResults[1].body.text, 'You join the PvP queue. 4 more real players needed for a 3v3 match.');
      assert.equal(joinResults[4].body.text, 'You join the PvP queue. 1 more real player needed for a 3v3 match.');
      assert.equal(joinResults[4].body.view.queued, true);
      assert.equal(joinResults[4].body.view.queue.count, 5);
      assert.equal(joinResults[4].body.view.queue.position, 5);
      assert.equal(joinResults[4].body.view.queue.needed, 1);
      assert.equal(joinResults[4].body.view.match, null);
      assert.equal(joinResults[5].body.text, 'Match found. The battlefield is ready.');
      assert.equal(joinResults[5].body.view.queued, false);
      assert.equal(joinResults[5].body.view.queue.count, 0);

      const match1Id = joinResults[5].body.view.match.id;
      matchIds.push(match1Id);
      const m1 = joinResults[5].body.view.match;
      assert.equal(m1.status, 'open');
      assert.equal(m1.round, 1);
      assert.equal(m1.maxRounds, 8);
      assert.equal(m1.teamSize, 3);
      assert.equal(m1.maxHp, 100);
      assert.equal(m1.winner, null);
      assert.equal(m1.winnerLabel, null);
      assert.equal(m1.reward, null);
      assert.equal(m1.myTeam, 'dusk');
      assert.equal(m1.canAct, true);
      assert.equal(m1.youActed, false);
      assert.equal(m1.youAlive, true);
      assert.equal(typeof m1.roundEnds, 'number');
      assert.deepEqual(m1.teams.dawn.map((p) => p.username), [A.username, C.username, E.username]);
      assert.deepEqual(m1.teams.dusk.map((p) => p.username), [B.username, D.username, F.username]);
      for (const side of ['dawn', 'dusk']) {
        for (const p of m1.teams[side]) {
          assert.equal(p.team, side);
          assert.equal(p.teamLabel, side === 'dawn' ? 'Dawn' : 'Dusk');
          assert.equal(p.isAi, false);
          assert.equal(p.hp, 100);
          assert.equal(p.maxHp, 100);
          assert.equal(p.alive, true);
          assert.equal(p.acted, false);
          assert.equal(p.focused, false);
          assert.equal(p.damageDone, 0);
          assert.equal(p.you, p.username === F.username);
        }
      }
      assert.deepEqual(m1.teams.dawn.map((p) => p.slot), [1, 2, 3]);
      assert.deepEqual(m1.teams.dusk.map((p) => p.slot), [1, 2, 3]);
      assert.deepEqual(m1.log, ['The battlefield opens: Dawn against Dusk. Fixed stats apply to all fighters.']);

      const queueRows = await db.all('SELECT * FROM pvp_queue ORDER BY user_id');
      assert.equal(queueRows.length, 0);
      const matchRow = await db.get('SELECT * FROM pvp_matches WHERE id = $1', [match1Id]);
      assert.equal(matchRow.status, 'open');
      assert.equal(matchRow.round, 1);
      assert.equal(matchRow.winner, null);
      assert.equal(matchRow.finished, null);
      const partRows = await db.all('SELECT * FROM pvp_participants WHERE match_id = $1 ORDER BY team, slot', [match1Id]);
      assert.equal(partRows.length, 6);
      assert.equal(partRows.filter((p) => p.team === 'dawn').length, 3);
      assert.equal(partRows.filter((p) => p.team === 'dusk').length, 3);
      assert.ok(partRows.every((p) => p.hp === 100 && p.max_hp === 100 && p.is_ai === 0 && p.acted === 0));
      assert.deepEqual(
        partRows.filter((p) => p.team === 'dawn').map((p) => p.username),
        [A.username, C.username, E.username],
      );
      assert.deepEqual(
        partRows.filter((p) => p.team === 'dusk').map((p) => p.username),
        [B.username, D.username, F.username],
      );

      res = await callRoute(pvpApp, 'GET /api/pvp', A.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.queued, false);
      assert.equal(res.body.match.id, match1Id);
      assert.equal(res.body.match.myTeam, 'dawn');
      assert.equal(res.body.match.teams.dawn[0].you, true);
      assert.deepEqual(res.body.match.teams.dawn.map((p) => p.username), [A.username, C.username, E.username]);
      assert.equal(res.body.rewards.dailyUsed, 0);
      console.log('ok: pvp join fills the queue in order, builds a 3v3 match and view() lists both teams');

      res = await callRoute(pvpApp, 'POST /api/pvp/queue/join', A.id);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'You are already in a PvP match.');

      res = await callRoute(pvpApp, 'POST /api/pvp/action', A.id, { body: { matchId: match1Id, action: 'dance' } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'Choose Strike, Guard or Focus.');
      res = await callRoute(pvpApp, 'POST /api/pvp/action', A.id, { body: { matchId: 99999999, action: 'strike' } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'That PvP match does not exist.');
      res = await callRoute(pvpApp, 'POST /api/pvp/action', queuer.id, { body: { matchId: match1Id, action: 'strike' } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'You are not in that PvP match.');
      assert.equal(await PVP.resolveRound(99999999, true).then((r) => r.resolved), false);
      assert.equal(await PVP.matchmake(), undefined);

      // Dusk starts at 1 HP. With the seeded random values each Dawn strike
      // targets a different Dusk fighter, so all Dusk fighters fall this round.
      await db.run("UPDATE pvp_participants SET hp = 1 WHERE match_id = $1 AND team = 'dusk'", [match1Id]);
      const origRandom = Math.random;
      const roll = [0, 0, 0.34, 0, 0.67, 0, 0, 0, 0, 0, 0, 0];
      let rollAt = 0;
      Math.random = () => (rollAt < roll.length ? roll[rollAt++] : 0);
      let lastAction;
      try {
        res = await callRoute(pvpApp, 'POST /api/pvp/action', A.id, { body: { matchId: match1Id, action: 'strike' } });
        assert.equal(res.statusCode, 200, JSON.stringify(res.body));
        assert.equal(res.body.ok, true);
        assert.equal(res.body.action, 'strike');
        assert.equal(res.body.resolved, false);
        assert.equal(res.body.reward, null);
        assert.equal(res.body.text, 'You chose strike. Waiting for the other fighters.');
        assert.equal(res.body.match.status, 'open');
        assert.equal(res.body.match.youActed, true);
        assert.equal(res.body.match.canAct, false);
        assert.deepEqual(res.body.state, { userId: A.id });

        res = await callRoute(pvpApp, 'POST /api/pvp/action', A.id, { body: { matchId: match1Id, action: 'strike' } });
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.error, 'You already chose an action this round.');

        res = await callRoute(pvpApp, 'POST /api/pvp/action', B.id, { body: { matchId: match1Id, action: 'guard' } });
        assert.equal(res.body.resolved, false);
        res = await callRoute(pvpApp, 'POST /api/pvp/action', C.id, { body: { matchId: match1Id, action: 'strike' } });
        assert.equal(res.body.resolved, false);
        res = await callRoute(pvpApp, 'POST /api/pvp/action', D.id, { body: { matchId: match1Id, action: 'guard' } });
        assert.equal(res.body.resolved, false);
        res = await callRoute(pvpApp, 'POST /api/pvp/action', E.id, { body: { matchId: match1Id, action: 'strike' } });
        assert.equal(res.body.resolved, false);
        lastAction = await callRoute(pvpApp, 'POST /api/pvp/action', F.id, { body: { matchId: match1Id, action: 'guard' } });
      } finally {
        Math.random = origRandom;
      }
      assert.equal(rollAt, roll.length);
      assert.equal(lastAction.statusCode, 200, JSON.stringify(lastAction.body));
      assert.equal(lastAction.body.ok, true);
      assert.equal(lastAction.body.action, 'guard');
      assert.equal(lastAction.body.resolved, true);
      assert.deepEqual(lastAction.body.reward, { capped: false, crowns: 50, marks: 1, cap: 3, result: 'loss' });
      assert.equal(lastAction.body.text, 'Dawn wins the match. Reward: 50 Crowns and 1 PvP Marks.');
      assert.equal(lastAction.body.match.status, 'done');
      assert.equal(lastAction.body.match.winner, 'dawn');
      assert.equal(lastAction.body.match.winnerLabel, 'Dawn');
      assert.equal(lastAction.body.match.round, 2);
      assert.equal(lastAction.body.match.canAct, false);
      assert.equal(lastAction.body.match.reward.result, 'loss');
      assert.equal(lastAction.body.view.match, null);
      assert.equal(lastAction.body.view.lastResult.matchId, match1Id);
      assert.equal(lastAction.body.view.lastResult.result, 'loss');
      console.log('ok: pvp action() validates turns, resolves the round and posts the finish response');

      const doneRow = await db.get('SELECT * FROM pvp_matches WHERE id = $1', [match1Id]);
      assert.equal(doneRow.status, 'done');
      assert.equal(doneRow.winner, 'dawn');
      assert.equal(doneRow.round, 2);
      assert.equal(typeof doneRow.finished, 'number');
      const doneLog = JSON.parse(doneRow.log);
      assert.deepEqual(doneLog, [
        'The battlefield opens: Dawn against Dusk. Fixed stats apply to all fighters.',
        '— Round 1 —',
        `${A.username} strikes ${B.username} for 6.`,
        `${C.username} strikes ${D.username} for 6.`,
        `${E.username} strikes ${F.username} for 6.`,
        `${B.username} takes a guard stance and counters ${A.username} for 3.`,
        `${D.username} takes a guard stance and counters ${A.username} for 3.`,
        `${F.username} takes a guard stance and counters ${A.username} for 3.`,
        'Dawn wins the battle.',
      ]);
      const afterParts = await db.all('SELECT * FROM pvp_participants WHERE match_id = $1 ORDER BY team, slot', [match1Id]);
      const hpByUser = Object.fromEntries(afterParts.map((p) => [p.user_id, p]));
      assert.equal(hpByUser[A.id].hp, 91);
      assert.equal(hpByUser[C.id].hp, 100);
      assert.equal(hpByUser[E.id].hp, 100);
      assert.equal(hpByUser[B.id].hp, 0);
      assert.equal(hpByUser[D.id].hp, 0);
      assert.equal(hpByUser[F.id].hp, 0);
      assert.ok(afterParts.every((p) => p.action === null && p.acted === 0 && p.focused === 0));
      assert.equal(hpByUser[A.id].damage_done, 6);
      assert.equal(hpByUser[C.id].damage_done, 6);
      assert.equal(hpByUser[E.id].damage_done, 6);
      assert.equal(hpByUser[B.id].damage_done, 3);
      assert.equal(hpByUser[D.id].damage_done, 3);
      assert.equal(hpByUser[F.id].damage_done, 3);

      const dayKeyNow = new Date().toISOString().slice(0, 10);
      for (const p of players) {
        const isWinner = [A, C, E].some((w) => w.id === p.id);
        const reward = isWinner ? { crowns: 180, marks: 2 } : { crowns: 50, marks: 1 };
        const result = isWinner ? 'win' : 'loss';
        const rec = await db.get('SELECT * FROM pvp_records WHERE user_id = $1', [p.id]);
        assert.equal(rec.username, p.username);
        assert.equal(rec.wins, isWinner ? 1 : 0);
        assert.equal(rec.losses, isWinner ? 0 : 1);
        assert.equal(rec.draws, 0);
        assert.equal(rec.marks, reward.marks);
        assert.equal(rec.crowns, reward.crowns);
        assert.equal(rec.last_result, `settled:${match1Id}`);
        assert.deepEqual(JSON.parse(rec.last_reward), { capped: false, crowns: reward.crowns, marks: reward.marks, cap: 3, result });
        assert.equal((await db.getChar(p.id)).gold, 1500 + reward.crowns);
        const daily = await db.get('SELECT matches FROM pvp_daily WHERE user_id = $1 AND day_key = $2', [p.id, dayKeyNow]);
        assert.equal(daily.matches, 1);
        const logs = await db.recentLogs(p.id, 5);
        const expectedLine = isWinner
          ? 'PvP battlefield: win. You earn 180 Crowns and 2 PvP Marks.'
          : 'PvP battlefield: loss. You earn 50 Crowns and 1 PvP Mark.';
        assert.ok(logs.includes(expectedLine), `log line for ${p.username}`);
        const ledger = await db.get(
          "SELECT kind, currency, delta, source FROM everwatch_changes WHERE user_id = $1 AND kind = 'currency' AND currency = 'gold' ORDER BY id DESC LIMIT 1",
          [p.id],
        );
        assert.deepEqual([ledger.kind, ledger.currency, Number(ledger.delta), ledger.source], ['currency', 'gold', reward.crowns, 'ModuleTest']);
      }
      console.log('ok: pvp finishMatch() settles wins/losses, rewards, daily counts, logs and ledger rows');

      res = await callRoute(pvpApp, 'POST /api/pvp/action', A.id, { body: { matchId: match1Id, action: 'strike' } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'That match has already finished.');

      res = await callRoute(pvpApp, 'GET /api/pvp', A.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.match, null);
      assert.equal(res.body.rewards.dailyUsed, 1);
      assert.equal(res.body.rewards.dailyLeft, 2);
      assert.equal(res.body.record.wins, 1);
      assert.equal(res.body.record.played, 1);
      assert.equal(res.body.record.lastResult, `settled:${match1Id}`);
      assert.deepEqual(res.body.record.lastReward, { capped: false, crowns: 180, marks: 2, cap: 3, result: 'win' });
      assert.deepEqual(res.body.lastResult, { matchId: match1Id, capped: false, crowns: 180, marks: 2, cap: 3, result: 'win' });
      assert.equal(res.body.recent.length, 1);
      assert.deepEqual(
        { id: res.body.recent[0].id, winner: res.body.recent[0].winner, winnerLabel: res.body.recent[0].winnerLabel,
          myTeam: res.body.recent[0].myTeam, myTeamLabel: res.body.recent[0].myTeamLabel, result: res.body.recent[0].result, rounds: res.body.recent[0].rounds },
        { id: match1Id, winner: 'dawn', winnerLabel: 'Dawn', myTeam: 'dawn', myTeamLabel: 'Dawn', result: 'win', rounds: 2 },
      );
      const boardA = res.body.leaderboard.find((r) => r.username === A.username);
      assert.deepEqual(boardA, { username: A.username, wins: 1, losses: 0, draws: 0, marks: 2 });
      const boardF = res.body.leaderboard.find((r) => r.username === F.username);
      assert.deepEqual(boardF, { username: F.username, wins: 0, losses: 1, draws: 0, marks: 1 });

      // Second match: A is at the daily reward cap before the match ends.
      await db.run(
        'INSERT INTO pvp_daily (user_id, day_key, matches) VALUES ($1, $2, 3) ON CONFLICT (user_id, day_key) DO UPDATE SET matches = 3',
        [A.id, dayKeyNow],
      );
      for (const p of players) {
        const r = await callRoute(pvpApp, 'POST /api/pvp/queue/join', p.id);
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        if (p.id === F.id) assert.equal(r.body.text, 'Match found. The battlefield is ready.');
      }
      const match2Id = (await callRoute(pvpApp, 'GET /api/pvp', A.id)).body.match.id;
      matchIds.push(match2Id);
      assert.notEqual(match2Id, match1Id);
      const goldABefore2 = (await db.getChar(A.id)).gold;
      await db.run("UPDATE pvp_participants SET hp = 1 WHERE match_id = $1 AND team = 'dusk'", [match2Id]);
      const origRandom2 = Math.random;
      let rollAt2 = 0;
      Math.random = () => (rollAt2 < roll.length ? roll[rollAt2++] : 0);
      try {
        for (const [p, action] of [[A, 'strike'], [B, 'guard'], [C, 'strike'], [D, 'guard'], [E, 'strike']]) {
          res = await callRoute(pvpApp, 'POST /api/pvp/action', p.id, { body: { matchId: match2Id, action } });
          assert.equal(res.statusCode, 200, JSON.stringify(res.body));
          assert.equal(res.body.resolved, false);
        }
        lastAction = await callRoute(pvpApp, 'POST /api/pvp/action', F.id, { body: { matchId: match2Id, action: 'guard' } });
      } finally {
        Math.random = origRandom2;
      }
      assert.equal(lastAction.statusCode, 200, JSON.stringify(lastAction.body));
      assert.equal(lastAction.body.text, 'Dawn wins the match. Reward: 50 Crowns and 1 PvP Marks.');
      assert.deepEqual(lastAction.body.reward, { capped: false, crowns: 50, marks: 1, cap: 3, result: 'loss' });
      assert.equal(lastAction.body.match.winner, 'dawn');
      assert.equal((await db.getChar(A.id)).gold, goldABefore2);
      const recA2 = await db.get('SELECT * FROM pvp_records WHERE user_id = $1', [A.id]);
      assert.equal(recA2.wins, 2);
      assert.equal(recA2.marks, 2);
      assert.equal(recA2.crowns, 180);
      assert.deepEqual(JSON.parse(recA2.last_reward), { capped: true, crowns: 0, marks: 0, cap: 3, result: 'win' });
      assert.equal((await db.get('SELECT matches FROM pvp_daily WHERE user_id = $1 AND day_key = $2', [A.id, dayKeyNow])).matches, 3);
      assert.ok((await db.recentLogs(A.id, 5)).includes('PvP battlefield: win. Daily reward limit reached (3 matches).'));
      const recF2 = await db.get('SELECT * FROM pvp_records WHERE user_id = $1', [F.id]);
      assert.equal(recF2.losses, 2);
      assert.equal(recF2.crowns, 100);
      assert.equal(recF2.marks, 2);
      assert.equal((await db.getChar(F.id)).gold, 1600);
      assert.equal((await db.get('SELECT matches FROM pvp_daily WHERE user_id = $1 AND day_key = $2', [F.id, dayKeyNow])).matches, 2);
      res = await callRoute(pvpApp, 'GET /api/pvp', A.id);
      assert.equal(res.body.rewards.dailyUsed, 3);
      assert.equal(res.body.rewards.dailyLeft, 0);
      assert.equal(res.body.record.wins, 2);
      assert.equal(res.body.lastResult.capped, true);
      assert.equal(res.body.recent.length, 2);
      console.log('ok: pvp daily reward cap stops Crowns and Marks after three matches');

      // Third match: knocked-out action error and timed-out tick.
      for (const p of players) {
        const r = await callRoute(pvpApp, 'POST /api/pvp/queue/join', p.id);
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
      }
      const match3Id = (await callRoute(pvpApp, 'GET /api/pvp', A.id)).body.match.id;
      matchIds.push(match3Id);
      await db.run('UPDATE pvp_participants SET hp = 0 WHERE match_id = $1 AND user_id = $2', [match3Id, A.id]);
      res = await callRoute(pvpApp, 'POST /api/pvp/action', A.id, { body: { matchId: match3Id, action: 'guard' } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'You are knocked out and cannot act this match.');

      const oldStart = db.now() - PVP.ROUND_MS - 1000;
      await db.run('UPDATE pvp_matches SET round_started = $1 WHERE id = $2', [oldStart, match3Id]);
      await PVP.tick();
      const tickRow = await db.get('SELECT * FROM pvp_matches WHERE id = $1', [match3Id]);
      assert.equal(tickRow.round, 2);
      assert.ok(tickRow.round_started > oldStart);
      assert.match(tickRow.log, /— Round 1 —/);
      const tickParts = await db.all('SELECT * FROM pvp_participants WHERE match_id = $1 ORDER BY team, slot', [match3Id]);
      assert.ok(tickParts.every((p) => p.acted === 0 && p.action === null));
      console.log('ok: pvp tick() resolves a timed-out round and action() rejects a knocked-out player');

      // ---- hall.js ----------------------------------------------------------
      assert.equal(typeof HALL.register, 'function');
      assert.equal(HALL.MESSAGE_MAX, 200);
      assert.equal(HALL.QUOTE_MAX, 200);
      assert.deepEqual(HALL.TROPHIES, [
        'Adventurer', 'Boss Slayer', 'Master Crafter', 'Trophy Collector',
        'World Explorer', 'Lore Keeper', 'Guild Champion',
      ]);
      const hallApp = makeApp();
      HALL.register(hallApp, makeHelpers());
      for (const key of ['GET /api/hall', 'GET /api/hall/visit', 'POST /api/hall/showcase',
        'POST /api/hall/guestbook', 'POST /api/hall/guestbook/delete', 'POST /api/hall/guild/quote']) {
        assert.ok(hallApp.routes.has(key), key);
      }

      const homeOwner = await makeCharUser('HaOwn');
      const visitor = await makeCharUser('HaVis');
      const neighbor = await makeCharUser('HaNbr');
      const noHome = await makeCharUser('HaNoH');
      const noCharOwn = await makePlainUser('HaNPC');
      const leader = await makeCharUser('HaLead');
      const member = await makeCharUser('HaMem');
      const outsider = await makeCharUser('HaOut');

      const petDef = PET_DEFS[0];
      const mountDef = MD.BY_KEY.mount_bahamut;
      assert.ok(mountDef, 'mount_bahamut definition exists');
      await db.run(
        "UPDATE chars SET title = $1, mount = 'mount_bahamut', pet_key = $2, pet_level = 5 WHERE user_id = $3",
        ['Hall Tester', petDef.key, homeOwner.id],
      );
      await db.run(
        'INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES ($1, $2, 7, 0, $3, $4)',
        [homeOwner.id, petDef.key, stamp, 'test'],
      );
      await db.run(
        `INSERT INTO world_housing (user_id, continent_id, region_id, name, style, level, garden_json, visitors, created, updated)
         VALUES ($1, 'valenmark', 'valenmark:r1', 'Test Cottage', 'cozy', 2, '{}', 3, $2, $2)`,
        [homeOwner.id, stamp],
      );

      assert.equal(await HALL.showcaseFor(noCharOwn.id), null);
      assert.deepEqual(await HALL.showcaseFor(homeOwner.id), {
        username: homeOwner.username,
        className: 'Gladiator',
        level: 1,
        title: 'Hall Tester',
        mount: mountDef.displayName || mountDef.name || null,
        mountRarity: mountDef.rarityName || null,
        pet: petDef.name,
        petLevel: 7,
        trophy: '',
        quote: '',
        updated: 0,
      });
      await db.run('UPDATE chars SET pet_key = $1, pet_level = 4 WHERE user_id = $2', [PET_DEFS[1].key, visitor.id]);
      assert.equal((await HALL.showcaseFor(visitor.id)).petLevel, 4);
      await db.run(
        'INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES ($1, $2, 9, 0, $3, $4)',
        [visitor.id, PET_DEFS[1].key, stamp, 'test'],
      );
      assert.equal((await HALL.showcaseFor(visitor.id)).petLevel, 9);

      const regionName = WD.REGION_INDEX['valenmark:r1'].name;
      const continentName = WD.CONTINENT_BY_ID.valenmark.name;
      let home = await HALL.homeView(homeOwner.id);
      assert.equal(home.ownerName, homeOwner.username);
      assert.equal(home.name, 'Test Cottage');
      assert.equal(home.style, 'cozy');
      assert.equal(home.regionName, regionName);
      assert.equal(home.continentName, continentName);
      assert.equal(home.level, 2);
      assert.equal(home.visitors, 3);
      assert.equal(home.created, stamp);
      assert.equal(home.showcase.username, homeOwner.username);
      assert.equal(home.showcase.petLevel, 7);
      assert.deepEqual(home.guestbook, []);
      assert.equal(await HALL.homeView(visitor.id), null);

      res = await callRoute(hallApp, 'GET /api/hall', noCharOwn.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.myHome, null);
      assert.equal(res.body.myGuildHall, null);
      assert.deepEqual(res.body.trophies, HALL.TROPHIES);
      assert.equal(res.body.homeCost, 50000);
      assert.deepEqual(res.body.limits, { message: 200, quote: 200 });
      res = await callRoute(hallApp, 'GET /api/hall', homeOwner.id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.myHome.name, 'Test Cottage');
      console.log('ok: hall view() and showcaseFor() load home, mount, pet level and trophies');

      assert.deepEqual(await HALL.visitHome(visitor.id, ''), { error: 'Enter a player name.' });
      assert.deepEqual(await HALL.visitHome(visitor.id, `nobody${tag}`), { error: 'No player has that name.' });
      assert.deepEqual(await HALL.visitHome(homeOwner.id, homeOwner.username), { error: 'That is your own home. Open it from My Home.' });
      assert.deepEqual(await HALL.visitHome(visitor.id, noHome.username), { error: `${noHome.username} does not own a home yet.` });
      const visit = await HALL.visitHome(visitor.id, `  ${homeOwner.username.toUpperCase()}  `);
      assert.equal(visit.ok, true);
      assert.equal(visit.canSign, true);
      assert.equal(visit.text, `You visit Test Cottage in ${regionName}.`);
      assert.equal(visit.home.visitors, 4);
      assert.equal((await db.get('SELECT visitors FROM world_housing WHERE user_id = $1', [homeOwner.id])).visitors, 4);
      await db.run(
        `INSERT INTO world_housing (user_id, continent_id, region_id, name, style, level, garden_json, visitors, created, updated)
         VALUES ($1, 'valenmark', '', 'Wild Camp', 'tent', 1, '{}', 0, $2, $2)`,
        [noHome.id, stamp],
      );
      const wildVisit = await HALL.visitHome(visitor.id, noHome.username);
      assert.equal(wildVisit.ok, true);
      assert.equal(wildVisit.text, 'You visit Wild Camp in the wilds.');
      assert.equal(wildVisit.home.regionName, '');
      console.log('ok: hall visitHome() checks names, self-visits, missing homes and counts visitors');

      assert.deepEqual(await HALL.saveShowcase(homeOwner.id, { trophy: 'Not A Trophy' }), { error: 'Pick a trophy from the list.' });
      let saved = await HALL.saveShowcase(homeOwner.id, { quote: '  Safe quote  ', trophy: HALL.TROPHIES[1] });
      assert.equal(saved.ok, true);
      assert.equal(saved.text, 'Showcase saved.');
      assert.equal(saved.showcase.trophy, HALL.TROPHIES[1]);
      assert.equal(saved.showcase.quote, 'Safe quote');
      assert.ok(saved.showcase.updated > 0);
      assert.ok((await db.recentLogs(homeOwner.id, 5)).includes('Updated the home showcase.'));
      const savedAgain = await HALL.saveShowcase(homeOwner.id, { quote: 'x'.repeat(250) });
      assert.equal(savedAgain.showcase.trophy, HALL.TROPHIES[1]);
      assert.equal(savedAgain.showcase.quote.length, 200);
      assert.equal(savedAgain.showcase.quote, 'x'.repeat(200));
      const cleared = await HALL.saveShowcase(homeOwner.id, { trophy: '', quote: 'Back again' });
      assert.equal(cleared.showcase.trophy, '');
      assert.equal(cleared.showcase.quote, 'Back again');
      res = await callRoute(hallApp, 'POST /api/hall/showcase', homeOwner.id, { body: { quote: 'Route quote', trophy: HALL.TROPHIES[0] } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.showcase.quote, 'Route quote');
      assert.equal(res.body.view.myHome.showcase.trophy, HALL.TROPHIES[0]);
      assert.deepEqual(res.body.state, { userId: homeOwner.id });
      console.log('ok: hall saveShowcase() validates trophies, trims quotes, keeps or clears the trophy and logs');

      assert.deepEqual(await HALL.signGuestbook(visitor.id, { targetType: 'home', name: '', message: 'hi' }), { error: 'No home was picked.' });
      assert.deepEqual(await HALL.signGuestbook(visitor.id, { targetType: 'home', name: homeOwner.username, message: '   ' }), { error: 'Write a message first.' });
      assert.deepEqual(await HALL.signGuestbook(visitor.id, { targetType: 'home', name: `nobody${tag}`, message: 'hi' }), { error: 'No player has that name.' });
      assert.deepEqual(await HALL.signGuestbook(homeOwner.id, { targetType: 'home', name: homeOwner.username, message: 'hi' }), { error: 'You cannot sign your own guestbook.' });
      assert.deepEqual(await HALL.signGuestbook(visitor.id, { targetType: 'home', name: noCharOwn.username, message: 'hi' }), { error: 'That player does not own a home yet.' });

      const sign1 = await HALL.signGuestbook(visitor.id, { targetType: 'home', name: homeOwner.username, message: '  Nice home!  ' });
      assert.equal(sign1.ok, true);
      assert.equal(sign1.text, 'Guestbook signed.');
      assert.equal(typeof sign1.id, 'number');
      assert.equal(sign1.home.guestbook.length, 1);
      assert.deepEqual(
        { id: sign1.home.guestbook[0].id, authorId: sign1.home.guestbook[0].authorId, authorName: sign1.home.guestbook[0].authorName, message: sign1.home.guestbook[0].message },
        { id: sign1.id, authorId: visitor.id, authorName: visitor.username, message: 'Nice home!' },
      );
      assert.equal(typeof sign1.home.guestbook[0].created, 'number');
      assert.ok((await db.recentLogs(visitor.id, 5)).includes('Signed a home guestbook.'));
      const cooldown = await HALL.signGuestbook(visitor.id, { targetType: 'home', name: homeOwner.username, message: 'Again' });
      assert.match(cooldown.error, /^You just signed this guestbook\. Wait \d+ seconds before you sign again\.$/);
      const sign2 = await HALL.signGuestbook(neighbor.id, { targetType: 'home', name: homeOwner.username, message: 'Hello from next door' });
      assert.equal(sign2.ok, true);
      assert.deepEqual(sign2.home.guestbook.map((e) => e.authorName), [neighbor.username, visitor.username]);

      assert.deepEqual(await HALL.deleteEntry(visitor.id, { id: 'bad' }), { error: 'That guestbook entry was not found.' });
      assert.deepEqual(await HALL.deleteEntry(visitor.id, { id: 99999999 }), { error: 'That guestbook entry was not found.' });
      assert.deepEqual(await HALL.deleteEntry(visitor.id, { id: sign2.id }), { error: 'You cannot delete that guestbook entry.' });
      const removedByOwner = await HALL.deleteEntry(homeOwner.id, { id: sign2.id });
      assert.equal(removedByOwner.ok, true);
      assert.equal(removedByOwner.text, 'Guestbook entry removed.');
      assert.deepEqual(removedByOwner.home.guestbook.map((e) => e.authorName), [visitor.username]);
      const removedByAuthor = await HALL.deleteEntry(visitor.id, { id: sign1.id });
      assert.equal(removedByAuthor.ok, true);
      assert.deepEqual(removedByAuthor.home.guestbook, []);
      assert.equal(await db.get('SELECT 1 AS x FROM hall_guestbook WHERE id = $1', [sign1.id]), undefined);
      console.log('ok: hall home guestbook checks sign rules, cooldown, ordering, deletion rights and owner view refresh');

      const guildName = `HallGuild${tag}`;
      const guildRow = await db.run(
        `INSERT INTO guilds (name, tag, leader, level, exp, dp, created, credits, actions, wheels, chest, crest, land)
         VALUES ($1, $2, $3, 5, 0, 0, $4, 0, '[]', '{}', '{}', $5, 1) RETURNING id`,
        [guildName, 'HGX', leader.id, stamp, '{"symbol":"★","color":"#123456"}'],
      );
      const guildId = guildRow.lastInsertRowid;
      createdGuilds.push(guildId);
      await db.run("UPDATE chars SET guild_id = $1, guild_rank = 'Leader' WHERE user_id = $2", [guildId, leader.id]);
      await db.run("UPDATE chars SET guild_id = $1, guild_rank = 'Member' WHERE user_id = $2", [guildId, member.id]);

      const guild = await db.get('SELECT * FROM guilds WHERE id = $1', [guildId]);
      const hallView = await HALL.guildHallView(guild);
      assert.deepEqual(
        { guildId: hallView.guildId, name: hallView.name, tag: hallView.tag, level: hallView.level,
          crest: hallView.crest, leaderName: hallView.leaderName, members: hallView.members, land: hallView.land,
          quote: hallView.quote, guestbook: hallView.guestbook },
        { guildId, name: guildName, tag: 'HGX', level: 5, crest: { symbol: '★', color: '#123456' },
          leaderName: leader.username, members: 2, land: true, quote: '', guestbook: [] },
      );
      assert.deepEqual(hallView.featured.map((s) => s.username), [leader.username, member.username]);
      assert.deepEqual((await HALL.guildHallView({ ...guild, crest: null })).crest, { symbol: '✦', color: '#c8a44a' });
      assert.deepEqual((await HALL.guildHallView({ ...guild, crest: '{bad json' })).crest, { symbol: '✦', color: '#c8a44a' });
      assert.equal(await HALL.guildHallView(null), null);

      assert.equal((await HALL.view(leader.id)).myGuildHall.isLeader, true);
      assert.equal((await HALL.view(leader.id)).myGuildHall.guildId, guildId);
      assert.equal((await HALL.view(member.id)).myGuildHall.isLeader, false);
      assert.equal((await HALL.view(outsider.id)).myGuildHall, null);
      assert.equal((await HALL.view(noCharOwn.id)).myGuildHall, null);
      console.log('ok: hall guildHallView() and view() show guild info, crest fallback, members and featured showcases');

      assert.deepEqual(await HALL.saveGuildQuote(outsider.id, { quote: 'hi' }), { error: 'You are not in a guild.' });
      assert.deepEqual(await HALL.saveGuildQuote(member.id, { quote: 'hi' }), { error: 'Only the guild leader can change the guild hall message.' });
      await db.run('UPDATE guilds SET land = 0 WHERE id = $1', [guildId]);
      assert.deepEqual(await HALL.saveGuildQuote(leader.id, { quote: 'hi' }), { error: 'Your guild has not bought a guild hall yet.' });
      const noLandGuild = await db.get('SELECT * FROM guilds WHERE id = $1', [guildId]);
      const noLandHall = await HALL.guildHallView(noLandGuild);
      assert.equal(noLandHall.land, false);
      assert.deepEqual(noLandHall.guestbook, []);
      assert.deepEqual(await HALL.signGuestbook(member.id, { targetType: 'guild', name: guildName, message: 'hi' }), { error: 'That guild does not have a guild hall yet.' });
      await db.run('UPDATE guilds SET land = 1 WHERE id = $1', [guildId]);

      const quoteSaved = await HALL.saveGuildQuote(leader.id, { quote: '  Welcome home!  ' });
      assert.deepEqual(quoteSaved, { ok: true, text: 'Guild hall message saved.' });
      assert.ok((await db.recentLogs(leader.id, 5)).includes('Updated the guild hall message.'));
      const hallAfterQuote = (await HALL.view(leader.id)).myGuildHall;
      assert.equal(hallAfterQuote.quote, 'Welcome home!');
      const hallGuildRow = await db.get('SELECT * FROM hall_guild WHERE guild_id = $1', [guildId]);
      assert.equal(hallGuildRow.quote, 'Welcome home!');
      assert.ok(hallGuildRow.updated > 0);
      res = await callRoute(hallApp, 'POST /api/hall/guild/quote', member.id, { body: { quote: 'nope' } });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.error, 'Only the guild leader can change the guild hall message.');
      res = await callRoute(hallApp, 'POST /api/hall/guild/quote', leader.id, { body: { quote: 'Route message' } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.text, 'Guild hall message saved.');
      assert.equal(res.body.view.myGuildHall.quote, 'Route message');
      console.log('ok: hall saveGuildQuote() checks guild, leader and land rules, saves the quote and logs');

      assert.deepEqual(await HALL.signGuestbook(outsider.id, { targetType: 'guild', name: guildName, message: 'hi' }), { error: 'Only members of that guild can sign its hall guestbook.' });
      assert.deepEqual(await HALL.signGuestbook(member.id, { targetType: 'guild', name: `NoSuchGuild${tag}`, message: 'hi' }), { error: 'No guild has that name.' });
      const guildSign1 = await HALL.signGuestbook(member.id, { targetType: 'guild', name: guildName.toLowerCase(), message: 'Guild hello' });
      assert.equal(guildSign1.ok, true);
      assert.equal(guildSign1.text, 'Guestbook signed.');
      assert.equal(guildSign1.home, null);
      assert.equal(typeof guildSign1.id, 'number');
      assert.ok((await db.recentLogs(member.id, 5)).includes('Signed a guild hall guestbook.'));
      const guildCooldown = await HALL.signGuestbook(member.id, { targetType: 'guild', name: guildName, message: 'Again' });
      assert.match(guildCooldown.error, /^You just signed this guestbook\. Wait \d+ seconds before you sign again\.$/);
      const guildSign2 = await HALL.signGuestbook(leader.id, { targetType: 'guild', name: guildName, message: 'Leader note' });
      assert.equal(guildSign2.ok, true);
      let guildGuestbook = (await HALL.view(leader.id)).myGuildHall.guestbook;
      assert.deepEqual(guildGuestbook.map((e) => e.authorName), [leader.username, member.username]);
      assert.equal(guildGuestbook[1].message, 'Guild hello');

      assert.deepEqual(await HALL.deleteEntry(member.id, { id: guildSign2.id }), { error: 'You cannot delete that guestbook entry.' });
      const guildDeleteMember = await HALL.deleteEntry(leader.id, { id: guildSign1.id });
      assert.equal(guildDeleteMember.ok, true);
      assert.equal(guildDeleteMember.text, 'Guestbook entry removed.');
      assert.equal(guildDeleteMember.home, null);
      guildGuestbook = (await HALL.view(leader.id)).myGuildHall.guestbook;
      assert.deepEqual(guildGuestbook.map((e) => e.authorName), [leader.username]);
      const guildDeleteOwn = await HALL.deleteEntry(leader.id, { id: guildSign2.id });
      assert.equal(guildDeleteOwn.ok, true);
      assert.deepEqual((await HALL.view(leader.id)).myGuildHall.guestbook, []);
      console.log('ok: hall guild guestbook checks membership, cooldown, case-insensitive name and leader/author deletes');

      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }

  for (const table of TABLES) {
    const after = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;
    assert.equal(after, baseline[table], `${table} count changed after rollback`);
  }
  for (const id of createdUsers) {
    assert.equal(await db.get('SELECT 1 FROM users WHERE id = $1', [id]), undefined);
  }
  for (const id of createdGuilds) {
    assert.equal(await db.get('SELECT 1 FROM guilds WHERE id = $1', [id]), undefined);
  }
  for (const id of matchIds) {
    assert.equal(await db.get('SELECT 1 FROM pvp_matches WHERE id = $1', [id]), undefined);
  }
  console.log('ok: rolled back; all table counts are unchanged');
  console.log('pg-pvp-hall: all checks passed');
  await db.close();
})().catch(async (error) => {
  console.error('pg-pvp-hall: FAILED');
  console.error(error);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
