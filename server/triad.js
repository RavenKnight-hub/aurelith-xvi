'use strict';
// Triad Warfront: 72-player (3 x 24) three-team PvP warfront with rotating
// campaigns, objectives, War Zeal, respawn wards and placement rewards.
// Real players only. Fixed stats apply to all fighters.
const { db, getChar, log, now } = require('./db');
const G = require('./game');
const CL = require('./classes');

const TEAMS = ['aurora', 'crimson', 'amber'];
const TEAM_LABEL = { aurora: 'Aurora', crimson: 'Crimson', amber: 'Amber' };
const TEAM_SIZE = 24;
const MATCH_SIZE = TEAM_SIZE * TEAMS.length;
const MIN_LEVEL = 30;
const MAX_BH = 100;
const CAPTURE_WORK = 10;
const MAX_ACTIVE_SITES = 3;

const envInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const PREP_MS = envInt('TRIAD_PREP_MS', 45000);
const MATCH_MS = envInt('TRIAD_MATCH_MS', 20 * 60 * 1000);
const ROUND_MS = Math.max(50, envInt('TRIAD_ROUND_MS', 3000));
const RESPAWN_MS = envInt('TRIAD_RESPAWN_MS', 5000);
const WARD_MS = envInt('TRIAD_WARD_MS', 10000);
const ROTATE_MS = Math.max(1, envInt('TRIAD_ROTATE_MS', 24 * 60 * 60 * 1000));
const SCORE_TICK_MS = Math.max(50, envInt('TRIAD_SCORE_TICK_MS', 3000));
const SITE_MS = Math.max(50, envInt('TRIAD_SITE_MS', 30000));
const THRESHOLD_OVERRIDE = envInt('TRIAD_THRESHOLD', 0);

const SITE_RANK_ORDER = { B: 1, A: 2, S: 3 };
const SEIZE_RANKS = {
  B: { pool: 80, drain: 2 },
  A: { pool: 120, drain: 3 },
  S: { pool: 160, drain: 4 },
};
const SHATTER_RANKS = {
  B: { hp: 200, data: 50 },
  A: { hp: 300, data: 100 },
  S: { hp: 450, data: 200 },
};
const CLAIM_RANKS = {
  B: { claim: 50, rate: 5 },
  A: { claim: 100, rate: 10 },
  S: { claim: 200, rate: 20 },
};
const BANNER_POINTS = [0, 2, 4, 6, 10, 12, 14, 18, 20, 22];
const BH_KO = [4, 6, 8, 12, 16, 20];
const BH_ASSIST = [2, 3, 4, 6, 8, 10];
const BH_TIER_LABEL = ['None', 'I', 'II', 'III', 'IV', 'V'];

const SITE_SETS = {
  sunken_ruins: [
    { name: 'Old Gate' }, { name: 'Sunken Plaza' }, { name: 'West Terrace' },
    { name: 'East Terrace' }, { name: 'Broken Arch' }, { name: 'Flooded Stair' },
    { name: 'Moss Court' }, { name: 'Pillar Row' }, { name: 'Deep Well' },
  ],
  driftrock_isle: [
    { name: 'West Pylon', rank: 'B' }, { name: 'East Pylon', rank: 'B' },
    { name: 'North Pylon', rank: 'A' }, { name: 'South Pylon', rank: 'A' },
    { name: 'High Pylon', rank: 'S' }, { name: 'Deep Pylon', rank: 'S' },
  ],
  frostfield_basin: [
    { name: 'North Relic', rank: 'S' }, { name: 'South Relic', rank: 'S' },
    { name: 'West Relic', rank: 'A' }, { name: 'East Relic', rank: 'A' },
    { name: 'Low Relic', rank: 'B' }, { name: 'Far Relic', rank: 'B' },
  ],
  highsteppe_grounds: [
    { name: 'Dawn Stone', rank: 'B' }, { name: 'Wind Stone', rank: 'A' },
    { name: 'River Stone', rank: 'B' }, { name: 'Grass Stone', rank: 'A' },
    { name: 'Hill Stone', rank: 'S' }, { name: 'Sky Stone', rank: 'S' },
  ],
  snowspine_pass: [
    { name: 'East Crest', rank: 'B' }, { name: 'West Crest', rank: 'A' },
    { name: 'Frost Crest', rank: 'B' }, { name: 'Gale Crest', rank: 'A' },
    { name: 'Peak Crest', rank: 'S' }, { name: 'Star Crest', rank: 'S' },
  ],
};

const CAMPAIGNS = [
  {
    id: 'sunken_ruins', name: 'Sunken Ruins', campaign: 'Bannerhold', kind: 'secure',
    threshold: 2400, koPoints: 10, objectiveLabel: 'Banner', objectiveVerb: 'Capture',
    desc: 'Hold the nine banners across the ruins. Each held banner adds tactical rating over time.',
    objectiveDesc: 'Push an unclaimed or enemy banner. Each action adds capture work.',
  },
  {
    id: 'driftrock_isle', name: 'Driftrock Isle', campaign: 'Relic Hunt', kind: 'seize',
    threshold: 700, koPoints: 5, objectiveLabel: 'Memory Pylon', objectiveVerb: 'Work',
    desc: 'Control active memory pylons and extract their stored data before another team takes them.',
    objectiveDesc: 'Work a pylon you do not control. The team with the most work at the next score tick takes it over.',
  },
  {
    id: 'frostfield_basin', name: 'Frostfield Basin', campaign: 'Rimebreak', kind: 'shatter',
    threshold: 1600, koPoints: 8, objectiveLabel: 'Frozen Relic', objectiveVerb: 'Strike',
    desc: 'Break frozen relics for data. Higher ranks hold more data but take longer to break.',
    objectiveDesc: 'Strike the strongest active frozen relic. Damage is shared as data when it breaks.',
  },
  {
    id: 'highsteppe_grounds', name: 'Highsteppe Grounds', campaign: 'Oathstones', kind: 'naadam',
    threshold: 1400, koPoints: 8, objectiveLabel: 'Oathstone', objectiveVerb: 'Claim',
    desc: 'Claim active oathstones. A claimed oathstone pays rating for a short time and cannot be taken.',
    objectiveDesc: 'Claim an active oathstone. The first team to finish the claim work secures it.',
  },
  {
    id: 'snowspine_pass', name: 'Snowspine Pass', campaign: 'Crestfall', kind: 'triumph',
    threshold: 1400, koPoints: 8, objectiveLabel: 'Crest', objectiveVerb: 'Claim',
    desc: 'Claim active crests while snow and auroras change the battlefield.',
    objectiveDesc: 'Claim an active crest. Snow grants barriers, and auroras strengthen objective work.',
  },
];
const CAMPAIGN_BY_ID = Object.fromEntries(CAMPAIGNS.map((c) => [c.id, c]));
const FIXED_CAMPAIGN = CAMPAIGN_BY_ID[process.env.TRIAD_CAMPAIGN || ''] || null;

const REWARDS = {
  1: { xp: 1000, seriesXp: 1500, marks: 1000, pvePct: 0.12, label: '1st place' },
  2: { xp: 750, seriesXp: 1250, marks: 750, pvePct: 0.11, label: '2nd place' },
  3: { xp: 500, seriesXp: 1000, marks: 500, pvePct: 0.10, label: '3rd place' },
};
const THIRD_BONUS_STEP = 0.1;
const THIRD_BONUS_CAP = 5;

db.exec(`
CREATE TABLE IF NOT EXISTS triad_queue (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  class_name TEXT NOT NULL,
  role TEXT NOT NULL,
  joined INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS triad_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT NOT NULL,
  campaign_name TEXT NOT NULL,
  campaign_mode TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'waiting',
  created INTEGER NOT NULL,
  starts INTEGER NOT NULL,
  started INTEGER,
  live_ends INTEGER,
  round INTEGER NOT NULL DEFAULT 1,
  round_started INTEGER NOT NULL,
  score_tick_at INTEGER,
  weather TEXT NOT NULL DEFAULT '',
  snow_done INTEGER NOT NULL DEFAULT 0,
  aurora_done INTEGER NOT NULL DEFAULT 0,
  score_aurora INTEGER NOT NULL DEFAULT 0,
  score_crimson INTEGER NOT NULL DEFAULT 0,
  score_amber INTEGER NOT NULL DEFAULT 0,
  winner TEXT,
  end_reason TEXT NOT NULL DEFAULT '',
  finished INTEGER,
  objectives TEXT NOT NULL DEFAULT '[]',
  log TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS triad_participants (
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
  battle_high INTEGER NOT NULL DEFAULT 0,
  barrier INTEGER NOT NULL DEFAULT 0,
  alive INTEGER NOT NULL DEFAULT 1,
  respawn_at INTEGER,
  ward_until INTEGER NOT NULL DEFAULT 0,
  action TEXT,
  acted INTEGER NOT NULL DEFAULT 0,
  damage_done INTEGER NOT NULL DEFAULT 0,
  healing_done INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  assists INTEGER NOT NULL DEFAULT 0,
  abandoned INTEGER NOT NULL DEFAULT 0,
  rewards TEXT NOT NULL DEFAULT '{}',
  joined INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS triad_participants_match ON triad_participants (match_id);
CREATE INDEX IF NOT EXISTS triad_participants_user ON triad_participants (user_id, match_id);
CREATE TABLE IF NOT EXISTS triad_records (
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  series_xp INTEGER NOT NULL DEFAULT 0,
  marks INTEGER NOT NULL DEFAULT 0,
  firsts INTEGER NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0,
  thirds INTEGER NOT NULL DEFAULT 0,
  played INTEGER NOT NULL DEFAULT 0,
  third_bonus INTEGER NOT NULL DEFAULT 0,
  last_result TEXT NOT NULL DEFAULT '',
  last_reward TEXT NOT NULL DEFAULT '{}',
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS triad_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  team TEXT NOT NULL,
  text TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS triad_chat_team ON triad_chat (match_id, team, id);
`);

const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

function usernameOf(userId) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return u ? u.username : 'Adventurer';
}
function zeroTeams() {
  return { aurora: 0, crimson: 0, amber: 0 };
}
function scoreOf(m, team) {
  return m[`score_${team}`] || 0;
}
function addScore(m, team, amount) {
  m[`score_${team}`] = Math.max(0, scoreOf(m, team) + amount);
}
function effectiveThreshold(def) {
  return THRESHOLD_OVERRIDE || def.threshold;
}

/* ------------------------------------------------------------------ campaign */
function activeCampaign(at = now()) {
  const slot = Math.floor(at / ROTATE_MS);
  const def = FIXED_CAMPAIGN || CAMPAIGNS[((slot % CAMPAIGNS.length) + CAMPAIGNS.length) % CAMPAIGNS.length];
  const nextAt = (slot + 1) * ROTATE_MS;
  return { def, slot, nextAt, rotatesInMs: Math.max(0, nextAt - at) };
}

/* ------------------------------------------------------------------ records */
function ensureRecord(userId) {
  const name = usernameOf(userId);
  db.prepare('INSERT OR IGNORE INTO triad_records (user_id, username, updated) VALUES (?, ?, ?)')
    .run(userId, name, now());
  return db.prepare('SELECT * FROM triad_records WHERE user_id = ?').get(userId);
}
function recordView(row) {
  const stacks = Math.min(THIRD_BONUS_CAP, row.third_bonus || 0);
  return {
    username: row.username,
    xp: row.xp || 0,
    seriesXp: row.series_xp || 0,
    marks: row.marks || 0,
    firsts: row.firsts || 0,
    seconds: row.seconds || 0,
    thirds: row.thirds || 0,
    played: row.played || 0,
    thirdBonusStacks: stacks,
    thirdBonusPct: Math.round(stacks * THIRD_BONUS_STEP * 100),
    lastResult: row.last_result || '',
    lastReward: parse(row.last_reward, null),
  };
}

/* ------------------------------------------------------------------ queue */
function queueCount() {
  return db.prepare('SELECT COUNT(*) c FROM triad_queue').get().c;
}
function queueView(userId, at = now()) {
  const mine = db.prepare('SELECT * FROM triad_queue WHERE user_id = ?').get(userId);
  const rows = db.prepare('SELECT * FROM triad_queue ORDER BY joined ASC, user_id ASC').all();
  return {
    queued: !!mine,
    count: rows.length,
    needed: Math.max(0, MATCH_SIZE - rows.length),
    matchSize: MATCH_SIZE,
    teamSize: TEAM_SIZE,
    position: mine ? rows.findIndex((r) => r.user_id === userId) + 1 : 0,
    waited: mine ? at - mine.joined : 0,
    entries: rows.map((r) => ({
      username: r.username, className: r.class_name, role: r.role, you: r.user_id === userId,
    })),
  };
}
function activeMatchFor(userId) {
  return db.prepare(`SELECT m.* FROM triad_matches m
    JOIN triad_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND p.abandoned = 0 AND m.phase IN ('waiting','live')
    ORDER BY m.id DESC LIMIT 1`).get(userId);
}
function lastMatchFor(userId) {
  return db.prepare(`SELECT m.* FROM triad_matches m
    JOIN triad_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND m.phase = 'done'
    ORDER BY m.finished DESC, m.id DESC LIMIT 1`).get(userId);
}

function addLog(m, line) {
  const arr = parse(m.log, []);
  arr.push(line);
  m.log = JSON.stringify(arr.slice(-100));
}

function createMatch(players, def, at) {
  const starts = at + PREP_MS;
  const info = db.prepare(`INSERT INTO triad_matches
    (campaign_id, campaign_name, campaign_mode, phase, created, starts, round_started, log)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(def.id, def.name, def.campaign, 'waiting', at, starts, at,
      JSON.stringify([`Match found on ${def.name} (${def.campaign}). Teams are Aurora, Crimson and Amber. The starting camps open in ${Math.round(PREP_MS / 1000)} seconds.`]));
  const matchId = Number(info.lastInsertRowid);
  const ins = db.prepare(`INSERT INTO triad_participants
    (match_id, user_id, username, team, slot, class_name, role, hp, max_hp, joined)
    VALUES (?,?,?,?,?,?,?,100,100,?)`);
  const slots = zeroTeams();
  players.forEach((p, i) => {
    const team = TEAMS[i % TEAMS.length];
    slots[team] += 1;
    const cls = CL.classInfo(p.className);
    ins.run(matchId, p.userId, p.username, team, slots[team], cls.name, cls.role, at);
  });
  return matchId;
}

function matchmake(at = now()) {
  const created = [];
  let rows = db.prepare('SELECT * FROM triad_queue ORDER BY joined ASC, user_id ASC').all();
  while (rows.length >= MATCH_SIZE) {
    const group = rows.slice(0, MATCH_SIZE);
    rows = rows.slice(MATCH_SIZE);
    const def = activeCampaign(at).def;
    const players = group.map((r) => ({ userId: r.user_id, username: r.username, className: r.class_name }));
    const id = db.transaction(() => {
      const matchId = createMatch(players, def, at);
      for (const r of group) db.prepare('DELETE FROM triad_queue WHERE user_id = ?').run(r.user_id);
      return matchId;
    })();
    created.push(id);
  }
  return created;
}

/* ------------------------------------------------------------------ participants */
function participantsOf(matchId) {
  return db.prepare('SELECT * FROM triad_participants WHERE match_id = ? ORDER BY team DESC, slot ASC, id ASC').all(matchId);
}
function saveParticipant(p) {
  db.prepare(`UPDATE triad_participants SET hp = ?, battle_high = ?, barrier = ?, alive = ?, respawn_at = ?,
    ward_until = ?, action = ?, acted = ?, damage_done = ?, healing_done = ?, kills = ?, deaths = ?, assists = ?,
    abandoned = ?, rewards = ? WHERE id = ?`)
    .run(p.hp, p.battle_high || 0, p.barrier || 0, p.alive ? 1 : 0, p.respawn_at || null,
      p.ward_until || 0, p.action || null, p.acted ? 1 : 0, p.damage_done || 0, p.healing_done || 0,
      p.kills || 0, p.deaths || 0, p.assists || 0, p.abandoned ? 1 : 0, p.rewards || '{}', p.id);
}
function saveMatch(m) {
  db.prepare(`UPDATE triad_matches SET phase = ?, started = ?, live_ends = ?, round = ?, round_started = ?,
    score_tick_at = ?, weather = ?, snow_done = ?, aurora_done = ?,
    score_aurora = ?, score_crimson = ?, score_amber = ?, winner = ?, end_reason = ?, finished = ?,
    objectives = ?, log = ? WHERE id = ?`)
    .run(m.phase, m.started || null, m.live_ends || null, m.round, m.round_started,
      m.score_tick_at || null, m.weather || '', m.snow_done ? 1 : 0, m.aurora_done ? 1 : 0,
      m.score_aurora || 0, m.score_crimson || 0, m.score_amber || 0, m.winner || null,
      m.end_reason || '', m.finished || null, m.objectives || '[]', m.log, m.id);
}

/* ------------------------------------------------------------------ battle high */
function bhTier(rating) {
  return Math.min(5, Math.floor(Math.max(0, Math.min(MAX_BH, rating || 0)) / 20));
}
function bhMult(rating) {
  return 1 + bhTier(rating) * 0.1;
}
function addBattleHigh(p, gain, lines) {
  if (!gain) return;
  const before = p.battle_high || 0;
  p.battle_high = Math.min(MAX_BH, before + gain);
  if (before < MAX_BH && p.battle_high >= MAX_BH) lines.push(`${p.username} reaches War Zeal V!`);
}

/* ------------------------------------------------------------------ objectives */
function initialSites(def) {
  const list = SITE_SETS[def.id] || [];
  if (def.kind === 'secure') {
    return list.map((s, i) => ({ id: i + 1, name: s.name, rank: '', owner: null, capture: zeroTeams() }));
  }
  return list.map((s, i) => {
    const base = { id: i + 1, name: s.name, rank: s.rank, state: 'inactive', activate_at: 0, owner: null };
    if (def.kind === 'seize') {
      const cfg = SEIZE_RANKS[s.rank];
      return { ...base, maxPool: cfg.pool, pool: cfg.pool, drain: cfg.drain, pressure: zeroTeams() };
    }
    if (def.kind === 'shatter') {
      const cfg = SHATTER_RANKS[s.rank];
      return { ...base, maxHp: cfg.hp, hp: cfg.hp, data: cfg.data, damage: zeroTeams() };
    }
    const cfg = CLAIM_RANKS[s.rank];
    return { ...base, work: zeroTeams(), claim: cfg.claim, rate: cfg.rate, claim_at: null, expires_at: null };
  });
}

function activateSites(m, sites, def, at) {
  if (def.kind === 'secure') return;
  const live = sites.filter((s) => s.state === 'active' || s.state === 'claimed').length;
  let open = MAX_ACTIVE_SITES - live;
  for (const s of sites) {
    if (open <= 0) break;
    if (s.state !== 'inactive' || (s.activate_at && s.activate_at > at)) continue;
    s.state = 'active';
    s.owner = null;
    s.activate_at = null;
    if (def.kind === 'seize') {
      s.pool = s.maxPool;
      s.pressure = zeroTeams();
    } else if (def.kind === 'shatter') {
      s.hp = s.maxHp;
      s.damage = zeroTeams();
    } else {
      s.work = zeroTeams();
      s.claim_at = null;
      s.expires_at = null;
    }
    open -= 1;
    addLog(m, `${s.rank}-rank ${def.objectiveLabel} ${s.name} activates.`);
  }
}

function applyObjectiveWork(m, def, at, parts) {
  const actors = parts.filter((p) => p.alive && !p.abandoned && p.action === 'objective');
  if (!actors.length) return;
  const sites = parse(m.objectives, []);
  if (def.kind === 'secure') {
    for (const team of TEAMS) {
      let workers = actors.filter((p) => p.team === team).length;
      if (!workers) continue;
      const targets = sites
        .filter((s) => s.owner !== team)
        .sort((a, b) => ((a.owner === null ? 0 : 1) - (b.owner === null ? 0 : 1)) || (a.id - b.id));
      for (const s of targets) {
        if (workers <= 0) break;
        const have = s.capture[team] || 0;
        const put = Math.min(workers, Math.max(0, CAPTURE_WORK - have));
        if (!put) continue;
        s.capture[team] = have + put;
        workers -= put;
        if (s.capture[team] >= CAPTURE_WORK) {
          s.owner = team;
          s.capture = zeroTeams();
          addLog(m, `${TEAM_LABEL[team]} captures ${s.name}.`);
        }
      }
    }
  } else if (def.kind === 'seize') {
    const active = sites
      .filter((s) => s.state === 'active' && s.pool > 0)
      .sort((a, b) => (SITE_RANK_ORDER[b.rank] - SITE_RANK_ORDER[a.rank]) || (a.id - b.id));
    if (!active.length) {
      m.objectives = JSON.stringify(sites);
      return;
    }
    for (const team of TEAMS) {
      let workers = actors.filter((p) => p.team === team).length;
      if (!workers) continue;
      const targets = [
        ...active.filter((s) => s.owner !== team),
        ...active.filter((s) => s.owner === team),
      ];
      let i = 0;
      while (workers > 0 && targets.length) {
        const s = targets[i % targets.length];
        s.pressure[team] = (s.pressure[team] || 0) + 1;
        workers -= 1;
        i += 1;
      }
    }
  } else if (def.kind === 'shatter') {
    const active = sites
      .filter((s) => s.state === 'active' && s.hp > 0)
      .sort((a, b) => (SITE_RANK_ORDER[b.rank] - SITE_RANK_ORDER[a.rank]) || (a.id - b.id));
    if (!active.length) {
      m.objectives = JSON.stringify(sites);
      return;
    }
    const dmgBySite = new Map(active.map((s) => [s.id, zeroTeams()]));
    for (const team of TEAMS) {
      const workers = actors.filter((p) => p.team === team);
      workers.forEach((p, i) => {
        const s = active[i % active.length];
        const amount = Math.round(20 * bhMult(p.battle_high || 0));
        dmgBySite.get(s.id)[team] += amount;
      });
    }
    for (const s of active) {
      const fresh = dmgBySite.get(s.id);
      const total = TEAMS.reduce((sum, t) => sum + fresh[t], 0);
      if (!total) continue;
      let totalDamage = 0;
      for (const t of TEAMS) {
        s.damage[t] = (s.damage[t] || 0) + fresh[t];
        totalDamage += s.damage[t];
      }
      s.hp = Math.max(0, s.hp - total);
      if (s.hp > 0) continue;
      const data = SHATTER_RANKS[s.rank].data;
      const shares = { aurora: 0, crimson: 0, amber: 0 };
      let given = 0;
      for (const t of TEAMS) {
        shares[t] = totalDamage ? Math.floor((data * s.damage[t]) / totalDamage) : 0;
        given += shares[t];
      }
      let left = data - given;
      const order = [...TEAMS].sort((a, b) => {
        const fa = totalDamage ? (data * s.damage[a]) / totalDamage - shares[a] : 0;
        const fb = totalDamage ? (data * s.damage[b]) / totalDamage - shares[b] : 0;
        return (fb - fa) || (s.damage[b] - s.damage[a]) || (TEAMS.indexOf(a) - TEAMS.indexOf(b));
      });
      for (let i = 0; left > 0; i += 1, left -= 1) shares[order[i % order.length]] += 1;
      const top = [...TEAMS].sort((a, b) => (s.damage[b] - s.damage[a]) || (TEAMS.indexOf(a) - TEAMS.indexOf(b)))[0];
      for (const t of TEAMS) addScore(m, t, shares[t]);
      addLog(m, `${TEAM_LABEL[top]} breaks the ${s.rank}-rank ${def.objectiveLabel} ${s.name}. ${data} data is shared by damage.`);
      s.state = 'inactive';
      s.owner = null;
      s.hp = s.maxHp;
      s.damage = zeroTeams();
      s.activate_at = at + SITE_MS;
    }
  } else {
    const active = sites
      .filter((s) => s.state === 'active')
      .sort((a, b) => (SITE_RANK_ORDER[b.rank] - SITE_RANK_ORDER[a.rank]) || (a.id - b.id));
    if (!active.length) {
      m.objectives = JSON.stringify(sites);
      return;
    }
    const weatherMult = m.weather === 'aurora' ? 1.5 : 1;
    for (const team of TEAMS) {
      let workers = actors.filter((p) => p.team === team).length;
      if (!workers) continue;
      workers = Math.ceil(workers * weatherMult);
      let i = 0;
      while (workers > 0) {
        const s = active[i % active.length];
        s.work[team] = (s.work[team] || 0) + 1;
        workers -= 1;
        i += 1;
      }
    }
    for (const s of active) {
      const top = TEAMS
        .map((t) => ({ t, w: s.work[t] || 0 }))
        .sort((a, b) => (b.w - a.w) || (TEAMS.indexOf(a.t) - TEAMS.indexOf(b.t)))[0];
      if (top.w < CAPTURE_WORK) continue;
      const cfg = CLAIM_RANKS[s.rank];
      s.state = 'claimed';
      s.owner = top.t;
      s.claim_at = at;
      s.expires_at = at + SITE_MS;
      s.work = zeroTeams();
      addScore(m, top.t, cfg.claim);
      addLog(m, `${TEAM_LABEL[top.t]} claims the ${s.rank}-rank ${def.objectiveLabel} ${s.name} (+${cfg.claim}).`);
    }
  }
  m.objectives = JSON.stringify(sites);
}

function scoreTick(m, def, at) {
  const sites = parse(m.objectives, []);
  if (def.kind === 'secure') {
    const held = zeroTeams();
    for (const s of sites) if (s.owner) held[s.owner] += 1;
    for (const t of TEAMS) addScore(m, t, BANNER_POINTS[held[t]] || 0);
  } else if (def.kind === 'seize') {
    for (const s of sites) {
      if (s.state !== 'active') continue;
      let topTeam = null;
      let top = 0;
      for (const t of TEAMS) {
        const v = s.pressure[t] || 0;
        if (v > top) { top = v; topTeam = t; }
      }
      if (topTeam && s.owner !== topTeam) {
        s.owner = topTeam;
        addLog(m, `${TEAM_LABEL[topTeam]} takes control of the ${s.rank}-rank ${def.objectiveLabel} ${s.name}.`);
      }
      s.pressure = zeroTeams();
      if (s.owner && s.pool > 0) {
        const drain = Math.min(s.pool, SEIZE_RANKS[s.rank].drain);
        s.pool -= drain;
        addScore(m, s.owner, drain);
        if (s.pool <= 0) {
          addLog(m, `${s.name} is drained and goes quiet.`);
          s.state = 'inactive';
          s.owner = null;
          s.activate_at = at + SITE_MS;
        }
      }
    }
  } else if (def.kind === 'naadam' || def.kind === 'triumph') {
    for (const s of sites) {
      if (s.state !== 'claimed' || !s.owner) continue;
      addScore(m, s.owner, CLAIM_RANKS[s.rank].rate);
      if (s.expires_at && at >= s.expires_at) {
        addLog(m, `${TEAM_LABEL[s.owner]}'s hold on ${s.name} ends.`);
        s.state = 'inactive';
        s.owner = null;
        s.claim_at = null;
        s.expires_at = null;
        s.activate_at = at + SITE_MS;
      }
    }
  }
  activateSites(m, sites, def, at);
  m.objectives = JSON.stringify(sites);
  const threshold = effectiveThreshold(def);
  const reached = TEAMS.filter((t) => scoreOf(m, t) >= threshold);
  if (reached.length) {
    finishMatch(m, 'threshold', at);
    return true;
  }
  return false;
}

/* ------------------------------------------------------------------ combat */
function knockOut(p, at, lines, cause) {
  p.alive = 0;
  p.hp = 0;
  p.barrier = 0;
  p.ward_until = 0;
  p.respawn_at = at + RESPAWN_MS;
  p.action = null;
  p.acted = 0;
  p.deaths = (p.deaths || 0) + 1;
  lines.push(`${p.username} is knocked out${cause ? ` by ${cause}` : ''} and returns in ${Math.round(RESPAWN_MS / 1000)} seconds.`);
}

function resolveRound(m, def, at, parts) {
  const startAlive = parts.filter((p) => p.alive && !p.abandoned);
  if (!startAlive.length) {
    m.round += 1;
    m.round_started = at;
    return;
  }
  const guardSet = new Set(startAlive.filter((p) => p.action === 'guard').map((p) => p.id));
  const damage = new Map(parts.map((p) => [p.id, 0]));
  const dealt = new Map(parts.map((p) => [p.id, 0]));
  const heal = new Map(parts.map((p) => [p.id, 0]));
  const hits = new Map();

  const addDamage = (target, amount, source) => {
    if (!target || !target.alive || target.abandoned) return;
    if ((target.ward_until || 0) > at) return;
    let dmg = amount;
    if (guardSet.has(target.id)) dmg = Math.max(1, Math.round(dmg * 0.35));
    damage.set(target.id, (damage.get(target.id) || 0) + dmg);
    if (source) {
      dealt.set(source.id, (dealt.get(source.id) || 0) + dmg);
      if (!hits.has(target.id)) hits.set(target.id, []);
      hits.get(target.id).push(source);
    }
  };

  for (const p of startAlive) {
    const act = p.action || 'strike';
    if (act === 'guard') {
      const enemies = startAlive.filter((e) => e.team !== p.team && (e.ward_until || 0) <= at);
      if (enemies.length) {
        const target = enemies[randInt(0, enemies.length - 1)];
        addDamage(target, randInt(3, 6), p);
      }
    } else if (act === 'strike') {
      if (p.role === 'Healer') {
        const allies = startAlive.filter((a) => a.team === p.team);
        allies.sort((a, b) => (a.hp / a.max_hp - b.hp / b.max_hp) || (a.id - b.id));
        const target = allies[0];
        if (target) {
          const amount = Math.round(randInt(12, 18) * bhMult(p.battle_high || 0));
          heal.set(target.id, (heal.get(target.id) || 0) + amount);
        }
      } else {
        const enemies = startAlive.filter((e) => e.team !== p.team && (e.ward_until || 0) <= at);
        if (enemies.length) {
          const target = enemies[randInt(0, enemies.length - 1)];
          const base = p.role === 'Tank' ? randInt(15, 21) : randInt(18, 26);
          addDamage(target, Math.round(base * bhMult(p.battle_high || 0)), p);
        }
      }
    }
  }

  for (const p of parts) {
    if (!p.alive || p.abandoned) continue;
    let taken = damage.get(p.id) || 0;
    if (taken > 0 && (p.barrier || 0) > 0) {
      const absorb = Math.min(p.barrier, taken);
      p.barrier -= absorb;
      taken -= absorb;
    }
    if (taken > 0) p.hp = Math.max(0, p.hp - taken);
    const healed = heal.get(p.id) || 0;
    if (healed > 0) {
      const before = p.hp;
      p.hp = Math.min(p.max_hp, p.hp + healed);
      p.healing_done = (p.healing_done || 0) + Math.max(0, p.hp - before);
    }
    p.damage_done = (p.damage_done || 0) + (dealt.get(p.id) || 0);
  }

  const deathLines = [];
  const highLines = [];
  let fallen = 0;
  for (const p of parts) {
    if (!p.alive || p.abandoned || p.hp > 0) continue;
    const sources = hits.get(p.id) || [];
    const unique = [];
    for (const s of sources) if (!unique.some((u) => u.id === s.id)) unique.push(s);
    const killer = sources.length ? sources[sources.length - 1] : null;
    const bracket = bhTier(p.battle_high || 0);
    if (killer) {
      killer.kills = (killer.kills || 0) + 1;
      addBattleHigh(killer, BH_KO[bracket], highLines);
      addScore(m, killer.team, def.koPoints);
    }
    for (const s of unique) {
      if (killer && s.id === killer.id) continue;
      s.assists = (s.assists || 0) + 1;
      addBattleHigh(s, BH_ASSIST[bracket], highLines);
    }
    addScore(m, p.team, -def.koPoints);
    fallen += 1;
    knockOut(p, at, deathLines, killer ? killer.username : null);
  }

  applyObjectiveWork(m, def, at, parts);

  if (fallen) addLog(m, `Round ${m.round}: ${fallen} fighter${fallen === 1 ? '' : 's'} knocked out.`);
  for (const line of highLines.slice(-4)) addLog(m, line);
  for (const line of deathLines.slice(-6)) addLog(m, line);

  for (const p of parts) {
    if (p.abandoned || !p.alive) continue;
    p.action = null;
    p.acted = 0;
  }
  m.round += 1;
  m.round_started = at;
}

/* ------------------------------------------------------------------ weather */
function weatherTick(m, def, at, parts) {
  if (def.kind !== 'triumph') return false;
  let changed = false;
  if (!m.snow_done && at >= m.started + Math.round(MATCH_MS * 0.2)) {
    m.snow_done = 1;
    m.weather = 'snow';
    changed = true;
    addLog(m, 'Snow falls over the pass. Every living fighter gains a 25-point snow barrier.');
    for (const p of parts) {
      if (!p.alive || p.abandoned) continue;
      p.barrier = Math.max(p.barrier || 0, 25);
      saveParticipant(p);
    }
  }
  if (!m.aurora_done && at >= m.started + Math.round(MATCH_MS * 0.55)) {
    m.aurora_done = 1;
    m.weather = 'aurora';
    changed = true;
    addLog(m, 'Auroras light the sky. Objective work is 50% stronger.');
  }
  return changed;
}

/* ------------------------------------------------------------------ finish */
function placementFor(team, scores) {
  const mine = scores[team] || 0;
  return 1 + TEAMS.filter((t) => t !== team && (scores[t] || 0) > mine).length;
}

function finishMatch(m, reason, at) {
  if (m.phase === 'done') return;
  const scores = { aurora: scoreOf(m, 'aurora'), crimson: scoreOf(m, 'crimson'), amber: scoreOf(m, 'amber') };
  const top = TEAMS.filter((t) => placementFor(t, scores) === 1);
  const winner = top.length === 1 ? top[0] : 'draw';
  m.phase = 'done';
  m.winner = winner;
  m.end_reason = reason || '';
  m.finished = at;
  const def = CAMPAIGN_BY_ID[m.campaign_id];
  const label = winner === 'draw' ? 'The battle ends in a draw.' : `${TEAM_LABEL[winner]} wins the battle.`;
  addLog(m, `${label} Aurora ${scores.aurora}, Crimson ${scores.crimson}, Amber ${scores.amber}.`);
  const parts = db.prepare('SELECT * FROM triad_participants WHERE match_id = ?').all(m.id);
  const settle = db.transaction(() => {
    for (const p of parts) {
      const place = placementFor(p.team, scores);
      const base = REWARDS[place] || REWARDS[3];
      const rec = ensureRecord(p.user_id);
      const stacks = Math.min(THIRD_BONUS_CAP, Math.max(0, rec.third_bonus || 0));
      const mult = 1 + stacks * THIRD_BONUS_STEP;
      const rewards = {
        place,
        xp: Math.round(base.xp * mult),
        seriesXp: Math.round(base.seriesXp * mult),
        marks: Math.round(base.marks * mult),
        bonusPct: Math.round(stacks * THIRD_BONUS_STEP * 100),
        levelPct: base.pvePct,
        levelExp: 0,
        campaign: def.name,
        campaignMode: def.campaign,
      };
      const char = getChar(p.user_id);
      if (char) {
        rewards.levelExp = Math.max(1, Math.round(G.expNeeded(char.level) * base.pvePct));
        G.addExp(char, rewards.levelExp);
      }
      const nextBonus = place === 1 ? 0 : (place === 3 ? Math.min(THIRD_BONUS_CAP, stacks + 1) : stacks);
      db.prepare(`UPDATE triad_records SET username = ?, xp = xp + ?, series_xp = series_xp + ?, marks = marks + ?,
        firsts = firsts + ?, seconds = seconds + ?, thirds = thirds + ?, played = played + ?,
        third_bonus = ?, last_result = ?, last_reward = ?, updated = ? WHERE user_id = ?`)
        .run(p.username, rewards.xp, rewards.seriesXp, rewards.marks,
          place === 1 ? 1 : 0, place === 2 ? 1 : 0, place === 3 ? 1 : 0, 1,
          nextBonus, `settled:${m.id}`, JSON.stringify(rewards), at, p.user_id);
      db.prepare('UPDATE triad_participants SET rewards = ? WHERE id = ?').run(JSON.stringify(rewards), p.id);
      p.rewards = JSON.stringify(rewards);
      const placeLabel = place === 1 ? '1st place' : place === 2 ? '2nd place' : '3rd place';
      const bonusText = stacks ? ` (includes +${Math.round(stacks * THIRD_BONUS_STEP * 100)}% third-place bonus)` : '';
      log(p.user_id, `Triad Warfront ${def.name} (${def.campaign}) #${m.id}: ${placeLabel}. You earn ${G.fmt(rewards.xp)} Warfront EXP, ${G.fmt(rewards.seriesXp)} Season EXP and ${G.fmt(rewards.marks)} Warfront Marks${bonusText}.`);
    }
  });
  settle();
}

/* ------------------------------------------------------------------ match loop */
function beginLive(m, at) {
  const def = CAMPAIGN_BY_ID[m.campaign_id];
  m.phase = 'live';
  m.started = at;
  m.live_ends = at + MATCH_MS;
  m.round_started = at;
  m.score_tick_at = at + SCORE_TICK_MS;
  m.weather = '';
  m.snow_done = 0;
  m.aurora_done = 0;
  addLog(m, `The gates open on ${def.name} (${def.campaign})! ${def.desc} The battle lasts up to ${Math.round(MATCH_MS / 60000)} minutes.`);
  const sites = initialSites(def);
  activateSites(m, sites, def, at);
  m.objectives = JSON.stringify(sites);
  db.prepare('UPDATE triad_participants SET ward_until = ? WHERE match_id = ?').run(at + WARD_MS, m.id);
}

function processMatch(m, at) {
  if (m.phase === 'waiting') {
    if (at < m.starts) return;
    beginLive(m, at);
  }
  if (m.phase !== 'live') return;
  const def = CAMPAIGN_BY_ID[m.campaign_id];
  let parts = participantsOf(m.id);

  const respawned = [];
  for (const p of parts) {
    if (p.alive || p.abandoned || !p.respawn_at || at < p.respawn_at) continue;
    p.alive = 1;
    p.hp = p.max_hp;
    p.barrier = 0;
    p.action = null;
    p.acted = 0;
    p.respawn_at = null;
    p.ward_until = at + WARD_MS;
    respawned.push(p.username);
    saveParticipant(p);
  }
  if (respawned.length) {
    const line = respawned.length <= 3
      ? `${respawned.join(', ')} return${respawned.length === 1 ? 's' : ''} to battle with a short ward.`
      : `${respawned.length} fighters return to battle with a short ward.`;
    addLog(m, line);
  }

  if (at - m.round_started >= ROUND_MS) {
    resolveRound(m, def, at, parts);
    for (const p of parts) if (!p.abandoned) saveParticipant(p);
    parts = participantsOf(m.id);
  }

  let guard = 0;
  while (m.phase === 'live' && m.score_tick_at && at >= m.score_tick_at && guard < 8) {
    m.score_tick_at += SCORE_TICK_MS;
    guard += 1;
    if (scoreTick(m, def, at)) {
      saveMatch(m);
      return;
    }
  }

  weatherTick(m, def, at, parts);

  if (m.phase === 'live' && m.live_ends && at >= m.live_ends) {
    finishMatch(m, 'time', at);
    saveMatch(m);
    return;
  }
  saveMatch(m);
}

function tick(at = now()) {
  const matches = db.prepare("SELECT * FROM triad_matches WHERE phase IN ('waiting','live')").all();
  for (const m of matches) {
    try { processMatch(m, at); }
    catch (e) { console.error('Triad Warfront tick failed:', e); }
  }
  matchmake(at);
}

/* ------------------------------------------------------------------ views */
function actionList(def, p, canChoose) {
  const strikeDesc = p && p.role === 'Healer'
    ? 'Restore 12 to 18 health to the most wounded ally. War Zeal raises healing.'
    : 'Deal 15 to 26 damage to one enemy fighter. War Zeal raises damage.';
  return [
    { id: 'strike', name: p && p.role === 'Healer' ? 'Mend' : 'Strike', desc: strikeDesc, enabled: !!canChoose },
    { id: 'guard', name: 'Guard', desc: 'Take 65% less damage this round and counter for 3 to 6 damage.', enabled: !!canChoose },
    { id: 'objective', name: `${def.objectiveVerb} ${def.objectiveLabel}`, desc: def.objectiveDesc, enabled: !!canChoose },
  ];
}

function teamView(parts, team, at, userId) {
  return parts.filter((p) => p.team === team).map((p) => {
    const tier = bhTier(p.battle_high || 0);
    return {
      id: p.id, username: p.username, team: p.team, slot: p.slot,
      className: p.class_name, role: p.role,
      hp: p.hp, maxHp: p.max_hp, alive: !!p.alive, abandoned: !!p.abandoned,
      respawnInMs: !p.alive && p.respawn_at ? Math.max(0, p.respawn_at - at) : 0,
      wardMs: p.alive ? Math.max(0, (p.ward_until || 0) - at) : 0,
      battleHigh: p.battle_high || 0,
      battleHighTier: tier,
      battleHighLabel: tier ? `War Zeal ${BH_TIER_LABEL[tier]}` : '',
      battleHighBonusPct: tier * 10,
      barrier: p.barrier || 0,
      action: p.action || null, acted: !!p.acted,
      damageDone: p.damage_done || 0, healingDone: p.healing_done || 0,
      kills: p.kills || 0, deaths: p.deaths || 0, assists: p.assists || 0,
      you: p.user_id === userId,
      rewards: parse(p.rewards, {}),
    };
  });
}

function matchView(match, userId, at = now()) {
  if (!match) return null;
  const def = CAMPAIGN_BY_ID[match.campaign_id] || CAMPAIGNS[0];
  const parts = participantsOf(match.id);
  const mine = parts.find((p) => p.user_id === userId) || null;
  const scores = {
    aurora: match.score_aurora || 0,
    crimson: match.score_crimson || 0,
    amber: match.score_amber || 0,
  };
  const rankings = TEAMS.map((t) => ({
    team: t, label: TEAM_LABEL[t], score: scores[t],
    place: placementFor(t, scores),
    you: !!(mine && mine.team === t),
  })).sort((a, b) => (a.place - b.place) || (b.score - a.score) || (TEAMS.indexOf(a.team) - TEAMS.indexOf(b.team)));
  const live = match.phase === 'live';
  const canAct = !!(live && mine && mine.alive && !mine.abandoned && !mine.acted);
  const remainingMs = match.phase === 'waiting'
    ? Math.max(0, match.starts - at)
    : match.phase === 'live'
      ? Math.max(0, (match.live_ends || at) - at)
      : 0;
  const weatherLabel = match.weather === 'snow' ? 'Snow' : match.weather === 'aurora' ? 'Aurora' : 'Clear';
  const objectives = parse(match.objectives, []);
  const chatRows = mine
    ? db.prepare('SELECT * FROM triad_chat WHERE match_id = ? AND team = ? ORDER BY id DESC LIMIT 40').all(match.id, mine.team).reverse()
    : [];
  return {
    id: match.id,
    phase: match.phase,
    statusLabel: match.phase === 'waiting' ? 'Muster' : match.phase === 'live' ? 'Battle' : 'Finished',
    campaign: {
      id: def.id, name: match.campaign_name || def.name, campaign: match.campaign_mode || def.campaign,
      kind: def.kind, desc: def.desc, threshold: effectiveThreshold(def), koPoints: def.koPoints,
      objectiveLabel: def.objectiveLabel, objectiveVerb: def.objectiveVerb, objectiveDesc: def.objectiveDesc,
    },
    created: match.created, starts: match.starts, started: match.started || null,
    liveEnds: match.live_ends || null, finished: match.finished || null,
    remainingMs, round: match.round, roundEnds: live ? match.round_started + ROUND_MS : null,
    weather: def.kind === 'triumph' ? (match.weather || '') : '',
    weatherLabel: def.kind === 'triumph' ? weatherLabel : '',
    scores, threshold: effectiveThreshold(def), koPoints: def.koPoints, rankings,
    winner: match.winner || null,
    winnerLabel: match.winner === 'draw' ? 'Draw' : (TEAM_LABEL[match.winner] || null),
    endReason: match.end_reason || '',
    objectives,
    captureNeed: CAPTURE_WORK,
    teams: {
      aurora: teamView(parts, 'aurora', at, userId),
      crimson: teamView(parts, 'crimson', at, userId),
      amber: teamView(parts, 'amber', at, userId),
    },
    yourTeam: mine ? mine.team : null,
    yourTeamLabel: mine ? TEAM_LABEL[mine.team] : null,
    youAbandoned: !!(mine && mine.abandoned),
    serverNow: at,
    canAct,
    youAlive: !!(mine && mine.alive && !mine.abandoned),
    youWardedMs: mine && mine.alive ? Math.max(0, (mine.ward_until || 0) - at) : 0,
    actions: live && !(mine && mine.abandoned) ? actionList(def, mine, canAct) : [],
    chat: chatRows.map((c) => ({
      id: c.id, username: c.username, team: c.team, text: c.text, created: c.created, you: c.user_id === userId,
    })),
    log: parse(match.log, []).slice(-40),
    yourReward: mine && match.phase === 'done' ? parse(mine.rewards, {}) : null,
    place: match.phase === 'done' && mine ? placementFor(mine.team, scores) : null,
  };
}

function recentFor(userId, limit = 8) {
  const rows = db.prepare(`SELECT m.id, m.campaign_name, m.campaign_mode, m.finished, m.winner,
      m.score_aurora, m.score_crimson, m.score_amber, p.team, p.rewards, p.kills, p.deaths, p.assists,
      p.damage_done, p.healing_done
    FROM triad_matches m JOIN triad_participants p ON p.match_id = m.id
    WHERE p.user_id = ? AND p.abandoned = 0 AND m.phase = 'done'
    ORDER BY m.finished DESC, m.id DESC LIMIT ?`).all(userId, limit);
  return rows.map((r) => {
    const rewards = parse(r.rewards, {});
    return {
      id: r.id, campaignName: r.campaign_name, campaignMode: r.campaign_mode,
      finished: r.finished, winner: r.winner,
      winnerLabel: r.winner === 'draw' ? 'Draw' : (TEAM_LABEL[r.winner] || null),
      yourTeam: r.team, yourTeamLabel: TEAM_LABEL[r.team] || r.team,
      place: rewards.place || null,
      result: rewards.place === 1 ? 'first' : rewards.place === 2 ? 'second' : 'third',
      rewards,
      kills: r.kills || 0, deaths: r.deaths || 0, assists: r.assists || 0,
      damageDone: r.damage_done || 0, healingDone: r.healing_done || 0,
    };
  });
}

function leaderboard(limit = 20) {
  const rows = db.prepare(`SELECT * FROM triad_records WHERE played > 0
    ORDER BY firsts DESC, seconds DESC, thirds DESC, marks DESC, username COLLATE NOCASE ASC LIMIT ?`).all(limit);
  return rows.map((r, i) => ({
    place: i + 1, username: r.username,
    firsts: r.firsts || 0, seconds: r.seconds || 0, thirds: r.thirds || 0,
    played: r.played || 0, marks: r.marks || 0, xp: r.xp || 0, seriesXp: r.series_xp || 0,
  }));
}

function view(userId) {
  const at = now();
  const char = getChar(userId);
  const rec = ensureRecord(userId);
  const active = activeMatchFor(userId);
  const last = lastMatchFor(userId);
  const campaign = activeCampaign(at);
  const def = campaign.def;
  return {
    rules: {
      modeName: 'Triad Warfront',
      minLevel: MIN_LEVEL,
      teamSize: TEAM_SIZE,
      matchSize: MATCH_SIZE,
      teamCount: TEAMS.length,
      teams: TEAMS.map((t) => ({ id: t, label: TEAM_LABEL[t] })),
      prepMs: PREP_MS,
      matchMs: MATCH_MS,
      roundMs: ROUND_MS,
      respawnMs: RESPAWN_MS,
      wardMs: WARD_MS,
      rotateMs: ROTATE_MS,
      scoreTickMs: SCORE_TICK_MS,
      siteMs: SITE_MS,
      warZeal: {
        max: MAX_BH,
        tiers: [0, 10, 20, 30, 40, 50],
        labels: BH_TIER_LABEL,
        koGain: BH_KO,
        assistGain: BH_ASSIST,
      },
      rewards: {
        first: REWARDS[1],
        second: REWARDS[2],
        third: REWARDS[3],
        thirdBonusStepPct: Math.round(THIRD_BONUS_STEP * 100),
        thirdBonusCapPct: Math.round(THIRD_BONUS_CAP * THIRD_BONUS_STEP * 100),
      },
      actions: [
        { id: 'strike', name: 'Strike / Mend', desc: 'Strike an enemy, or restore the most wounded ally as a Healer. War Zeal raises damage and healing.' },
        { id: 'guard', name: 'Guard', desc: 'Take 65% less damage this round and counter for 3 to 6 damage.' },
        { id: 'objective', name: 'Warfront order', desc: def.objectiveDesc },
      ],
      note: `Real players only. Three teams of ${TEAM_SIZE} fight for ${MATCH_SIZE} total players. Level ${MIN_LEVEL}+. All fighters use fixed stats.`,
    },
    level: char ? char.level : 1,
    classInfo: char ? CL.classInfo(char.class) : null,
    canQueue: !!char && char.level >= MIN_LEVEL,
    campaign: {
      id: def.id, name: def.name, campaign: def.campaign, kind: def.kind, desc: def.desc,
      threshold: effectiveThreshold(def), koPoints: def.koPoints,
      objectiveLabel: def.objectiveLabel, objectiveVerb: def.objectiveVerb, objectiveDesc: def.objectiveDesc,
      rotatesInMs: campaign.rotatesInMs, rotateMs: ROTATE_MS,
    },
    campaigns: CAMPAIGNS.map((c, i) => ({
      id: c.id, name: c.name, campaign: c.campaign, kind: c.kind, desc: c.desc,
      threshold: effectiveThreshold(c), koPoints: c.koPoints,
      objectiveLabel: c.objectiveLabel, objectiveVerb: c.objectiveVerb,
      order: i + 1, active: c.id === def.id,
    })),
    queue: queueView(userId, at),
    match: matchView(active, userId, at),
    lastMatch: !active ? matchView(last, userId, at) : null,
    record: recordView(rec),
    leaderboard: leaderboard(),
    recent: recentFor(userId),
    serverNow: at,
  };
}

/* ------------------------------------------------------------------ actions */
function joinQueue(userId) {
  const at = now();
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  if (char.level < MIN_LEVEL) return { error: `Triad Warfront needs level ${MIN_LEVEL}. You are level ${char.level}.` };
  if (activeMatchFor(userId)) return { error: 'Finish your current Triad Warfront match first.' };
  if (db.prepare('SELECT 1 FROM triad_queue WHERE user_id = ?').get(userId)) {
    return { error: 'You are already in the Triad Warfront queue.' };
  }
  const cls = CL.classInfo(char.class);
  db.prepare('INSERT INTO triad_queue (user_id, username, class_name, role, joined) VALUES (?,?,?,?,?)')
    .run(userId, usernameOf(userId), cls.name, cls.role, at);
  matchmake(at);
  const active = activeMatchFor(userId);
  if (active) {
    const def = CAMPAIGN_BY_ID[active.campaign_id] || CAMPAIGNS[0];
    return { ok: true, text: `Match found! Triad Warfront begins on ${def.name} (${def.campaign}) in ${Math.round(PREP_MS / 1000)} seconds.` };
  }
  const q = queueView(userId, at);
  return {
    ok: true,
    text: `You join the Triad Warfront queue as ${cls.name} (${cls.role}). ${q.needed} more real player${q.needed === 1 ? '' : 's'} needed for a ${TEAM_SIZE}v${TEAM_SIZE}v${TEAM_SIZE} match (${q.count}/${MATCH_SIZE}).`,
  };
}

function leaveQueue(userId) {
  const info = db.prepare('DELETE FROM triad_queue WHERE user_id = ?').run(userId);
  if (!info.changes) return { error: 'You are not in the Triad Warfront queue.' };
  return { ok: true, text: 'You leave the Triad Warfront queue.' };
}

function chooseAction(userId, matchIdRaw, actionRaw) {
  const matchId = parseInt(matchIdRaw, 10);
  const action = String(actionRaw || '').toLowerCase();
  const at = now();
  const match = db.prepare('SELECT * FROM triad_matches WHERE id = ?').get(matchId);
  if (!match) return { error: 'That match does not exist.' };
  if (match.phase === 'waiting') return { error: 'You cannot act during the muster.' };
  if (match.phase !== 'live') return { error: 'That match has already finished.' };
  const p = db.prepare('SELECT * FROM triad_participants WHERE match_id = ? AND user_id = ?').get(matchId, userId);
  if (!p) return { error: 'You are not in that match.' };
  if (p.abandoned) return { error: 'You left that match.' };
  if (!p.alive) return { error: 'You are knocked out. Wait for your return.' };
  if (p.acted) return { error: 'You already chose an action this round.' };
  if (!['strike', 'guard', 'objective'].includes(action)) return { error: 'Pick Strike, Guard or the warfront order.' };
  const def = CAMPAIGN_BY_ID[match.campaign_id] || CAMPAIGNS[0];
  db.prepare('UPDATE triad_participants SET action = ?, acted = 1 WHERE id = ?').run(action, p.id);
  tick(at);
  const text = action === 'guard'
    ? 'Guard stance set.'
    : action === 'objective'
      ? `${def.objectiveVerb} ${def.objectiveLabel} chosen.`
      : p.role === 'Healer' ? 'Mend chosen.' : 'Strike chosen.';
  return { ok: true, text };
}

function sendChat(userId, matchIdRaw, textRaw) {
  const matchId = parseInt(matchIdRaw, 10);
  const match = db.prepare('SELECT * FROM triad_matches WHERE id = ?').get(matchId);
  if (!match) return { error: 'That match does not exist.' };
  if (match.phase === 'done') return { error: 'That match has already finished.' };
  const p = db.prepare('SELECT * FROM triad_participants WHERE match_id = ? AND user_id = ?').get(matchId, userId);
  if (!p) return { error: 'You are not in that match.' };
  if (p.abandoned) return { error: 'You left that match.' };
  let text = String(textRaw || '').trim();
  if (!text) return { error: 'Type a message first.' };
  text = text.slice(0, 200);
  db.prepare('INSERT INTO triad_chat (match_id, user_id, username, team, text, created) VALUES (?,?,?,?,?,?)')
    .run(matchId, userId, p.username, p.team, text, now());
  return { ok: true, text: '' };
}

/* ------------------------------------------------------------------ routes */
function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Triad Warfront route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  const respond = (res, userId, r) => {
    if (r.error) return bad(res, r.error);
    tick();
    res.json({ ok: true, text: r.text || '', view: view(userId), state: stateFor ? stateFor(userId) : undefined });
  };

  app.get('/api/triad', auth, safe((req, res) => {
    tick();
    res.json(view(req.userId));
  }));

  app.post('/api/triad/queue/join', auth, safe((req, res) => {
    respond(res, req.userId, joinQueue(req.userId));
  }));

  app.post('/api/triad/queue/leave', auth, safe((req, res) => {
    respond(res, req.userId, leaveQueue(req.userId));
  }));

  app.post('/api/triad/action', auth, safe((req, res) => {
    respond(res, req.userId, chooseAction(req.userId, req.body.matchId, req.body.action));
  }));

  app.post('/api/triad/chat', auth, safe((req, res) => {
    const r = sendChat(req.userId, req.body.matchId, req.body.text);
    if (r.error) return bad(res, r.error);
    tick();
    res.json({ ok: true, view: view(req.userId), state: stateFor ? stateFor(req.userId) : undefined });
  }));
}

// Keep queues, rounds, objectives and timers moving for idle clients.
const timer = setInterval(() => {
  try { tick(); } catch (e) { console.error('Triad Warfront tick failed:', e); }
}, 100);
if (timer.unref) timer.unref();

module.exports = {
  register, view, tick, matchmake, processMatch, finishMatch, activeCampaign,
  joinQueue, leaveQueue, chooseAction, sendChat,
  TEAMS, TEAM_LABEL, TEAM_SIZE, MATCH_SIZE, MIN_LEVEL, CAMPAIGNS, REWARDS,
  PREP_MS, MATCH_MS, ROUND_MS, RESPAWN_MS, WARD_MS, ROTATE_MS, SCORE_TICK_MS, SITE_MS,
  MAX_BH, CAPTURE_WORK,
};
