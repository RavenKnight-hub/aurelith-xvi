'use strict';
// Crystal Vanguard: a 5v5 push-the-crystal PvP mode with a rotating arena,
// a five-minute timer, checkpoints, overtime, arena events, ranked tiers,
// a season track and custom rooms. Real players only.
const { db, getChar, log, now } = require('./db');
const G = require('./game');
const CL = require('./classes');

const TEAM_SIZE = 5;
const MATCH_SIZE = TEAM_SIZE * 2;
const MIN_LEVEL = 30;
const MAX_STARS = 3;
const MAX_KITS = 4;

const envInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const envNum = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const START_MS = envInt('VANGUARD_START_MS', 30000);
const BOUND_MS = envInt('VANGUARD_BOUND_MS', 30000);
const MATCH_MS = envInt('VANGUARD_MATCH_MS', 300000);
const OVERTIME_MS = envInt('VANGUARD_OVERTIME_MS', 60000);
const ROUND_MS = Math.max(50, envInt('VANGUARD_ROUND_MS', 3000));
const RESPAWN_MS = envInt('VANGUARD_RESPAWN_MS', 8000);
const EVENT_MS = envInt('VANGUARD_EVENT_MS', 20000);
const KIT_RESPAWN_MS = envInt('VANGUARD_KIT_RESPAWN_MS', 15000);
const CRYSTAL_SPEED = envNum('VANGUARD_CRYSTAL_SPEED', 1.6);
const CHECKPOINT_RATE = envNum('VANGUARD_CHECKPOINT_RATE', 100 / 8);
const OVERTIME_HOLD_MS = envInt('VANGUARD_OVERTIME_HOLD_MS', 3000);
const INACTIVE_MS = envInt('VANGUARD_INACTIVE_MS', 120000);
const ARENA_ROTATE_MS = envInt('VANGUARD_ARENA_ROTATE_MS', 3600000);
const PENALTY_MS = envInt('VANGUARD_PENALTY_MS', 30 * 60000);
const SEASON_MS = envInt('VANGUARD_SEASON_MS', 30 * 24 * 3600000);

const TEAM_LABEL = { aurora: 'Aurora', crimson: 'Crimson' };
const QUICK_CHAT = [
  'Push the crystal!',
  'On my way!',
  'Fall back!',
  'Nice work!',
  'Need healing!',
  'Guard the ring!',
  'Good match!',
];

const ARENAS = [
  { id: 'sunlit_colosseum', name: 'Sunlit Colosseum', desc: 'A bright stone arena with long side paths.', features: ['sprint'], event: null },
  { id: 'emberfall_crater', name: 'Emberfall Crater', desc: 'A hot crater where the ground erupts with bombs.', features: ['sprint'], event: 'eruption' },
  { id: 'tidewreck_harbor', name: 'Tidewreck Harbor', desc: 'A wet dock arena with open lanes around the center.', features: [], event: null },
  { id: 'aether_deck', name: 'Aether Deck', desc: 'A high sky deck with jump glyphs and bursts of wind.', features: ['jump'], event: 'turbulence' },
  { id: 'clockwork_citadel', name: 'Clockwork Citadel', desc: 'A brass hall of gears and narrow walkways.', features: [], event: null },
  { id: 'harmony_gardens', name: 'Harmony Gardens', desc: 'A quiet garden with a wide central ring.', features: [], event: null },
  { id: 'red_dune_arena', name: 'Red Dune Arena', desc: 'An open sand arena under a red sky.', features: [], event: null },
];
const ARENA_BY_ID = Object.fromEntries(ARENAS.map((a) => [a.id, a]));
const FIXED_ARENA = ARENA_BY_ID[process.env.VANGUARD_ARENA || ''] || null;

const STAR_TIERS = [
  { name: 'Quartz', risers: 5, color: '#b7c0c8' },
  { name: 'Topaz', risers: 4, color: '#e3b341' },
  { name: 'Jade', risers: 4, color: '#74c69d' },
  { name: 'Sapphire', risers: 4, color: '#6cb6ff' },
  { name: 'Amethyst', risers: 5, color: '#b48cff' },
];
const CREDIT_TIERS = [
  { name: 'Prism', min: 0, color: '#9feaff' },
  { name: 'Nova', min: 1500, color: '#ffd166' },
  { name: 'Ascendant', min: 3000, color: '#ff9f45' },
];
const TIERS = [...STAR_TIERS, ...CREDIT_TIERS];
const CREDIT_START = STAR_TIERS.length;

const SURGES = {
  Tank: { name: 'Bulwark', desc: 'Heal 30 health and deal 14 damage to every enemy fighter.' },
  Healer: { name: 'Renewal', desc: 'Heal all living allies for 35 health.' },
  DPS: { name: 'Overdrive', desc: 'Deal 45 damage to one enemy fighter.' },
};

const ACTIONS = {
  strike: { name: 'Strike', desc: 'Deal 18 to 26 damage to one enemy fighter (Tanks 15 to 21, Healers 16 to 22).' },
  guard: { name: 'Guard', desc: 'Take 65% less damage this round and counter for 3 to 6 damage.' },
  mend: { name: 'Medicine Kit', desc: `Claim an arena medicine kit to restore 50% health. Kits are single use and return after ${Math.round(KIT_RESPAWN_MS / 1000)} seconds.` },
  sprint: { name: 'Sprint', desc: 'Use a sprint zone: leave the ring this round and avoid arena events. Your next Strike deals 25% more damage.' },
  glyph: { name: 'Jump Glyph', desc: 'Use a jump glyph: leave the ring this round and avoid enemy attacks and arena events.' },
  surge: { name: 'Surge', desc: 'Spend 100 charge to unleash your class surge.' },
};

const MODE_LABEL = { casual: 'Casual', ranked: 'Ranked', custom: 'Custom' };
const REWARDS = {
  win: { xp: 500, seriesXp: 900, marks: 500, expPct: 0.04 },
  loss: { xp: 250, seriesXp: 700, marks: 250, expPct: 0.02 },
  draw: { xp: 250, seriesXp: 700, marks: 250, expPct: 0.02 },
};

db.exec(`
CREATE TABLE IF NOT EXISTS cv_queue (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  class_name TEXT NOT NULL,
  mode TEXT NOT NULL,
  joined INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cv_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL,
  arena_id TEXT NOT NULL,
  arena_name TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'waiting',
  created INTEGER NOT NULL,
  starts INTEGER NOT NULL,
  started INTEGER,
  live_ends INTEGER,
  overtime_started INTEGER,
  overtime_ends INTEGER,
  overtime_lead TEXT,
  overtime_clear_since INTEGER,
  round INTEGER NOT NULL DEFAULT 1,
  round_started INTEGER NOT NULL,
  bound_until INTEGER NOT NULL,
  unbound_notified INTEGER NOT NULL DEFAULT 0,
  last_tick INTEGER NOT NULL,
  crystal_pos REAL NOT NULL DEFAULT 0,
  progress_a REAL NOT NULL DEFAULT 0,
  progress_b REAL NOT NULL DEFAULT 0,
  checkpoint_a REAL NOT NULL DEFAULT 0,
  checkpoint_b REAL NOT NULL DEFAULT 0,
  kits INTEGER NOT NULL DEFAULT 4,
  next_kit_at INTEGER,
  event_at INTEGER,
  last_event TEXT NOT NULL DEFAULT '',
  winner TEXT,
  end_reason TEXT NOT NULL DEFAULT '',
  finished INTEGER,
  log TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS cv_participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  team TEXT NOT NULL,
  slot INTEGER NOT NULL,
  class_name TEXT NOT NULL,
  role TEXT NOT NULL,
  hp INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  surge INTEGER NOT NULL DEFAULT 0,
  alive INTEGER NOT NULL DEFAULT 1,
  respawn_at INTEGER,
  action TEXT,
  acted INTEGER NOT NULL DEFAULT 0,
  out_of_ring INTEGER NOT NULL DEFAULT 0,
  guard INTEGER NOT NULL DEFAULT 0,
  evasive INTEGER NOT NULL DEFAULT 0,
  buff_damage INTEGER NOT NULL DEFAULT 0,
  damage_done INTEGER NOT NULL DEFAULT 0,
  healing_done INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  abandoned INTEGER NOT NULL DEFAULT 0,
  last_active INTEGER NOT NULL,
  rewards TEXT NOT NULL DEFAULT '{}',
  joined INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cv_participants_match ON cv_participants (match_id);
CREATE INDEX IF NOT EXISTS cv_participants_user ON cv_participants (user_id, match_id);
CREATE TABLE IF NOT EXISTS cv_records (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  series_xp INTEGER NOT NULL DEFAULT 0,
  marks INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  tier_index INTEGER NOT NULL DEFAULT 0,
  riser INTEGER NOT NULL DEFAULT 1,
  stars INTEGER NOT NULL DEFAULT 0,
  credit INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  season INTEGER NOT NULL DEFAULT 1,
  penalty_until INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cv_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  team TEXT NOT NULL,
  text TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cv_chat_match ON cv_chat (match_id, id);
CREATE TABLE IF NOT EXISTS cv_custom_rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  host_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  match_id INTEGER,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cv_custom_members (
  room_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  class_name TEXT NOT NULL,
  team TEXT NOT NULL,
  joined INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
`);

const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

function usernameOf(userId) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return u ? u.username : 'Adventurer';
}

/* ------------------------------------------------------------------ arena */
function activeArena(at = now()) {
  const span = Math.max(1, ARENA_ROTATE_MS);
  const slot = Math.floor(at / span);
  const def = FIXED_ARENA || ARENAS[((slot % ARENAS.length) + ARENAS.length) % ARENAS.length];
  const nextAt = (slot + 1) * span;
  return { def, slot, nextAt, rotatesInMs: Math.max(0, nextAt - at) };
}

/* ------------------------------------------------------------------ season */
const SEASON_EPOCH = Date.UTC(2026, 0, 1);
function currentSeason(at = now()) {
  const span = Math.max(1, SEASON_MS);
  return Math.floor(Math.max(0, at - SEASON_EPOCH) / span) + 1;
}
function seasonEndsAt(at = now()) {
  const span = Math.max(1, SEASON_MS);
  return SEASON_EPOCH + (Math.floor(Math.max(0, at - SEASON_EPOCH) / span) + 1) * span;
}

function syncCreditTier(row) {
  if (row.tier_index < CREDIT_START) return;
  if (row.credit >= 3000) row.tier_index = CREDIT_START + 2;
  else if (row.credit >= 1500) row.tier_index = CREDIT_START + 1;
  else row.tier_index = CREDIT_START;
}

function rolloverSeason(row, season) {
  if (row.season === season) return;
  if (row.tier_index >= CREDIT_START) {
    row.credit = Math.max(0, row.credit - 500);
    syncCreditTier(row);
  } else {
    let steps = 5;
    while (steps > 0) {
      if (row.riser > 1) { row.riser--; steps--; }
      else if (row.tier_index > 0) { row.tier_index--; row.riser = TIERS[row.tier_index].risers; steps--; }
      else { row.riser = 1; break; }
    }
    row.stars = 0;
  }
  row.season = season;
}

function ensureRecord(userId) {
  const name = usernameOf(userId);
  const season = currentSeason();
  db.prepare(`INSERT OR IGNORE INTO cv_records (user_id, username, season, updated) VALUES (?, ?, ?, ?)`)
    .run(userId, name, season, now());
  let row = db.prepare('SELECT * FROM cv_records WHERE user_id = ?').get(userId);
  if (row.season !== season) {
    rolloverSeason(row, season);
    db.prepare(`UPDATE cv_records SET tier_index = ?, riser = ?, stars = ?, credit = ?, season = ?, updated = ? WHERE user_id = ?`)
      .run(row.tier_index, row.riser, row.stars, row.credit, row.season, now(), userId);
    row = db.prepare('SELECT * FROM cv_records WHERE user_id = ?').get(userId);
  }
  return row;
}

function rankInfo(row) {
  const tier = TIERS[row.tier_index] || TIERS[0];
  const isCredit = row.tier_index >= CREDIT_START;
  return {
    tierIndex: row.tier_index,
    tierName: tier.name,
    tierColor: tier.color,
    riser: row.riser,
    risers: isCredit ? 0 : tier.risers,
    stars: row.stars,
    maxStars: MAX_STARS,
    credit: row.credit,
    isCredit,
    label: isCredit ? `${tier.name} · ${G.fmt(row.credit)} rating` : `${tier.name} ${row.riser} · ${row.stars}/${MAX_STARS} stars`,
  };
}

function recordView(row, at = now()) {
  return {
    username: row.username,
    ...rankInfo(row),
    streak: row.streak,
    xp: row.xp,
    seriesXp: row.series_xp,
    marks: row.marks,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
    played: row.wins + row.losses + row.draws,
    season: row.season,
    penaltyMs: Math.max(0, (row.penalty_until || 0) - at),
    penaltyUntil: row.penalty_until || 0,
  };
}

function promoteStarTier(row) {
  if (row.riser < TIERS[row.tier_index].risers) row.riser++;
  else if (row.tier_index < STAR_TIERS.length - 1) { row.tier_index++; row.riser = 1; }
  else { row.tier_index = CREDIT_START; row.riser = 1; row.credit = 0; }
}

function demoteStarTier(row) {
  if (row.riser > 1) row.riser--;
  else if (row.tier_index > 0) { row.tier_index--; row.riser = TIERS[row.tier_index].risers; }
}

function applyRankedResult(row, result) {
  if (result === 'win') row.streak = (row.streak || 0) + 1;
  else if (result === 'loss') row.streak = 0;

  if (row.tier_index >= CREDIT_START) {
    if (result === 'win') row.credit += 100;
    else if (result === 'loss') row.credit -= 100;
    if (row.credit < 0) {
      row.tier_index = STAR_TIERS.length - 1;
      row.riser = TIERS[row.tier_index].risers;
      row.stars = 2;
      row.credit = 0;
    } else {
      syncCreditTier(row);
    }
    return;
  }

  if (result === 'win') {
    const gain = row.streak >= 3 ? 2 : 1;
    row.stars += gain;
    while (row.stars > MAX_STARS) {
      row.stars -= MAX_STARS;
      promoteStarTier(row);
      if (row.tier_index >= CREDIT_START) { row.stars = 0; break; }
    }
  } else if (result === 'loss') {
    if (row.stars > 0) row.stars--;
    else {
      const atFloor = row.tier_index === 0 && row.riser === 1;
      if (!atFloor) {
        demoteStarTier(row);
        row.stars = Math.max(0, MAX_STARS - 1);
      }
    }
  }
}

/* ------------------------------------------------------------------ queue */
function queueCount(mode) {
  return db.prepare('SELECT COUNT(*) c FROM cv_queue WHERE mode = ?').get(mode).c;
}
function queueView(userId, at = now()) {
  const mine = db.prepare('SELECT * FROM cv_queue WHERE user_id = ?').get(userId);
  const counts = { casual: queueCount('casual'), ranked: queueCount('ranked') };
  const rows = db.prepare('SELECT * FROM cv_queue WHERE mode = ? ORDER BY joined ASC, user_id ASC').all(mine ? mine.mode : 'casual');
  return {
    queued: !!mine,
    mode: mine ? mine.mode : null,
    modeLabel: mine ? MODE_LABEL[mine.mode] : null,
    position: mine ? rows.findIndex((r) => r.user_id === userId) + 1 : 0,
    count: mine ? counts[mine.mode] : 0,
    needed: mine ? Math.max(0, MATCH_SIZE - counts[mine.mode]) : 0,
    waited: mine ? at - mine.joined : 0,
    matchSize: MATCH_SIZE,
    teamSize: TEAM_SIZE,
    counts,
    entries: (mine ? rows : []).map((r) => ({
      username: r.username, className: r.class_name, mode: r.mode, you: r.user_id === userId,
    })),
  };
}

function activeMatchFor(userId) {
  return db.prepare(`SELECT m.* FROM cv_matches m
    JOIN cv_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND p.abandoned = 0 AND m.phase IN ('waiting','live','overtime')
    ORDER BY m.id DESC LIMIT 1`).get(userId);
}
function lastMatchFor(userId) {
  return db.prepare(`SELECT m.* FROM cv_matches m
    JOIN cv_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND m.phase = 'done'
    ORDER BY m.finished DESC, m.id DESC LIMIT 1`).get(userId);
}

function splitTeams(players) {
  const groups = new Map();
  for (const p of players) {
    if (!groups.has(p.className)) groups.set(p.className, []);
    groups.get(p.className).push(p);
  }
  const a = [];
  const b = [];
  const singles = [];
  for (const group of groups.values()) {
    if (group.length >= 2) {
      a.push(group[0]);
      b.push(group[1]);
      for (let i = 2; i < group.length; i++) singles.push(group[i]);
    } else singles.push(group[0]);
  }
  for (const p of singles) {
    if (a.length <= b.length && a.length < TEAM_SIZE) a.push(p);
    else b.push(p);
  }
  if (a.length > TEAM_SIZE) b.push(...a.splice(TEAM_SIZE));
  if (b.length > TEAM_SIZE) a.push(...b.splice(TEAM_SIZE));
  return { aurora: a, crimson: b };
}

function addLog(m, line) {
  const arr = parse(m.log, []);
  arr.push(line);
  m.log = JSON.stringify(arr.slice(-100));
}

function createMatch(mode, players, arena, at, presetTeams) {
  const teams = presetTeams || splitTeams(players);
  const starts = at + START_MS;
  const info = db.prepare(`INSERT INTO cv_matches
    (mode, arena_id, arena_name, phase, created, starts, round_started, bound_until, last_tick, kits, log)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(mode, arena.id, arena.name, 'waiting', at, starts, at, starts + BOUND_MS, at, MAX_KITS,
      JSON.stringify([`Match found on ${arena.name}. Teams are Aurora and Crimson. The arena opens in ${Math.round(START_MS / 1000)} seconds.`]));
  const matchId = Number(info.lastInsertRowid);
  const ins = db.prepare(`INSERT INTO cv_participants
    (match_id, user_id, username, team, slot, class_name, role, hp, max_hp, joined, last_active)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const team of ['aurora', 'crimson']) {
    (teams[team] || []).forEach((p, i) => {
      const cls = CL.classInfo(p.className);
      const maxHp = cls.role === 'Tank' ? 120 : 100;
      ins.run(matchId, p.userId, p.username, team, i + 1, cls.name, cls.role, maxHp, maxHp, at, at);
    });
  }
  return matchId;
}

function matchmake(at = now()) {
  const created = [];
  for (const mode of ['casual', 'ranked']) {
    let rows = db.prepare('SELECT * FROM cv_queue WHERE mode = ? ORDER BY joined ASC, user_id ASC').all(mode);
    while (rows.length >= MATCH_SIZE) {
      const group = rows.slice(0, MATCH_SIZE);
      const rest = rows.slice(MATCH_SIZE);
      const arena = activeArena(at).def;
      const players = group.map((r) => ({ userId: r.user_id, username: r.username, className: r.class_name }));
      const id = db.transaction(() => {
        const matchId = createMatch(mode, players, arena, at);
        for (const r of group) db.prepare('DELETE FROM cv_queue WHERE user_id = ?').run(r.user_id);
        return matchId;
      })();
      created.push(id);
      rows = rest;
    }
  }
  return created;
}

/* ------------------------------------------------------------------ helpers */
function participantsOf(matchId) {
  return db.prepare('SELECT * FROM cv_participants WHERE match_id = ? ORDER BY team DESC, slot ASC, id ASC').all(matchId);
}

function inRingCounts(parts) {
  const countA = parts.filter((p) => p.team === 'aurora' && p.alive && !p.abandoned && !p.out_of_ring).length;
  const countB = parts.filter((p) => p.team === 'crimson' && p.alive && !p.abandoned && !p.out_of_ring).length;
  return { countA, countB };
}

function saveParticipant(p) {
  db.prepare(`UPDATE cv_participants SET hp = ?, surge = ?, alive = ?, respawn_at = ?, action = ?, acted = ?,
    out_of_ring = ?, guard = ?, evasive = ?, buff_damage = ?, damage_done = ?, healing_done = ?, deaths = ?, kills = ?,
    abandoned = ?, last_active = ?, rewards = ? WHERE id = ?`)
    .run(p.hp, p.surge, p.alive ? 1 : 0, p.respawn_at || null, p.action || null, p.acted ? 1 : 0,
      p.out_of_ring ? 1 : 0, p.guard ? 1 : 0, p.evasive ? 1 : 0, p.buff_damage || 0,
      p.damage_done || 0, p.healing_done || 0, p.deaths || 0, p.kills || 0,
      p.abandoned ? 1 : 0, p.last_active || now(), p.rewards || '{}', p.id);
}

function saveMatch(m) {
  db.prepare(`UPDATE cv_matches SET phase = ?, started = ?, live_ends = ?, overtime_started = ?, overtime_ends = ?,
    overtime_lead = ?, overtime_clear_since = ?, round = ?, round_started = ?, bound_until = ?, unbound_notified = ?,
    last_tick = ?, crystal_pos = ?, progress_a = ?, progress_b = ?, checkpoint_a = ?, checkpoint_b = ?, kits = ?,
    next_kit_at = ?, event_at = ?, last_event = ?, winner = ?, end_reason = ?, finished = ?, log = ? WHERE id = ?`)
    .run(m.phase, m.started || null, m.live_ends || null, m.overtime_started || null, m.overtime_ends || null,
      m.overtime_lead || null, m.overtime_clear_since || null, m.round, m.round_started, m.bound_until,
      m.unbound_notified ? 1 : 0, m.last_tick, m.crystal_pos, m.progress_a, m.progress_b,
      m.checkpoint_a, m.checkpoint_b, m.kits, m.next_kit_at || null, m.event_at || null,
      m.last_event || '', m.winner || null, m.end_reason || '', m.finished || null, m.log, m.id);
}

/* ------------------------------------------------------------------ arena events */
function triggerEvent(m, parts, at) {
  const arena = ARENA_BY_ID[m.arena_id];
  if (!arena || !arena.event) return;
  const eventName = arena.event === 'eruption' ? 'Eruption' : 'Turbulence';
  m.last_event = eventName;
  m.event_at = at + EVENT_MS;
  const lines = [];
  let affected = 0;
  if (arena.event === 'eruption') {
    for (const p of parts) {
      if (!p.alive || p.abandoned) continue;
      const avoided = p.action === 'guard' || p.out_of_ring;
      if (avoided) {
        p.buff_damage = 1;
        p.surge = Math.min(100, p.surge + 20);
        lines.push(`${p.username} avoids the bombs and grabs a bomb core.`);
      } else {
        const dmg = Math.max(6, Math.round(p.max_hp * 0.18));
        p.hp = Math.max(0, p.hp - dmg);
        p.surge = Math.min(100, p.surge + 15);
        affected++;
        if (p.hp <= 0) knockOut(p, at, lines, 'the eruption');
      }
    }
    addLog(m, `Eruption! Bombs explode across the crater. ${affected} fighter${affected === 1 ? '' : 's'} caught in the blast.`);
  } else {
    for (const p of parts) {
      if (!p.alive || p.abandoned) continue;
      const negated = p.action === 'guard' || p.action === 'glyph' || p.out_of_ring;
      if (negated) {
        lines.push(`${p.username} guards against the turbulence.`);
      } else {
        const dmg = 12;
        p.hp = Math.max(0, p.hp - dmg);
        p.out_of_ring = 1;
        affected++;
        if (p.hp <= 0) knockOut(p, at, lines, 'the turbulence');
        else lines.push(`${p.username} is thrown into the air and knocked out of the ring.`);
      }
    }
    addLog(m, `Turbulence! A gust sweeps the deck. ${affected} fighter${affected === 1 ? '' : 's'} thrown.`);
  }
  for (const line of lines.slice(-4)) addLog(m, line);
}

function knockOut(p, at, lines, cause) {
  p.alive = 0;
  p.hp = 0;
  p.respawn_at = at + RESPAWN_MS;
  p.deaths = (p.deaths || 0) + 1;
  p.action = null;
  p.acted = 0;
  p.out_of_ring = 0;
  p.guard = 0;
  p.evasive = 0;
  p.surge = 0;
  lines.push(`${p.username} is knocked out${cause ? ` by ${cause}` : ''} and returns in ${Math.round(RESPAWN_MS / 1000)} seconds.`);
}

/* ------------------------------------------------------------------ rounds */
function resolveRound(m, at, parts) {
  const startAlive = parts.filter((p) => p.alive && !p.abandoned);
  if (!startAlive.length) {
    m.round += 1;
    m.round_started = at;
    return;
  }
  const guardSet = new Set(startAlive.filter((p) => p.action === 'guard').map((p) => p.id));
  const evasiveSet = new Set(startAlive.filter((p) => p.evasive).map((p) => p.id));
  const damage = new Map(parts.map((p) => [p.id, 0]));
  const hitBy = new Map();
  const heal = new Map(parts.map((p) => [p.id, 0]));
  const dealt = new Map(parts.map((p) => [p.id, 0]));
  const lines = [];
  const addDamage = (target, amount, source) => {
    if (!target || !target.alive || target.abandoned) return;
    if (evasiveSet.has(target.id)) return;
    let dmg = amount;
    if (guardSet.has(target.id)) dmg = Math.max(1, Math.round(dmg * 0.35));
    damage.set(target.id, (damage.get(target.id) || 0) + dmg);
    if (source) {
      dealt.set(source.id, (dealt.get(source.id) || 0) + dmg);
      hitBy.set(target.id, source);
    }
  };

  // Guard counters and class surges first.
  let eventDue = !!ARENA_BY_ID[m.arena_id]?.event && m.event_at && at >= m.event_at;
  for (const p of startAlive) {
    const act = p.action || 'strike';
    const enemies = startAlive.filter((e) => e.team !== p.team && !evasiveSet.has(e.id));
    if (act === 'guard') {
      if (enemies.length) {
        const target = enemies[randInt(0, enemies.length - 1)];
        addDamage(target, randInt(3, 6), p);
      }
    } else if (act === 'surge' && p.surge >= 100) {
      p.surge = 0;
      if (p.role === 'Tank') {
        heal.set(p.id, (heal.get(p.id) || 0) + 30);
        for (const e of enemies) addDamage(e, 14, p);
        lines.push(`${p.username} unleashes Bulwark.`);
      } else if (p.role === 'Healer') {
        for (const ally of startAlive.filter((a) => a.team === p.team)) {
          heal.set(ally.id, (heal.get(ally.id) || 0) + 35);
        }
        lines.push(`${p.username} unleashes Renewal.`);
      } else if (enemies.length) {
        const target = enemies[randInt(0, enemies.length - 1)];
        addDamage(target, 45, p);
        lines.push(`${p.username} unleashes Overdrive on ${target.username}.`);
      }
    }
  }

  for (const p of startAlive) {
    const act = p.action || 'strike';
    if (act !== 'strike') continue;
    const enemies = startAlive.filter((e) => e.team !== p.team && !evasiveSet.has(e.id));
    if (!enemies.length) continue;
    const target = enemies[randInt(0, enemies.length - 1)];
    const base = p.role === 'Tank' ? randInt(15, 21) : p.role === 'Healer' ? randInt(16, 22) : randInt(18, 26);
    let dmg = base;
    if (p.buff_damage) { dmg = Math.round(dmg * 1.25); p.buff_damage = 0; }
    addDamage(target, dmg, p);
  }

  const damageByTeam = { aurora: 0, crimson: 0 };
  const deathLines = [];
  for (const p of parts) {
    if (!p.alive || p.abandoned) continue;
    const taken = damage.get(p.id) || 0;
    const healed = heal.get(p.id) || 0;
    const did = dealt.get(p.id) || 0;
    if (taken > 0) {
      p.hp = Math.max(0, p.hp - taken);
      p.surge = Math.min(100, p.surge + Math.round(taken * 0.15));
      const src = hitBy.get(p.id);
      if (src) damageByTeam[src.team] += taken;
    }
    if (healed > 0) {
      const before = p.hp;
      p.hp = Math.min(p.max_hp, p.hp + healed);
      p.healing_done = (p.healing_done || 0) + Math.max(0, p.hp - before);
    }
    p.damage_done = (p.damage_done || 0) + did;
    if (p.alive && p.hp > 0) {
      p.surge = Math.min(100, p.surge + 8 + Math.round(did * 0.25));
    }
    if (p.hp <= 0) {
      const killer = hitBy.get(p.id);
      if (killer) killer.kills = (killer.kills || 0) + 1;
      knockOut(p, at, deathLines, killer ? killer.username : null);
    }
  }

  if (damageByTeam.aurora > 0 || damageByTeam.crimson > 0) {
    addLog(m, `Round ${m.round}: Aurora dealt ${damageByTeam.aurora} damage, Crimson dealt ${damageByTeam.crimson}.`);
  }
  if (eventDue) triggerEvent(m, parts, at);
  for (const line of [...lines.slice(-3), ...deathLines.slice(-4)]) addLog(m, line);

  // Reset per-round choices for the next round. Bomb core damage buffs stay.
  for (const p of parts) {
    if (p.abandoned) continue;
    if (p.alive) {
      p.action = null;
      p.acted = 0;
      p.out_of_ring = 0;
      p.guard = 0;
      p.evasive = 0;
    }
  }
  m.round += 1;
  m.round_started = at;
}

/* ------------------------------------------------------------------ crystal */
function crystalStep(m, at, dt, countA, countB) {
  if (dt <= 0) return null;
  const pos = m.crystal_pos;
  if (countA === 0 && countB === 0) {
    if (pos === 0) return null;
    const step = CRYSTAL_SPEED * 2 * dt;
    m.crystal_pos = pos > 0 ? Math.max(0, pos - step) : Math.min(0, pos + step);
    return null;
  }
  if (countA > 0 && countB > 0) return null;
  if (countA > 0) {
    const speedMult = (pos < m.progress_a || pos < 0) ? 2 : 1;
    let target = pos + CRYSTAL_SPEED * speedMult * dt;
    if (m.checkpoint_a < 100) {
      if (pos < 50) target = Math.min(target, 50);
      else if (pos === 50) {
        const before = m.checkpoint_a;
        m.checkpoint_a = Math.min(100, m.checkpoint_a + CHECKPOINT_RATE * countA * dt);
        if (before < 100 && m.checkpoint_a >= 100) addLog(m, 'Aurora clears the center checkpoint! The crystal can move again.');
        m.crystal_pos = 50;
        return null;
      } else target = 50;
    }
    target = Math.min(100, target);
    m.crystal_pos = target;
    if (m.crystal_pos > m.progress_a) m.progress_a = m.crystal_pos;
    if (m.crystal_pos >= 100) return 'aurora';
    return null;
  }
  const speedMult = (-pos < m.progress_b || pos > 0) ? 2 : 1;
  let target = pos - CRYSTAL_SPEED * speedMult * dt;
  if (m.checkpoint_b < 100) {
    if (pos > -50) target = Math.max(target, -50);
    else if (pos === -50) {
      const before = m.checkpoint_b;
      m.checkpoint_b = Math.min(100, m.checkpoint_b + CHECKPOINT_RATE * countB * dt);
      if (before < 100 && m.checkpoint_b >= 100) addLog(m, 'Crimson clears the center checkpoint! The crystal can move again.');
      m.crystal_pos = -50;
      return null;
    } else target = -50;
  }
  target = Math.max(-100, target);
  m.crystal_pos = target;
  if (-m.crystal_pos > m.progress_b) m.progress_b = -m.crystal_pos;
  if (m.crystal_pos <= -100) return 'crimson';
  return null;
}

/* ------------------------------------------------------------------ settle */
function updateRecord(p, result, rewards, mode, at) {
  const row = ensureRecord(p.user_id);
  row.xp += rewards.xp || 0;
  row.series_xp += rewards.seriesXp || 0;
  row.marks += rewards.marks || 0;
  if (result === 'win') row.wins += 1;
  else if (result === 'loss') row.losses += 1;
  else row.draws += 1;
  if (mode === 'ranked') applyRankedResult(row, result);
  else if (result === 'loss') row.streak = 0;
  db.prepare(`UPDATE cv_records SET username = ?, xp = ?, series_xp = ?, marks = ?, wins = ?, losses = ?, draws = ?,
    tier_index = ?, riser = ?, stars = ?, credit = ?, streak = ?, season = ?, updated = ? WHERE user_id = ?`)
    .run(row.username, row.xp, row.series_xp, row.marks, row.wins, row.losses, row.draws,
      row.tier_index, row.riser, row.stars, row.credit, row.streak, row.season, at, p.user_id);
  return row;
}

function finishMatch(m, winner, reason, at) {
  if (m.phase === 'done') return;
  m.phase = 'done';
  m.winner = winner || 'draw';
  m.end_reason = reason || '';
  m.finished = at;
  const label = m.winner === 'draw' ? 'The match ends in a draw.' : `${TEAM_LABEL[m.winner]} wins the match.`;
  const reasonText = {
    goal: 'The crystal reached the goal.',
    time: 'Time expired and the trailing team was outside the crystal ring.',
    overtime_hold: 'The leading team held the opponent out of the crystal ring.',
    overtime_progress: 'The trailing team pushed past the opponent\'s progress record.',
    overtime_timeout: 'Overtime ended with neither team meeting a victory condition.',
    abandon: 'A team left the arena.',
    empty: 'No fighters remained in the arena.',
  }[reason] || '';
  addLog(m, `${label}${reasonText ? ` ${reasonText}` : ''}`);
  const parts = db.prepare('SELECT * FROM cv_participants WHERE match_id = ?').all(m.id);
  const settle = db.transaction(() => {
    for (const p of parts) {
      const result = m.winner === 'draw' ? 'draw' : (p.team === m.winner ? 'win' : 'loss');
      let rewards = { xp: 0, seriesXp: 0, marks: 0, expPct: 0, result, mode: m.mode };
      if (!p.abandoned && m.mode !== 'custom') {
        const base = REWARDS[result] || REWARDS.loss;
        rewards = { ...base, result, mode: m.mode };
        updateRecord(p, result, rewards, m.mode, at);
        const char = getChar(p.user_id);
        if (char && base.expPct) {
          const need = G.expNeeded(char.level);
          G.addExp(char, Math.max(1, Math.round(need * base.expPct)));
        }
      }
      db.prepare('UPDATE cv_participants SET rewards = ? WHERE id = ?').run(JSON.stringify(rewards), p.id);
      p.rewards = JSON.stringify(rewards);
      if (!p.abandoned) {
        const prize = m.mode === 'custom'
          ? 'Custom match: no rewards or rank changes.'
          : `${result === 'draw' ? 'Draw' : result === 'win' ? 'Victory' : 'Defeat'}: ${G.fmt(rewards.xp)} Vanguard EXP, ${G.fmt(rewards.seriesXp)} Season EXP, ${G.fmt(rewards.marks)} Vanguard Marks.`;
        log(p.user_id, `Crystal Vanguard ${m.arena_name} (#${m.id}): ${prize}`);
      }
    }
    if (m.mode === 'custom') {
      db.prepare("UPDATE cv_custom_rooms SET status = 'done' WHERE match_id = ?").run(m.id);
    }
  });
  settle();
}

function abandonParticipant(m, p, at, applyPenalty) {
  if (p.abandoned) return;
  p.abandoned = 1;
  p.alive = 0;
  p.hp = 0;
  p.out_of_ring = 1;
  p.action = null;
  p.acted = 0;
  addLog(m, `${p.username} leaves the arena.`);
  if (applyPenalty && m.mode !== 'custom') {
    const row = ensureRecord(p.user_id);
    db.prepare('UPDATE cv_records SET penalty_until = ?, updated = ? WHERE user_id = ?')
      .run(Math.max(row.penalty_until || 0, at + PENALTY_MS), at, p.user_id);
  }
}

function updateWaitingLive(m, at) {
  const arena = ARENA_BY_ID[m.arena_id];
  m.phase = 'live';
  m.started = at;
  m.live_ends = at + MATCH_MS;
  m.round_started = at;
  m.bound_until = at + BOUND_MS;
  m.event_at = arena && arena.event ? at + EVENT_MS : null;
  m.last_tick = at;
  addLog(m, `The match begins! Teams start at their bases. The crystal is bound for ${Math.round(BOUND_MS / 1000)} seconds.`);
}

function processMatch(m, at) {
  if (m.phase === 'waiting') {
    if (at < m.starts) { m.last_tick = at; saveMatch(m); return; }
    updateWaitingLive(m, at);
  }
  if (m.phase !== 'live' && m.phase !== 'overtime') return;
  const dt = Math.max(0, Math.min(1, (at - (m.last_tick || at)) / 1000));
  m.last_tick = at;
  let parts = participantsOf(m.id);

  // Auto-remove players who have been inactive for too long.
  for (const p of parts) {
    if (p.abandoned || p.alive === undefined) continue;
    if (at - (p.last_active || at) > INACTIVE_MS) {
      abandonParticipant(m, p, at, false);
      saveParticipant(p);
    }
  }

  // Teams with nobody left cannot continue.
  const activeA = parts.filter((p) => p.team === 'aurora' && !p.abandoned);
  const activeB = parts.filter((p) => p.team === 'crimson' && !p.abandoned);
  if (!activeA.length || !activeB.length) {
    const winner = !activeA.length && !activeB.length ? 'draw' : (activeA.length ? 'aurora' : 'crimson');
    finishMatch(m, winner, 'abandon', at);
    saveMatch(m);
    return;
  }

  // Retaliation: knocked-out fighters return with full health and reset timers.
  const respawned = [];
  for (const p of parts) {
    if (!p.alive && !p.abandoned && p.respawn_at && at >= p.respawn_at) {
      p.alive = 1;
      p.hp = p.max_hp;
      p.surge = 0;
      p.action = null;
      p.acted = 0;
      p.out_of_ring = 0;
      p.guard = 0;
      p.evasive = 0;
      p.buff_damage = 0;
      p.respawn_at = null;
      respawned.push(p.username);
      saveParticipant(p);
    }
  }
  if (respawned.length) addLog(m, `${respawned.join(', ')} return${respawned.length === 1 ? 's' : ''} to battle with full health.`);

  // A round lasts a fixed time so ring control can move the crystal during it.
  if (at - m.round_started >= ROUND_MS) {
    resolveRound(m, at, parts);
    for (const p of parts) if (!p.abandoned) saveParticipant(p);
    parts = participantsOf(m.id);
  }

  // Medicine kits come back one at a time.
  if (m.kits < MAX_KITS) {
    if (!m.next_kit_at) m.next_kit_at = at + KIT_RESPAWN_MS;
    else if (at >= m.next_kit_at) {
      m.kits += 1;
      m.next_kit_at = m.kits < MAX_KITS ? at + KIT_RESPAWN_MS : null;
      addLog(m, 'A fresh medicine kit appears in the arena.');
    }
  }

  let { countA, countB } = inRingCounts(parts);

  if (m.phase === 'live') {
    if (!m.unbound_notified && at >= m.bound_until) {
      m.unbound_notified = 1;
      addLog(m, 'The crystal is unbound! Hold the ring alone to move it along the line.');
    }
    const canMove = at >= m.bound_until;
    if (canMove) {
      const goal = crystalStep(m, at, dt, countA, countB);
      if (goal) {
        finishMatch(m, goal, 'goal', at);
        saveMatch(m);
        return;
      }
    }
    if (at >= m.live_ends) {
      const lead = m.progress_a > m.progress_b ? 'aurora' : (m.progress_b > m.progress_a ? 'crimson' : 'tie');
      if (lead !== 'tie') {
        const lowerInRing = lead === 'aurora' ? countB > 0 : countA > 0;
        if (!lowerInRing) {
          finishMatch(m, lead, 'time', at);
          saveMatch(m);
          return;
        }
      }
      m.phase = 'overtime';
      m.overtime_started = at;
      m.overtime_ends = at + OVERTIME_MS;
      m.overtime_lead = lead;
      m.overtime_clear_since = null;
      if (lead === 'tie') {
        addLog(m, `Time expires. Overtime begins! Both teams have ${Math.round(m.progress_a)} progress. Push the crystal to take the lead.`);
      } else {
        addLog(m, `Time expires. Overtime begins! ${TEAM_LABEL[lead]} leads on progress and must keep the other team out of the ring for ${Math.round(OVERTIME_HOLD_MS / 1000)} seconds.`);
      }
      saveMatch(m);
      return;
    }
  } else if (m.phase === 'overtime') {
    const goal = crystalStep(m, at, dt, countA, countB);
    if (goal) {
      finishMatch(m, goal, 'goal', at);
      saveMatch(m);
      return;
    }
    ({ countA, countB } = inRingCounts(parts));
    if (m.overtime_lead === 'tie') {
      if (m.progress_a > m.progress_b) { finishMatch(m, 'aurora', 'overtime_progress', at); saveMatch(m); return; }
      if (m.progress_b > m.progress_a) { finishMatch(m, 'crimson', 'overtime_progress', at); saveMatch(m); return; }
    } else {
      const trailing = m.overtime_lead === 'aurora' ? 'crimson' : 'aurora';
      const leadProg = m.overtime_lead === 'aurora' ? m.progress_a : m.progress_b;
      const trailProg = m.overtime_lead === 'aurora' ? m.progress_b : m.progress_a;
      if (trailProg > leadProg) {
        finishMatch(m, trailing, 'overtime_progress', at);
        saveMatch(m);
        return;
      }
      const oppCount = m.overtime_lead === 'aurora' ? countB : countA;
      if (oppCount === 0) {
        if (!m.overtime_clear_since) {
          m.overtime_clear_since = at;
          addLog(m, `${TEAM_LABEL[m.overtime_lead]} has cleared the ring! Keep the other team out for ${Math.round(OVERTIME_HOLD_MS / 1000)} seconds.`);
        } else if (at - m.overtime_clear_since >= OVERTIME_HOLD_MS) {
          finishMatch(m, m.overtime_lead, 'overtime_hold', at);
          saveMatch(m);
          return;
        }
      } else {
        m.overtime_clear_since = null;
      }
    }
    if (at >= m.overtime_ends) {
      finishMatch(m, 'draw', 'overtime_timeout', at);
      saveMatch(m);
      return;
    }
  }
  saveMatch(m);
}

function tick(at = now()) {
  const matches = db.prepare("SELECT * FROM cv_matches WHERE phase IN ('waiting','live','overtime')").all();
  for (const m of matches) {
    try { processMatch(m, at); }
    catch (e) { console.error('Crystal Vanguard tick failed:', e); }
  }
  matchmake(at);
}

/* ------------------------------------------------------------------ match views */
function actionList(m, p, canChoose) {
  const arena = ARENA_BY_ID[m.arena_id];
  const list = [];
  if (!p) return list;
  const add = (id, enabled, reason) => list.push({
    id, name: ACTIONS[id].name, desc: ACTIONS[id].desc, enabled: !!enabled, reason: reason || '',
  });
  add('strike', canChoose);
  add('guard', canChoose);
  add('mend', canChoose && m.kits > 0 && p.hp < p.max_hp,
    m.kits <= 0 ? 'No medicine kits are available.' : (p.hp >= p.max_hp ? 'You are at full health.' : ''));
  if (arena && arena.features.includes('sprint')) add('sprint', canChoose);
  if (arena && arena.features.includes('jump')) add('glyph', canChoose);
  add('surge', canChoose && p.surge >= 100, canChoose && p.surge < 100 ? 'Surge is not charged yet.' : '');
  return list;
}

function teamView(parts, team, at) {
  return parts.filter((p) => p.team === team).map((p) => ({
    id: p.id, username: p.username, team: p.team, slot: p.slot,
    className: p.class_name, role: p.role,
    hp: p.hp, maxHp: p.max_hp, alive: !!p.alive, abandoned: !!p.abandoned,
    respawnInMs: !p.alive && p.respawn_at ? Math.max(0, p.respawn_at - at) : 0,
    surge: p.surge || 0, action: p.action || null, acted: !!p.acted,
    outOfRing: !!p.out_of_ring, buffDamage: !!p.buff_damage,
    damageDone: p.damage_done || 0, healingDone: p.healing_done || 0,
    deaths: p.deaths || 0, kills: p.kills || 0,
    rewards: parse(p.rewards, {}),
  }));
}

function matchView(match, userId, at = now()) {
  if (!match) return null;
  const arena = ARENA_BY_ID[match.arena_id] || { id: match.arena_id, name: match.arena_name, features: [], event: null, desc: '' };
  const parts = participantsOf(match.id);
  const mine = parts.find((p) => p.user_id === userId) || null;
  const teamsMapped = {
    aurora: teamView(parts, 'aurora', at).map((p) => ({ ...p, you: !!(mine && p.id === mine.id) })),
    crimson: teamView(parts, 'crimson', at).map((p) => ({ ...p, you: !!(mine && p.id === mine.id) })),
  };
  const myTeam = mine ? mine.team : null;
  const livePhase = match.phase === 'live' || match.phase === 'overtime';
  const canAct = !!(livePhase && mine && mine.alive && !mine.abandoned && !mine.acted);
  const youAlive = !!(mine && mine.alive && !mine.abandoned);
  const counts = inRingCounts(parts);
  const remainingMs = match.phase === 'waiting'
    ? Math.max(0, match.starts - at)
    : match.phase === 'overtime'
      ? Math.max(0, (match.overtime_ends || at) - at)
      : match.phase === 'live'
        ? Math.max(0, (match.live_ends || at) - at)
        : 0;
  const chatRows = db.prepare('SELECT * FROM cv_chat WHERE match_id = ? ORDER BY id DESC LIMIT 12').all(match.id).reverse();
  return {
    id: match.id,
    mode: match.mode,
    modeLabel: MODE_LABEL[match.mode] || match.mode,
    arena: { id: arena.id, name: match.arena_name || arena.name, desc: arena.desc || '', features: arena.features || [], event: arena.event || null },
    phase: match.phase,
    statusLabel: match.phase === 'waiting' ? 'Warm-up' : match.phase === 'live' ? 'Live' : match.phase === 'overtime' ? 'Overtime' : 'Finished',
    created: match.created, starts: match.starts, started: match.started || null,
    liveEnds: match.live_ends || null, overtimeEnds: match.overtime_ends || null,
    remainingMs, round: match.round, roundEnds: livePhase ? match.round_started + ROUND_MS : null,
    boundUntil: match.bound_until, boundRemainingMs: Math.max(0, match.bound_until - at),
    crystalBound: at < match.bound_until,
    crystalPos: Math.round(match.crystal_pos * 10) / 10,
    progressA: Math.round(match.progress_a * 10) / 10,
    progressB: Math.round(match.progress_b * 10) / 10,
    checkpointA: Math.round(match.checkpoint_a * 10) / 10,
    checkpointB: Math.round(match.checkpoint_b * 10) / 10,
    kits: match.kits, nextKitAt: match.next_kit_at || null, maxKits: MAX_KITS, kitRespawnMs: KIT_RESPAWN_MS,
    eventAt: match.event_at || null, eventInMs: match.event_at ? Math.max(0, match.event_at - at) : null,
    lastEvent: match.last_event || '',
    overtimeLead: match.overtime_lead || null,
    overtimeHoldMs: OVERTIME_HOLD_MS,
    overtimeHoldLeftMs: match.overtime_lead && match.overtime_lead !== 'tie' && match.overtime_clear_since
      ? Math.max(0, OVERTIME_HOLD_MS - (at - match.overtime_clear_since)) : null,
    ringCounts: counts,
    winner: match.winner || null,
    winnerLabel: match.winner === 'draw' ? 'Draw' : (TEAM_LABEL[match.winner] || null),
    endReason: match.end_reason || '',
    finished: match.finished || null,
    teams: teamsMapped,
    yourTeam: myTeam,
    yourTeamLabel: myTeam ? TEAM_LABEL[myTeam] : null,
    canAct,
    youAlive,
    youAbandoned: !!(mine && mine.abandoned),
    actions: livePhase && !(mine && mine.abandoned) ? actionList(match, mine, canAct) : [],
    chat: chatRows.map((c) => ({ id: c.id, username: c.username, team: c.team, text: c.text, you: c.user_id === userId, created: c.created })),
    log: parse(match.log, []).slice(-30),
  };
}

function recentFor(userId, limit = 8) {
  const rows = db.prepare(`SELECT m.id, m.mode, m.arena_name, m.finished, m.winner, m.end_reason,
      p.team, p.rewards, p.damage_done, p.healing_done, p.kills, p.deaths
    FROM cv_matches m JOIN cv_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND p.abandoned = 0 AND m.phase = 'done'
    ORDER BY m.finished DESC, m.id DESC LIMIT ?`).all(userId, limit);
  return rows.map((r) => ({
    id: r.id, mode: r.mode, modeLabel: MODE_LABEL[r.mode] || r.mode, arenaName: r.arena_name,
    finished: r.finished, winner: r.winner,
    winnerLabel: r.winner === 'draw' ? 'Draw' : (TEAM_LABEL[r.winner] || null),
    result: r.winner === 'draw' ? 'draw' : (r.winner === r.team ? 'win' : 'loss'),
    yourTeam: r.team, endReason: r.end_reason,
    rewards: parse(r.rewards, {}),
    damageDone: r.damage_done || 0, healingDone: r.healing_done || 0, kills: r.kills || 0, deaths: r.deaths || 0,
  }));
}

function leaderboard(limit = 20) {
  const rows = db.prepare(`SELECT * FROM cv_records WHERE wins + losses + draws > 0
    ORDER BY tier_index DESC, credit DESC, riser DESC, stars DESC, wins DESC, username COLLATE NOCASE ASC LIMIT ?`).all(limit);
  return rows.map((r, i) => ({ place: i + 1, username: r.username, ...rankInfo(r), wins: r.wins, losses: r.losses, draws: r.draws, marks: r.marks }));
}

/* ------------------------------------------------------------------ custom rooms */
function roomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let tries = 0; tries < 20; tries++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
    if (!db.prepare('SELECT 1 FROM cv_custom_rooms WHERE code = ?').get(code)) return code;
  }
  return `CV${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

function roomMembers(roomId) {
  return db.prepare('SELECT * FROM cv_custom_members WHERE room_id = ? ORDER BY joined ASC, user_id ASC').all(roomId);
}
function roomForUser(userId) {
  return db.prepare(`SELECT DISTINCT r.* FROM cv_custom_rooms r
    LEFT JOIN cv_custom_members m ON m.room_id = r.id
    WHERE r.status = 'open' AND (r.host_id = ? OR m.user_id = ?) ORDER BY r.id DESC LIMIT 1`).get(userId, userId);
}
function customView(userId) {
  const room = roomForUser(userId);
  if (!room) return null;
  const members = roomMembers(room.id);
  const aurora = members.filter((m) => m.team === 'aurora').length;
  const crimson = members.filter((m) => m.team === 'crimson').length;
  return {
    id: room.id, code: room.code, host: room.host_id === userId,
    status: room.status,
    members: members.map((m) => ({
      username: m.username, className: m.class_name, team: m.team, teamLabel: TEAM_LABEL[m.team], you: m.user_id === userId,
    })),
    counts: { aurora, crimson, total: members.length },
    teamSize: TEAM_SIZE, matchSize: MATCH_SIZE,
    canStart: room.host_id === userId && members.length === MATCH_SIZE && aurora === TEAM_SIZE && crimson === TEAM_SIZE,
  };
}

/* ------------------------------------------------------------------ actions */
function joinQueue(userId, mode) {
  const at = now();
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  if (!['casual', 'ranked'].includes(mode)) return { error: 'Pick Casual or Ranked.' };
  if (char.level < MIN_LEVEL) return { error: `Crystal Vanguard needs level ${MIN_LEVEL}. You are level ${char.level}.` };
  const rec = ensureRecord(userId);
  if ((rec.penalty_until || 0) > at) {
    const mins = Math.ceil((rec.penalty_until - at) / 60000);
    return { error: `You cannot queue for ${mins} more minute${mins === 1 ? '' : 's'} after abandoning a match.` };
  }
  if (activeMatchFor(userId)) return { error: 'Finish your current Crystal Vanguard match first.' };
  if (db.prepare('SELECT 1 FROM cv_queue WHERE user_id = ?').get(userId)) return { error: 'You are already in a Crystal Vanguard queue.' };
  if (roomForUser(userId)) return { error: 'Leave your custom room before you join a queue.' };
  const cls = CL.classInfo(char.class);
  const sameClass = db.prepare('SELECT COUNT(*) c FROM cv_queue WHERE mode = ? AND class_name = ?').get(mode, cls.name).c;
  if (sameClass >= 2) return { error: `The ${MODE_LABEL[mode]} queue already has two ${cls.name} players. Try again when a match starts.` };
  db.prepare('INSERT INTO cv_queue (user_id, username, class_name, mode, joined) VALUES (?,?,?,?,?)')
    .run(userId, usernameOf(userId), cls.name, mode, at);
  matchmake(at);
  const q = queueView(userId, at);
  if (activeMatchFor(userId)) {
    return { ok: true, text: `Match found! ${MODE_LABEL[mode]} Crystal Vanguard starts in ${Math.round(START_MS / 1000)} seconds.` };
  }
  return {
    ok: true,
    text: `You join the ${MODE_LABEL[mode]} queue as ${cls.name} (${cls.role}). ${q.needed} more player${q.needed === 1 ? '' : 's'} needed for a ${TEAM_SIZE}v${TEAM_SIZE} match.`,
  };
}

function leaveQueue(userId) {
  const info = db.prepare('DELETE FROM cv_queue WHERE user_id = ?').run(userId);
  if (!info.changes) return { error: 'You are not in a Crystal Vanguard queue.' };
  return { ok: true, text: 'You leave the Crystal Vanguard queue.' };
}

function chooseAction(userId, matchIdRaw, actionRaw) {
  const matchId = parseInt(matchIdRaw, 10);
  const action = String(actionRaw || '').toLowerCase();
  const at = now();
  const match = db.prepare('SELECT * FROM cv_matches WHERE id = ?').get(matchId);
  if (!match) return { error: 'That match does not exist.' };
  if (match.phase !== 'live' && match.phase !== 'overtime') return { error: 'You cannot act during the warm-up.' };
  const p = db.prepare('SELECT * FROM cv_participants WHERE match_id = ? AND user_id = ?').get(matchId, userId);
  if (!p) return { error: 'You are not in that match.' };
  if (p.abandoned) return { error: 'You left that match.' };
  if (!p.alive) return { error: 'You are knocked out. Wait for your return.' };
  if (p.acted) return { error: 'You already chose an action this round.' };
  const arena = ARENA_BY_ID[match.arena_id];
  if (!ACTIONS[action]) return { error: 'Pick a valid action.' };
  if (action === 'sprint' && !(arena && arena.features.includes('sprint'))) return { error: 'This arena has no sprint zones.' };
  if (action === 'glyph' && !(arena && arena.features.includes('jump'))) return { error: 'This arena has no jump glyphs.' };
  if (action === 'surge' && p.surge < 100) return { error: 'Surge is not charged yet.' };
  if (action === 'mend' && (match.kits <= 0 || p.hp >= p.max_hp)) {
    return { error: match.kits <= 0 ? 'No medicine kits are available.' : 'You are already at full health.' };
  }
  const text = action === 'surge'
    ? `${SURGES[p.role] ? SURGES[p.role].name : 'Surge'} is ready to unleash.`
    : action === 'mend' ? 'Medicine kit claimed.' : action === 'sprint' ? 'Sprint started.' : action === 'glyph' ? 'Jump glyph used.' : action === 'guard' ? 'Guard stance set.' : 'Strike chosen.';

  db.transaction(() => {
    p.action = action;
    p.acted = 1;
    p.last_active = at;
    if (action === 'sprint') p.out_of_ring = 1;
    if (action === 'glyph') { p.out_of_ring = 1; p.evasive = 1; }
    if (action === 'guard') p.guard = 1;
    if (action === 'mend') {
      const m = db.prepare('SELECT * FROM cv_matches WHERE id = ?').get(matchId);
      const healed = Math.min(p.max_hp - p.hp, Math.round(p.max_hp * 0.5));
      p.hp += healed;
      p.healing_done = (p.healing_done || 0) + healed;
      const kitsLeft = m.kits - 1;
      const nextKit = m.next_kit_at || (kitsLeft < MAX_KITS ? at + KIT_RESPAWN_MS : null);
      db.prepare('UPDATE cv_matches SET kits = ?, next_kit_at = ? WHERE id = ?').run(kitsLeft, nextKit, matchId);
      addLog(m, `${p.username} claims a medicine kit and restores ${healed} health.`);
      db.prepare('UPDATE cv_matches SET log = ? WHERE id = ?').run(m.log, matchId);
      p.action = 'mend';
    }
    saveParticipant(p);
  })();
  tick();
  return { ok: true, text };
}

function abandonMatch(userId, matchIdRaw) {
  const matchId = parseInt(matchIdRaw, 10);
  const at = now();
  const match = db.prepare('SELECT * FROM cv_matches WHERE id = ?').get(matchId);
  if (!match) return { error: 'That match does not exist.' };
  if (match.phase === 'done') return { error: 'That match has already finished.' };
  const p = db.prepare('SELECT * FROM cv_participants WHERE match_id = ? AND user_id = ?').get(matchId, userId);
  if (!p) return { error: 'You are not in that match.' };
  if (p.abandoned) return { error: 'You already left that match.' };
  abandonParticipant(match, p, at, true);
  saveParticipant(p);
  saveMatch(match);
  tick(at);
  const penalty = match.mode === 'custom' ? '' : ' You cannot queue for 30 minutes.';
  return { ok: true, text: `You abandon the match.${penalty}` };
}

function sendChat(userId, matchIdRaw, textRaw) {
  const matchId = parseInt(matchIdRaw, 10);
  const match = db.prepare('SELECT * FROM cv_matches WHERE id = ?').get(matchId);
  if (!match || match.phase === 'done') return { error: 'That match is not active.' };
  let text = String(textRaw || '').trim();
  if (match.mode === 'custom') {
    text = text.slice(0, 120);
    if (!text) return { error: 'Type a message first.' };
  } else if (!QUICK_CHAT.includes(text)) {
    return { error: 'Pick a quick chat phrase.' };
  }
  const p = db.prepare('SELECT * FROM cv_participants WHERE match_id = ? AND user_id = ?').get(matchId, userId);
  if (!p) return { error: 'You are not in that match.' };
  if (p.abandoned) return { error: 'You left that match.' };
  db.prepare('INSERT INTO cv_chat (match_id, user_id, username, team, text, created) VALUES (?,?,?,?,?,?)')
    .run(matchId, userId, p.username, p.team, text, now());
  db.prepare('UPDATE cv_participants SET last_active = ? WHERE id = ?').run(now(), p.id);
  return { ok: true, text: '' };
}

/* ------------------------------------------------------------------ custom actions */
function createRoom(userId) {
  const at = now();
  if (activeMatchFor(userId)) return { error: 'Finish your current match first.' };
  if (db.prepare('SELECT 1 FROM cv_queue WHERE user_id = ?').get(userId)) return { error: 'Leave the queue before you create a custom room.' };
  if (roomForUser(userId)) return { error: 'You are already in a custom room.' };
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const cls = CL.classInfo(char.class);
  const code = roomCode();
  const id = db.transaction(() => {
    const info = db.prepare('INSERT INTO cv_custom_rooms (code, host_id, status, created) VALUES (?,?,?,?)').run(code, userId, 'open', at);
    const roomId = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO cv_custom_members (room_id, user_id, username, class_name, team, joined) VALUES (?,?,?,?,?,?)')
      .run(roomId, userId, usernameOf(userId), cls.name, 'aurora', at);
    return roomId;
  })();
  return { ok: true, roomId: id, text: `Custom room created. Share code ${code} with 9 other players. You are on team Aurora.` };
}

function joinRoom(userId, codeRaw) {
  const at = now();
  const code = String(codeRaw || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,10}$/.test(code)) return { error: 'Enter a valid room code.' };
  if (activeMatchFor(userId)) return { error: 'Finish your current match first.' };
  if (db.prepare('SELECT 1 FROM cv_queue WHERE user_id = ?').get(userId)) return { error: 'Leave the queue before you join a custom room.' };
  if (roomForUser(userId)) return { error: 'You are already in a custom room.' };
  const room = db.prepare("SELECT * FROM cv_custom_rooms WHERE code = ? AND status = 'open'").get(code);
  if (!room) return { error: 'No open custom room has that code.' };
  const members = roomMembers(room.id);
  if (members.length >= MATCH_SIZE) return { error: 'That custom room is full.' };
  const aura = members.filter((m) => m.team === 'aurora').length;
  const crim = members.filter((m) => m.team === 'crimson').length;
  let team;
  if (aura < TEAM_SIZE && (aura <= crim || crim >= TEAM_SIZE)) team = 'aurora';
  else if (crim < TEAM_SIZE) team = 'crimson';
  else return { error: 'That custom room has no open team spots.' };
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const cls = CL.classInfo(char.class);
  db.prepare('INSERT INTO cv_custom_members (room_id, user_id, username, class_name, team, joined) VALUES (?,?,?,?,?,?)')
    .run(room.id, userId, usernameOf(userId), cls.name, team, at);
  return { ok: true, text: `You join room ${room.code} on team ${TEAM_LABEL[team]} as ${cls.name}.` };
}

function leaveRoom(userId) {
  const room = roomForUser(userId);
  if (!room) return { error: 'You are not in a custom room.' };
  if (room.host_id === userId) {
    db.transaction(() => {
      db.prepare('DELETE FROM cv_custom_members WHERE room_id = ?').run(room.id);
      db.prepare('DELETE FROM cv_custom_rooms WHERE id = ?').run(room.id);
    })();
    return { ok: true, text: 'You close the custom room.' };
  }
  db.prepare('DELETE FROM cv_custom_members WHERE room_id = ? AND user_id = ?').run(room.id, userId);
  return { ok: true, text: 'You leave the custom room.' };
}

function startRoom(userId) {
  const at = now();
  const room = roomForUser(userId);
  if (!room) return { error: 'You are not in a custom room.' };
  if (room.host_id !== userId) return { error: 'Only the room host can start the match.' };
  const members = roomMembers(room.id);
  const aura = members.filter((m) => m.team === 'aurora');
  const crim = members.filter((m) => m.team === 'crimson');
  if (members.length !== MATCH_SIZE || aura.length !== TEAM_SIZE || crim.length !== TEAM_SIZE) {
    return { error: `Custom matches need ${TEAM_SIZE} players on each team (${aura.length}/${TEAM_SIZE} Aurora, ${crim.length}/${TEAM_SIZE} Crimson).` };
  }
  for (const m of members) {
    if (activeMatchFor(m.user_id)) return { error: `${m.username} is already in a match.` };
  }
  const arena = activeArena(at).def;
  const players = members.map((m) => ({ userId: m.user_id, username: m.username, className: m.class_name }));
  const teams = {
    aurora: aura.map((m) => ({ userId: m.user_id, username: m.username, className: m.class_name })),
    crimson: crim.map((m) => ({ userId: m.user_id, username: m.username, className: m.class_name })),
  };
  db.transaction(() => {
    const matchId = createMatch('custom', players, arena, at, teams);
    db.prepare("UPDATE cv_custom_rooms SET status = 'running', match_id = ? WHERE id = ?").run(matchId, room.id);
    db.prepare('DELETE FROM cv_custom_members WHERE room_id = ?').run(room.id);
  })();
  matchmake(at);
  return { ok: true, text: 'Custom match started! Team composition is unrestricted and results do not affect rank.' };
}

/* ------------------------------------------------------------------ top-level view */
function touchParticipant(userId) {
  const m = activeMatchFor(userId);
  if (!m) return;
  db.prepare('UPDATE cv_participants SET last_active = ? WHERE match_id = ? AND user_id = ?').run(now(), m.id, userId);
}

function view(userId) {
  const at = now();
  const char = getChar(userId);
  const rec = ensureRecord(userId);
  const active = activeMatchFor(userId);
  const last = lastMatchFor(userId);
  const arena = activeArena(at);
  const q = queueView(userId, at);
  return {
    rules: {
      minLevel: MIN_LEVEL,
      teamSize: TEAM_SIZE,
      matchSize: MATCH_SIZE,
      startMs: START_MS,
      boundMs: BOUND_MS,
      matchMs: MATCH_MS,
      overtimeMs: OVERTIME_MS,
      holdMs: OVERTIME_HOLD_MS,
      roundMs: ROUND_MS,
      respawnMs: RESPAWN_MS,
      penaltyMs: PENALTY_MS,
      activeActions: ACTIONS,
      surges: SURGES,
      quickChat: QUICK_CHAT,
      rewards: REWARDS,
      tiers: TIERS,
      arenas: ARENAS,
      arenaRotateMs: ARENA_ROTATE_MS,
      note: `Real players only. All fighters use fixed stats: gear, level and passives do not change combat power. Each team can have only one player of each class. Queue with ${MATCH_SIZE} players for a ${TEAM_SIZE}v${TEAM_SIZE} match.`,
      victory: [
        'Push the battle crystal to the enemy goal to win at once.',
        'When time runs out, the team with greater progress wins if the trailing team has nobody in the crystal ring.',
        'Otherwise the match enters overtime. The leading team wins by keeping the other team out of the ring for 3 seconds. The trailing team wins by beating the leader\'s progress record.',
        'If neither overtime condition is met before overtime ends, the match is a draw.',
      ],
      crystal: [
        'The crystal sits at the center and stays bound for 30 seconds after the match begins.',
        'The crystal moves only when one team stands in its ring alone. If both teams are in the ring, it stops.',
        'If neither team is in the ring, the crystal moves back toward the center.',
        'The crystal moves faster through ground your team has already pushed, and faster while it returns to the center.',
        'At the halfway checkpoint the crystal stops. Stay in the ring to fill the clear gauge; more teammates fill it faster. Clear progress is kept if the other team takes over.',
      ],
    },
    level: char ? char.level : 1,
    classInfo: char ? CL.classInfo(char.class) : null,
    canQueue: !!char && char.level >= MIN_LEVEL,
    arena: {
      id: arena.def.id, name: arena.def.name, desc: arena.def.desc,
      features: arena.def.features, event: arena.def.event,
      rotatesInMs: arena.rotatesInMs, rotateMs: ARENA_ROTATE_MS,
    },
    arenas: ARENAS.map((a, i) => ({ ...a, order: i + 1, active: a.id === arena.def.id })),
    queue: q,
    match: matchView(active, userId, at),
    lastMatch: !active ? matchView(last, userId, at) : null,
    custom: customView(userId),
    record: recordView(rec, at),
    leaderboard: leaderboard(),
    recent: recentFor(userId),
    season: { number: currentSeason(at), endsAt: seasonEndsAt(at) },
    serverNow: at,
  };
}

/* ------------------------------------------------------------------ routes */
function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Crystal Vanguard route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  const respond = (res, userId, r) => {
    if (r.error) return bad(res, r.error);
    tick();
    res.json({ ok: true, text: r.text || '', view: view(userId), state: stateFor ? stateFor(userId) : undefined });
  };

  app.get('/api/vanguard', auth, safe((req, res) => {
    tick();
    touchParticipant(req.userId);
    res.json(view(req.userId));
  }));

  app.post('/api/vanguard/queue/join', auth, safe((req, res) => {
    const mode = String(req.body.mode || 'casual').toLowerCase();
    respond(res, req.userId, joinQueue(req.userId, mode));
  }));

  app.post('/api/vanguard/queue/leave', auth, safe((req, res) => {
    respond(res, req.userId, leaveQueue(req.userId));
  }));

  app.post('/api/vanguard/action', auth, safe((req, res) => {
    respond(res, req.userId, chooseAction(req.userId, req.body.matchId, req.body.action));
  }));

  app.post('/api/vanguard/leave', auth, safe((req, res) => {
    respond(res, req.userId, abandonMatch(req.userId, req.body.matchId));
  }));

  app.post('/api/vanguard/chat', auth, safe((req, res) => {
    const r = sendChat(req.userId, req.body.matchId, req.body.text);
    if (r.error) return bad(res, r.error);
    tick();
    res.json({ ok: true, view: view(req.userId) });
  }));

  app.post('/api/vanguard/custom/create', auth, safe((req, res) => {
    respond(res, req.userId, createRoom(req.userId));
  }));

  app.post('/api/vanguard/custom/join', auth, safe((req, res) => {
    const code = clean ? clean(req.body.code, 12) : String(req.body.code || '');
    respond(res, req.userId, joinRoom(req.userId, code));
  }));

  app.post('/api/vanguard/custom/leave', auth, safe((req, res) => {
    respond(res, req.userId, leaveRoom(req.userId));
  }));

  app.post('/api/vanguard/custom/start', auth, safe((req, res) => {
    respond(res, req.userId, startRoom(req.userId));
  }));
}

// Keep queues, rounds, crystal movement and timers moving for idle clients.
const timer = setInterval(() => {
  try { tick(); } catch (e) { console.error('Crystal Vanguard tick failed:', e); }
}, 100);
if (timer.unref) timer.unref();

module.exports = {
  register, view, tick, matchmake, processMatch, finishMatch, activeArena, currentSeason,
  joinQueue, leaveQueue, chooseAction, abandonMatch, sendChat, createRoom, joinRoom, leaveRoom, startRoom,
  TEAM_SIZE, MATCH_SIZE, MIN_LEVEL, ARENAS, TIERS, ACTIONS, SURGES, QUICK_CHAT, REWARDS,
  START_MS, BOUND_MS, MATCH_MS, OVERTIME_MS, ROUND_MS, RESPAWN_MS, EVENT_MS, KIT_RESPAWN_MS,
  CRYSTAL_SPEED, CHECKPOINT_RATE, OVERTIME_HOLD_MS, PENALTY_MS, ARENA_ROTATE_MS, MAX_KITS, MAX_STARS,
};
