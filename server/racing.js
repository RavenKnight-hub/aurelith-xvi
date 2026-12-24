'use strict';
// Mount racing: timed courses tied to world areas, owned mounts and small
// Crowns and Gil prizes that reuse the casino reward loop. Six real players
// queue for a course, then race together when the queue is full.
const { db, getChar, log, now } = require('./db');
const seed = require('./seed');
const G = require('./game');
const MOUNTS = require('./mounts');
const MD = require('./mountdata');
const fmt = G.fmt;

const RACE_SIZE = 6;

db.exec(`
CREATE TABLE IF NOT EXISTS race_queue (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  course_id TEXT NOT NULL,
  mount_key TEXT NOT NULL,
  joined INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS race_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id TEXT NOT NULL,
  course_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  started INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  duration INTEGER NOT NULL,
  created INTEGER NOT NULL,
  finished INTEGER
);
CREATE TABLE IF NOT EXISTS race_participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  mount_key TEXT NOT NULL,
  mount_name TEXT NOT NULL,
  finish_ms INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  score INTEGER,
  rank TEXT,
  placement INTEGER,
  reward_gold INTEGER NOT NULL DEFAULT 0,
  reward_gil INTEGER NOT NULL DEFAULT 0,
  finished INTEGER
);
CREATE INDEX IF NOT EXISTS race_participants_match ON race_participants (match_id);
CREATE INDEX IF NOT EXISTS race_participants_user ON race_participants (user_id, match_id);
CREATE TABLE IF NOT EXISTS race_bests (
  user_id INTEGER NOT NULL,
  course_id TEXT NOT NULL,
  best_ms INTEGER NOT NULL,
  best_score INTEGER NOT NULL,
  best_mount TEXT NOT NULL DEFAULT '',
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, course_id)
);
`);

// A test override is optional. Without one, races use the course base time.
const ENV_DURATION = Math.max(0, parseInt(process.env.RACE_DURATION_MS, 10) || 0);

const COURSE_DEFS = [
  { id: 'meadow_sprint', areaId: 1, name: 'Meadow Sprint', desc: 'A fast gallop around the quiet farm tracks of Green Meadows.', entryFee: 50, baseMs: 10000, prize: 180, difficulty: 1, reqLevel: 1 },
  { id: 'goblin_dash', areaId: 3, name: 'Goblin Caves Dash', desc: 'A tight lantern-lit run through the Goblin Caves tunnels.', entryFee: 100, baseMs: 13000, prize: 320, difficulty: 2, reqLevel: 5 },
  { id: 'ashen_run', areaId: 5, name: 'Ashen Run', desc: 'A hard ride across the hot dust of the Ashen Wastes.', entryFee: 250, baseMs: 16000, prize: 700, difficulty: 3, reqLevel: 10 },
  { id: 'riverside_circuit', areaId: 4, name: 'Riverside Circuit', desc: 'A wet circuit along the broken bridges of Riverside Ruins.', entryFee: 500, baseMs: 19000, prize: 1300, difficulty: 4, reqLevel: 15 },
  { id: 'crystal_rush', areaId: 11, name: 'Crystal Caverns Rush', desc: 'A winding rush through the bright, strange floors of the caverns.', entryFee: 1000, baseMs: 22000, prize: 2600, difficulty: 5, reqLevel: 25 },
  { id: 'spire_ascent', areaId: 16, name: 'Celestial Spire Ascent', desc: 'A long climb up pale stone above the weather.', entryFee: 2500, baseMs: 26000, prize: 6000, difficulty: 6, reqLevel: 40 },
];

const AREA_BY_ID = Object.fromEntries(seed.AREAS.map((a) => [a.id, a]));
const COURSES = COURSE_DEFS.map((c) => ({
  ...c,
  areaName: AREA_BY_ID[c.areaId]?.name || 'Unknown area',
}));
const COURSE_BY_ID = Object.fromEntries(COURSES.map((c) => [c.id, c]));

const RARITY_SPEED = {
  common: 1.00, uncommon: 1.04, rare: 1.08, highrare: 1.12,
  epic: 1.16, legendary: 1.20, mythic: 1.25, celestial: 1.32,
};

function usernameOf(userId) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return u ? u.username : 'Adventurer';
}

function durationFor(course) {
  return ENV_DURATION || course.baseMs;
}

function mountSpeed(mountKey) {
  const m = MD.BY_KEY[mountKey];
  if (!m) return 1;
  const base = RARITY_SPEED[m.rarity] || 1;
  let bonus = 0;
  for (const eff of (m.effects || [])) {
    if (eff.key === 'attack') bonus += Math.min(0.03, eff.value * 0.0006);
    else if (eff.key === 'exp' || eff.key === 'gold') bonus += Math.min(0.02, eff.value * 0.0003);
  }
  return Math.round((base + bonus) * 1000) / 1000;
}

function ownedMounts(userId) {
  const char = getChar(userId);
  return MOUNTS.ownedKeys(userId).map((key) => {
    const m = MD.BY_KEY[key];
    if (!m) return null;
    const speed = mountSpeed(key);
    return {
      key, name: m.displayName, rarity: m.rarity, rarityName: m.rarityName, rarityColor: m.rarityColor,
      effectText: m.effectText, speed, speedPct: Math.round((speed - 1) * 100),
      active: !!(char && char.mount === key),
    };
  }).filter(Boolean);
}

function bestFor(userId, courseId) {
  const row = db.prepare('SELECT * FROM race_bests WHERE user_id = ? AND course_id = ?').get(userId, courseId);
  if (!row) return null;
  const mount = MD.BY_KEY[row.best_mount];
  return {
    bestMs: row.best_ms, bestScore: row.best_score,
    mountKey: row.best_mount, mountName: mount ? mount.displayName : row.best_mount,
    updated: row.updated,
  };
}

/* ------------------------------------------------------------------ queue */
function queueRows() {
  return db.prepare('SELECT * FROM race_queue ORDER BY joined ASC, user_id ASC').all();
}

function openRaceFor(userId) {
  return db.prepare(`SELECT m.* FROM race_matches m
    JOIN race_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND m.status = 'running' ORDER BY m.id DESC LIMIT 1`).get(userId);
}

function lastRaceFor(userId) {
  return db.prepare(`SELECT m.* FROM race_matches m
    JOIN race_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND m.status = 'done' ORDER BY m.finished DESC, m.id DESC LIMIT 1`).get(userId);
}

function createRace(entries, course, at) {
  const base = durationFor(course);
  const racers = entries.map((e) => {
    const speed = mountSpeed(e.mount_key);
    const swing = 0.94 + Math.random() * 0.12;
    const finishMs = Math.max(1, Math.round(base * (1 - (speed - 1) * 0.55) * swing));
    const ratio = finishMs / base;
    const rank = ratio <= 0.9 ? 'S' : ratio <= 1.0 ? 'A' : ratio <= 1.08 ? 'B' : 'C';
    const score = Math.max(1, Math.round(1000 * (base / finishMs) * (0.9 + speed * 0.1)));
    const goldBase = course.prize * Math.max(0.5, 0.62 + (1 - ratio) * 0.6);
    const rewardGold = Math.max(5, Math.round(goldBase));
    const rewardGil = Math.random() < 0.25 ? 1 + course.difficulty : 0;
    return { ...e, finishMs, rank, score, rewardGold, rewardGil };
  });
  const raceDuration = Math.max(base, ...racers.map((r) => r.finishMs));
  const ends = at + raceDuration;
  const matchId = db.transaction(() => {
    const info = db.prepare(`INSERT INTO race_matches
      (course_id, course_name, status, started, ends, duration, created)
      VALUES (?,?,?,?,?,?,?)`)
      .run(course.id, course.name, 'running', at, ends, raceDuration, at);
    const id = Number(info.lastInsertRowid);
    const ins = db.prepare(`INSERT INTO race_participants
      (match_id, user_id, username, mount_key, mount_name, finish_ms, status, score, rank, reward_gold, reward_gil)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of racers) {
      const m = MD.BY_KEY[r.mount_key];
      ins.run(id, r.user_id, r.username, r.mount_key, m ? m.displayName : r.mount_key,
        r.finishMs, 'running', r.score, r.rank, r.rewardGold, r.rewardGil);
      db.prepare('DELETE FROM race_queue WHERE user_id = ?').run(r.user_id);
    }
    return id;
  })();
  return { id: matchId, course, total: racers.length };
}

function matchmake(at = now()) {
  const rows = queueRows();
  const byCourse = new Map();
  for (const row of rows) {
    if (!byCourse.has(row.course_id)) byCourse.set(row.course_id, []);
    byCourse.get(row.course_id).push(row);
  }
  const created = [];
  for (const [courseId, entries] of byCourse) {
    const course = COURSE_BY_ID[courseId];
    if (!course) {
      for (const e of entries) db.prepare('DELETE FROM race_queue WHERE user_id = ?').run(e.user_id);
      continue;
    }
    while (entries.length >= RACE_SIZE) {
      const group = entries.splice(0, RACE_SIZE);
      created.push(createRace(group, course, at));
    }
  }
  return created;
}

/* ------------------------------------------------------------------ finish */
function settleRace(match, at) {
  const changed = db.prepare("UPDATE race_matches SET status = 'done', finished = ? WHERE id = ? AND status = 'running'")
    .run(at, match.id);
  if (!changed.changes) return { settled: false };
  const course = COURSE_BY_ID[match.course_id];
  const parts = db.prepare('SELECT * FROM race_participants WHERE match_id = ? ORDER BY finish_ms ASC, id ASC').all(match.id);
  const settle = db.transaction(() => {
    let place = 1;
    for (const p of parts) {
      const placement = place++;
      db.prepare("UPDATE race_participants SET status = 'done', placement = ?, finished = ? WHERE id = ?")
        .run(placement, at, p.id);
      const char = getChar(p.user_id);
      if (char) {
        db.prepare('UPDATE chars SET gold = gold + ?, tokens = tokens + ? WHERE user_id = ?')
          .run(p.reward_gold, p.reward_gil, p.user_id);
        if (course) G.addExp(char, Math.max(5, Math.round(course.difficulty * 20 + (p.score || 0) / 20)));
      }
      const previous = bestFor(p.user_id, match.course_id);
      if (!previous || p.finish_ms < previous.bestMs) {
        db.prepare(`INSERT INTO race_bests (user_id, course_id, best_ms, best_score, best_mount, updated)
          VALUES (?,?,?,?,?,?)
          ON CONFLICT(user_id, course_id) DO UPDATE SET best_ms = excluded.best_ms, best_score = excluded.best_score,
            best_mount = excluded.best_mount, updated = excluded.updated`)
          .run(p.user_id, match.course_id, p.finish_ms, p.score || 0, p.mount_key, at);
      }
      const mount = MD.BY_KEY[p.mount_key];
      const text = `${mount ? mount.displayName : p.mount_name} finished ${match.course_name} in ${(p.finish_ms / 1000).toFixed(2)}s — place ${placement} of ${parts.length}, rank ${p.rank}, score ${fmt(p.score || 0)}. Prize: ${fmt(p.reward_gold)} Crowns${p.reward_gil ? ` and ${fmt(p.reward_gil)} Gil` : ''}.`;
      log(p.user_id, `Mount race ${match.course_name}: ${text}`);
    }
  });
  settle();
  return { settled: true };
}

function settleDue(at = now()) {
  const due = db.prepare("SELECT * FROM race_matches WHERE status = 'running' AND ends <= ? ORDER BY id ASC").all(at);
  let count = 0;
  for (const match of due) {
    if (settleRace(match, at).settled) count++;
  }
  return count;
}

function tick(at = now()) {
  settleDue(at);
  matchmake(at);
}

/* ------------------------------------------------------------------ views */
function raceView(match, userId, at = now()) {
  if (!match) return null;
  const rows = db.prepare('SELECT * FROM race_participants WHERE match_id = ? ORDER BY finish_ms ASC, id ASC').all(match.id);
  if (match.status === 'done') rows.sort((a, b) => (a.placement || 999) - (b.placement || 999) || a.id - b.id);
  else rows.sort((a, b) => a.id - b.id);
  const mine = rows.find((p) => p.user_id === userId);
  const course = COURSE_BY_ID[match.course_id];
  return {
    id: match.id, courseId: match.course_id, courseName: match.course_name,
    status: match.status, started: match.started, ends: match.ends, duration: match.duration,
    remainingMs: Math.max(0, match.ends - at), ready: at >= match.ends,
    entryFee: mine && course ? course.entryFee : 0,
    finished: match.finished,
    participants: rows.map((p) => {
      const md = MD.BY_KEY[p.mount_key];
      const speed = mountSpeed(p.mount_key);
      return {
        id: p.id, username: p.username, mountKey: p.mount_key, mountName: p.mount_name,
        rarity: md ? md.rarity : '', rarityColor: md ? md.rarityColor : '#c8a44a',
        speedPct: Math.round((speed - 1) * 100),
        finishMs: p.finish_ms, status: p.status, score: p.score || 0, rank: p.rank || '',
        placement: p.placement || 0,
        rewardGold: p.status === 'done' ? p.reward_gold : 0,
        rewardGil: p.status === 'done' ? p.reward_gil : 0,
        you: p.user_id === userId,
      };
    }),
  };
}

function historyView(userId, limit = 8) {
  const rows = db.prepare(`SELECT m.course_id, m.course_name, m.finished, p.mount_name, p.finish_ms, p.rank,
      p.placement, p.reward_gold, p.reward_gil, p.score
    FROM race_participants p JOIN race_matches m ON m.id = p.match_id
    WHERE p.user_id = ? AND m.status = 'done'
    ORDER BY m.finished DESC, m.id DESC LIMIT ?`).all(userId, limit);
  return rows.map((r) => ({
    courseId: r.course_id, courseName: r.course_name, mountName: r.mount_name,
    finishMs: r.finish_ms, rank: r.rank, placement: r.placement,
    rewardGold: r.reward_gold, rewardGil: r.reward_gil, score: r.score,
    finished: r.finished, status: 'done',
  }));
}

function queueView(userId) {
  const rows = queueRows();
  const mine = rows.find((r) => r.user_id === userId);
  const courseQueues = {};
  for (const row of rows) courseQueues[row.course_id] = (courseQueues[row.course_id] || 0) + 1;
  const myCourseRows = mine ? rows.filter((r) => r.course_id === mine.course_id) : [];
  const myCount = mine ? (courseQueues[mine.course_id] || 0) : 0;
  const myCourse = mine ? COURSE_BY_ID[mine.course_id] : null;
  return {
    queued: !!mine,
    courseId: mine ? mine.course_id : null,
    courseName: myCourse ? myCourse.name : '',
    position: mine ? myCourseRows.findIndex((r) => r.user_id === userId) + 1 : 0,
    count: myCount,
    needed: mine ? Math.max(0, RACE_SIZE - myCount) : 0,
    waited: mine ? now() - mine.joined : 0,
    matchSize: RACE_SIZE,
    courseQueues,
    entries: rows.map((r) => {
      const md = MD.BY_KEY[r.mount_key];
      const course = COURSE_BY_ID[r.course_id];
      return {
        username: r.username, courseId: r.course_id, courseName: course ? course.name : r.course_id,
        mountKey: r.mount_key, mountName: md ? md.displayName : r.mount_key,
        rarityColor: md ? md.rarityColor : '#c8a44a', you: r.user_id === userId,
      };
    }),
  };
}

function view(userId) {
  const char = getChar(userId);
  const at = now();
  const mounts = ownedMounts(userId);
  const queue = queueView(userId);
  const activeRow = openRaceFor(userId);
  const lastRow = lastRaceFor(userId);
  return {
    rules: {
      queueSize: RACE_SIZE,
      note: `Six real players queue for a course. When the queue is full, all six race at once and results are given when the course timer ends.`,
    },
    courses: COURSES.map((c) => ({
      id: c.id, name: c.name, desc: c.desc, areaId: c.areaId, areaName: c.areaName,
      entryFee: c.entryFee, prize: c.prize, difficulty: c.difficulty, reqLevel: c.reqLevel,
      durationMs: durationFor(c), unlocked: !!char && char.level >= c.reqLevel,
      best: bestFor(userId, c.id),
      queued: queue.courseQueues[c.id] || 0,
      raceSize: RACE_SIZE,
      needed: Math.max(0, RACE_SIZE - (queue.courseQueues[c.id] || 0)),
    })),
    mounts,
    activeMount: char ? char.mount || null : null,
    queue,
    race: raceView(activeRow, userId, at),
    lastRace: raceView(lastRow, userId, at),
    history: historyView(userId),
    gold: char ? char.gold : 0,
    gil: char ? char.tokens : 0,
    level: char ? char.level : 1,
    serverNow: at,
    raceDurationOverride: !!ENV_DURATION,
  };
}

/* ------------------------------------------------------------------ actions */
function joinQueue(userId, courseId, mountKey) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const course = COURSE_BY_ID[String(courseId || '')];
  if (!course) return { error: 'Pick a race course.' };
  if (openRaceFor(userId)) return { error: 'You are already in a race.' };
  if (char.level < course.reqLevel) return { error: `You need level ${course.reqLevel} to enter ${course.name}.` };
  if (db.prepare('SELECT 1 FROM race_queue WHERE user_id = ?').get(userId)) return { error: 'You are already in a race queue.' };
  const key = String(mountKey || char.mount || '');
  const mount = MD.BY_KEY[key];
  if (!mount || !MOUNTS.owns(userId, key)) return { error: 'Pick a mount you own.' };
  if ((char.gold || 0) < course.entryFee) return { error: `That race costs ${fmt(course.entryFee)} Crowns to enter.` };

  db.transaction(() => {
    db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ?').run(course.entryFee, userId);
    db.prepare('INSERT INTO race_queue (user_id, username, course_id, mount_key, joined) VALUES (?,?,?,?,?)')
      .run(userId, usernameOf(userId), course.id, key, now());
  })();
  matchmake();
  const queued = queueView(userId);
  if (openRaceFor(userId)) {
    return { ok: true, text: `The ${course.name} queue is full! All six racers start now.` };
  }
  return {
    ok: true,
    text: `You join the ${course.name} queue on ${mount.displayName}. ${queued.needed} more player${queued.needed === 1 ? '' : 's'} needed for a ${RACE_SIZE}-player race. Your ${fmt(course.entryFee)} Crowns entry fee is held until the race starts.`,
  };
}

function leaveQueue(userId) {
  const row = db.prepare('SELECT * FROM race_queue WHERE user_id = ?').get(userId);
  if (!row) return { error: 'You are not in a race queue.' };
  const course = COURSE_BY_ID[row.course_id];
  const refund = course ? course.entryFee : 0;
  db.transaction(() => {
    db.prepare('DELETE FROM race_queue WHERE user_id = ?').run(userId);
    if (refund > 0) db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(refund, userId);
  })();
  return {
    ok: true,
    text: `You leave the ${course ? course.name : 'race'} queue. Your ${fmt(refund)} Crowns entry fee is returned.`,
  };
}

/* ------------------------------------------------------------------ routes */
function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Racing route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/racing', auth, safe((req, res) => {
    tick();
    res.json(view(req.userId));
  }));
  app.post('/api/racing/queue/join', auth, safe((req, res) => {
    const courseId = clean ? clean(req.body.courseId, 40) : String(req.body.courseId || '');
    const mountKey = clean ? clean(req.body.mountKey, 40) : String(req.body.mountKey || '');
    const r = joinQueue(req.userId, courseId, mountKey);
    if (r.error) return bad(res, r.error);
    res.json({
      ok: true, text: r.text, view: view(req.userId),
      state: stateFor ? stateFor(req.userId) : undefined,
    });
  }));
  app.post('/api/racing/queue/leave', auth, safe((req, res) => {
    const r = leaveQueue(req.userId);
    if (r.error) return bad(res, r.error);
    res.json({
      ok: true, text: r.text, view: view(req.userId),
      state: stateFor ? stateFor(req.userId) : undefined,
    });
  }));
}

// Keep queues and race timers moving for players who are not polling.
const timer = setInterval(() => {
  try { tick(); } catch (e) { console.error('Racing tick failed:', e); }
}, 500);
if (timer.unref) timer.unref();

module.exports = {
  register, RACE_SIZE, COURSES, COURSE_BY_ID, mountSpeed, durationFor, ownedMounts, RARITY_SPEED,
  view, raceView, queueView, tick, matchmake, settleDue, settleRace, joinQueue, leaveQueue,
};
