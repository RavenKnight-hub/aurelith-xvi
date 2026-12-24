'use strict';
// PvP Battlefield: small fixed-stat team battles with their own queue,
// matchmaking, round rules and reward track. Matches use real players only.
// Gear, level and passives do not change PvP combat power, so every fighter
// enters on equal terms.
const { db, getChar, log, now } = require('./db');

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

db.exec(`
CREATE TABLE IF NOT EXISTS pvp_queue (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  joined INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pvp_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'open',
  round INTEGER NOT NULL DEFAULT 1,
  round_started INTEGER NOT NULL,
  created INTEGER NOT NULL,
  finished INTEGER,
  winner TEXT,
  log TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS pvp_participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL,
  user_id INTEGER,
  username TEXT NOT NULL,
  team TEXT NOT NULL,
  slot INTEGER NOT NULL,
  is_ai INTEGER NOT NULL DEFAULT 0,
  hp INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  action TEXT,
  acted INTEGER NOT NULL DEFAULT 0,
  focused INTEGER NOT NULL DEFAULT 0,
  damage_done INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pvp_participants_match ON pvp_participants (match_id);
CREATE INDEX IF NOT EXISTS pvp_participants_user ON pvp_participants (user_id, match_id);
CREATE TABLE IF NOT EXISTS pvp_records (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  marks INTEGER NOT NULL DEFAULT 0,
  crowns INTEGER NOT NULL DEFAULT 0,
  last_result TEXT NOT NULL DEFAULT '',
  last_reward TEXT NOT NULL DEFAULT '{}',
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pvp_daily (
  user_id INTEGER NOT NULL,
  day_key TEXT NOT NULL,
  matches INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day_key)
);
`);

const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
function dayKey(at = now()) { return new Date(at).toISOString().slice(0, 10); }
function usernameOf(userId) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return u ? u.username : 'Adventurer';
}

function ensureRecord(userId) {
  const name = usernameOf(userId);
  db.prepare(`INSERT OR IGNORE INTO pvp_records (user_id, username, updated) VALUES (?, ?, ?)`)
    .run(userId, name, now());
  return db.prepare('SELECT * FROM pvp_records WHERE user_id = ?').get(userId);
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

function dailyUsed(userId, at = now()) {
  const row = db.prepare('SELECT matches FROM pvp_daily WHERE user_id = ? AND day_key = ?').get(userId, dayKey(at));
  return row ? row.matches : 0;
}

function openMatchFor(userId) {
  return db.prepare(`SELECT m.* FROM pvp_matches m
    JOIN pvp_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND m.status = 'open' ORDER BY m.id DESC LIMIT 1`).get(userId);
}

function participantsOf(matchId) {
  return db.prepare('SELECT * FROM pvp_participants WHERE match_id = ? ORDER BY team, slot, id').all(matchId);
}

/* ------------------------------------------------------------------ matchmaking */
function createMatch(players, at) {
  const teams = { dawn: [], dusk: [] };
  players.forEach((p, i) => {
    const team = i % 2 === 0 ? 'dawn' : 'dusk';
    teams[team].push({ userId: p.user_id, username: p.username, isAi: 0 });
  });
  const cinfo = db.prepare(`INSERT INTO pvp_matches (status, round, round_started, created, log) VALUES ('open', 1, ?, ?, ?)`)
    .run(at, at, JSON.stringify([`The battlefield opens: ${TEAM_LABEL.dawn} against ${TEAM_LABEL.dusk}. Fixed stats apply to all fighters.`]));
  const matchId = Number(cinfo.lastInsertRowid);
  const ins = db.prepare(`INSERT INTO pvp_participants
    (match_id, user_id, username, team, slot, is_ai, hp, max_hp) VALUES (?,?,?,?,?,?,?,?)`);
  for (const team of ['dawn', 'dusk']) {
    teams[team].forEach((p, slot) => {
      ins.run(matchId, p.userId, p.username, team, slot + 1, p.isAi, MAX_HP, MAX_HP);
    });
  }
  const del = db.prepare('DELETE FROM pvp_queue WHERE user_id = ?');
  for (const p of players) del.run(p.user_id);
  return matchId;
}

function matchmake(at = now()) {
  const queue = db.prepare('SELECT * FROM pvp_queue ORDER BY joined ASC, user_id ASC').all();
  if (queue.length < MATCH_SIZE) return;
  createMatch(queue.slice(0, MATCH_SIZE), at);
}

/* ------------------------------------------------------------------ round logic */
function resolveRound(matchId, forced = false) {
  const match = db.prepare('SELECT * FROM pvp_matches WHERE id = ?').get(matchId);
  if (!match || match.status !== 'open') return { resolved: false, finished: false };
  const parts = participantsOf(matchId);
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
    db.prepare('UPDATE pvp_participants SET hp = ?, action = NULL, acted = 0, focused = ?, damage_done = damage_done + ? WHERE id = ?')
      .run(hp, focusedNow.get(p.id) ? 1 : 0, did, p.id);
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
    db.prepare('UPDATE pvp_matches SET status = ?, round = ?, round_started = ?, finished = ?, winner = ?, log = ? WHERE id = ?')
      .run('done', nextRound, now(), now(), winner, JSON.stringify(nextLog.slice(-80)), matchId);
    finishMatch(matchId, winner);
    return { resolved: true, finished: true };
  }
  db.prepare('UPDATE pvp_matches SET round = ?, round_started = ?, log = ? WHERE id = ?')
    .run(nextRound, now(), JSON.stringify(nextLog.slice(-80)), matchId);
  return { resolved: true, finished: false };
}

function grantReward(userId, result) {
  const base = REWARDS[result] || REWARDS.loss;
  const day = dayKey();
  let row = db.prepare('SELECT * FROM pvp_daily WHERE user_id = ? AND day_key = ?').get(userId, day);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO pvp_daily (user_id, day_key, matches) VALUES (?,?,0)').run(userId, day);
    row = db.prepare('SELECT * FROM pvp_daily WHERE user_id = ? AND day_key = ?').get(userId, day);
  }
  if (row.matches >= DAILY_REWARD_CAP) {
    return { capped: true, crowns: 0, marks: 0, cap: DAILY_REWARD_CAP };
  }
  db.prepare('UPDATE pvp_daily SET matches = matches + 1 WHERE user_id = ? AND day_key = ?').run(userId, day);
  db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(base.crowns, userId);
  if (base.marks) {
    db.prepare(`INSERT INTO pvp_records (user_id, username, marks, crowns, updated) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET marks = marks + excluded.marks, crowns = crowns + excluded.crowns, updated = excluded.updated`)
      .run(userId, usernameOf(userId), base.marks, base.crowns, now());
  }
  return { capped: false, crowns: base.crowns, marks: base.marks, cap: DAILY_REWARD_CAP };
}

function finishMatch(matchId, winner) {
  const info = db.prepare("UPDATE pvp_matches SET status = 'done', finished = ?, winner = ? WHERE id = ? AND status = 'open'")
    .run(now(), winner, matchId);
  // The caller already marked the match done in the same tick, so treat any
  // finished match with no rewards yet as the one to settle.
  const match = db.prepare('SELECT * FROM pvp_matches WHERE id = ?').get(matchId);
  if (!match) return;
  const parts = participantsOf(matchId);
  const settle = db.transaction(() => {
    for (const p of parts) {
      if (!p.user_id) continue;
      const result = winner === 'draw' ? 'draw' : (p.team === winner ? 'win' : 'loss');
      ensureRecord(p.user_id);
      // Guard against settling the same participant twice.
      const marker = db.prepare("SELECT last_result FROM pvp_records WHERE user_id = ?").get(p.user_id);
      if (marker && marker.last_result === `settled:${matchId}`) continue;
      const reward = grantReward(p.user_id, result);
      db.prepare(`UPDATE pvp_records SET username = ?,
        wins = wins + ?, losses = losses + ?, draws = draws + ?,
        last_result = ?, last_reward = ?, updated = ? WHERE user_id = ?`)
        .run(usernameOf(p.user_id), result === 'win' ? 1 : 0, result === 'loss' ? 1 : 0, result === 'draw' ? 1 : 0,
          `settled:${matchId}`, JSON.stringify({ ...reward, result }), now(), p.user_id);
      const text = reward.capped
        ? `PvP battlefield: ${result}. Daily reward limit reached (${DAILY_REWARD_CAP} matches).`
        : `PvP battlefield: ${result}. You earn ${reward.crowns} Crowns and ${reward.marks} PvP Mark${reward.marks === 1 ? '' : 's'}.`;
      log(p.user_id, text);
    }
  });
  settle();
}

function settleRewardView(record, matchId) {
  const reward = parse(record.last_reward, null);
  if (record.last_result === `settled:${matchId}`) return reward;
  return null;
}

function tick(at = now()) {
  matchmake(at);
  const open = db.prepare("SELECT id, round_started, status FROM pvp_matches WHERE status = 'open'").all();
  for (const m of open) {
    const parts = participantsOf(m.id);
    const humans = parts.filter((p) => p.user_id && p.hp > 0);
    const allActed = humans.length > 0 && humans.every((p) => p.acted);
    const timedOut = at - m.round_started >= ROUND_MS;
    const noHumansAlive = humans.length === 0;
    if (allActed || timedOut || noHumansAlive) resolveRound(m.id, true);
  }
}

/* ------------------------------------------------------------------ views */
function matchView(match, userId) {
  if (!match) return null;
  const parts = participantsOf(match.id);
  const mine = parts.find((p) => p.user_id === userId) || null;
  const mapped = parts.map((p) => ({
    id: p.id, username: p.username, team: p.team, teamLabel: TEAM_LABEL[p.team] || p.team,
    slot: p.slot, isAi: !!p.is_ai, hp: p.hp, maxHp: p.max_hp, alive: p.hp > 0,
    you: p.user_id === userId, acted: !!p.acted, focused: !!p.focused, damageDone: p.damage_done || 0,
  }));
  const logLines = parse(match.log, []).slice(-14);
  const rec = mine ? db.prepare('SELECT * FROM pvp_records WHERE user_id = ?').get(userId) : null;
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

function recentFor(userId) {
  const rows = db.prepare(`SELECT m.*, p.team AS my_team FROM pvp_matches m
    JOIN pvp_participants p ON p.match_id = m.id AND p.user_id = ?
    WHERE m.status = 'done' ORDER BY m.finished DESC, m.id DESC LIMIT 8`).all(userId);
  return rows.map((m) => ({
    id: m.id, winner: m.winner, winnerLabel: m.winner === 'draw' ? 'Draw' : (TEAM_LABEL[m.winner] || m.winner),
    myTeam: m.my_team, myTeamLabel: TEAM_LABEL[m.my_team] || m.my_team,
    result: m.winner === 'draw' ? 'draw' : (m.winner === m.my_team ? 'win' : 'loss'),
    finished: m.finished, rounds: m.round,
  }));
}

function view(userId) {
  const rec = ensureRecord(userId);
  const queueRow = db.prepare('SELECT * FROM pvp_queue WHERE user_id = ?').get(userId);
  const queueRows = db.prepare('SELECT user_id, joined FROM pvp_queue ORDER BY joined ASC, user_id ASC').all();
  const active = openMatchFor(userId);
  const board = db.prepare(`SELECT username, wins, losses, draws, marks FROM pvp_records
    WHERE wins + losses + draws > 0 ORDER BY wins DESC, losses ASC, marks DESC, username COLLATE NOCASE ASC LIMIT 20`).all();
  const used = dailyUsed(userId);
  const lastRow = db.prepare('SELECT * FROM pvp_records WHERE user_id = ?').get(userId);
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
    match: matchView(active, userId),
    record: recordView(rec),
    lastResult: lastMatchId ? { matchId: lastMatchId, ...(lastReward || {}) } : null,
    leaderboard: board,
    recent: recentFor(userId),
  };
}

/* ------------------------------------------------------------------ routes */
function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('PvP route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };

  app.get('/api/pvp', auth, safe((req, res) => {
    tick();
    res.json(view(req.userId));
  }));

  app.post('/api/pvp/queue/join', auth, safe((req, res) => {
    const char = getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    if (openMatchFor(req.userId)) return bad(res, 'You are already in a PvP match.');
    if (db.prepare('SELECT 1 FROM pvp_queue WHERE user_id = ?').get(req.userId)) return bad(res, 'You are already in the PvP queue.');
    db.prepare('INSERT INTO pvp_queue (user_id, username, joined) VALUES (?,?,?)').run(req.userId, usernameOf(req.userId), now());
    matchmake();
    const v = view(req.userId);
    res.json({
      ok: true, text: v.match ? 'Match found. The battlefield is ready.' : `You join the PvP queue. ${v.queue.needed} more real player${v.queue.needed === 1 ? '' : 's'} needed for a ${TEAM_SIZE}v${TEAM_SIZE} match.`,
      view: v, state: stateFor ? stateFor(req.userId) : undefined,
    });
  }));

  app.post('/api/pvp/queue/leave', auth, safe((req, res) => {
    const info = db.prepare('DELETE FROM pvp_queue WHERE user_id = ?').run(req.userId);
    if (!info.changes) return bad(res, 'You are not in the PvP queue.');
    res.json({ ok: true, text: 'You leave the PvP queue.', view: view(req.userId) });
  }));

  app.post('/api/pvp/action', auth, safe((req, res) => {
    const matchId = parseInt(req.body.matchId, 10);
    const action = clean ? clean(String(req.body.action || ''), 12).toLowerCase() : String(req.body.action || '').toLowerCase();
    if (!ACTIONS.includes(action)) return bad(res, 'Choose Strike, Guard or Focus.');
    const match = db.prepare('SELECT * FROM pvp_matches WHERE id = ?').get(matchId);
    if (!match) return bad(res, 'That PvP match does not exist.');
    const part = db.prepare('SELECT * FROM pvp_participants WHERE match_id = ? AND user_id = ?').get(matchId, req.userId);
    if (!part) return bad(res, 'You are not in that PvP match.');
    if (match.status !== 'open') return bad(res, 'That match has already finished.');
    if (part.hp <= 0) return bad(res, 'You are knocked out and cannot act this match.');
    if (part.acted) return bad(res, 'You already chose an action this round.');
    db.prepare('UPDATE pvp_participants SET action = ?, acted = 1 WHERE id = ?').run(action, part.id);
    const resolved = resolveRound(matchId);
    const after = db.prepare('SELECT * FROM pvp_matches WHERE id = ?').get(matchId);
    const mv = matchView(after, req.userId);
    const rec = db.prepare('SELECT * FROM pvp_records WHERE user_id = ?').get(req.userId);
    const reward = rec && after.status === 'done' ? settleRewardView(rec, matchId) : null;
    const text = after.status === 'done'
      ? `${mv.winnerLabel === 'Draw' ? 'The match is a draw.' : `${mv.winnerLabel} wins the match.`}${reward ? (reward.capped ? ' Daily reward limit reached.' : ` Reward: ${reward.crowns} Crowns and ${reward.marks} PvP Marks.`) : ''}`
      : resolved.resolved ? `You chose ${action}. Round ${after.round} begins.` : `You chose ${action}. Waiting for the other fighters.`;
    res.json({
      ok: true, action, resolved: resolved.resolved, text, match: mv, reward,
      view: view(req.userId), state: stateFor ? stateFor(req.userId) : undefined,
    });
  }));
}

// Keep the queue and round timers moving for players who are not polling.
const timer = setInterval(() => {
  try { tick(); } catch (e) { console.error('PvP tick failed:', e); }
}, 100);
if (timer.unref) timer.unref();

module.exports = {
  register, TEAM_SIZE, MAX_HP, MAX_ROUNDS, ACTIONS, REWARDS, DAILY_REWARD_CAP,
  ROUND_MS, view, tick, matchmake, resolveRound,
};
