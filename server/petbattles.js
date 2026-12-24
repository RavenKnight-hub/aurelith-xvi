'use strict';
// Pet battles: turn-based duels against wild NPC pets. These are solo PvE
// fights only. There are no fake players and no PvP here.
const { db, getChar, log, now } = require('./db');
const PETS = require('./pets');
const { EFFECTS } = require('./petdata');

const MAX_LEVEL = PETS.MAX_LEVEL || 300;
const MAX_DAILY_REWARD_WINS = 10;
const SPECIAL_CD = 3;
const SPECIAL_MULT = 1.7;
const GUARD_HEAL_PCT = 0.08;
const LOG_LIMIT = 40;

db.exec(`
CREATE TABLE IF NOT EXISTS pet_battle_stats (
  user_id INTEGER PRIMARY KEY,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  rewarded_day TEXT NOT NULL DEFAULT '',
  rewarded_wins INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pet_battle_active (
  user_id INTEGER PRIMARY KEY,
  battle_json TEXT NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pet_battle_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  opponent TEXT NOT NULL,
  result TEXT NOT NULL,
  rounds INTEGER NOT NULL DEFAULT 0,
  reward_gold INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pet_battle_log_user ON pet_battle_log (user_id, id DESC);
`);

const SPECIALS = {
  attack: { name: 'Fierce Pounce', desc: 'A heavy pounce that deals 170% damage.' },
  exp: { name: 'Clever Feint', desc: 'A tricky feint that deals 170% damage.' },
  gold: { name: 'Treasure Toss', desc: 'A shiny toss that deals 170% damage.' },
  drop: { name: 'Scrap Flurry', desc: 'A fast flurry that deals 170% damage.' },
  jade: { name: 'Spirit Pulse', desc: 'A pulse of spirit energy that deals 170% damage.' },
  gem: { name: 'Gem Shard', desc: 'A sharp shard that deals 170% damage.' },
  gift: { name: 'Gift Burst', desc: 'A bright burst that deals 170% damage.' },
};
const DEFAULT_SPECIAL = { name: 'Wild Strike', desc: 'A strong strike that deals 170% damage.' };

const specialFor = (effect) => SPECIALS[effect] || DEFAULT_SPECIAL;

// Wild NPC pets. These are plain monsters, not other players.
const WILD_PETS = [
  { key: 'wild_boar', name: 'Wild Boar', effect: 'attack' },
  { key: 'cliff_hawk', name: 'Cliff Hawk', effect: 'drop' },
  { key: 'moss_slime', name: 'Moss Slime', effect: 'gold' },
  { key: 'cave_bat', name: 'Cave Bat', effect: 'exp' },
  { key: 'dune_lizard', name: 'Dune Lizard', effect: 'attack' },
  { key: 'frost_hare', name: 'Frost Hare', effect: 'jade' },
  { key: 'rift_moth', name: 'Rift Moth', effect: 'gem' },
  { key: 'ash_pup', name: 'Ash Pup', effect: 'gift' },
  { key: 'marsh_toad', name: 'Marsh Toad', effect: 'gold' },
  { key: 'storm_chick', name: 'Storm Chick', effect: 'exp' },
];

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function dayKey(at = now()) {
  return new Date(at).toISOString().slice(0, 10);
}

function dayEnds(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d + 1);
}

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function clampLevel(level) {
  return Math.max(1, Math.min(MAX_LEVEL, Math.round(Number(level) || 1)));
}

// Base combat values for one pet at a level.
function combatFor(level) {
  const lvl = clampLevel(level);
  return { maxHp: 40 + lvl * 6, atk: 9 + lvl * 2 };
}

function makeEnemy(petLevel) {
  const base = WILD_PETS[Math.floor(Math.random() * WILD_PETS.length)];
  const lvl = Math.max(1, Math.min(MAX_LEVEL, Math.round(Number(petLevel) || 1) + Math.floor(rand(-2, 3))));
  const spread = 0.95 + Math.random() * 0.15;
  const maxHp = Math.max(1, Math.round((34 + lvl * 5) * spread));
  const atk = Math.max(1, Math.round((6 + lvl * 1.8) * (2 - spread)));
  return {
    key: base.key, name: base.name, level: lvl, effect: base.effect,
    effectText: EFFECTS[base.effect] ? EFFECTS[base.effect].desc : '',
    hp: maxHp, maxHp, atk,
  };
}

function ensureStats(userId) {
  let row = db.prepare('SELECT * FROM pet_battle_stats WHERE user_id = ?').get(userId);
  if (!row) {
    db.prepare('INSERT INTO pet_battle_stats (user_id, updated) VALUES (?, ?)').run(userId, now());
    row = db.prepare('SELECT * FROM pet_battle_stats WHERE user_id = ?').get(userId);
  }
  return row;
}

function rewardedToday(stats, day) {
  return stats.rewarded_day === day ? stats.rewarded_wins : 0;
}

function ownedPets(userId) {
  const char = getChar(userId);
  const rows = db.prepare('SELECT pet_key, level, exp FROM user_pets WHERE user_id = ? ORDER BY acquired, pet_key').all(userId);
  return rows.map((r) => {
    const d = PETS.def(r.pet_key);
    if (!d) return null;
    const level = clampLevel(r.level);
    return {
      key: d.key, name: d.name, level, exp: r.exp || 0, need: level * 60,
      effect: d.effect, effectText: d.effectText, maxText: d.maxText,
      active: !!(char && char.pet_key === d.key),
      special: specialFor(d.effect),
    };
  }).filter(Boolean);
}

function battleView(b) {
  if (!b) return null;
  return {
    pet: {
      key: b.petKey, name: b.petName, level: b.petLevel, effect: b.petEffect,
      hp: b.hp, maxHp: b.maxHp, atk: b.atk, special: specialFor(b.petEffect),
    },
    enemy: { ...b.enemy },
    guard: !!b.guard,
    specialCd: Math.max(0, Number(b.specialCd) || 0),
    specialCdMax: SPECIAL_CD,
    rounds: b.rounds || 0,
    log: (b.log || []).slice(-30),
    startedAt: b.startedAt || 0,
  };
}

function readBattle(userId) {
  const row = db.prepare('SELECT * FROM pet_battle_active WHERE user_id = ?').get(userId);
  if (!row) return null;
  return parse(row.battle_json, null);
}

function saveBattle(userId, battle) {
  db.prepare(`INSERT INTO pet_battle_active (user_id, battle_json, updated) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET battle_json = excluded.battle_json, updated = excluded.updated`)
    .run(userId, JSON.stringify(battle), now());
}

function clearBattle(userId) {
  db.prepare('DELETE FROM pet_battle_active WHERE user_id = ?').run(userId);
}

function historyFor(userId) {
  return db.prepare('SELECT * FROM pet_battle_log WHERE user_id = ? ORDER BY id DESC LIMIT 8').all(userId)
    .map((r) => ({
      id: r.id, opponent: r.opponent, result: r.result, won: r.result === 'win',
      rounds: r.rounds, rewardGold: r.reward_gold, created: r.created,
    }));
}

function view(userId) {
  const day = dayKey();
  const stats = ensureStats(userId);
  const char = getChar(userId);
  const rewarded = rewardedToday(stats, day);
  return {
    pets: ownedPets(userId),
    activePetKey: char ? (char.pet_key || null) : null,
    duel: battleView(readBattle(userId)),
    stats: {
      wins: stats.wins, losses: stats.losses, streak: stats.streak, bestStreak: stats.best_streak,
      rewardedToday: rewarded, dailyCap: MAX_DAILY_REWARD_WINS,
      rewardsLeft: Math.max(0, MAX_DAILY_REWARD_WINS - rewarded),
    },
    dayKey: day,
    resetsAt: dayEnds(day),
    history: historyFor(userId),
    rules: {
      dailyWinCap: MAX_DAILY_REWARD_WINS,
      specialCooldown: SPECIAL_CD,
      guardHealPct: Math.round(GUARD_HEAL_PCT * 100),
    },
  };
}

function startDuel(userId, petKey) {
  const key = String(petKey || '');
  const row = db.prepare('SELECT pet_key, level FROM user_pets WHERE user_id = ? AND pet_key = ?').get(userId, key);
  const d = PETS.def(key);
  if (!row || !d) return { error: 'You do not own that pet.' };
  if (readBattle(userId)) return { error: 'You already have a pet duel in progress. Finish it or forfeit first.' };
  const level = clampLevel(row.level);
  const c = combatFor(level);
  const enemy = makeEnemy(level);
  const t = now();
  const battle = {
    petKey: d.key, petName: d.name, petLevel: level, petEffect: d.effect,
    hp: c.maxHp, maxHp: c.maxHp, atk: c.atk,
    enemy, guard: false, specialCd: 0, rounds: 0, startedAt: t,
    log: [{ round: 0, kind: 'info', text: `A wild ${enemy.name} (level ${enemy.level}) leaps out. ${d.name} steps forward.` }],
  };
  saveBattle(userId, battle);
  return {
    ok: true,
    text: `A wild ${enemy.name} (level ${enemy.level}) challenges ${d.name}.`,
    duel: battleView(battle),
    view: view(userId),
  };
}

function pickEnemyMove(battle) {
  const round = (battle.rounds || 0) + 1;
  const surge = round % 3 === 0;
  const raw = battle.enemy.atk * (surge ? 1.4 : 1) * rand(0.85, 1.15);
  let dmg = Math.max(1, Math.round(raw - battle.petLevel * 0.25));
  let guarded = false;
  if (battle.guard) {
    dmg = Math.max(1, Math.ceil(dmg / 2));
    battle.guard = false;
    guarded = true;
  }
  return { dmg, surge, guarded };
}

function resolveMove(userId, move) {
  if (!['attack', 'guard', 'special'].includes(move)) return { error: 'Pick Attack, Guard or Special.' };
  const battle = readBattle(userId);
  if (!battle) return { error: 'You have no active pet duel. Start one first.' };
  if (move === 'special' && battle.specialCd > 0) {
    return { error: `Special is on cooldown for ${battle.specialCd} more turn${battle.specialCd === 1 ? '' : 's'}.` };
  }
  const round = (battle.rounds || 0) + 1;
  const lines = [];
  const push = (kind, text) => lines.push({ round, kind, text });
  const special = specialFor(battle.petEffect);
  const petName = battle.petName;
  const enemy = battle.enemy;

  if (move === 'special') {
    const dmg = Math.max(1, Math.round(battle.atk * SPECIAL_MULT * rand(0.9, 1.1) - enemy.level * 0.25));
    enemy.hp = Math.max(0, enemy.hp - dmg);
    battle.specialCd = SPECIAL_CD;
    push('you', `${petName} uses ${special.name} and deals ${dmg} damage.`);
  } else if (move === 'attack') {
    const dmg = Math.max(1, Math.round(battle.atk * rand(0.85, 1.15) - enemy.level * 0.25));
    enemy.hp = Math.max(0, enemy.hp - dmg);
    push('you', `${petName} attacks and deals ${dmg} damage.`);
  } else {
    battle.guard = true;
    const heal = Math.max(1, Math.round(battle.maxHp * GUARD_HEAL_PCT));
    battle.hp = Math.min(battle.maxHp, battle.hp + heal);
    push('you', `${petName} guards and recovers ${heal} health. The next hit will be halved.`);
  }

  let finished = false;
  let won = false;
  if (enemy.hp <= 0) {
    finished = true;
    won = true;
    push('info', `The wild ${enemy.name} falls! ${petName} wins the duel.`);
  } else {
    const hit = pickEnemyMove(battle);
    battle.hp = Math.max(0, battle.hp - hit.dmg);
    const tail = hit.guarded ? ' (guarded)' : '';
    if (hit.surge) push('enemy', `The wild ${enemy.name} surges and hits ${petName} for ${hit.dmg} damage${tail}.`);
    else push('enemy', `The wild ${enemy.name} hits ${petName} for ${hit.dmg} damage${tail}.`);
    if (battle.hp <= 0) {
      finished = true;
      won = false;
      push('info', `${petName} is knocked out. The wild ${enemy.name} wins this duel.`);
    }
  }

  if (move !== 'special' && battle.specialCd > 0) battle.specialCd = Math.max(0, battle.specialCd - 1);
  battle.rounds = round;
  battle.log = (battle.log || []).concat(lines).slice(-LOG_LIMIT);

  const t = now();
  if (!finished) {
    saveBattle(userId, battle);
    return {
      ok: true, finished: false, won: null, lines: lines.map((l) => l.text),
      text: lines.map((l) => l.text).join(' '),
      duel: battleView(battle), view: view(userId),
    };
  }

  // Duel is over. Clear the active duel, update the record and pay rewards.
  clearBattle(userId);
  const day = dayKey();
  const stats = ensureStats(userId);
  const rewarded = rewardedToday(stats, day);
  let reward = { exp: 0, gold: 0, capped: false };
  let rewardText = '';
  if (won) {
    const expGain = 15 + enemy.level * 3;
    reward.exp = expGain;
    PETS.addPetExp(userId, expGain);
    let gold = 0;
    if (rewarded < MAX_DAILY_REWARD_WINS) {
      gold = 20 + battle.petLevel * 4;
      reward.gold = gold;
      if (gold > 0) db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(gold, userId);
      rewardText = `Reward: ${gold.toLocaleString('en-GB')} Crowns. Your active pet gains ${expGain} pet exp.`;
    } else {
      reward.capped = true;
      rewardText = `Daily Crowns limit reached (${MAX_DAILY_REWARD_WINS} wins). This win still counts, and your active pet gains ${expGain} pet exp.`;
    }
    db.prepare(`UPDATE pet_battle_stats SET wins = wins + 1, streak = streak + 1,
      best_streak = MAX(best_streak, streak + 1), rewarded_day = ?, rewarded_wins = ?, updated = ?
      WHERE user_id = ?`).run(day, rewarded + (reward.capped ? 0 : 1), t, userId);
  } else {
    rewardText = 'No reward for a loss. Try again when your pet is ready.';
    db.prepare('UPDATE pet_battle_stats SET losses = losses + 1, streak = 0, updated = ? WHERE user_id = ?').run(t, userId);
  }
  db.prepare('INSERT INTO pet_battle_log (user_id, opponent, result, rounds, reward_gold, created) VALUES (?,?,?,?,?,?)')
    .run(userId, `${enemy.name} (level ${enemy.level})`, won ? 'win' : 'loss', round, reward.gold, t);
  const text = won
    ? `You win the pet duel in ${round} round${round === 1 ? '' : 's'}! ${rewardText}`
    : `You lose the pet duel after ${round} round${round === 1 ? '' : 's'}. ${rewardText}`;
  log(userId, `Pet battle vs wild ${enemy.name}: ${won ? 'win' : 'loss'}.${won ? ` ${rewardText}` : ''}`);
  return {
    ok: true, finished: true, won, lines: lines.map((l) => l.text), text,
    reward, result: { won, rounds: round, reward, rewardText, opponent: `${enemy.name} (level ${enemy.level})` },
    view: view(userId),
  };
}

function forfeit(userId) {
  const battle = readBattle(userId);
  if (!battle) return { error: 'You have no active pet duel to forfeit.' };
  clearBattle(userId);
  const enemy = battle.enemy || { name: 'Wild pet', level: 1 };
  const t = now();
  ensureStats(userId);
  db.prepare('UPDATE pet_battle_stats SET losses = losses + 1, streak = 0, updated = ? WHERE user_id = ?').run(t, userId);
  db.prepare('INSERT INTO pet_battle_log (user_id, opponent, result, rounds, reward_gold, created) VALUES (?,?,?,?,?,?)')
    .run(userId, `${enemy.name} (level ${enemy.level})`, 'forfeit', battle.rounds || 0, 0, t);
  const text = 'You call off the duel. It counts as a loss on your record. There is no other penalty.';
  log(userId, `Pet battle vs wild ${enemy.name}: forfeit.`);
  return { ok: true, text, view: view(userId) };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Pet battle route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };

  app.get('/api/petbattles', auth, safe((req, res) => {
    res.json(view(req.userId));
  }));

  app.post('/api/petbattles/start', auth, safe((req, res) => {
    const r = startDuel(req.userId, req.body && req.body.petKey);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, state: stateFor(req.userId) });
  }));

  app.post('/api/petbattles/move', auth, safe((req, res) => {
    const r = resolveMove(req.userId, String((req.body && req.body.move) || ''));
    if (r.error) return bad(res, r.error);
    res.json({ ...r, state: stateFor(req.userId) });
  }));

  app.post('/api/petbattles/forfeit', auth, safe((req, res) => {
    const r = forfeit(req.userId);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, state: stateFor(req.userId) });
  }));
}

module.exports = {
  register, view, startDuel, resolveMove, forfeit,
  WILD_PETS, SPECIALS, DEFAULT_SPECIAL, MAX_DAILY_REWARD_WINS, SPECIAL_CD,
  combatFor, makeEnemy, dayKey, dayEnds, specialFor,
};
