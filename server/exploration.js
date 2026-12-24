'use strict';
// Exploration zone: a large zone with temporary lost actions, elemental
// levels and boss trains. Runs are separate from raids and never hurt the
// character's real health when a run ends.
const { db, getChar, log } = require('./db');
const G = require('./game');
const CL = require('./classes');

const now = () => Date.now();
const fmt = G.fmt;
const MAX_ACTIONS = 3;
const MAX_LOG = 40;
const MIN_LEVEL = 5;

db.exec(`
CREATE TABLE IF NOT EXISTS deep_zone_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  stage INTEGER NOT NULL DEFAULT 0,
  boss_index INTEGER NOT NULL DEFAULT 0,
  boss_hp INTEGER NOT NULL DEFAULT 0,
  boss_max_hp INTEGER NOT NULL DEFAULT 0,
  hp INTEGER NOT NULL DEFAULT 1,
  max_hp INTEGER NOT NULL DEFAULT 1,
  levels_json TEXT NOT NULL DEFAULT '{}',
  actions_json TEXT NOT NULL DEFAULT '[]',
  equipped_json TEXT NOT NULL DEFAULT '[]',
  rewards_json TEXT NOT NULL DEFAULT '{}',
  log_json TEXT NOT NULL DEFAULT '[]',
  bosses_defeated INTEGER NOT NULL DEFAULT 0,
  started INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  ended INTEGER
);
CREATE INDEX IF NOT EXISTS deep_zone_runs_user ON deep_zone_runs (user_id, id DESC);

CREATE TABLE IF NOT EXISTS deep_zone_progress (
  user_id INTEGER PRIMARY KEY,
  best_stage INTEGER NOT NULL DEFAULT 0,
  best_bosses INTEGER NOT NULL DEFAULT 0,
  clears INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL
);
`);

const STAGES = [
  {
    id: 'glasswind', name: 'Glasswind Shore', element: 'wind', minLevel: 5,
    desc: 'A bright coast of singing glass. Wind-touched beasts ride the cliffs.',
    bosses: [
      { name: 'Gale Serpent', element: 'wind' },
      { name: 'Tideglass Warden', element: 'wind' },
      { name: 'Stormcrest Harrier', element: 'wind' },
    ],
  },
  {
    id: 'cinderfall', name: 'Cinderfall Ridge', element: 'fire', minLevel: 15,
    desc: 'Warm ash falls from a broken sky. The ridge hides a train of fire lords.',
    bosses: [
      { name: 'Cinder Hound', element: 'fire' },
      { name: 'Ashbound Knight', element: 'fire' },
      { name: 'Emberhorn Tyrant', element: 'fire' },
    ],
  },
  {
    id: 'frostvein', name: 'Frostvein Hollow', element: 'ice', minLevel: 25,
    desc: 'Blue ice runs through the caves like slow rivers of light.',
    bosses: [
      { name: 'Rime Stalker', element: 'ice' },
      { name: 'Glacier Choir', element: 'ice' },
      { name: 'Winter Crown', element: 'ice' },
    ],
  },
  {
    id: 'voltspire', name: 'Voltspire Ruins', element: 'lightning', minLevel: 35,
    desc: 'Old towers still hold a storm between their broken stones.',
    bosses: [
      { name: 'Arc Wisp', element: 'lightning' },
      { name: 'Coil Sentinel', element: 'lightning' },
      { name: 'Thunder Regent', element: 'lightning' },
    ],
  },
  {
    id: 'umbrafen', name: 'Umbrafen Deep', element: 'water', minLevel: 45,
    desc: 'Dark water hides drowned roads and a patient boss train.',
    bosses: [
      { name: 'Bog Lurker', element: 'water' },
      { name: 'Drowned Bell', element: 'water' },
      { name: 'Tidefather', element: 'water' },
    ],
  },
  {
    id: 'sunken', name: 'Sunken Crown', element: 'earth', minLevel: 55,
    desc: 'The deepest hall of the zone. Stone remembers every challenger.',
    bosses: [
      { name: 'Rootbound Golem', element: 'earth' },
      { name: 'Hollow Basilica', element: 'earth' },
      { name: 'The Unbroken Crown', element: 'earth' },
    ],
  },
];

const ACTIONS = [
  {
    id: 'ember_edge', name: 'Ember Edge', element: 'fire', req: 1, effect: 'damage', value: 0.20,
    desc: '+20% damage against zone bosses.',
  },
  {
    id: 'tide_veil', name: 'Tide Veil', element: 'water', req: 1, effect: 'ward', value: 0.20,
    desc: 'Take 20% less damage from zone bosses.',
  },
  {
    id: 'gale_step', name: 'Gale Step', element: 'wind', req: 1, effect: 'accuracy', value: 0.20,
    desc: '+20% accuracy against zone bosses.',
  },
  {
    id: 'stone_heart', name: 'Stone Heart', element: 'earth', req: 1, effect: 'heal', value: 0.15,
    desc: 'Recover 15% of run health after each boss victory.',
  },
  {
    id: 'storm_surge', name: 'Storm Surge', element: 'lightning', req: 2, effect: 'burst', value: 0.35,
    desc: '+35% damage against bosses below half health.',
  },
  {
    id: 'frost_brand', name: 'Frost Brand', element: 'ice', req: 2, effect: 'element', value: 1,
    desc: '+1 extra elemental level when you defeat an ice boss.',
  },
];
const ACTION_BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
const STAGE_BY_ID = Object.fromEntries(STAGES.map((s) => [s.id, s]));

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function defaultLevels() {
  return Object.fromEntries(G.ELEMENTS.map((el) => [el, 1]));
}

function bossAt(stageIndex, bossIndex) {
  const stage = STAGES[stageIndex];
  const ref = stage && stage.bosses[bossIndex];
  if (!stage || !ref) return null;
  const step = stageIndex * 3 + bossIndex;
  const maxHp = 70 + step * 55;
  return {
    name: ref.name,
    element: ref.element,
    elementLabel: G.ELEMENT_LABEL[ref.element] || ref.element,
    level: stage.minLevel + bossIndex * 2,
    maxHp,
    defence: 2 + step * 3,
    evasion: 1 + step,
    rewardGold: 35 + step * 22,
    rewardExp: 25 + step * 16,
    rewardGems: bossIndex === stage.bosses.length - 1 ? 1 : 0,
  };
}

function activeRun(userId) {
  return db.prepare("SELECT * FROM deep_zone_runs WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(userId) || null;
}

function progressFor(userId) {
  let row = db.prepare('SELECT * FROM deep_zone_progress WHERE user_id = ?').get(userId);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO deep_zone_progress (user_id, best_stage, best_bosses, clears, updated) VALUES (?,0,0,0,?)').run(userId, now());
    row = db.prepare('SELECT * FROM deep_zone_progress WHERE user_id = ?').get(userId);
  }
  return row;
}

function bumpProgress(userId, stage, bosses, cleared = false) {
  const row = progressFor(userId);
  db.prepare(`UPDATE deep_zone_progress
    SET best_stage = MAX(best_stage, ?), best_bosses = MAX(best_bosses, ?), clears = clears + ?, updated = ?
    WHERE user_id = ?`).run(stage, bosses, cleared ? 1 : 0, now(), userId);
}

function appendLog(row, lines) {
  const old = parse(row.log_json, []);
  const next = old.concat(lines.map(String)).slice(-MAX_LOG);
  return JSON.stringify(next);
}

function runView(row) {
  if (!row) return null;
  const stage = STAGES[row.stage] || null;
  const boss = stage ? bossAt(row.stage, row.boss_index) : null;
  const levels = { ...defaultLevels(), ...parse(row.levels_json, {}) };
  const learned = parse(row.actions_json, []);
  const equipped = parse(row.equipped_json, []);
  const rewards = { gold: 0, gems: 0, exp: 0, ...parse(row.rewards_json, {}) };
  const nextBoss = stage && row.boss_index + 1 < stage.bosses.length ? bossAt(row.stage, row.boss_index + 1) : null;
  const nextStage = stage && row.boss_index + 1 >= stage.bosses.length ? (STAGES[row.stage + 1] || null) : null;
  return {
    id: row.id,
    status: row.status,
    stageIndex: row.stage,
    stageCount: STAGES.length,
    stage: stage ? {
      index: row.stage, id: stage.id, name: stage.name, desc: stage.desc,
      element: stage.element, elementLabel: G.ELEMENT_LABEL[stage.element] || stage.element,
      minLevel: stage.minLevel, bossCount: stage.bosses.length,
      bosses: stage.bosses.map((b, i) => ({ name: b.name, element: b.element, elementLabel: G.ELEMENT_LABEL[b.element] || b.element, index: i })),
    } : null,
    bossIndex: row.boss_index,
    boss: boss ? {
      ...boss,
      hp: row.boss_hp,
      maxHp: row.boss_max_hp || boss.maxHp,
      hpPct: row.boss_max_hp ? Math.max(0, Math.min(100, Math.round((row.boss_hp / row.boss_max_hp) * 100))) : 0,
    } : null,
    nextBoss: nextBoss ? { name: nextBoss.name, element: nextBoss.element, elementLabel: nextBoss.elementLabel } : null,
    nextStage: nextStage ? { name: nextStage.name, element: nextStage.element, elementLabel: G.ELEMENT_LABEL[nextStage.element] || nextStage.element } : null,
    hp: row.hp,
    maxHp: row.max_hp,
    bossesDefeated: row.bosses_defeated || 0,
    levels: G.ELEMENTS.map((el) => ({ element: el, label: G.ELEMENT_LABEL[el] || el, level: levels[el] || 1 })),
    levelsMap: levels,
    learned,
    equipped,
    learnedActions: learned.map((id) => ACTION_BY_ID[id]).filter(Boolean),
    equippedActions: equipped.map((id) => ACTION_BY_ID[id]).filter(Boolean),
    rewards,
    log: parse(row.log_json, []),
    started: row.started,
    updated: row.updated,
    ended: row.ended || null,
  };
}

function view(userId, char = getChar(userId)) {
  if (!char) return null;
  const levels = defaultLevels();
  const run = activeRun(userId);
  const runData = runView(run);
  const activeLevels = run ? { ...levels, ...parse(run.levels_json, {}) } : levels;
  const learned = new Set(run ? parse(run.actions_json, []) : []);
  const equipped = new Set(run ? parse(run.equipped_json, []) : []);
  const prog = progressFor(userId);
  return {
    ok: true,
    zone: {
      name: 'The Deep Zone',
      desc: 'A large exploration zone beyond the raids. Cross six elemental stages, build temporary lost actions, raise elemental levels and break each boss train.',
      minLevel: MIN_LEVEL,
      maxActions: MAX_ACTIONS,
      rules: [
        'Entering starts a run with temporary lost actions and full run health.',
        'Bosses counterattack your run health. A run that ends only loses the run, never your character health.',
        'Each boss victory raises that element level and pays Crowns, experience and gems.',
        'Lost actions last only for the run. Equip up to three actions.',
        'Clear a full stage to advance to the next element. Clear all six stages to finish the run.',
      ],
    },
    stages: STAGES.map((s, i) => ({
      index: i, id: s.id, name: s.name, element: s.element, elementLabel: G.ELEMENT_LABEL[s.element] || s.element,
      minLevel: s.minLevel, desc: s.desc,
      bosses: s.bosses.map((b) => ({ name: b.name, element: b.element, elementLabel: G.ELEMENT_LABEL[b.element] || b.element })),
    })),
    run: runData,
    minLevel: MIN_LEVEL,
    maxActions: MAX_ACTIONS,
    actions: ACTIONS.map((a) => ({
      ...a, elementLabel: G.ELEMENT_LABEL[a.element] || a.element,
      unlocked: (activeLevels[a.element] || 1) >= a.req,
      learned: learned.has(a.id),
      equipped: equipped.has(a.id),
    })),
    progress: {
      bestStage: prog.best_stage || 0, bestBosses: prog.best_bosses || 0, clears: prog.clears || 0,
    },
  };
}

function enter(userId) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  if (char.level < MIN_LEVEL) return { error: `You must be level ${MIN_LEVEL} to enter the Deep Zone.` };
  if (activeRun(userId)) return { error: 'You are already in an exploration run. Finish or leave it first.' };
  const stats = G.statsFor(char);
  const maxHp = Math.max(60, stats.health);
  const first = bossAt(0, 0);
  const t = now();
  const lines = [
    `You enter the Deep Zone at ${STAGES[0].name}.`,
    `The first boss train begins: ${first.name} (${first.elementLabel}).`,
  ];
  const info = db.prepare(`INSERT INTO deep_zone_runs
    (user_id, status, stage, boss_index, boss_hp, boss_max_hp, hp, max_hp, levels_json, actions_json, equipped_json, rewards_json, log_json, bosses_defeated, started, updated)
    VALUES (?, 'active', 0, 0, ?, ?, ?, ?, ?, '[]', '[]', '{}', ?, 0, ?, ?)`)
    .run(userId, first.maxHp, first.maxHp, maxHp, maxHp, JSON.stringify(defaultLevels()), JSON.stringify(lines), t, t);
  log(userId, `Entered the Deep Zone at ${STAGES[0].name}.`);
  return {
    ok: true,
    runId: Number(info.lastInsertRowid),
    text: `You enter the Deep Zone. ${lines.join(' ')}`,
    lines,
  };
}

function learnAction(userId, actionId) {
  const run = activeRun(userId);
  if (!run) return { error: 'You must enter the Deep Zone first.' };
  const action = ACTION_BY_ID[String(actionId || '')];
  if (!action) return { error: 'That lost action does not exist.' };
  const levels = { ...defaultLevels(), ...parse(run.levels_json, {}) };
  const learned = parse(run.actions_json, []);
  const equipped = parse(run.equipped_json, []);
  if (learned.includes(action.id)) return { error: `${action.name} is already learned for this run.` };
  const lvl = levels[action.element] || 1;
  if (lvl < action.req) return { error: `${action.name} needs ${G.ELEMENT_LABEL[action.element] || action.element} level ${action.req}.` };
  learned.push(action.id);
  let equipText = '';
  if (equipped.length < MAX_ACTIONS) {
    equipped.push(action.id);
    equipText = ' It is now equipped.';
  } else {
    equipText = ` Your ${MAX_ACTIONS} action slots are full, so it is learned but not equipped.`;
  }
  db.prepare('UPDATE deep_zone_runs SET actions_json = ?, equipped_json = ?, updated = ? WHERE id = ?')
    .run(JSON.stringify(learned), JSON.stringify(equipped), now(), run.id);
  return {
    ok: true,
    text: `Learned lost action ${action.name}.${equipText}`,
    actionId: action.id,
    learned: action.id,
    equipped: equipped.includes(action.id),
  };
}

function toggleEquip(userId, actionId) {
  const run = activeRun(userId);
  if (!run) return { error: 'You must enter the Deep Zone first.' };
  const action = ACTION_BY_ID[String(actionId || '')];
  if (!action) return { error: 'That lost action does not exist.' };
  const learned = parse(run.actions_json, []);
  const equipped = parse(run.equipped_json, []);
  if (!learned.includes(action.id)) return { error: `Learn ${action.name} before you equip it.` };
  if (equipped.includes(action.id)) {
    const next = equipped.filter((id) => id !== action.id);
    db.prepare('UPDATE deep_zone_runs SET equipped_json = ?, updated = ? WHERE id = ?').run(JSON.stringify(next), now(), run.id);
    return { ok: true, text: `Unequipped ${action.name}.`, actionId: action.id, equipped: false };
  }
  if (equipped.length >= MAX_ACTIONS) return { error: `You can equip ${MAX_ACTIONS} lost actions at a time. Unequip one first.` };
  equipped.push(action.id);
  db.prepare('UPDATE deep_zone_runs SET equipped_json = ?, updated = ? WHERE id = ?').run(JSON.stringify(equipped), now(), run.id);
  return { ok: true, text: `Equipped ${action.name}.`, actionId: action.id, equipped: true };
}

function advance(userId) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const run = activeRun(userId);
  if (!run) return { error: 'You must enter the Deep Zone first.' };
  const stage = STAGES[run.stage];
  const boss = bossAt(run.stage, run.boss_index);
  if (!stage || !boss) return { error: 'That boss train is not valid.' };
  const stats = G.statsFor(char);
  const learned = parse(run.actions_json, []);
  const equipped = parse(run.equipped_json, []);
  const levels = { ...defaultLevels(), ...parse(run.levels_json, {}) };
  const rewards = { gold: 0, gems: 0, exp: 0, ...parse(run.rewards_json, {}) };
  const actions = equipped.map((id) => ACTION_BY_ID[id]).filter(Boolean);

  let damageMult = 1;
  let ward = 0;
  let accuracyBonus = 0;
  let healBonus = 0;
  let burstBonus = 0;
  let extraLevels = {};
  for (const a of actions) {
    if (a.effect === 'damage') damageMult += a.value;
    else if (a.effect === 'ward') ward += a.value;
    else if (a.effect === 'accuracy') accuracyBonus += a.value;
    else if (a.effect === 'heal') healBonus += a.value;
    else if (a.effect === 'burst') burstBonus += a.value;
    else if (a.effect === 'element') {
      if (a.element === boss.element) extraLevels[a.element] = (extraLevels[a.element] || 0) + a.value;
    }
  }
  const levelBonus = 1 + ((levels[boss.element] || 1) - 1) * 0.08;
  const elementMatchBonus = actions.some((a) => a.element === boss.element) ? 1.10 : 1;
  const half = run.boss_max_hp > 0 && run.boss_hp <= run.boss_max_hp * 0.5;
  const burst = half ? burstBonus : 0;
  const fightStats = accuracyBonus ? { ...stats, accuracy: Math.round(stats.accuracy * (1 + accuracyBonus)) } : stats;
  const magic = CL.classInfo(char.class).magic;
  const hits = G.playerHits(fightStats, { defence: boss.defence, evasion: boss.evasion }, magic, 1);
  const rawDamage = hits.reduce((sum, hit) => sum + (hit.hit ? hit.dmg : 0), 0);
  const damage = Math.max(1, Math.round(rawDamage * damageMult * levelBonus * elementMatchBonus * (1 + burst) * (0.94 + Math.random() * 0.12)));
  const bossHpLeft = Math.max(0, run.boss_hp - damage);
  const lines = [];
  lines.push(`You strike ${boss.name} for ${fmt(damage)} damage. ${boss.name} has ${fmt(bossHpLeft)} / ${fmt(run.boss_max_hp)} health left.`);
  let hpLeft = run.hp;
  let status = 'active';
  let stageCleared = false;
  let runCleared = false;
  let bossDefeated = bossHpLeft <= 0;
  let nextStageIndex = run.stage;
  let nextBossIndex = run.boss_index;
  let nextBossHp = bossHpLeft;
  let nextBossMaxHp = run.boss_max_hp;
  let defeatedCount = run.bosses_defeated || 0;

  if (bossDefeated) {
    lines.push(`${boss.name} falls. The ${boss.elementLabel} level rises.`);
    levels[boss.element] = (levels[boss.element] || 1) + 1 + (extraLevels[boss.element] || 0);
    rewards.gold += boss.rewardGold;
    rewards.exp += boss.rewardExp;
    rewards.gems += boss.rewardGems;
    defeatedCount++;
    db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(boss.rewardGold, userId);
    G.addExp(char, boss.rewardExp);
    if (boss.rewardGems > 0) G.addGems(userId, boss.rewardGems);
    bumpProgress(userId, run.stage, defeatedCount);
    if (healBonus > 0) {
      const heal = Math.max(1, Math.round(run.max_hp * healBonus));
      hpLeft = Math.min(run.max_hp, hpLeft + heal);
      lines.push(`Stone Heart restores ${fmt(heal)} run health.`);
    }
    nextBossIndex = run.boss_index + 1;
    if (nextBossIndex >= stage.bosses.length) {
      stageCleared = true;
      lines.push(`The ${stage.name} boss train is broken!`);
      nextStageIndex = run.stage + 1;
      nextBossIndex = 0;
      if (nextStageIndex >= STAGES.length) {
        runCleared = true;
        status = 'cleared';
        const bonusGold = 500;
        const bonusExp = 400;
        const bonusGems = 3;
        rewards.gold += bonusGold;
        rewards.exp += bonusExp;
        rewards.gems += bonusGems;
        db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(bonusGold, userId);
        G.addExp(getChar(userId), bonusExp);
        G.addGems(userId, bonusGems);
        bumpProgress(userId, STAGES.length, defeatedCount, true);
        lines.push(`You clear the Deep Zone! Bonus: ${fmt(bonusGold)} Crowns, ${fmt(bonusExp)} exp and ${bonusGems} gems.`);
      } else {
        const nb = bossAt(nextStageIndex, 0);
        nextBossHp = nb.maxHp;
        nextBossMaxHp = nb.maxHp;
        lines.push(`The path opens to ${STAGES[nextStageIndex].name}. Next boss: ${nb.name} (${nb.elementLabel}).`);
      }
    } else {
      const nb = bossAt(run.stage, nextBossIndex);
      nextBossHp = nb.maxHp;
      nextBossMaxHp = nb.maxHp;
      lines.push(`Next in the train: ${nb.name} (${nb.elementLabel}).`);
    }
  } else {
    const raw = Math.round((6 + run.stage * 4 + run.boss_index * 2) * (0.9 + Math.random() * 0.2));
    const taken = Math.max(1, Math.round(G.applyResist(raw, stats, boss.element) * (1 - ward)));
    hpLeft = Math.max(0, hpLeft - taken);
    lines.push(`${boss.name} strikes back for ${fmt(taken)} run damage.`);
    if (hpLeft <= 0) {
      status = 'ended';
      lines.push('Your run health reaches zero. You are pushed out of the Deep Zone. Your character is safe, and you keep all rewards already won.');
      bumpProgress(userId, run.stage, defeatedCount);
    }
  }

  const t = now();
  db.prepare(`UPDATE deep_zone_runs
    SET status = ?, stage = ?, boss_index = ?, boss_hp = ?, boss_max_hp = ?, hp = ?, levels_json = ?,
        rewards_json = ?, log_json = ?, bosses_defeated = ?, updated = ?, ended = ?
    WHERE id = ?`)
    .run(status, nextStageIndex, nextBossIndex, Math.max(0, nextBossHp), nextBossMaxHp, hpLeft,
      JSON.stringify(levels), JSON.stringify(rewards), appendLog(run, lines), defeatedCount,
      t, status === 'active' ? null : t, run.id);
  log(userId, `Deep Zone: ${lines[lines.length - 1]}`);
  return {
    ok: true,
    runId: run.id,
    damage,
    bossDefeated,
    stageCleared,
    runCleared,
    runEnded: status !== 'active',
    status,
    bossHp: Math.max(0, nextBossHp),
    bossMaxHp: nextBossMaxHp,
    hp: hpLeft,
    maxHp: run.max_hp,
    levels,
    rewards,
    lines,
    text: lines.join(' '),
  };
}

function leave(userId) {
  const run = activeRun(userId);
  if (!run) return { error: 'You are not in an exploration run.' };
  const t = now();
  const lines = ['You leave the Deep Zone. All temporary lost actions end.'];
  db.prepare("UPDATE deep_zone_runs SET status = 'abandoned', log_json = ?, updated = ?, ended = ? WHERE id = ?")
    .run(appendLog(run, lines), t, t, run.id);
  return {
    ok: true,
    text: lines.join(' '),
    lines,
  };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Exploration route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  const send = (res, userId, result) => {
    if (result.error) return bad(res, result.error);
    res.json({ ...result, view: view(userId), state: stateFor(userId) });
  };

  app.get('/api/exploration', auth, safe((req, res) => res.json(view(req.userId))));
  app.post('/api/exploration/enter', auth, safe((req, res) => send(res, req.userId, enter(req.userId))));
  app.post('/api/exploration/action', auth, safe((req, res) => send(res, req.userId, learnAction(req.userId, req.body.actionId))));
  app.post('/api/exploration/equip', auth, safe((req, res) => send(res, req.userId, toggleEquip(req.userId, req.body.actionId))));
  app.post('/api/exploration/advance', auth, safe((req, res) => send(res, req.userId, advance(req.userId))));
  app.post('/api/exploration/leave', auth, safe((req, res) => send(res, req.userId, leave(req.userId))));
}

module.exports = {
  register, STAGES, ACTIONS, MIN_LEVEL, MAX_ACTIONS,
  view, enter, learnAction, toggleEquip, advance, leave, activeRun, bossAt,
};
