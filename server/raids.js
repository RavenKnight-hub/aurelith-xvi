'use strict';
// Raids and trials follow the FFXIV duty model: fixed party sizes, role
// composition, item level gates, mechanics, enrage timers and phases.
const { BOSS_NAMES, AREAS } = require('./seed');

const THEMES = {
  1: 'the Green Choir', 2: 'the Whispering Grove', 3: 'the Deep Warren', 4: 'the Drowned Bell',
  5: 'the Cinder Crown', 6: 'the Frozen Choir', 7: 'the Sunken Altar', 8: 'the Scarlet Camp',
  9: 'the Storm Terrace', 10: 'the Rotting Fen', 11: 'the Prism Vault', 12: 'the Scale Ridge',
  13: 'the Silent Keep', 14: 'the Molten Forge', 15: 'the Rift', 16: 'the Astral Spire',
  17: 'the Abyss', 18: 'the Last Hour',
};

// players: party size. comp: roles needed. ilvl: item level above the area base.
// mult: reward and boss health multiplier. bodyCheck: one failed mechanic wipes.
const MODES = {
  trial:    { label: 'Trial (Extreme)', players: 8,  comp: { Tank: 2, Healer: 2, DPS: 4 },  ilvl: 4,  enrage: 600,  bodyCheck: false, phases: 1, mult: 5,  tokens: 1, rarity: 1, mount: false, title: null },
  normal:   { label: 'Normal',   players: 8,  comp: { Tank: 2, Healer: 2, DPS: 4 },  ilvl: 0,  enrage: 600,  bodyCheck: false, phases: 1, mult: 6,  tokens: 2, rarity: 1, mount: false, title: null },
  savage:   { label: 'Savage',   players: 8,  comp: { Tank: 2, Healer: 2, DPS: 4 },  ilvl: 4,  enrage: 720,  bodyCheck: true,  phases: 2, mult: 9,  tokens: 4, rarity: 2, mount: true,  title: null },
  ultimate: { label: 'Ultimate', players: 8,  comp: { Tank: 2, Healer: 2, DPS: 4 },  ilvl: 14, enrage: 1080, bodyCheck: true,  phases: 3, mult: 14, tokens: 10, rarity: 3, mount: true, title: 'Legend' },
  alliance: { label: 'Alliance', players: 24, comp: { Tank: 3, Healer: 6, DPS: 15 }, ilvl: 6,  enrage: 1200, bodyCheck: false, phases: 2, mult: 8,  tokens: 3, rarity: 1, mount: false, title: null },
  chaotic:  { label: 'Chaotic',  players: 24, comp: { Tank: 3, Healer: 6, DPS: 15 }, ilvl: 12, enrage: 900,  bodyCheck: true,  phases: 2, mult: 11, tokens: 5, rarity: 2, mount: true,  title: null },
};

const FLOOR_KINDS = ['Vault', 'Crucible', 'Reliquary', 'Sanctum'];

// Daily Duty Finder roulettes. Each roulette draws a random duty from its modes.
const ROULETTES = {
  leveling: { id: 'leveling', name: 'Leveling Roulette', modes: ['normal'], note: 'A random Normal duty from this area. 8 players: 2 tanks, 2 healers, 4 DPS.' },
  expert: { id: 'expert', name: 'Expert Roulette', modes: ['savage'], note: 'A random Savage duty. One failed mechanic wipes the party.' },
  trial: { id: 'trial', name: 'Trial Roulette', modes: ['trial'], note: 'A random Extreme trial. One boss for 8 players.' },
};

const ROLES = ['Tank', 'Healer', 'DPS'];

function dutyDayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

// The role in need changes each UTC day in a fixed Tank -> Healer -> DPS cycle.
function roleInNeed(key = dutyDayKey()) {
  const day = Math.floor(Date.parse(`${key}T00:00:00Z`) / 86400000);
  return ROLES[((day % ROLES.length) + ROLES.length) % ROLES.length];
}

// Turn prompts. rule 'all' means every living member must answer. rule 'any'
// means one living member must answer. npcAuto shows which prompts Duty
// Support adventurers can answer without you.
const MECHANICS = [
  { key: 'dodge', name: 'Circle of Ruin', need: 'Dodge', text: 'A ring of ruin covers the floor. Move out.', rule: 'all', npcAuto: true, kind: 'marker' },
  { key: 'stack', name: 'Stack Marker', need: 'Stack', text: 'Stack with the party to share the hit.', rule: 'all', npcAuto: true, kind: 'marker' },
  { key: 'spread', name: 'Spread Marker', need: 'Spread', text: 'Spread out. Do not touch another player.', rule: 'all', npcAuto: true, kind: 'marker' },
  { key: 'tankbuster', name: 'Tank Buster', need: 'Mitigate', text: 'Tanks use mitigation.', rule: 'all', npcAuto: true, kind: 'marker' },
  { key: 'heal', name: 'Raidwide Damage', need: 'Heal', text: 'Healers heal the party.', rule: 'all', npcAuto: true, kind: 'marker' },
  { key: 'interrupt', name: 'Interrupt Check', need: 'Interrupt', text: 'The boss is casting a deadly spell. One member must interrupt the cast.', rule: 'any', npcAuto: false, kind: 'check' },
  { key: 'soak', name: 'Soak Check', need: 'Soak', text: 'A tower is filling with power. One member must soak it.', rule: 'any', npcAuto: false, kind: 'check' },
];

const ACTIONS = ['Dodge', 'Stack', 'Spread', 'Mitigate', 'Heal', 'Interrupt', 'Soak'];
const MECHANIC_BY_KEY = Object.fromEntries(MECHANICS.map(m => [m.key, m]));

// Boss phases. Health thresholds are 50% for two phases, and two thirds and
// one third for three phases. Each phase changes the turn prompt order.
const PHASE_NAMES = {
  1: ['Opening'],
  2: ['Opening', 'Pressure'],
  3: ['Opening', 'Pressure', 'Final'],
};
const PHASE_PROMPTS = {
  1: ['stack', 'spread', 'interrupt', 'soak', 'dodge', 'tankbuster', 'heal'],
  2: ['tankbuster', 'heal', 'dodge', 'stack', 'spread', 'interrupt', 'soak'],
  3: ['dodge', 'tankbuster', 'heal', 'interrupt', 'soak', 'stack', 'spread'],
};
const PROMPT_INTERVAL = 2;
const PROMPT_MS = 12000;

function phaseCount(mode) {
  return Math.max(1, Math.min(3, (MODES[mode] || MODES.normal).phases || 1));
}

function phaseForHp(mode, hp, maxHp) {
  const count = phaseCount(mode);
  if (count === 1) return 1;
  const frac = maxHp > 0 ? hp / maxHp : 0;
  if (count === 2) return frac <= 0.5 ? 2 : 1;
  return frac <= 1 / 3 ? 3 : frac <= 2 / 3 ? 2 : 1;
}

function phaseName(mode, phase) {
  const count = phaseCount(mode);
  const p = Math.max(1, Math.min(count, Number(phase) || 1));
  return PHASE_NAMES[count][p - 1];
}

// One turn prompt on every second party turn, starting on turn 2.
function promptForTurn(mode, phase, turn) {
  const n = Number(turn) || 0;
  if (n < PROMPT_INTERVAL || n % PROMPT_INTERVAL !== 0) return null;
  const count = phaseCount(mode);
  const p = Math.max(1, Math.min(count, Number(phase) || 1));
  const cycle = PHASE_PROMPTS[p] || PHASE_PROMPTS[1];
  const key = cycle[(Math.floor(n / PROMPT_INTERVAL) - 1) % cycle.length];
  return MECHANIC_BY_KEY[key] || null;
}

function areaOf(id) {
  return AREAS.find(a => a.id === id) || AREAS[0];
}

function ilvlReq(areaId, mode, floor) {
  return areaId * 2 + MODES[mode].ilvl + Math.max(0, floor - 1) * 2;
}

function levelReq(areaId, mode, floor) {
  const extra = mode === 'savage' ? 5 : mode === 'trial' ? 5 : mode === 'ultimate' ? 10
    : mode === 'alliance' ? 6 : mode === 'chaotic' ? 12 : 0;
  return areaOf(areaId).reqLevel + extra + Math.max(0, floor - 1) * 2;
}

function dutyName(areaId, mode, floor) {
  const boss = BOSS_NAMES[areaId] || 'the Warden';
  if (mode === 'trial') return `Trial (Extreme): Echo of ${boss}`;
  if (mode === 'ultimate') return `Ultimate: ${boss} Reborn`;
  if (mode === 'alliance') return `Alliance Raid: Court of ${boss}`;
  if (mode === 'chaotic') return `Chaotic: ${boss} Unbound`;
  return `${FLOOR_KINDS[floor - 1]} of ${THEMES[areaId] || 'the Unknown'}`;
}

// Alliance raids run as a full instance: three trash waves, then three bosses.
function allianceStages(areaId, total) {
  const boss = BOSS_NAMES[areaId] || 'the Warden';
  const theme = THEMES[areaId] || 'the Unknown';
  const trash = Math.round(total * 0.06);
  const bossHp = Math.round(total * 0.28);
  return [
    { kind: 'trash', name: `Wave 1: Vanguard of ${theme}`, hp: trash },
    { kind: 'boss', name: `${boss}, First Seal`, hp: bossHp },
    { kind: 'trash', name: 'Wave 2: Reinforcements', hp: trash },
    { kind: 'boss', name: `${boss}, Second Seal`, hp: bossHp },
    { kind: 'trash', name: 'Wave 3: Honor Guard', hp: trash },
    { kind: 'boss', name: `${boss}, Final Seal`, hp: bossHp },
  ];
}

function rewardsText(mode, floor) {
  const m = MODES[mode];
  const parts = [`${m.tokens} tokens`, 'gear'];
  if (mode === 'alliance') parts.unshift('3 trash waves, 3 bosses');
  if (m.mount && (mode !== 'savage' || floor === 4)) parts.push('mount');
  if (m.title) parts.push(`${m.title} title`);
  return parts.join(', ');
}

function duty(areaId, mode, floor, level) {
  const m = MODES[mode];
  return {
    id: `duty_${areaId}_${mode}_${floor}`,
    mode, floor, areaId, level,
    name: dutyName(areaId, mode, floor),
    players: m.players, comp: m.comp, reqLevel: levelReq(areaId, mode, floor), ilvl: ilvlReq(areaId, mode, floor),
    enrage: m.enrage, bodyCheck: m.bodyCheck, phases: m.phases,
    rewards: rewardsText(mode, floor),
  };
}

function dutyList(areaId, playerLevel) {
  const area = areaOf(areaId);
  const level = Math.max(area.reqLevel, playerLevel) + 5;
  const out = [];
  for (const mode of ['normal', 'savage']) {
    for (let floor = 1; floor <= 4; floor++) out.push(duty(areaId, mode, floor, level));
  }
  for (const mode of ['ultimate', 'alliance', 'chaotic', 'trial']) out.push(duty(areaId, mode, 1, level));
  return out;
}

function dutyFor(id, areaId, playerLevel) {
  const m = /^duty_(\d+)_([a-z]+)_(\d+)$/.exec(String(id || ''));
  if (!m) return null;
  const mode = m[2];
  if (!MODES[mode]) return null;
  const floor = Number(m[3]);
  if (floor < 1 || floor > 4) return null;
  return duty(Number(m[1]), mode, floor, Math.max(areaOf(Number(m[1])).reqLevel, playerLevel) + 5);
}

// Old raid_/trial_ targets are gone. Field fights no longer use them.
function contentFor() { return null; }

module.exports = {
  MODES, ROULETTES, ROLES, MECHANICS, MECHANIC_BY_KEY, ACTIONS, PHASE_NAMES, PHASE_PROMPTS,
  PROMPT_INTERVAL, PROMPT_MS, phaseCount, phaseForHp, phaseName, promptForTurn,
  dutyList, dutyFor, contentFor, THEMES, allianceStages, levelReq, dutyDayKey, roleInNeed,
};
