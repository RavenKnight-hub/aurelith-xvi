'use strict';
// Async Postgres port of the party, raid and Duty Finder sections of server/index.js.
const crypto = require('crypto');
const PDB = require('./db');
const G = require('./game');
const ENDGAME = require('./endgame');
const GA = require('./gauges');
const LBM = require('../limitbreak');
const R = require('../raids');
const CL = require('../classes');
const GUILD = require('./guild');
const MOUNTS = require('./mounts');
const PETS = require('./pets');
const GC = require('./gc');
const TITLES = require('./titles');
const RL = require('./relic');
const STICKERS = require('./stickers');
const { TIERS, SLOTS, gearId } = require('../seed');
const { get, all, run, getChar, addItem, log, now } = PDB;

const token = () => crypto.randomBytes(24).toString('hex');

async function partyOf(userId) {
  const row = await get('SELECT party_id FROM party_members WHERE user_id = $1', [userId]);
  return row ? row.party_id : null;
}

async function partyView(partyId) {
  const party = await get('SELECT * FROM parties WHERE id = $1', [partyId]);
  if (!party) return null;
  const rows = await all(`SELECT pm.user_id, u.username, c.level, c.health_now, c.class AS cls, c.mount AS mount
    FROM party_members pm JOIN users u ON u.id = pm.user_id JOIN chars c ON c.user_id = pm.user_id
    WHERE pm.party_id = $1 ORDER BY pm.joined`, [partyId]);
  return {
    id: party.id, leader: party.leader,
    members: await Promise.all(rows.map(async r => {
      const cls = CL.classInfo(r.cls);
      const ch = await getChar(r.user_id);
      return {
        userId: r.user_id, username: r.username, level: r.level, className: cls.name, role: cls.role,
        mount: r.mount ? (G.mountOf({ mount: r.mount })?.name || null) : null,
        health: r.health_now, maxHealth: ch ? (await G.statsFor(ch)).health : 0,
      };
    })),
  };
}

function parseMech(runRow) {
  try { return JSON.parse(runRow.mech || 'null'); } catch { return null; }
}

function rageChance(runRow) {
  const mode = R.MODES[runRow.mode] || R.MODES.normal;
  const total = (mode.enrage || 600) * 1000;
  const frac = total ? (now() - runRow.created) / total : 0;
  if (frac < 0.5) return 0;
  return Math.min(0.25, (frac - 0.5) * (mode.bodyCheck ? 0.12 : 0.06));
}

async function runView(runRow) {
  const damage = await all(`SELECT rh.user_id, rh.damage, u.username FROM raid_hits rh
    JOIN users u ON u.id = rh.user_id WHERE rh.run_id = $1 ORDER BY rh.damage DESC`, [runRow.id]);
  const mech = parseMech(runRow);
  return {
    id: runRow.id, mode: runRow.mode, floor: runRow.floor, phase: runRow.phase,
    phaseCount: R.phaseCount(runRow.mode), phaseName: R.phaseName(runRow.mode, runRow.phase), turns: runRow.turns || 0,
    roulette: runRow.roulette || '', rouletteName: runRow.roulette && R.ROULETTES[runRow.roulette] ? R.ROULETTES[runRow.roulette].name : null,
    name: runRow.name, level: runRow.level,
    stage: runRow.stage || 0, stageKind: runRow.stage_kind || 'boss', stageName: runRow.stage_name || runRow.name,
    stageCount: runRow.mode === 'alliance' ? 6 : 1,
    rage: Math.round(rageChance(runRow) * 1000) / 10,
    nightMult: Number(runRow.night_mult) || 1, nightActive: (Number(runRow.night_mult) || 1) > 1,
    hp: runRow.hp, maxHp: runRow.max_hp, ends: runRow.ends, enrage: runRow.enrage, enrageActive: runRow.status === 'open' && !!runRow.enrage && now() >= runRow.enrage,
    status: runRow.status, damage,
    lb: Math.max(0, Math.min(LBM.BAR_MAX, runRow.lb || 0)), lbMax: LBM.BAR_MAX, lbGuard: !!runRow.lb_guard,
    lbActions: LBM.ACTION,
    element: G.elementForArea(runRow.area_id),
    mech: mech ? {
      key: mech.key, name: mech.name, text: mech.text, need: mech.need,
      rule: mech.rule || 'all', kind: mech.kind || 'marker',
      phase: mech.phase || runRow.phase, turn: mech.turn || 0,
      ends: mech.ends, answered: (mech.answered || []).length, failed: (mech.failed || []).length,
    } : null,
  };
}

async function aliveMembers(pid) {
  return all(`SELECT pm.user_id, u.username, u.npc FROM party_members pm JOIN users u ON u.id = pm.user_id
    JOIN chars c ON c.user_id = pm.user_id WHERE pm.party_id = $1 AND c.health_now > 0`, [pid]);
}

async function finishPrompt(runRow, mech, status) {
  const lines = [];
  const mode = R.MODES[runRow.mode] || R.MODES.normal;
  const alive = await aliveMembers(runRow.party_id);
  const answered = new Set(mech.answered || []);
  const failed = new Set(mech.failed || []);
  const rule = mech.rule || 'all';
  let passed;
  let failedMembers;
  if (rule === 'any') {
    passed = alive.some(m => answered.has(m.user_id));
    failedMembers = passed ? [] : alive;
  } else {
    failedMembers = alive.filter(m => !answered.has(m.user_id) || failed.has(m.user_id));
    passed = failedMembers.length === 0;
  }
  if (passed) {
    lines.push(`${mech.name} resolves. The party is safe.`);
    return { status, mech: null, lines };
  }
  if (mode.bodyCheck) {
    status = 'lost';
    await run('UPDATE chars SET health_now = 0 WHERE user_id IN (SELECT user_id FROM party_members WHERE party_id = $1)', [runRow.party_id]);
    lines.push(`${mech.name} is not resolved. The body check wipes the party.`);
    return { status, mech: null, lines };
  }
  for (const m of failedMembers) {
    const c = await getChar(m.user_id);
    if (!c || c.health_now <= 0) continue;
    const dmg = await G.mechanicDamage(c, runRow);
    await run('UPDATE chars SET health_now = $1 WHERE user_id = $2', [Math.max(0, c.health_now - dmg), m.user_id]);
    lines.push(`${m.username} fails ${mech.name} and takes ${G.fmt(dmg)} ${G.ELEMENT_LABEL[G.elementForArea(runRow.area_id)]} damage.`);
  }
  lines.push(`${mech.name} is not resolved. The members who failed take damage.`);
  return { status, mech: null, lines };
}

function syncPhase(runRow, lines) {
  if (!(runRow.hp > 0) || R.phaseCount(runRow.mode) <= 1) return;
  const nextPhase = R.phaseForHp(runRow.mode, runRow.hp, runRow.max_hp);
  if (nextPhase > (runRow.phase || 1)) {
    runRow.phase = nextPhase;
    const targetName = runRow.stage_name || runRow.name;
    lines.push(`${targetName} enters phase ${runRow.phase}/${R.phaseCount(runRow.mode)}: ${R.phaseName(runRow.mode, runRow.phase)}. The turn prompt order changes.`);
  }
}

async function tickRun(runRow) {
  const lines = [];
  let status = runRow.status;
  let mech = parseMech(runRow);
  if (status !== 'open') return { status, mech, lines };
  const t = now();
  if (runRow.enrage && t > runRow.enrage) {
    await run('UPDATE chars SET health_now = 0 WHERE user_id IN (SELECT user_id FROM party_members WHERE party_id = $1)', [runRow.party_id]);
    lines.push('The enrage timer runs out. The boss wipes the party. The duty fails.');
    return { status: 'lost', mech: null, lines };
  }
  if (mech && t > mech.ends) {
    const res = await finishPrompt(runRow, mech, status);
    status = res.status;
    lines.push(...res.lines);
    mech = null;
  }
  return { status, mech, lines };
}

async function saveRun(runRow, status, mech) {
  await run('UPDATE raid_runs SET hp = $1, status = $2, phase = $3, mech = $4, next_mech = $5, stage = $6, stage_kind = $7, stage_name = $8, lb = $9, lb_guard = $10, turns = $11 WHERE id = $12',
    [runRow.hp, status, runRow.phase, mech ? JSON.stringify(mech) : '', runRow.next_mech, runRow.stage, runRow.stage_kind, runRow.stage_name, runRow.lb || 0, runRow.lb_guard || 0, runRow.turns || 0, runRow.id]);
}

async function advanceStage(runRow, pid) {
  const size = (await get('SELECT COUNT(*)::int AS c FROM party_members WHERE party_id = $1', [pid])).c;
  const mode = R.MODES[runRow.mode] || R.MODES.normal;
  const nightMult = Number(runRow.night_mult) || 1;
  const total = Math.round((18 + runRow.level * 17) * mode.mult * size * nightMult);
  const stages = R.allianceStages(runRow.area_id, total);
  const next = (runRow.stage || 0) + 1;
  if (next >= stages.length) return null;
  const s = stages[next];
  runRow.stage = next;
  runRow.stage_kind = s.kind;
  runRow.stage_name = s.name;
  runRow.hp = s.hp;
  runRow.max_hp = s.hp;
  runRow.phase = 1;
  runRow.turns = 0;
  return s;
}

async function grantDutyDaily(userId, runRow) {
  if (!runRow.roulette || !R.ROULETTES[runRow.roulette]) return null;
  const c = await getChar(userId);
  if (!c) return null;
  const mode = R.MODES[runRow.mode] || R.MODES.normal;
  const nightMult = Number(runRow.night_mult) || 1;
  const baseExp = Math.round(runRow.level * 5 * mode.mult * nightMult);
  const baseGold = Math.round(runRow.level * 2 * mode.mult * nightMult);
  const day = R.dutyDayKey();
  const role = CL.classInfo(c.class).role;
  const parts = [];
  let exp = 0, gold = 0, tokens = 0;
  const claim = async (kind, detail, e, g, t, label) => {
    const info = await run('INSERT INTO duty_daily_rewards (user_id, day_key, kind, detail, created) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id, day_key, kind) DO NOTHING RETURNING user_id',
      [userId, day, kind, detail, now()]);
    if (!info.changes) return;
    const tokenGrant = await ENDGAME.grantTokens(userId, t);
    exp += e; gold += g; tokens += tokenGrant.added;
    parts.push(`${label}: +${G.fmt(g)} Crowns, +${G.fmt(e)} exp, +${tokenGrant.added} Raid Token${tokenGrant.added === 1 ? '' : 's'}${tokenGrant.capped ? ' (weekly cap)' : ''}`);
  };
  await claim(`roulette:${runRow.roulette}`, runRow.name, Math.max(1, Math.round(baseExp * ROULETTE_DAILY_PCT / 100)), Math.max(1, Math.round(baseGold * ROULETTE_DAILY_PCT / 100)), 1, R.ROULETTES[runRow.roulette].name);
  if (role === R.roleInNeed(day)) {
    await claim('role', role, Math.max(1, Math.round(baseExp * ROULETTE_ROLE_PCT / 100)), Math.max(1, Math.round(baseGold * ROULETTE_ROLE_PCT / 100)), 1, `Role in Need (${role})`);
  }
  if (!parts.length) return null;
  if (gold) await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [gold, userId]);
  if (exp) await G.addExp(await getChar(userId), exp);
  return { exp, gold, tokens, text: `Duty Finder bonus: ${parts.join('; ')}.` };
}

async function grantRewards(runRow, pid) {
  const mode = R.MODES[runRow.mode] || R.MODES.normal;
  const nightMult = Number(runRow.night_mult) || 1;
  const exp = Math.round(runRow.level * 5 * mode.mult * nightMult);
  const gold = Math.round(runRow.level * 2 * mode.mult * nightMult);
  const tier = Math.max(0, Math.min(9, TIERS.filter(t => t.req <= runRow.level).length - 1));
  const slot = SLOTS[Math.floor(Math.random() * SLOTS.length)];
  const mount = mode.mount && (runRow.mode !== 'savage' || runRow.floor === 4);
  const lbPts = LBM.DUTY_POINTS[runRow.mode] || 15;
  const foundCharms = new Set();
  const foundMounts = new Set();
  const dailyNotes = new Set();
  const chestNotes = new Set();
  const members = await all('SELECT user_id FROM party_members WHERE party_id = $1', [pid]);
  for (const m of members) {
    const c = await getChar(m.user_id);
    if (!c) continue;
    const npc = await get('SELECT npc FROM users WHERE id = $1', [m.user_id]);
    if (npc && npc.npc) continue;
    await run('UPDATE chars SET gold = gold + $1, lb = lb + $2 WHERE user_id = $3', [gold, lbPts, m.user_id]);
    const tokenGrant = await ENDGAME.grantTokens(m.user_id, mode.tokens);
    const chest = await ENDGAME.onDutyClear(m.user_id, runRow);
    const stickerText = (await STICKERS.onDutyClear(m.user_id, runRow)) || '';
    await G.addExp(c, exp);
    await G.addGems(m.user_id, 2);
    await addItem(m.user_id, gearId(slot.key, tier, c.class), 1, { rarity: mode.rarity });
    if (mount) {
      const legacyMount = await MOUNTS.grant(m.user_id, `mount_${runRow.area_id}`, 'Raid clear');
      if (legacyMount) foundMounts.add(legacyMount.name);
    }
    const dutyMount = await MOUNTS.dutyDrop(m.user_id, runRow);
    if (dutyMount) foundMounts.add(dutyMount.name);
    if (mode.title) await run('UPDATE chars SET title = $1 WHERE user_id = $2', [mode.title, m.user_id]);
    await TITLES.onDutyClear(m.user_id, runRow.mode, runRow.area_id);
    await GUILD.addProgress(m.user_id, runRow.level * 2, 20);
    await GC.addSeals(m.user_id, 120);
    const relicGain = await RL.onDuty(m.user_id, runRow.mode);
    const relicText = relicGain.aether || relicGain.ward ? `, ${relicGain.aether} Aethercite${relicGain.ward ? ` and ${relicGain.ward} Wardstone` : ''}` : '';
    const petCharms = await PETS.dutyReward(m.user_id, runRow.mode, nightMult);
    for (const name of petCharms) foundCharms.add(name);
    const daily = await grantDutyDaily(m.user_id, runRow);
    if (daily) dailyNotes.add(daily.text);
    if (chest && chest.firstClear) chestNotes.add(`First-clear chest ready: ${chest.name}. Open it in the Weekly Endgame panel on the Raids page.`);
    const tokenText = `${tokenGrant.added} token${tokenGrant.added === 1 ? '' : 's'}${tokenGrant.capped ? ` (weekly cap ${ENDGAME.WEEKLY_CAP})` : ''}`;
    await log(m.user_id, `${runRow.name} cleared. ${G.fmt(gold)} Crowns, ${exp} exp, ${tokenText}, a gear coffer and ${lbPts} Limit Break points${relicText}.${daily ? ` ${daily.text}` : ''}${stickerText}${chest && chest.firstClear ? ` First-clear chest ready: ${chest.name}.` : ''}`);
  }
  return `${G.fmt(gold)} Crowns, ${G.fmt(exp)} exp, ${mode.tokens} tokens (weekly cap applies), a gear coffer and ${lbPts} Limit Break points for every member.${foundCharms.size ? ` Pet charms found: ${[...foundCharms].join(', ')}.` : ''}${foundMounts.size ? ` Mounts found: ${[...foundMounts].join(', ')}.` : ''}${dailyNotes.size ? ` ${[...dailyNotes].join(' ')}` : ''}${chestNotes.size ? ` ${[...chestNotes].join(' ')}` : ''}`;
}

async function expireRunRow(r) {
  await run("UPDATE raid_runs SET status = 'lost', mech = '' WHERE id = $1 AND status = 'open'", [r.id]);
  clearRaidUndying(r.id);
}

async function sweepExpiredDuties() {
  const expired = await all("SELECT id, party_id FROM raid_runs WHERE status = 'open' AND ends <= $1", [now()]);
  if (!expired.length) return;
  const pids = new Set();
  for (const r of expired) { await expireRunRow(r); pids.add(r.party_id); }
  for (const pid of pids) await cleanupDutyParty(pid);
}

async function activeRun(partyId) {
  const t = now();
  const expired = await all("SELECT id FROM raid_runs WHERE party_id = $1 AND status = 'open' AND ends <= $2", [partyId, t]);
  if (expired.length) {
    for (const r of expired) await expireRunRow(r);
    await cleanupDutyParty(partyId);
  }
  return get("SELECT * FROM raid_runs WHERE party_id = $1 AND status = 'open' AND ends > $2 ORDER BY id DESC", [partyId, t]);
}

const DF_FILL_WAIT = Math.max(0, Number(process.env.DF_FILL_WAIT_MS) || 8000);
const ROULETTE_DAILY_PCT = 50;
const ROULETTE_ROLE_PCT = 25;
const NPC_SUPPORT = [
  { name: 'Aurel', cls: 'Paladin' }, { name: 'Bram', cls: 'Warrior' },
  { name: 'Celia', cls: 'White Mage' }, { name: 'Doran', cls: 'Scholar' },
  { name: 'Elowen', cls: 'Black Mage' }, { name: 'Fenn', cls: 'Monk' },
  { name: 'Gale', cls: 'Bard' }, { name: 'Hana', cls: 'Dragoon' },
];

async function ensureNpcs() {
  const out = [];
  for (const n of NPC_SUPPORT) {
    let u = await get('SELECT id FROM users WHERE username_lc = $1', [n.name.toLowerCase()]);
    if (!u) {
      const info = await run('INSERT INTO users (username, username_lc, email, pass, created, last_seen, verified, npc) VALUES ($1,$2,$3,$4,$5,0,1,1) RETURNING id',
        [n.name, n.name.toLowerCase(), `${n.name.toLowerCase()}@duty.local`, `npc:${token()}`, now()]);
      await PDB.createChar(info.lastInsertRowid, null, n.cls);
      u = { id: Number(info.lastInsertRowid) };
    }
    await run('UPDATE chars SET class = $1 WHERE user_id = $2', [n.cls, u.id]);
    out.push({ id: u.id, name: n.name, cls: n.cls, role: CL.classInfo(n.cls).role });
  }
  return out;
}

function gearTierForIlvl(need) {
  for (let t = 0; t < TIERS.length; t++) {
    const avg = Math.round(SLOTS.reduce((sum, s) => sum + Math.round(TIERS[t].power * s.power), 0) / SLOTS.length);
    if (avg >= need) return t;
  }
  return TIERS.length - 1;
}

async function equipNpc(userId, cls, level, ilvlNeed) {
  return G.equipNpc(userId, cls, level, ilvlNeed);
}

async function dropQueue(userId) {
  await run('DELETE FROM duty_queue WHERE user_id = $1', [userId]);
}

async function logUser(userId, line) {
  await log(userId, line);
}

async function cleanupDutyParty(pid) {
  const party = await get('SELECT finder FROM parties WHERE id = $1', [pid]);
  const npcs = await all('SELECT pm.user_id FROM party_members pm JOIN users u ON u.id = pm.user_id WHERE pm.party_id = $1 AND u.npc = 1', [pid]);
  if (!party && !npcs.length) return;
  if (party && !party.finder && !npcs.length) return;
  await run('DELETE FROM party_members WHERE party_id = $1', [pid]);
  await run('DELETE FROM parties WHERE id = $1', [pid]);
}

async function rouletteEligibility(areaId, level, ilvl, def, userId = null) {
  const allDuties = R.dutyList(areaId, level).filter(d => def.modes.includes(d.mode) && d.players === 8);
  if (!allDuties.length) return { eligible: [], reason: `${def.name} has no duty in this area.` };
  const byLevel = allDuties.filter(d => level >= d.reqLevel);
  if (!byLevel.length) {
    const min = Math.min(...allDuties.map(d => d.reqLevel));
    return { eligible: [], reason: `${def.name} needs level ${min}. You are level ${level}.` };
  }
  const eligible = byLevel.filter(d => ilvl >= d.ilvl);
  if (!eligible.length) {
    const min = Math.min(...byLevel.map(d => d.ilvl));
    return { eligible: [], reason: `${def.name} needs item level ${min}. You have ${ilvl}.` };
  }
  const unlocked = [];
  for (const d of eligible) {
    if (!userId || !(await ENDGAME.isLocked(userId, areaId, d.mode, d.floor))) unlocked.push(d);
  }
  if (!unlocked.length) return { eligible: [], reason: `${def.name} duties are locked for this week. Weekly reset is Monday at 00:00 UTC.` };
  return { eligible: unlocked, reason: '' };
}

async function startDutyRun(pid, areaId, mode, floor, roulette = '') {
  const party = await get('SELECT * FROM parties WHERE id = $1', [pid]);
  if (!party) return { error: 'Party not found.' };
  if (await activeRun(pid)) return { error: 'Your party is already in a duty.' };
  const modeDef = R.MODES[mode];
  if (!modeDef) return { error: 'Pick a duty.' };
  const area = G.AREA_BY_ID[areaId];
  const leader = await getChar(party.leader);
  const duty = R.dutyFor(`duty_${areaId}_${mode}_${floor}`, areaId, leader ? leader.level : 1);
  if (!duty || !area) return { error: 'That duty is not here.' };
  const members = await all('SELECT pm.user_id, u.username, u.npc, c.level, c.class AS cls FROM party_members pm JOIN users u ON u.id = pm.user_id JOIN chars c ON c.user_id = pm.user_id WHERE pm.party_id = $1', [pid]);
  if (members.length !== modeDef.players) return { error: `${modeDef.label} needs exactly ${modeDef.players} players. Your party has ${members.length}.` };
  const counts = { Tank: 0, Healer: 0, DPS: 0 };
  for (const m of members) counts[CL.classInfo(m.cls).role]++;
  for (const [role, need] of Object.entries(modeDef.comp)) {
    if (counts[role] !== need) return { error: `${modeDef.label} needs ${modeDef.comp.Tank} tanks, ${modeDef.comp.Healer} healers and ${modeDef.comp.DPS} DPS.` };
  }
  for (const m of members) {
    if (m.level < duty.reqLevel) return { error: `${m.username} is level ${m.level}. This duty needs level ${duty.reqLevel}.` };
    const ilvl = await G.itemLevel(m.user_id);
    if (ilvl < duty.ilvl) return { error: `${m.username} has item level ${ilvl}. This duty needs ${duty.ilvl}.` };
  }
  if (ENDGAME.isHardMode(mode)) {
    for (const m of members) {
      if (m.npc) continue;
      if (await ENDGAME.isLocked(m.user_id, areaId, mode, floor)) return { error: `${m.username} already cleared ${duty.name} this week. Weekly lockout resets Monday at 00:00 UTC.` };
    }
  }
  const level = Math.max(...members.map(m => m.level)) + 5;
  const base = { health: 18 + level * 17 };
  const leaderNight = leader ? G.nightForChar(leader) : null;
  const nightMult = leaderNight && leaderNight.active ? leaderNight.mult : 1;
  const total = Math.round(base.health * modeDef.mult * members.length * nightMult);
  const stages = mode === 'alliance' ? R.allianceStages(areaId, total) : null;
  const first = stages ? stages[0] : { kind: 'boss', name: duty.name, hp: total };
  const t = now();
  const info = await run('INSERT INTO raid_runs (party_id,area_id,kind,name,level,max_hp,hp,ends,status,created,mode,floor,phase,mech,next_mech,enrage,stage,stage_kind,stage_name,lb,lb_guard,night_mult,roulette) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING id',
    [pid, areaId, mode, duty.name, level, first.hp, first.hp, t + modeDef.enrage * 1000, 'open', t, mode, floor, 1, '', 0, t + modeDef.enrage * 1000, 0, first.kind, first.name, 0, 0, nightMult, roulette]);
  return { run: await get('SELECT * FROM raid_runs WHERE id = $1', [info.lastInsertRowid]) };
}

async function matchDutyFinder() {
  const rows = await all('SELECT * FROM duty_queue ORDER BY joined');
  if (!rows.length) return;
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.area_id}:${r.roulette ? `r:${r.roulette}` : `d:${r.mode}:${r.floor}`}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const list of groups.values()) {
    const areaId = list[0].area_id;
    const rouletteId = list[0].roulette || '';
    const rouletteDef = rouletteId ? R.ROULETTES[rouletteId] : null;
    if (rouletteId && !rouletteDef) { for (const r of list) await dropQueue(r.user_id); continue; }
    const mode = rouletteDef ? rouletteDef.modes[0] : list[0].mode;
    const floor = list[0].floor;
    const modeDef = R.MODES[mode];
    if (!modeDef) { for (const r of list) await dropQueue(r.user_id); continue; }
    const chosen = [];
    const counts = { Tank: 0, Healer: 0, DPS: 0 };
    for (const r of list) {
      const c = await getChar(r.user_id);
      if (!c) { await dropQueue(r.user_id); continue; }
      if (await partyOf(r.user_id)) { await dropQueue(r.user_id); continue; }
      if (c.area_id !== areaId) { await dropQueue(r.user_id); await logUser(r.user_id, 'Duty Finder: you left the area, so you left the queue.'); continue; }
      const ilvl = await G.itemLevel(r.user_id);
      let eligible = [];
      if (rouletteDef) {
        const check = await rouletteEligibility(areaId, c.level, ilvl, rouletteDef, r.user_id);
        if (!check.eligible.length) {
          await dropQueue(r.user_id);
          await logUser(r.user_id, `Duty Finder: ${check.reason}`);
          continue;
        }
        eligible = check.eligible;
      } else {
        if (await ENDGAME.isLocked(r.user_id, areaId, mode, floor)) {
          await dropQueue(r.user_id);
          await logUser(r.user_id, `Duty Finder: ${modeDef.label} floor ${floor} is locked for this week. Weekly reset is Monday at 00:00 UTC.`);
          continue;
        }
        const duty = R.dutyFor(`duty_${areaId}_${mode}_${floor}`, areaId, c.level);
        if (!duty) { await dropQueue(r.user_id); continue; }
        if (c.level < duty.reqLevel) {
          await dropQueue(r.user_id);
          await logUser(r.user_id, `Duty Finder: ${duty.name} needs level ${duty.reqLevel}. You are level ${c.level}.`);
          continue;
        }
        if (ilvl < duty.ilvl) {
          await dropQueue(r.user_id);
          await logUser(r.user_id, `Duty Finder: ${duty.name} needs item level ${duty.ilvl}. You have ${ilvl}.`);
          continue;
        }
        eligible = [duty];
      }
      const role = CL.classInfo(c.class).role;
      if (counts[role] >= modeDef.comp[role]) continue;
      counts[role]++;
      chosen.push({ r, c, eligible });
    }
    if (!chosen.length) continue;
    let duty;
    if (rouletteDef) {
      const common = chosen[0].eligible.filter(d => chosen.every(x => x.eligible.some(y => y.id === d.id)));
      if (!common.length) continue;
      duty = common[Math.floor(Math.random() * common.length)];
    } else {
      duty = chosen[0].eligible[0];
    }
    const fill = chosen.some(x => x.r.fill);
    const waited = now() - Math.min(...chosen.map(x => x.r.joined));
    const full = chosen.length === modeDef.players;
    if (!full && !(fill && waited >= DF_FILL_WAIT)) continue;
    let npcPlan = [];
    if (!full && fill) {
      const npcs = await ensureNpcs();
      const busy = new Set((await all('SELECT pm.user_id FROM party_members pm JOIN users u ON u.id = pm.user_id WHERE u.npc = 1')).map(r => r.user_id));
      let canFill = true;
      for (const role of ['Tank', 'Healer', 'DPS']) {
        let missing = modeDef.comp[role] - counts[role];
        for (const n of npcs) {
          if (missing <= 0) break;
          if (n.role !== role || busy.has(n.id)) continue;
          npcPlan.push(n);
          busy.add(n.id);
          missing--;
        }
        if (missing > 0) { canFill = false; break; }
      }
      if (!canFill) continue;
    }
    const t = now();
    const leader = chosen[0].r.user_id;
    const info = await run('INSERT INTO parties (leader, finder, created) VALUES ($1,1,$2) RETURNING id', [leader, t]);
    const pid = info.lastInsertRowid;
    for (const x of chosen) {
      await run('INSERT INTO party_members (party_id, user_id, joined) VALUES ($1,$2,$3) ON CONFLICT (party_id, user_id) DO NOTHING', [pid, x.r.user_id, t]);
      await dropQueue(x.r.user_id);
    }
    if (npcPlan.length) {
      const level = Math.max(...chosen.map(x => x.c.level)) + 5;
      for (const n of npcPlan) {
        await equipNpc(n.id, n.cls, level, duty.ilvl);
        await run('INSERT INTO party_members (party_id, user_id, joined) VALUES ($1,$2,$3)', [pid, n.id, t]);
      }
    }
    const res = await startDutyRun(pid, areaId, duty.mode, duty.floor, rouletteId);
    if (res.error) {
      await run('DELETE FROM party_members WHERE party_id = $1', [pid]);
      await run('DELETE FROM parties WHERE id = $1', [pid]);
      for (const x of chosen) await logUser(x.r.user_id, `Duty Finder: could not start ${duty.name}. ${res.error}`);
      continue;
    }
    const rouletteNote = rouletteDef ? ` (${rouletteDef.name})` : '';
    for (const x of chosen) await logUser(x.r.user_id, `Duty Finder: party found for ${duty.name}${rouletteNote}. Open Raids to join the fight.`);
  }
}

const raidUndying = new Map();
function clearRaidUndying(runId) {
  for (const k of raidUndying.keys()) if (k.startsWith(`${runId}:`)) raidUndying.delete(k);
}

function register(app, helpers) {
  const { auth, bad, stateFor, clean } = helpers;

  app.get('/api/party', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    const runRow = pid ? await activeRun(pid) : null;
    if (pid && !runRow) await cleanupDutyParty(pid);
    const pid2 = await partyOf(req.userId);
    res.json({ party: pid2 ? await partyView(pid2) : null, run: runRow ? await runView(runRow) : null });
  });

  app.post('/api/party/create', auth, async (req, res) => {
    if (await partyOf(req.userId)) return bad(res, 'You are already in a party.');
    const info = await run('INSERT INTO parties (leader, created) VALUES ($1,$2) RETURNING id', [req.userId, now()]);
    await run('INSERT INTO party_members (party_id, user_id, joined) VALUES ($1,$2,$3)', [info.lastInsertRowid, req.userId, now()]);
    await dropQueue(req.userId);
    res.json({ ok: true, party: await partyView(info.lastInsertRowid) });
  });

  app.post('/api/party/invite', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You are not in a party.');
    const party = await get('SELECT * FROM parties WHERE id = $1', [pid]);
    if (party.leader !== req.userId) return bad(res, 'Only the party leader can invite.');
    const name = clean(req.body.username, 25).toLowerCase();
    const target = await get('SELECT id, username FROM users WHERE username_lc = $1 AND npc = 0', [name]);
    if (!target) return bad(res, 'No player has that name.');
    if (target.id === req.userId) return bad(res, 'You are already in the party.');
    if (await partyOf(target.id)) return bad(res, 'That player is already in a party.');
    const count = (await get('SELECT COUNT(*)::int AS c FROM party_members WHERE party_id = $1', [pid])).c;
    if (count >= 24) return bad(res, 'A party holds 24 players.');
    await run('INSERT INTO party_members (party_id, user_id, joined) VALUES ($1,$2,$3)', [pid, target.id, now()]);
    await dropQueue(target.id);
    res.json({ ok: true, party: await partyView(pid) });
  });

  app.post('/api/party/leave', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You are not in a party.');
    const party = await get('SELECT * FROM parties WHERE id = $1', [pid]);
    if (party.leader === req.userId) {
      const open = await all("SELECT id FROM raid_runs WHERE party_id = $1 AND status = 'open'", [pid]);
      for (const r of open) {
        await run("UPDATE raid_runs SET status = 'lost', mech = '' WHERE id = $1", [r.id]);
        clearRaidUndying(r.id);
      }
      await run('DELETE FROM party_members WHERE party_id = $1', [pid]);
      await run('DELETE FROM parties WHERE id = $1', [pid]);
    } else {
      await run('DELETE FROM party_members WHERE party_id = $1 AND user_id = $2', [pid, req.userId]);
    }
    res.json({ ok: true });
  });

  app.post('/api/party/disband', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You are not in a party.');
    const party = await get('SELECT * FROM parties WHERE id = $1', [pid]);
    if (party.leader !== req.userId) return bad(res, 'Only the party leader can disband.');
    const open = await all("SELECT id FROM raid_runs WHERE party_id = $1 AND status = 'open'", [pid]);
    for (const r of open) {
      await run("UPDATE raid_runs SET status = 'lost', mech = '' WHERE id = $1", [r.id]);
      clearRaidUndying(r.id);
    }
    await run('DELETE FROM duty_queue WHERE user_id IN (SELECT user_id FROM party_members WHERE party_id = $1)', [pid]);
    await run('DELETE FROM party_members WHERE party_id = $1', [pid]);
    await run('DELETE FROM parties WHERE id = $1', [pid]);
    res.json({ ok: true });
  });

  app.get('/api/raid', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    const runRow = pid ? await activeRun(pid) : null;
    res.json({ run: runRow ? await runView(runRow) : null });
  });

  app.post('/api/raid/start', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You need a party first.');
    const party = await get('SELECT * FROM parties WHERE id = $1', [pid]);
    if (party.leader !== req.userId) return bad(res, 'Only the party leader can start the duty.');
    const mode = String(req.body.mode || '');
    const floor = G.clamp(parseInt(req.body.floor, 10) || 1, 1, 4);
    const char = await getChar(req.userId);
    const r = await startDutyRun(pid, char.area_id, mode, floor);
    if (r.error) return bad(res, r.error);
    await run('DELETE FROM duty_queue WHERE user_id IN (SELECT user_id FROM party_members WHERE party_id = $1)', [pid]);
    res.json({ ok: true, run: await runView(r.run) });
  });

  app.post('/api/raid/attack', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You need a party first.');
    const runRow = await activeRun(pid);
    if (!runRow) return bad(res, 'No duty is running.');
    const tick = await tickRun(runRow);
    let status = tick.status;
    let mech = tick.mech;
    const lines = [...tick.lines];
    if (status !== 'open') {
      await saveRun(runRow, status, mech);
      clearRaidUndying(runRow.id);
      await cleanupDutyParty(pid);
      return res.json({ ok: true, lines, status, run: await runView(await get('SELECT * FROM raid_runs WHERE id = $1', [runRow.id])), state: await stateFor(req.userId) });
    }
    if (mech) {
      await saveRun(runRow, status, mech);
      return bad(res, 'Resolve the turn prompt first.');
    }
    const char = await getChar(req.userId);
    const stats = await G.statsFor(char);
    if (char.health_now <= 0) return bad(res, 'You are down. Wait for the duty to end.');
    const mode = R.MODES[runRow.mode] || R.MODES.normal;
    const role = CL.classInfo(char.class).role;
    runRow.turns = (runRow.turns || 0) + 1;
    const targetName = runRow.stage_name || runRow.name;
    const hpFrac = Math.max(0, Math.min(1, char.health_now / stats.health));
    const strikes = G.raidPlayerHits(stats, runRow, CL.classInfo(char.class).magic, hpFrac);
    let dmg = 0;
    for (const s of strikes) {
      if (!s.hit) { lines.push(`You miss ${targetName}.`); continue; }
      dmg += s.dmg;
      lines.push(s.crit
        ? `Critical hit! You strike ${targetName} for ${G.fmt(s.dmg)} damage.`
        : s.direct
          ? `Direct hit! You strike ${targetName} for ${G.fmt(s.dmg)} damage.`
          : s.extra
            ? `Your speed gives you another strike for ${G.fmt(s.dmg)} damage.`
            : `You hit ${targetName} for ${G.fmt(s.dmg)} damage.`);
    }
    dmg = Math.max(0, Math.round(dmg * (role === 'DPS' ? 1.1 : 1) * (1 + (runRow.phase - 1) * 0.05)));
    runRow.hp = Math.max(0, runRow.hp - dmg);
    await run('INSERT INTO raid_hits (run_id,user_id,damage) VALUES ($1,$2,$3) ON CONFLICT (run_id,user_id) DO UPDATE SET damage = raid_hits.damage + EXCLUDED.damage',
      [runRow.id, req.userId, dmg]);
    await GA.gain(req.userId, 8);
    await GA.consumeFight(req.userId);
    const npcAllies = await all(`SELECT pm.user_id, u.username FROM party_members pm JOIN users u ON u.id = pm.user_id
      JOIN chars c ON c.user_id = pm.user_id WHERE pm.party_id = $1 AND c.health_now > 0 AND u.npc = 1 ORDER BY pm.joined`, [pid]);
    for (const ally of npcAllies) {
      if (runRow.hp <= 0) break;
      const achar = await getChar(ally.user_id);
      if (!achar) continue;
      const astats = await G.statsFor(achar);
      const acls = CL.classInfo(achar.class);
      const ahpFrac = Math.max(0, Math.min(1, achar.health_now / astats.health));
      const ahits = G.raidPlayerHits(astats, runRow, acls.magic, ahpFrac);
      let admg = 0;
      for (const s of ahits) if (s.hit) admg += s.dmg;
      admg = Math.max(0, Math.round(admg * (acls.role === 'DPS' ? 1.1 : 1) * (1 + (runRow.phase - 1) * 0.05)));
      if (admg <= 0) { lines.push(`${ally.username} misses ${targetName}.`); continue; }
      runRow.hp = Math.max(0, runRow.hp - admg);
      await run('INSERT INTO raid_hits (run_id,user_id,damage) VALUES ($1,$2,$3) ON CONFLICT (run_id,user_id) DO UPDATE SET damage = raid_hits.damage + EXCLUDED.damage',
        [runRow.id, ally.user_id, admg]);
      lines.push(`${ally.username} strikes ${targetName} for ${G.fmt(admg)} damage.`);
    }
    runRow.lb = Math.min(LBM.BAR_MAX, (runRow.lb || 0) + LBM.BAR_PER_ATTACK + (npcAllies.length ? LBM.BAR_PER_NPC_ATTACK : 0));
    const fx = stats.fx || {};
    if (fx.vampire && dmg > 0) {
      const heal = Math.round(dmg * fx.vampire / 100);
      const cur = (await getChar(req.userId)).health_now;
      if (heal > 0 && cur > 0 && cur < stats.health) {
        await run('UPDATE chars SET health_now = $1 WHERE user_id = $2', [Math.min(stats.health, cur + heal), req.userId]);
        lines.push(`Bloodthirst restores ${G.fmt(heal)} health.`);
      }
    }
    const alive = await all(`SELECT pm.user_id, u.username, u.npc FROM party_members pm JOIN users u ON u.id = pm.user_id
      JOIN chars c ON c.user_id = pm.user_id WHERE pm.party_id = $1 AND c.health_now > 0`, [pid]);
    if (alive.length) {
      const tanks = [];
      for (const m of alive) {
        const mc = await getChar(m.user_id);
        if (mc && CL.classInfo(mc.class).role === 'Tank') tanks.push(m);
      }
      const pool = tanks.length ? tanks : alive;
      const target = pool[Math.floor(Math.random() * pool.length)];
      const tchar = await getChar(target.user_id);
      const tRole = CL.classInfo(tchar.class).role;
      const hit = await G.bossHit(runRow, tchar, mode);
      if (hit.hit) {
        let taken = hit.dmg;
        if (tRole === 'Tank') taken = Math.max(1, Math.round(taken * 0.6));
        const tfx = (await G.statsFor(tchar)).fx || {};
        const after = Math.max(0, tchar.health_now - taken);
        const undyingKey = `${runRow.id}:${target.user_id}`;
        if (after <= 0 && tfx.undying && !raidUndying.has(undyingKey)) {
          raidUndying.set(undyingKey, true);
          await run('UPDATE chars SET health_now = 1 WHERE user_id = $1', [target.user_id]);
          lines.push(`Undying Will keeps ${target.username} on their feet with 1 health.`);
        } else {
          await run('UPDATE chars SET health_now = $1 WHERE user_id = $2', [after, target.user_id]);
        }
        const el = G.ELEMENT_LABEL[hit.element];
        lines.push(hit.crit
          ? `${targetName} lands a heavy ${el} ${hit.magic ? 'spell' : 'blow'} on ${target.username} for ${G.fmt(taken)} damage.`
          : hit.magic
            ? `${targetName} casts ${G.article(el)} ${el} spell at ${target.username} for ${G.fmt(taken)} damage.`
            : `${targetName} strikes ${target.username} with ${G.article(el)} ${el} attack for ${G.fmt(taken)} damage.`);
        if (tfx.thorns && runRow.hp > 0) {
          const back = Math.max(1, Math.round(taken * tfx.thorns / 100));
          runRow.hp = Math.max(0, runRow.hp - back);
          lines.push(`${target.username}'s thorns strike ${targetName} for ${G.fmt(back)} damage.`);
        }
      } else {
        lines.push(`${targetName} attacks ${target.username} and misses.`);
      }
      const healers = [];
      for (const m of alive) {
        const mc = await getChar(m.user_id);
        if (mc && CL.classInfo(mc.class).role === 'Healer') healers.push(m);
      }
      if (healers.length) {
        let healSum = 0;
        for (const m of healers) {
          const hc = await getChar(m.user_id);
          healSum += G.healPower(await G.statsFor(hc), 0.25);
        }
        const heal = Math.max(1, Math.round(healSum));
        for (const m of alive) {
          const c = await getChar(m.user_id);
          const max = (await G.statsFor(c)).health;
          await run('UPDATE chars SET health_now = $1 WHERE user_id = $2', [Math.min(max, c.health_now + heal), m.user_id]);
        }
        lines.push(`Your healers restore ${G.fmt(heal)} health to the party.`);
      }
    }
    syncPhase(runRow, lines);
    if (runRow.hp <= 0) {
      const wasTrash = runRow.stage_kind === 'trash';
      const next = runRow.mode === 'alliance' ? await advanceStage(runRow, pid) : null;
      if (next) {
        lines.push(`${wasTrash ? 'The wave falls' : 'The boss falls'}. ${next.name} enters the fight.`);
        mech = null;
        runRow.turns = 0;
      } else {
        status = 'won';
        lines.push(`You clear ${runRow.name}! ${await grantRewards(runRow, pid)}`);
      }
    } else {
      const left = (await get(`SELECT COUNT(*)::int AS c FROM party_members pm JOIN chars c2 ON c2.user_id = pm.user_id
        WHERE pm.party_id = $1 AND c2.health_now > 0`, [pid])).c;
      if (left === 0) { status = 'lost'; lines.push('Your whole party has fallen.'); }
      else if (Math.random() < rageChance(runRow)) {
        status = 'lost';
        await run('UPDATE chars SET health_now = 0 WHERE user_id IN (SELECT user_id FROM party_members WHERE party_id = $1)', [pid]);
        lines.push(`${targetName} casts Annihilation. The whole party is wiped in an instant.`);
      } else if (!mech) {
        const pick = R.promptForTurn(runRow.mode, runRow.phase, runRow.turns);
        if (pick) {
          const freshAlive = await aliveMembers(pid);
          const answered = pick.npcAuto ? freshAlive.filter(m => m.npc).map(m => m.user_id) : [];
          mech = {
            ...pick, ends: now() + R.PROMPT_MS, answered, failed: [],
            rule: pick.rule || 'all', npcAuto: pick.npcAuto !== false,
            phase: runRow.phase, turn: runRow.turns,
          };
          lines.push(`${targetName} starts the turn prompt: ${pick.name}. ${pick.text}`);
        }
      }
    }
    await saveRun(runRow, status, mech);
    if (status !== 'open') { clearRaidUndying(runRow.id); await cleanupDutyParty(pid); }
    res.json({ ok: true, lines, hp: runRow.hp, maxHp: runRow.max_hp, status, run: await runView(await get('SELECT * FROM raid_runs WHERE id = $1', [runRow.id])), state: await stateFor(req.userId) });
  });

  app.post('/api/raid/respond', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You need a party first.');
    const runRow = await activeRun(pid);
    if (!runRow) return bad(res, 'No duty is running.');
    const tick = await tickRun(runRow);
    let status = tick.status;
    let mech = tick.mech;
    const lines = [...tick.lines];
    if (status !== 'open' || !mech) {
      await saveRun(runRow, status, mech);
      if (status !== 'open') { clearRaidUndying(runRow.id); await cleanupDutyParty(pid); }
      return res.json({ ok: true, lines, status, run: await runView(await get('SELECT * FROM raid_runs WHERE id = $1', [runRow.id])), state: await stateFor(req.userId) });
    }
    const action = String(req.body.action || '');
    if (!R.ACTIONS.includes(action)) return bad(res, 'Pick an action.');
    mech.answered = mech.answered || [];
    mech.failed = mech.failed || [];
    if (action !== mech.need) {
      if (!mech.failed.includes(req.userId)) mech.failed.push(req.userId);
      lines.push(`Wrong action. You fail ${mech.name}.`);
    } else if (!mech.answered.includes(req.userId)) {
      mech.answered.push(req.userId);
      lines.push(`You ${action.toLowerCase()} and pass ${mech.name}.`);
    }
    const alive = await aliveMembers(pid);
    const aliveIds = new Set(alive.map(m => m.user_id));
    const answeredLive = mech.answered.filter(uid => aliveIds.has(uid));
    const rule = mech.rule || 'all';
    let done = false;
    if (rule === 'any') {
      done = answeredLive.length > 0 || (alive.length > 0 && alive.every(m => mech.failed.includes(m.user_id)));
    } else {
      done = alive.every(m => mech.answered.includes(m.user_id) || mech.failed.includes(m.user_id));
    }
    if (done) {
      const result = await finishPrompt(runRow, mech, status);
      status = result.status;
      lines.push(...result.lines);
      mech = null;
    }
    await saveRun(runRow, status, mech);
    if (status !== 'open') { clearRaidUndying(runRow.id); await cleanupDutyParty(pid); }
    res.json({ ok: true, lines, status, run: await runView(await get('SELECT * FROM raid_runs WHERE id = $1', [runRow.id])), state: await stateFor(req.userId) });
  });

  app.post('/api/raid/limitbreak', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    if (!pid) return bad(res, 'You need a party first.');
    const runRow = await activeRun(pid);
    if (!runRow) return bad(res, 'No duty is running.');
    const tick = await tickRun(runRow);
    let status = tick.status;
    let mech = tick.mech;
    const lines = [...tick.lines];
    const done = async () => {
      await saveRun(runRow, status, mech);
      if (status !== 'open') { clearRaidUndying(runRow.id); await cleanupDutyParty(pid); }
      return res.json({ ok: true, lines, hp: runRow.hp, maxHp: runRow.max_hp, status, run: await runView(await get('SELECT * FROM raid_runs WHERE id = $1', [runRow.id])), state: await stateFor(req.userId) });
    };
    if (status !== 'open') return done();
    if (mech) {
      await saveRun(runRow, status, mech);
      return bad(res, 'Resolve the turn prompt first.');
    }
    const char = await getChar(req.userId);
    const lbInfo = LBM.info(char);
    if (!lbInfo.unlocked) return bad(res, `Limit Break is locked. Earn ${LBM.RANKS[0].at.toLocaleString('en-GB')} Limit Break points from duties, FATEs and dungeon bosses.`);
    if ((runRow.lb || 0) < LBM.BAR_MAX) return bad(res, 'The Limit Break bar is not full yet.');
    if (char.health_now <= 0) return bad(res, 'You are down. Wait for the duty to end.');
    const role = CL.classInfo(char.class).role;
    const targetName = runRow.stage_name || runRow.name;
    const who = (await get('SELECT username FROM users WHERE id = $1', [req.userId])).username;
    runRow.lb = 0;
    if (role === 'DPS') {
      const dmg = Math.max(1, Math.round(runRow.max_hp * lbInfo.dps));
      runRow.hp = Math.max(0, runRow.hp - dmg);
      await run('INSERT INTO raid_hits (run_id,user_id,damage) VALUES ($1,$2,$3) ON CONFLICT (run_id,user_id) DO UPDATE SET damage = raid_hits.damage + EXCLUDED.damage', [runRow.id, req.userId, dmg]);
      lines.push(`Limit Break: ${LBM.ACTION.DPS}! ${who} strikes ${targetName} for ${G.fmt(dmg)} damage.`);
      if (runRow.hp <= 0) {
        const wasTrash = runRow.stage_kind === 'trash';
        const next = runRow.mode === 'alliance' ? await advanceStage(runRow, pid) : null;
        if (next) {
          lines.push(`${wasTrash ? 'The wave falls' : 'The boss falls'}. ${next.name} enters the fight.`);
          mech = null; runRow.next_mech = 0; runRow.turns = 0;
        } else {
          status = 'won';
          lines.push(`You clear ${runRow.name}! ${await grantRewards(runRow, pid)}`);
        }
      } else {
        syncPhase(runRow, lines);
      }
    } else if (role === 'Healer') {
      const members = await all('SELECT c.user_id FROM party_members pm JOIN chars c ON c.user_id = pm.user_id WHERE pm.party_id = $1', [pid]);
      for (const m of members) {
        const st = await G.statsFor(await getChar(m.user_id));
        await run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [st.health, now(), m.user_id]);
      }
      lines.push(`Limit Break: ${LBM.ACTION.Healer}! ${who} restores the whole party to full health.`);
    } else {
      runRow.lb_guard = 1;
      lines.push(`Limit Break: ${LBM.ACTION.Tank}! ${who} raises a barrier. The party takes 35% less damage from ${targetName} for the rest of the duty.`);
    }
    await GA.gain(req.userId, 10);
    return done();
  });

  app.get('/api/dutyfinder', auth, async (req, res) => {
    const pid = await partyOf(req.userId);
    const runRow = pid ? await activeRun(pid) : null;
    if (!runRow && pid) await cleanupDutyParty(pid);
    if (!runRow) await matchDutyFinder();
    const char = await getChar(req.userId);
    const area = G.AREA_BY_ID[char.area_id] || G.AREAS[0];
    const ilvl = await G.itemLevel(req.userId);
    const decorated = await ENDGAME.decorateDuties(req.userId, R.dutyList(area.id, char.level));
    const duties = decorated
      .filter(d => R.MODES[d.mode].players === 8)
      .map(d => ({ id: d.id, mode: d.mode, floor: d.floor, name: d.name, players: d.players, comp: d.comp, reqLevel: d.reqLevel, ilvl: d.ilvl, enrage: d.enrage, phases: d.phases, rewards: d.rewards, label: R.MODES[d.mode].label, weeklyLocked: !!d.weeklyLocked }));
    const q = await get('SELECT * FROM duty_queue WHERE user_id = $1', [req.userId]);
    const pid2 = await partyOf(req.userId);
    const runNow = pid2 ? await activeRun(pid2) : null;
    const role = CL.classInfo(char.class).role;
    const day = R.dutyDayKey();
    const need = R.roleInNeed(day);
    const doneRows = await all('SELECT kind FROM duty_daily_rewards WHERE user_id = $1 AND day_key = $2', [req.userId, day]);
    const done = new Set(doneRows.map(r => r.kind));
    const roulettes = [];
    for (const def of Object.values(R.ROULETTES)) {
      const check = await rouletteEligibility(area.id, char.level, ilvl, def, req.userId);
      roulettes.push({
        id: def.id, name: def.name, note: def.note, modes: def.modes,
        eligible: check.eligible.length > 0, reason: check.reason,
        duties: check.eligible.map(d => d.name), dailyDone: done.has(`roulette:${def.id}`),
      });
    }
    const qDef = q && q.roulette ? R.ROULETTES[q.roulette] : null;
    res.json({
      queued: q ? {
        mode: q.mode, floor: q.floor, areaId: q.area_id, fill: !!q.fill, joined: q.joined, wait: now() - q.joined,
        roulette: q.roulette || '', rouletteName: qDef ? qDef.name : null,
        label: qDef ? qDef.name : ((R.MODES[q.mode] || {}).label || q.mode),
      } : null,
      fillWait: DF_FILL_WAIT, run: runNow ? await runView(runNow) : null, duties, roulettes, area: { id: area.id, name: area.name },
      ilvl, level: char.level, party: !!pid2, role, roleInNeed: need,
      roleBonusDone: done.has('role'), roleBonusReady: role === need && !done.has('role'),
      roleBonusDoneForNeed: done.has('role'), dailyPct: ROULETTE_DAILY_PCT, rolePct: ROULETTE_ROLE_PCT, dayKey: day,
    });
  });

  app.post('/api/dutyfinder/join', auth, async (req, res) => {
    const char = await getChar(req.userId);
    const oldPid = await partyOf(req.userId);
    if (oldPid && !(await activeRun(oldPid))) await cleanupDutyParty(oldPid);
    if (await partyOf(req.userId)) return bad(res, 'Leave your party before you use the Duty Finder.');
    const areaId = char.area_id;
    const ilvl = await G.itemLevel(req.userId);
    const rouletteId = String(req.body.roulette || '');
    let mode, floor, duty = null, def = null;
    if (rouletteId) {
      def = R.ROULETTES[rouletteId];
      if (!def) return bad(res, 'Pick a duty or roulette.');
      const check = await rouletteEligibility(areaId, char.level, ilvl, def, req.userId);
      if (!check.eligible.length) return bad(res, check.reason);
      mode = check.eligible[0].mode;
      floor = check.eligible[0].floor;
    } else {
      mode = String(req.body.mode || '');
      const modeDef = R.MODES[mode];
      if (!modeDef || modeDef.players !== 8) return bad(res, 'The Duty Finder covers 8-player duties: Normal, Savage, Trial and Ultimate.');
      floor = G.clamp(parseInt(req.body.floor, 10) || 1, 1, 4);
      duty = R.dutyFor(`duty_${areaId}_${mode}_${floor}`, areaId, char.level);
      if (!duty) return bad(res, 'That duty is not here.');
      if (char.level < duty.reqLevel) return bad(res, `${duty.name} needs level ${duty.reqLevel}. You are level ${char.level}.`);
      if (ilvl < duty.ilvl) return bad(res, `${duty.name} needs item level ${duty.ilvl}. You have ${ilvl}.`);
      if (await ENDGAME.isLocked(req.userId, areaId, mode, floor)) return bad(res, `${duty.name} is locked for this week. Weekly lockout resets Monday at 00:00 UTC.`);
    }
    const fill = req.body.fill === false ? 0 : 1;
    await run(`INSERT INTO duty_queue (user_id, area_id, mode, floor, fill, roulette, joined) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(user_id) DO UPDATE SET area_id = EXCLUDED.area_id, mode = EXCLUDED.mode, floor = EXCLUDED.floor, fill = EXCLUDED.fill, roulette = EXCLUDED.roulette, joined = EXCLUDED.joined`,
    [req.userId, areaId, mode, floor, fill, rouletteId, now()]);
    await matchDutyFinder();
    const fillMsg = fill ? 'Duty Support fills empty roles after a short wait.' : 'You wait for real players only.';
    res.json({ ok: true, queued: true, roulette: rouletteId, message: def ? `You join ${def.name}. ${fillMsg}` : `You join the queue for ${duty.name}. ${fillMsg}` });
  });

  app.post('/api/dutyfinder/leave', auth, async (req, res) => {
    await dropQueue(req.userId);
    res.json({ ok: true });
  });
}

module.exports = {
  register, sweepExpiredDuties, matchDutyFinder, ensureNpcs,
  partyOf, partyView, activeRun, runView, startDutyRun, cleanupDutyParty,
};
