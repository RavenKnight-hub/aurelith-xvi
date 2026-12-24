'use strict';
// Async Postgres port of server/relic.js. The SQLite module stays in server/.
const { get, run, getChar, addItem, log, now } = require('./db');
const seed = require('../seed');
const CL = require('../classes');

const HOUR = 3600000;
const CAP = { aether: 150, ward: 6 };
const LEVEL_REQ = 50;
const START_COST = 25000;

const STAGES = [
  {
    name: 'Relic of the Warden', power: 140, waitH: 24, crowns: 25000, need: { fates: 10 },
    desc: 'Forge your first relic. Prove your bond to the land with a day of attunement and ten FATE clears.',
  },
  {
    name: 'Zenith Relic', power: 165, waitH: 48, crowns: 50000, need: { aether: 60, dungeons: 3 },
    desc: 'Feed the weapon Aethercite and the strength of three dungeon bosses.',
  },
  {
    name: 'Atma Relic', power: 190, waitH: 72, crowns: 100000, need: { aether: 240, fates: 15 },
    desc: 'Wake the sleeping will inside the weapon with Aethercite and more FATE clears.',
  },
  {
    name: 'Animus Relic', power: 220, waitH: 72, crowns: 150000, need: { aether: 360, duties: 5 },
    desc: 'Temper the weapon in the fires of duty. Clear five duties and pay a large toll of Aethercite.',
  },
  {
    name: 'Novus Relic', power: 255, waitH: 72, crowns: 250000, need: { aether: 420, ward: 10, bosses: 2 },
    desc: 'Bind Wardstone into the blade. Wardstone is rare and capped each week.',
  },
  {
    name: 'Nexus Relic', power: 300, waitH: 96, crowns: 400000, need: { aether: 480, ward: 15, dungeons: 10 },
    desc: 'The weapon demands a long fast and many dungeon bosses.',
  },
  {
    name: 'Zodiac Relic', power: 360, waitH: 96, crowns: 600000, need: { aether: 540, ward: 20, duties: 15, fates: 30 },
    desc: 'A great undertaking. Fifteen duties, thirty FATEs and a huge store of both materials.',
  },
  {
    name: 'Zeta Relic', power: 440, waitH: 96, crowns: 1000000, need: { aether: 700, ward: 25, hardFates: 15, savage: 5 },
    desc: 'The final stage. Fifteen Hard or harder FATEs, five Savage or harder duties and the largest toll yet.',
  },
];

// One relic weapon item for each class and stage.
const RELIC_CLASSES = [...CL.CLASSES.map(c => c.name), CL.OWNER_CLASS];
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const relicId = (cls, stage) => `relic_${slug(cls)}_${stage}`;
for (const cls of RELIC_CLASSES) {
  for (let s = 1; s <= STAGES.length; s++) {
    const st = STAGES[s - 1];
    const id = relicId(cls, s);
    seed.ITEMS[id] = {
      id, name: `${st.name} (${cls})`, kind: 'gear', slot: 'weapon', cls, tier: 9,
      power: st.power, reqLevel: LEVEL_REQ, price: 0, relic: true,
      desc: `Stage ${s} relic weapon. It grows stronger at each stage and cannot be sold.`,
    };
  }
}

// Aethercite and Wardstone earned from each duty mode.
const DUTY_AETHER = { normal: 12, trial: 14, savage: 25, ultimate: 40, alliance: 20, chaotic: 30 };
const DUTY_WARD = { normal: 1, trial: 1, savage: 2, ultimate: 3, alliance: 1, chaotic: 2 };
const FATE_AETHER = [2, 3, 5, 8, 12];
const DUNGEON_AETHER = 4;
const AREA_BOSS_AETHER = 3;

const TASK_LABEL = {
  fates: 'FATEs cleared', hardFates: 'Hard or harder FATEs cleared', duties: 'Duties cleared',
  savage: 'Savage or harder duties cleared', dungeons: 'Dungeon bosses defeated', bosses: 'Area bosses defeated',
  aether: 'Aethercite spent', ward: 'Wardstone spent',
};

function weekKey(t = Date.now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return new Date(mon).toISOString().slice(0, 10);
}

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

async function rowFor(userId) {
  let r = await get('SELECT * FROM relic WHERE user_id = $1', [userId]);
  if (!r) {
    await run('INSERT INTO relic (user_id, week, updated) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO NOTHING',
      [userId, weekKey(), now()]);
    r = await get('SELECT * FROM relic WHERE user_id = $1', [userId]);
  }
  const wk = weekKey();
  if (r.week !== wk) {
    await run('UPDATE relic SET week = $1, week_aether = 0, week_ward = 0 WHERE user_id = $2', [wk, userId]);
    r.week = wk; r.week_aether = 0; r.week_ward = 0;
  }
  return r;
}

function progOf(r) { return parse(r.prog, {}); }

async function bumpProg(userId, r, key, n = 1) {
  const p = progOf(r);
  p[key] = (p[key] || 0) + n;
  await run('UPDATE relic SET prog = $1, updated = $2 WHERE user_id = $3', [JSON.stringify(p), now(), userId]);
  r.prog = JSON.stringify(p);
  return p;
}

function active(r) { return r.started > 0 && r.stage < STAGES.length; }

async function grantAether(userId, r, n) {
  if (!active(r) || !(n > 0)) return 0;
  const room = CAP.aether - r.week_aether;
  const add = Math.max(0, Math.min(n, room));
  if (!add) return 0;
  await run('UPDATE relic SET aether = aether + $1, week_aether = week_aether + $2, updated = $3 WHERE user_id = $4',
    [add, add, now(), userId]);
  return add;
}

async function grantWard(userId, r, n) {
  if (!active(r) || !(n > 0)) return 0;
  const room = CAP.ward - r.week_ward;
  const add = Math.max(0, Math.min(n, room));
  if (!add) return 0;
  await run('UPDATE relic SET ward = ward + $1, week_ward = week_ward + $2, updated = $3 WHERE user_id = $4',
    [add, add, now(), userId]);
  return add;
}

// --- Event hooks ----------------------------------------------------------
async function onFate(userId, rankIdx) {
  const r = await rowFor(userId);
  if (!active(r)) return 0;
  await bumpProg(userId, r, 'fates', 1);
  if (rankIdx >= 2) await bumpProg(userId, r, 'hardFates', 1);
  return grantAether(userId, r, FATE_AETHER[rankIdx] || 2);
}

async function onDuty(userId, mode) {
  const r = await rowFor(userId);
  if (!active(r)) return { aether: 0, ward: 0 };
  await bumpProg(userId, r, 'duties', 1);
  if (mode === 'savage' || mode === 'ultimate' || mode === 'chaotic') await bumpProg(userId, r, 'savage', 1);
  const aether = await grantAether(userId, r, DUTY_AETHER[mode] || 10);
  const ward = await grantWard(userId, r, DUTY_WARD[mode] || 1);
  return { aether, ward };
}

async function onDungeonBoss(userId) {
  const r = await rowFor(userId);
  if (!active(r)) return 0;
  await bumpProg(userId, r, 'dungeons', 1);
  return grantAether(userId, r, DUNGEON_AETHER);
}

async function onAreaBoss(userId) {
  const r = await rowFor(userId);
  if (!active(r)) return 0;
  await bumpProg(userId, r, 'bosses', 1);
  return grantAether(userId, r, AREA_BOSS_AETHER);
}

// --- Quest actions --------------------------------------------------------
async function start(userId, char) {
  const r = await rowFor(userId);
  if (r.started) return { error: 'You have already started the relic quest.' };
  if (char.level < LEVEL_REQ) return { error: `You must be level ${LEVEL_REQ} to begin the relic quest.` };
  if (char.gold < START_COST) return { error: `Beginning the relic quest costs ${START_COST.toLocaleString('en-GB')} Crowns.` };
  const t = now();
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [START_COST, userId]);
  await run('UPDATE relic SET started = $1, wait_until = $2, prog = $3, updated = $4 WHERE user_id = $5',
    [t, t + STAGES[0].waitH * HOUR, '{}', t, userId]);
  await log(userId, `Relic quest begun: ${STAGES[0].name}. Attunement takes ${STAGES[0].waitH} hours.`);
  return { ok: true, text: `Relic quest begun. Stage 1: ${STAGES[0].name}.` };
}

function tasksFor(r, char) {
  if (!r.started || r.stage >= STAGES.length) return [];
  const st = STAGES[r.stage];
  const prog = progOf(r);
  const tasks = [];
  for (const [key, need] of Object.entries(st.need)) {
    const have = key === 'aether' ? r.aether : key === 'ward' ? r.ward : (prog[key] || 0);
    tasks.push({ key, label: TASK_LABEL[key] || key, need, have: Math.min(have, need), raw: have, done: have >= need });
  }
  if (st.crowns) tasks.push({ key: 'crowns', label: 'Crowns to pay', need: st.crowns, have: Math.min(char.gold, st.crowns), raw: char.gold, done: char.gold >= st.crowns });
  return tasks;
}

async function view(userId, char) {
  const r = await rowFor(userId);
  const cur = r.started && r.stage < STAGES.length ? STAGES[r.stage] : null;
  const tasks = cur ? tasksFor(r, char) : [];
  const waitLeft = cur ? Math.max(0, (r.wait_until || 0) - now()) : 0;
  const ready = !!cur && waitLeft <= 0 && tasks.every(t => t.done);
  return {
    started: !!r.started, done: r.stage >= STAGES.length,
    stage: r.stage, total: STAGES.length,
    levelReq: LEVEL_REQ, startCost: START_COST, canStart: !r.started && char.level >= LEVEL_REQ,
    aether: r.aether, ward: r.ward, cap: CAP, weekAether: r.week_aether, weekWard: r.week_ward, week: r.week,
    itemId: r.started ? relicId(char.class, Math.max(1, r.stage)) : null,
    stages: STAGES.map((s, i) => ({
      index: i + 1, name: s.name, desc: s.desc, power: s.power, waitH: s.waitH, crowns: s.crowns,
      done: i < r.stage, current: !!cur && i === r.stage, locked: !r.started || i > r.stage,
    })),
    current: cur ? {
      index: r.stage + 1, name: cur.name, desc: cur.desc, waitH: cur.waitH, waitUntil: r.wait_until || 0,
      waitLeft, tasks, ready, power: cur.power,
    } : null,
  };
}

async function complete(userId, char) {
  const r = await rowFor(userId);
  if (!r.started) return { error: 'Start the relic quest first.' };
  if (r.stage >= STAGES.length) return { error: 'Your relic is already complete.' };
  const st = STAGES[r.stage];
  const tasks = tasksFor(r, char);
  if ((r.wait_until || 0) > now()) return { error: 'The attunement is not finished yet.' };
  const missing = tasks.find(t => !t.done);
  if (missing) return { error: `You still need more: ${missing.label} (${missing.have.toLocaleString('en-GB')} / ${missing.need.toLocaleString('en-GB')}).` };

  const aetherCost = st.need.aether || 0;
  const wardCost = st.need.ward || 0;
  const oldId = r.stage > 0 ? relicId(char.class, r.stage) : null;
  const newId = relicId(char.class, r.stage + 1);
  if (!seed.ITEMS[newId]) return { error: 'That relic item is missing.' };
  let wasEquipped = false;
  if (oldId) {
    wasEquipped = !!(await get('SELECT id FROM items WHERE owner = $1 AND item_id = $2 AND equipped = 1', [userId, oldId]));
    await run('DELETE FROM items WHERE owner = $1 AND item_id = $2', [userId, oldId]);
  }
  await addItem(userId, newId, 1, { equipped: wasEquipped });
  const t = now();
  const nextStage = r.stage + 1;
  const finished = nextStage >= STAGES.length;
  await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [st.crowns || 0, userId]);
  await run('UPDATE relic SET stage = $1, aether = aether - $2, ward = ward - $3, wait_until = $4, prog = $5, updated = $6 WHERE user_id = $7',
    [nextStage, aetherCost, wardCost, finished ? 0 : t + STAGES[nextStage].waitH * HOUR, '{}', t, userId]);
  const itemName = seed.ITEMS[newId].name;
  const text = finished
    ? `Your relic is complete: ${itemName}! It is yours to keep and equip.`
    : `Stage ${nextStage} complete. You now hold ${itemName}. Stage ${nextStage + 1} (${STAGES[nextStage].name}) has begun: attunement takes ${STAGES[nextStage].waitH} hours.`;
  await log(userId, text);
  await require('./titles').check(userId);
  return { ok: true, text, itemName, done: finished };
}

module.exports = {
  STAGES, CAP, LEVEL_REQ, START_COST, TASK_LABEL, DUTY_AETHER, DUTY_WARD, FATE_AETHER,
  relicId, weekKey, view, start, complete, onFate, onDuty, onDungeonBoss, onAreaBoss,
};
