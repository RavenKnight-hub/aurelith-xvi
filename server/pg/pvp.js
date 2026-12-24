'use strict';
// Async Postgres port of server/pvp.js. The SQLite module stays in server/.
// PvP Battlefield: small fixed-stat team battles with their own queue,
// matchmaking, round rules and reward track. Matches use real players only.
// Gear, level and passives do not change PvP combat power, so every fighter
// enters on equal terms.
const { get, all, run, transaction, getChar, log, now } = require('./db');

const TEAM_SIZE = 3;
const MATCH_SIZE = TEAM_SIZE * 2;
const MAX_HP = 100;
const MAX_ROUNDS = 8;
const ROUND_MS = Math.max(100, Number(process.env.PVP_ROUND_MS) || 15000);
const DAILY_REWARD_CAP = 3;
const ACTIONS = ['strike', 'guard', 'focus'];
const REWARDS = {
  win: { crowns: 180, marks: 2 },
  loss: { crowns: 50, marks: 1 },
  draw: { crowns: 90, marks: 1 },
};
const TEAM_LABEL = { dawn: 'Dawn', dusk: 'Dusk' };

const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

function dayKey(at = now()) { return new Date(at).toISOString().slice(0, 10); }

async function usernameOf(userId) {
  const u = await get('SELECT username FROM users WHERE id = $1', [userId]);
  return u ? u.username : 'Adventurer';
}

async function ensureRecord(userId) {
  const name = await usernameOf(userId);
  await run(
    'INSERT INTO pvp_records (user_id, username, updated) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO NOTHING',
    [userId, name, now()],
  );
  return get('SELECT * FROM pvp_records WHERE user_id = $1', [userId]);
}

function recordView(row) {
  return {
    username: row.username,
    wins: row.wins || 0,
    losses: row.losses || 0,
    draws: row.draws || 0,
    played: (row.wins || 0) + (row.losses || 0) + (row.draws || 0),
    marks: row.marks || 0,
    crowns: row.crowns || 0,
    lastResult: row.last_result || '',
    lastReward: parse(row.last_reward, null),
  };
}

async function dailyUsed(userId, at = now()) {
  const row = await get('SELECT matches FROM pvp_daily WHERE user_id = $1 AND day_key = $2', [userId, dayKey(at)]);
  return row ? row.matches : 0;
}

async function openMatchFor(userId) {
  return get(`SELECT m.* FROM pvp_matches m
    JOIN pvp_participants p ON p.match_id = m.id
    WHERE p.user_id = $1 AND m.status = 'open' ORDER BY m.id DESC LIMIT 1`, [userId]);
}

async function participantsOf(matchId) {
  return all('SELECT * FROM pvp_participants WHERE match_id = $1 ORDER BY team, slot, id', [matchId]);
}

/* ------------------------------------------------------------------ matchmaking */
async function createMatch(players, at) {
  const teams = { dawn: [], dusk: [] };
  players.forEach((p, i) => {
    const team = i % 2 === 0 ? 'dawn' : 'dusk';
    teams[team].push({ userId: p.user_id, username: p.username, isAi: 0 });
  });
  const cinfo = await run(
    `INSERT INTO pvp_matches (status, round, round_started, created, log) VALUES ('open', 1, $1, $2, $3) RETURNING id`,
    [at, at, JSON.stringify([`The battlefield opens: ${TEAM_LABEL.dawn} against ${TEAM_LABEL.dusk}. Fixed stats apply to all fighters.`])],
  );
  const matchId = Number(cinfo.lastInsertRowid);
  for (const team of ['dawn', 'dusk']) {
    for (let i = 0; i < teams[team].length; i++) {
      const p = teams[team][i];
      await run(
        `INSERT INTO pvp_participants
         (match_id, user_id, username, team, slot, is_ai, hp, max_hp) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [matchId, p.userId, p.username, team, i + 1, p.isAi, MAX_HP, MAX_HP],
      );
    }
  }
  for (const p of players) {
    await run('DELETE FROM pvp_queue WHERE user_id = $1', [p.user_id]);
  }
  return matchId;
}

async function matchmake(at = now()) {
  return transaction(async () => {
    // Lock the queued rows so two joins cannot build a match from the same queue.
    const queue = await all('SELECT * FROM pvp_queue ORDER BY joined ASC, user_id ASC FOR UPDATE');
    if (queue.length < MATCH_SIZE) return;
    await createMatch(queue.slice(0, MATCH_SIZE), at);
  });
}

/* ------------------------------------------------------------------ round logic */
async function resolveRound(matchId, forced = false) {
  return transaction(async () => {
    const match = await get('SELECT * FROM pvp_matches WHERE id = $1 FOR UPDATE', [matchId]);
    if (!match || match.status !== 'open') return { resolved: false, finished: false };
    const parts = await participantsOf(matchId);
    const humans = parts.filter((p) => p.user_id && p.hp > 0);
    if (!forced && humans.length && !humans.every((p) => p.acted)) return { resolved: false, finished: false };

    const acts = new Map();
    for (const p of parts) {
      if (p.hp <= 0) { acts.set(p.id, null); continue; }
      acts.set(p.id, ACTIONS.includes(p.action) ? p.action : 'strike');
    }

    const damage = new Map(parts.map((p) => [p.id, 0]));
    const dealt = new Map(parts.map((p) => [p.id, 0]));
    const focusedNow = new Map(parts.map((p) => [p.id, !!p.focused]));
    const lines = [];

    for (const p of parts) {
      if (p.hp <= 0) continue;
      const act = acts.get(p.id);
      const enemies = parts.filter((e) => e.team !== p.team && e.hp > 0);
      if (!enemies.length) continue;
      if (act === 'guard') {
        const target = enemies[randInt(0, enemies.length - 1)];
        const chip = randInt(3, 6);
        damage.set(target.id, (damage.get(target.id) || 0) + chip);
        dealt.set(p.id, (dealt.get(p.id) || 0) + chip);
        lines.push(`${p.username} takes a guard stance and counters ${target.username} for ${chip}.`);
      } else if (act === 'focus') {
        focusedNow.set(p.id, true);
        lines.push(`${p.username} focuses and builds power for the next strike.`);
      } else {
        const target = enemies[randInt(0, enemies.length - 1)];
        let hit = randInt(18, 26);
        if (focusedNow.get(p.id)) {
          hit = Math.round(hit * 1.55);
          focusedNow.set(p.id, false);
        }
        if (acts.get(target.id) === 'guard') hit = Math.max(1, Math.round(hit * 0.35));
        damage.set(target.id, (damage.get(target.id) || 0) + hit);
        dealt.set(p.id, (dealt.get(p.id) || 0) + hit);
        lines.push(`${p.username} strikes ${target.username} for ${hit}.`);
      }
    }

    const roundNo = match.round;
    for (const p of parts) {
      const taken = damage.get(p.id) || 0;
      const hp = Math.max(0, p.hp - taken);
      const did = dealt.get(p.id) || 0;
      await run(
        'UPDATE pvp_participants SET hp = $1, action = NULL, acted = 0, focused = $2, damage_done = damage_done + $3 WHERE id = $4',
        [hp, focusedNow.get(p.id) ? 1 : 0, did, p.id],
      );
      p.hp = hp;
      p.damage_done = (p.damage_done || 0) + did;
    }

    const existingLog = parse(match.log, []);
    const nextLog = [...existingLog, `— Round ${roundNo} —`, ...lines];
    const dawnAlive = parts.filter((p) => p.team === 'dawn' && p.hp > 0);
    const duskAlive = parts.filter((p) => p.team === 'dusk' && p.hp > 0);
    const nextRound = roundNo + 1;
    let winner = null;
    if (!dawnAlive.length || !duskAlive.length || nextRound > MAX_ROUNDS) {
      const dawnHp = parts.filter((p) => p.team === 'dawn').reduce((a, p) => a + p.hp, 0);
      const duskHp = parts.filter((p) => p.team === 'dusk').reduce((a, p) => a + p.hp, 0);
      const dawnDmg = parts.filter((p) => p.team === 'dawn').reduce((a, p) => a + (p.damage_done || 0), 0);
      const duskDmg = parts.filter((p) => p.team === 'dusk').reduce((a, p) => a + (p.damage_done || 0), 0);
      if (dawnHp > duskHp || (dawnHp === duskHp && dawnDmg > duskDmg)) winner = 'dawn';
      else if (duskHp > dawnHp || (duskHp === dawnHp && duskDmg > dawnDmg)) winner = 'dusk';
      else winner = 'draw';
    }
    if (winner) {
      const finalLine = winner === 'draw'
        ? 'The battle ends in a draw.'
        : `${TEAM_LABEL[winner]} wins the battle.`;
      nextLog.push(finalLine);
      await run(
        'UPDATE pvp_matches SET status = $1, round = $2, round_started = $3, finished = $4, winner = $5, log = $6 WHERE id = $7',
        ['done', nextRound, now(), now(), winner, JSON.stringify(nextLog.slice(-80)), matchId],
      );
      await finishMatch(matchId, winner);
      return { resolved: true, finished: true };
    }
    await run(
      'UPDATE pvp_matches SET round = $1, round_started = $2, log = $3 WHERE id = $4',
      [nextRound, now(), JSON.stringify(nextLog.slice(-80)), matchId],
    );
    return { resolved: true, finished: false };
  });
}

async function grantReward(userId, result) {
  const base = REWARDS[result] || REWARDS.loss;
  const day = dayKey();
  let row = await get('SELECT * FROM pvp_daily WHERE user_id = $1 AND day_key = $2', [userId, day]);
  if (!row) {
    await run('INSERT INTO pvp_daily (user_id, day_key, matches) VALUES ($1,$2,0) ON CONFLICT (user_id, day_key) DO NOTHING', [userId, day]);
    row = await get('SELECT * FROM pvp_daily WHERE user_id = $1 AND day_key = $2', [userId, day]);
  }
  if (row.matches >= DAILY_REWARD_CAP) {
    return { capped: true, crowns: 0, marks: 0, cap: DAILY_REWARD_CAP };
  }
  await run('UPDATE pvp_daily SET matches = matches + 1 WHERE user_id = $1 AND day_key = $2', [userId, day]);
  await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [base.crowns, userId]);
  if (base.marks) {
    await run(
      `INSERT INTO pvp_records (user_id, username, marks, crowns, updated) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET marks = pvp_records.marks + excluded.marks,
         crowns = pvp_records.crowns + excluded.crowns, updated = excluded.updated`,
      [userId, await usernameOf(userId), base.marks, base.crowns, now()],
    );
  }
  return { capped: false, crowns: base.crowns, marks: base.marks, cap: DAILY_REWARD_CAP };
}

async function finishMatch(matchId, winner) {
  await run(
    "UPDATE pvp_matches SET status = 'done', finished = $1, winner = $2 WHERE id = $3 AND status = 'open'",
    [now(), winner, matchId],
  );
  // The caller already marked the match done in the same transaction, so treat
  // any finished match with no rewards yet as the one to settle.
  const match = await get('SELECT * FROM pvp_matches WHERE id = $1', [matchId]);
  if (!match) return;
  const parts = await participantsOf(matchId);
  return transaction(async () => {
    for (const p of parts) {
      if (!p.user_id) continue;
      const result = winner === 'draw' ? 'draw' : (p.team === winner ? 'win' : 'loss');
      await ensureRecord(p.user_id);
      // Guard against settling the same participant twice.
      const marker = await get('SELECT last_result FROM pvp_records WHERE user_id = $1', [p.user_id]);
      if (marker && marker.last_result === `settled:${matchId}`) continue;
      const reward = await grantReward(p.user_id, result);
      await run(
        `UPDATE pvp_records SET username = $1,
          wins = wins + $2, losses = losses + $3, draws = draws + $4,
          last_result = $5, last_reward = $6, updated = $7 WHERE user_id = $8`,
        [
          await usernameOf(p.user_id), result === 'win' ? 1 : 0, result === 'loss' ? 1 : 0, result === 'draw' ? 1 : 0,
          `settled:${matchId}`, JSON.stringify({ ...reward, result }), now(), p.user_id,
        ],
      );
      const text = reward.capped
        ? `PvP battlefield: ${result}. Daily reward limit reached (${DAILY_REWARD_CAP} matches).`
        : `PvP battlefield: ${result}. You earn ${reward.crowns} Crowns and ${reward.marks} PvP Mark${reward.marks === 1 ? '' : 's'}.`;
      await log(p.user_id, text);
    }
  });
}

function settleRewardView(record, matchId) {
  const reward = parse(record.last_reward, null);
  if (record.last_result === `settled:${matchId}`) return reward;
  return null;
}

let tickChain = Promise.resolve();
let ticking = false;

async function tickNow(at = now()) {
  await matchmake(at);
  const open = await all("SELECT id, round_started, status FROM pvp_matches WHERE status = 'open'");
  for (const m of open) {
    const parts = await participantsOf(m.id);
    const humans = parts.filter((p) => p.user_id && p.hp > 0);
    const allActed = humans.length > 0 && humans.every((p) => p.acted);
    const timedOut = at - m.round_started >= ROUND_MS;
    const noHumansAlive = humans.length === 0;
    if (allActed || timedOut || noHumansAlive) await resolveRound(m.id, true);
  }
}

// Run tick calls one after another so two ticks cannot resolve the same round.
function tick(at = now()) {
  const run = tickChain.then(() => tickNow(at));
  tickChain = run.catch(() => {});
  return run;
}

/* ------------------------------------------------------------------ views */
async function matchView(match, userId) {
  if (!match) return null;
  const parts = await participantsOf(match.id);
  const mine = parts.find((p) => p.user_id === userId) || null;
  const mapped = parts.map((p) => ({
    id: p.id, username: p.username, team: p.team, teamLabel: TEAM_LABEL[p.team] || p.team,
    slot: p.slot, isAi: !!p.is_ai, hp: p.hp, maxHp: p.max_hp, alive: p.hp > 0,
    you: p.user_id === userId, acted: !!p.acted, focused: !!p.focused, damageDone: p.damage_done || 0,
  }));
  const logLines = parse(match.log, []).slice(-14);
  const rec = mine ? await get('SELECT * FROM pvp_records WHERE user_id = $1', [userId]) : null;
  const reward = rec && match.status === 'done' ? settleRewardView(rec, match.id) : null;
  return {
    id: match.id, status: match.status, round: match.round, maxRounds: MAX_ROUNDS,
    created: match.created, finished: match.finished, winner: match.winner || null,
    winnerLabel: match.winner === 'draw' ? 'Draw' : (TEAM_LABEL[match.winner] || null),
    teamSize: TEAM_SIZE, maxHp: MAX_HP,
    teams: {
      dawn: mapped.filter((p) => p.team === 'dawn'),
      dusk: mapped.filter((p) => p.team === 'dusk'),
    },
    myTeam: mine ? mine.team : null,
    canAct: match.status === 'open' && !!mine && mine.hp > 0 && !mine.acted,
    youActed: !!mine && !!mine.acted,
    youAlive: !!mine && mine.hp > 0,
    log: logLines,
    reward,
    roundEnds: match.status === 'open' ? match.round_started + ROUND_MS : null,
  };
}

async function recentFor(userId) {
  const rows = await all(`SELECT m.*, p.team AS my_team FROM pvp_matches m
    JOIN pvp_participants p ON p.match_id = m.id AND p.user_id = $1
    WHERE m.status = 'done' ORDER BY m.finished DESC, m.id DESC LIMIT 8`, [userId]);
  return rows.map((m) => ({
    id: m.id, winner: m.winner, winnerLabel: m.winner === 'draw' ? 'Draw' : (TEAM_LABEL[m.winner] || m.winner),
    myTeam: m.my_team, myTeamLabel: TEAM_LABEL[m.my_team] || m.my_team,
    result: m.winner === 'draw' ? 'draw' : (m.winner === m.my_team ? 'win' : 'loss'),
    finished: m.finished, rounds: m.round,
  }));
}

async function view(userId) {
  const rec = await ensureRecord(userId);
  const queueRow = await get('SELECT * FROM pvp_queue WHERE user_id = $1', [userId]);
  const queueRows = await all('SELECT user_id, joined FROM pvp_queue ORDER BY joined ASC, user_id ASC');
  const active = await openMatchFor(userId);
  const board = await all(`SELECT username, wins, losses, draws, marks FROM pvp_records
    WHERE wins + losses + draws > 0
    ORDER BY wins DESC, losses ASC, marks DESC, LOWER(username) ASC LIMIT 20`);
  const used = await dailyUsed(userId);
  const lastRow = await get('SELECT * FROM pvp_records WHERE user_id = $1', [userId]);
  const lastReward = parse(lastRow.last_reward, null);
  const lastMatchId = lastRow.last_result && lastRow.last_result.startsWith('settled:') ? Number(lastRow.last_result.slice(8)) : 0;
  return {
    rules: {
      teamSize: TEAM_SIZE, maxHp: MAX_HP, maxRounds: MAX_ROUNDS,
      actions: [
        { id: 'strike', name: 'Strike', desc: `Deal fixed damage (18 to 26) to one enemy fighter.` },
        { id: 'guard', name: 'Guard', desc: 'Cut incoming damage by 65% this round and counter for 3 to 6.' },
        { id: 'focus', name: 'Focus', desc: 'Build power. Your next strike deals 55% more damage.' },
      ],
      fixedStats: true,
      note: 'Real players only. All fighters use the same fixed health and damage. Gear, level, pets and passives do not change PvP power.',
    },
    rewards: {
      win: REWARDS.win, loss: REWARDS.loss, draw: REWARDS.draw,
      dailyCap: DAILY_REWARD_CAP, dailyUsed: used, dailyLeft: Math.max(0, DAILY_REWARD_CAP - used),
    },
    queued: !!queueRow,
    queue: {
      count: queueRows.length,
      position: queueRow ? queueRows.findIndex((q) => q.user_id === userId) + 1 : 0,
      waited: queueRow ? now() - queueRow.joined : 0,
      needed: Math.max(0, MATCH_SIZE - queueRows.length),
      matchSize: MATCH_SIZE,
    },
    match: await matchView(active, userId),
    record: recordView(rec),
    lastResult: lastMatchId ? { matchId: lastMatchId, ...(lastReward || {}) } : null,
    leaderboard: board,
    recent: await recentFor(userId),
  };
}

/* ------------------------------------------------------------------ routes */
let timer = null;

function startTimer() {
  if (timer) return;
  timer = setInterval(() => {
    if (ticking) return;
    ticking = true;
    tick()
      .catch((e) => console.error('PvP tick failed:', e))
      .finally(() => { ticking = false; });
  }, 100);
  if (timer.unref) timer.unref();
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('PvP route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };

  app.get('/api/pvp', auth, safe(async (req, res) => {
    await tick();
    res.json(await view(req.userId));
  }));

  app.post('/api/pvp/queue/join', auth, safe(async (req, res) => {
    const result = await transaction(async () => {
      const char = await getChar(req.userId);
      if (!char) return { error: 'No character.' };
      if (await openMatchFor(req.userId)) return { error: 'You are already in a PvP match.' };
      if (await get('SELECT 1 AS x FROM pvp_queue WHERE user_id = $1', [req.userId])) {
        return { error: 'You are already in the PvP queue.' };
      }
      const info = await run(
        'INSERT INTO pvp_queue (user_id, username, joined) VALUES ($1,$2,$3) ON CONFLICT (user_id) DO NOTHING',
        [req.userId, await usernameOf(req.userId), now()],
      );
      if (!info.changes) return { error: 'You are already in the PvP queue.' };
      return null;
    });
    if (result && result.error) return bad(res, result.error);
    await matchmake();
    const v = await view(req.userId);
    res.json({
      ok: true,
      text: v.match ? 'Match found. The battlefield is ready.' : `You join the PvP queue. ${v.queue.needed} more real player${v.queue.needed === 1 ? '' : 's'} needed for a ${TEAM_SIZE}v${TEAM_SIZE} match.`,
      view: v,
      state: stateFor ? await stateFor(req.userId) : undefined,
    });
  }));

  app.post('/api/pvp/queue/leave', auth, safe(async (req, res) => {
    const info = await run('DELETE FROM pvp_queue WHERE user_id = $1', [req.userId]);
    if (!info.changes) return bad(res, 'You are not in the PvP queue.');
    res.json({ ok: true, text: 'You leave the PvP queue.', view: await view(req.userId) });
  }));

  app.post('/api/pvp/action', auth, safe(async (req, res) => {
    const matchId = parseInt(req.body.matchId, 10);
    const action = clean ? clean(String(req.body.action || ''), 12).toLowerCase() : String(req.body.action || '').toLowerCase();
    if (!ACTIONS.includes(action)) return bad(res, 'Choose Strike, Guard or Focus.');
    const result = await transaction(async () => {
      const match = await get('SELECT * FROM pvp_matches WHERE id = $1', [matchId]);
      if (!match) return { error: 'That PvP match does not exist.' };
      const part = await get(
        'SELECT * FROM pvp_participants WHERE match_id = $1 AND user_id = $2 FOR UPDATE',
        [matchId, req.userId],
      );
      if (!part) return { error: 'You are not in that PvP match.' };
      if (match.status !== 'open') return { error: 'That match has already finished.' };
      if (part.hp <= 0) return { error: 'You are knocked out and cannot act this match.' };
      if (part.acted) return { error: 'You already chose an action this round.' };
      await run('UPDATE pvp_participants SET action = $1, acted = 1 WHERE id = $2', [action, part.id]);
      return null;
    });
    if (result && result.error) return bad(res, result.error);
    const resolved = await resolveRound(matchId);
    const after = await get('SELECT * FROM pvp_matches WHERE id = $1', [matchId]);
    const mv = await matchView(after, req.userId);
    const rec = await get('SELECT * FROM pvp_records WHERE user_id = $1', [req.userId]);
    const reward = rec && after.status === 'done' ? settleRewardView(rec, matchId) : null;
    const text = after.status === 'done'
      ? `${mv.winnerLabel === 'Draw' ? 'The match is a draw.' : `${mv.winnerLabel} wins the match.`}${reward ? (reward.capped ? ' Daily reward limit reached.' : ` Reward: ${reward.crowns} Crowns and ${reward.marks} PvP Marks.`) : ''}`
      : resolved.resolved ? `You chose ${action}. Round ${after.round} begins.` : `You chose ${action}. Waiting for the other fighters.`;
    res.json({
      ok: true, action, resolved: resolved.resolved, text, match: mv, reward,
      view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined,
    });
  }));

  // Keep the queue and round timers moving for players who are not polling.
  // Tests set PVP_DISABLE_TIMER=1 so no timer runs beside their transactions.
  if (process.env.PVP_DISABLE_TIMER !== '1') startTimer();
}

module.exports = {
  register, TEAM_SIZE, MAX_HP, MAX_ROUNDS, ACTIONS, REWARDS, DAILY_REWARD_CAP,
  ROUND_MS, view, tick, matchmake, resolveRound,
};
