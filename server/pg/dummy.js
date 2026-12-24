'use strict';
// Async Postgres port of server/dummy.js (Training dummy challenge).
const { get, all, run, getChar, log } = require('./db');
const G = require('./game');
const CL = require('../classes');
const now = () => Date.now();

const TURNS = 10;
const RANK_KEYS = ['S', 'A', 'B', 'C', 'D'];
const RANKS = [
  { key: 'S', label: 'S', name: 'Flawless', minPct: 125, desc: 'Masterful output. Your gear and rotation hit the top mark.' },
  { key: 'A', label: 'A', name: 'Sharp', minPct: 105, desc: 'Strong output. A small upgrade can push this to S.' },
  { key: 'B', label: 'B', name: 'Steady', minPct: 85, desc: 'Solid output for your level.' },
  { key: 'C', label: 'C', name: 'Rough', minPct: 65, desc: 'Below the baseline. Check your gear and stats.' },
  { key: 'D', label: 'D', name: 'Weak', minPct: 0, desc: 'Low output. Upgrade your gear or review your build.' },
];

function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

// Baseline damage for a player at this level with ordinary level gear.
// Better upgrades, augmentations, gems and passives push the score above par.
function parDamageFor(level, turns = TURNS) {
  const lvl = Math.max(1, Number(level) || 1);
  return Math.round((18 + lvl * 4.2) * turns);
}

function rankFor(totalDamage, parDamage) {
  const pct = parDamage > 0 ? (totalDamage / parDamage) * 100 : 0;
  const row = RANKS.find((r) => pct >= r.minPct) || RANKS[RANKS.length - 1];
  return row;
}

function rankTable(parDamage) {
  return RANKS.map((r) => ({
    ...r,
    minDamage: Math.round(parDamage * (r.minPct / 100)),
  }));
}

function formatRun(row) {
  return {
    id: row.id, username: row.username, level: row.level, power: row.power,
    totalDamage: row.total_damage, dps: row.dps, maxHit: row.max_hit,
    crits: row.crits, hits: row.hits, turns: row.turns, rank: row.rank,
    created: row.created,
  };
}

async function bestRun(userId) {
  const row = await get('SELECT * FROM dummy_runs WHERE user_id = $1 ORDER BY total_damage DESC, id ASC LIMIT 1', [userId]);
  return row ? formatRun(row) : null;
}

async function leaderboard(limit = 10) {
  const rows = await all(`SELECT * FROM (
      SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.user_id ORDER BY r.total_damage DESC, r.id ASC) AS rn
      FROM dummy_runs r
    ) ranked WHERE rn = 1 ORDER BY total_damage DESC, created ASC LIMIT $1`, [limit]);
  return rows.map((r, i) => ({ position: i + 1, ...formatRun(r) }));
}

async function view(userId, char) {
  if (char === undefined) char = await getChar(userId);
  if (!char) return null;
  const stats = await G.statsFor(char);
  const par = parDamageFor(char.level, TURNS);
  const recent = (await all('SELECT * FROM dummy_runs WHERE user_id = $1 ORDER BY id DESC LIMIT 5', [userId])).map(formatRun);
  const userRow = await get('SELECT username FROM users WHERE id = $1', [userId]);
  return {
    dummy: {
      name: 'Training Dummy', level: char.level, defence: Math.round(3 + char.level * 1.1),
      evasion: Math.round(1 + char.level * 0.4), attacks: false,
    },
    player: {
      username: (userRow || {}).username || 'Player',
      level: char.level, power: stats.power, accuracy: stats.accuracy,
      critChance: Math.round(stats.critChance * 100), magic: !!CL.classInfo(char.class).magic,
    },
    turns: TURNS,
    parDamage: par,
    ranks: rankTable(par),
    best: await bestRun(userId),
    recent,
    leaderboard: await leaderboard(10),
    lastResult: recent[0] || null,
    rules: 'The dummy never attacks. You take no damage, lose no health and cannot be knocked out. Each test runs 10 attack turns. Higher gear power, upgrades, augments and gem bonuses raise your score and rank. The test costs nothing.',
  };
}

async function runTest(userId, turnsInput) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const turns = clampInt(turnsInput, 1, 20, TURNS);
  const stats = await G.statsFor(char);
  const magic = !!CL.classInfo(char.class).magic;
  const target = {
    defence: Math.round(3 + char.level * 1.1),
    evasion: Math.round(1 + char.level * 0.4),
  };
  let totalDamage = 0;
  let maxHit = 0;
  let crits = 0;
  let hits = 0;
  for (let i = 0; i < turns; i++) {
    const out = G.playerHits(stats, target, magic, 1);
    for (const hit of out) {
      if (!hit || !hit.hit) continue;
      const dmg = Math.max(1, Number(hit.dmg) || 0);
      hits++;
      totalDamage += dmg;
      if (dmg > maxHit) maxHit = dmg;
      if (hit.crit) crits++;
    }
  }
  const dps = Math.max(1, Math.round(totalDamage / turns));
  const par = parDamageFor(char.level, turns);
  const rank = rankFor(totalDamage, par);
  const userRow = await get('SELECT username FROM users WHERE id = $1', [userId]);
  const username = (userRow || {}).username || 'Player';
  const info = await run(`INSERT INTO dummy_runs
    (user_id, username, level, power, total_damage, dps, max_hit, crits, hits, turns, rank, created)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [
    userId, username, char.level, stats.power, totalDamage, dps, maxHit, crits, hits, turns, rank.key, now(),
  ]);
  const row = await get('SELECT * FROM dummy_runs WHERE id = $1', [info.lastInsertRowid]);
  const runInfo = formatRun(row);
  const best = await bestRun(userId);
  const text = `${runInfo.rank}-rank damage test: ${G.fmt(totalDamage)} total damage over ${turns} turns (${G.fmt(dps)} per turn, ${G.fmt(maxHit)} best hit, ${crits} critical hit${crits === 1 ? '' : 's'}).`;
  await log(userId, `Training dummy: ${totalDamage} damage over ${turns} turns. Rank ${runInfo.rank}.`);
  return {
    ok: true, run: runInfo, best, rank: runInfo.rank, rankInfo: rank,
    parDamage: par, text,
  };
}

function register(app, helpers = {}) {
  const { auth, bad } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Training dummy route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/dummy', auth, safe(async (req, res) => {
    res.json(await view(req.userId, await getChar(req.userId)));
  }));
  app.post('/api/dummy/test', auth, safe(async (req, res) => {
    const r = await runTest(req.userId, req.body && req.body.turns);
    if (r.error) return bad(res, r.error);
    // Do not call stateFor here: its health regeneration would touch the player
    // after a test that must never change health.
    res.json({ ...r, view: await view(req.userId, await getChar(req.userId)) });
  }));
}

module.exports = {
  register, TURNS, RANKS, RANK_KEYS, parDamageFor, rankFor, view, runTest, bestRun, leaderboard,
};
