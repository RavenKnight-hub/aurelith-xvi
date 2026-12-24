'use strict';
// FATEs: open zone events. A FATE spawns in each area on a short timer.
// Everyone in the area can attack it together. Ranks run from Easy (a quick
// solo kill) to Extreme (a huge health pool and heavy hits).
const { db, getChar, log, now } = require('./db');
const seed = require('./seed');
const CL = require('./classes');
const GA = require('./gauges');
const LB = require('./limitbreak');

const RANKS = [
  { key: 'easy', name: 'Easy', color: '#7fd08a', mult: 2, mins: 10, offset: -2, weight: 26, lb: 2, gems: 1, reward: 0.6,
    desc: 'A short solo fight. Good for a quick FATE clear.' },
  { key: 'normal', name: 'Normal', color: '#8fc7ff', mult: 5, mins: 12, offset: 1, weight: 26, lb: 4, gems: 1, reward: 1,
    desc: 'For a small group or a strong solo player.' },
  { key: 'hard', name: 'Hard', color: '#ffd479', mult: 12, mins: 15, offset: 5, weight: 22, lb: 8, gems: 2, reward: 1.5,
    desc: 'Needs several players or a high level character.' },
  { key: 'veryhard', name: 'Very Hard', color: '#ff9f43', mult: 25, mins: 18, offset: 10, weight: 16, lb: 14, gems: 3, reward: 2.2,
    desc: 'A long group fight. Bring help.' },
  { key: 'extreme', name: 'Extreme', color: '#ff6b6b', mult: 60, mins: 25, offset: 18, weight: 10, lb: 25, gems: 4, reward: 3.2,
    desc: 'Extremely difficult. Huge health and brutal hits. Needs a crowd of players.' },
];

const SUFFIX = ['Rampage', 'Incursion', 'Siege', 'Awakening', 'Tempest', 'Onslaught'];
const GAP = 3 * 60 * 1000;
const COOLDOWN = 1800;
const lastAttack = new Map();

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function areaOf(id) { return seed.AREAS.find(a => a.id === id) || seed.AREAS[0]; }

function pickRank() {
  const total = RANKS.reduce((s, r) => s + r.weight, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < RANKS.length; i++) {
    roll -= RANKS[i].weight;
    if (roll < 0) return i;
  }
  return 0;
}

// The FATE level follows the average level of players recently active in the
// area, so FATEs stay relevant as players level up inside the same area.
function areaBaseLevel(areaId) {
  const area = areaOf(areaId);
  const row = db.prepare(`SELECT AVG(c.level) a, COUNT(*) n FROM users u JOIN chars c ON c.user_id = u.id
    WHERE c.area_id = ? AND u.last_seen > ? AND u.npc = 0 AND u.banned = 0`).get(areaId, now() - 5 * 60000);
  if (row && row.n > 0) return Math.max(area.reqLevel, Math.round(row.a));
  return area.reqLevel + 20;
}

function fateLevel(areaId, rankIdx) {
  const area = areaOf(areaId);
  const base = areaBaseLevel(areaId);
  return Math.max(1, Math.min(area.reqLevel + 299, base + RANKS[rankIdx].offset));
}

function spawn(areaId) {
  const rankIdx = pickRank();
  const rank = RANKS[rankIdx];
  const level = fateLevel(areaId, rankIdx);
  const boss = seed.BOSS_NAMES[areaId] || 'Warden';
  const suffix = SUFFIX[Math.floor(Math.random() * SUFFIX.length)];
  const name = `${rank.name} FATE: ${boss} ${suffix}`;
  const baseHp = 18 + level * 17;
  const maxHp = Math.round(baseHp * rank.mult);
  const t = now();
  const info = db.prepare('INSERT INTO fates (area_id,name,rank,level,max_hp,hp,ends,created,status) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(areaId, name, rankIdx, level, maxHp, maxHp, t + rank.mins * 60000, t, 'open');
  return db.prepare('SELECT * FROM fates WHERE id = ?').get(info.lastInsertRowid);
}

// Make sure the area has an open FATE. Spawns one if the last one is over.
function ensure(areaId) {
  const t = now();
  let f = db.prepare("SELECT * FROM fates WHERE area_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(areaId);
  if (f) {
    if (f.ends > t) return f;
    db.prepare("UPDATE fates SET status = 'failed', hp = 0 WHERE id = ?").run(f.id);
  }
  const last = db.prepare('SELECT * FROM fates WHERE area_id = ? ORDER BY id DESC LIMIT 1').get(areaId);
  if (last && last.ends + GAP > t) return null;
  return spawn(areaId);
}

function rankOf(f) { return RANKS[f.rank] || RANKS[0]; }

function viewOf(f, mult = 1) {
  if (!f) return null;
  const m = Math.max(1, Number(mult) || 1);
  const rank = rankOf(f);
  const contributors = db.prepare(`SELECT fh.user_id, fh.damage, u.username FROM fate_hits fh
    JOIN users u ON u.id = fh.user_id WHERE fh.fate_id = ? ORDER BY fh.damage DESC LIMIT 10`).all(f.id);
  return {
    id: f.id, areaId: f.area_id, areaName: areaOf(f.area_id).name, name: f.name,
    rank: f.rank, rankName: rank.name, rankColor: rank.color, rankDesc: rank.desc,
    level: f.level, hp: Math.max(0, Math.round(f.hp * m)), maxHp: Math.round(f.max_hp * m),
    nightMult: m, nightActive: m > 1, ends: f.ends, status: f.status,
    started: f.created, contributors,
  };
}

function activeIn(areaId, mult = 1) {
  const f = ensure(areaId);
  return f ? viewOf(f, mult) : null;
}

function view(userId, char) {
  const G = require('./game');
  const night = G.nightForChar(char);
  const mult = night.active ? night.mult : 1;
  const f = activeIn(char.area_id, mult);
  const all = db.prepare("SELECT * FROM fates WHERE status = 'open' AND ends > ? ORDER BY area_id").all(now());
  const others = all.filter(x => x.area_id !== char.area_id).map(x => viewOf(x, mult));
  const last = db.prepare('SELECT * FROM fates WHERE area_id = ? ORDER BY id DESC LIMIT 1').get(char.area_id);
  const nextIn = f ? 0 : Math.max(0, (last ? last.ends + GAP : 0) - now());
  return {
    ranks: RANKS.map(r => ({ key: r.key, name: r.name, color: r.color, desc: r.desc, lb: r.lb, levelOffset: r.offset, mins: r.mins })),
    fate: f, others, nextIn, areaName: areaOf(char.area_id).name, night,
  };
}

function attack(userId, char) {
  const f = ensure(char.area_id);
  if (!f) return { error: 'No FATE is active in this area right now. A new one appears soon.' };
  const t = now();
  if (f.ends <= t) { db.prepare("UPDATE fates SET status = 'failed', hp = 0 WHERE id = ?").run(f.id); return { error: 'That FATE has ended.' }; }
  if (t - (lastAttack.get(userId) || 0) < COOLDOWN) return { error: 'Wait a moment before attacking again.' };
  if (char.health_now <= 1) return { error: 'You are knocked out. Rest until your health recovers.' };
  lastAttack.set(userId, t);

  const G = require('./game');
  const RL = require('./relic');
  const GC = require('./gc');
  const night = G.nightForChar(char);
  const nightMult = night.active ? night.mult : 1;
  const rank = rankOf(f);
  const rankIdx = f.rank;
  const stats = G.statsFor(char);
  const magic = CL.classInfo(char.class).magic;
  const target = { defence: Math.round((1 + f.level * 2.1) * 1.05 * nightMult), evasion: Math.round((2 + f.level * 1.1) * 1.05 * nightMult) };
  const hpFrac = Math.max(0, Math.min(1, char.health_now / stats.health));
  const strikes = G.playerHits(stats, target, magic, hpFrac);
  const lines = [];
  let dmg = 0;
  for (const s of strikes) {
    if (!s.hit) { lines.push(`You strike at ${f.name} and miss.`); continue; }
    dmg += s.dmg;
    lines.push(s.crit ? `Critical hit! You strike ${f.name} for ${G.fmt(s.dmg)} damage.`
      : s.extra ? `Your speed gives you another strike for ${G.fmt(s.dmg)} damage.`
        : `You hit ${f.name} for ${G.fmt(s.dmg)} damage.`);
  }
  dmg = Math.max(0, Math.round(dmg));
  // Store base health. At night the same pool shows and takes 2.5 times more.
  const hp = Math.max(0, f.hp - dmg / nightMult);
  db.prepare('UPDATE fates SET hp = ? WHERE id = ?').run(hp, f.id);
  if (dmg > 0) {
    db.prepare(`INSERT INTO fate_hits (fate_id,user_id,damage) VALUES (?,?,?)
      ON CONFLICT(fate_id,user_id) DO UPDATE SET damage = damage + excluded.damage`).run(f.id, userId, dmg);
  }
  GA.gain(userId, 4);

  // The enemy strikes back at the attacker. The hit is capped at 15% of the
  // player's health, and a knockout puts the player back up at 25% health.
  if (hp > 0 && Math.random() < 0.4) {
    const raw = Math.round((5 + f.level * 3.1) * (0.8 + rankIdx * 0.08) * nightMult);
    const acc = Math.round((4 + f.level * 1.4) * nightMult);
    const el = G.elementForArea(f.area_id);
    const hit = G.incomingHit(stats, raw, acc, stats.evasion, Math.random() < 0.5 ? 'magic' : 'physical', el);
    if (hit.hit) {
      const cap = Math.max(1, Math.round(stats.health * 0.15));
      const taken = Math.min(hit.dmg, cap);
      let after = char.health_now - taken;
      let ko = false;
      if (after <= 1) { ko = true; after = Math.max(1, Math.round(stats.health * 0.25)); }
      db.prepare('UPDATE chars SET health_now = ?, hp_at = ? WHERE user_id = ?').run(after, t, userId);
      lines.push(`${f.name} strikes back for ${G.fmt(taken)} ${G.ELEMENT_LABEL[el]} damage${ko ? '. You are knocked out and get back up with 25% health.' : '.'}`);
    } else {
      lines.push(`${f.name} attacks you and misses.`);
    }
  }

  let cleared = null;
  if (hp <= 0) {
    db.prepare("UPDATE fates SET hp = 0, status = 'done' WHERE id = ?").run(f.id);
    cleared = claimRewards(f);
    if (cleared[userId]) lines.push(`FATE complete! You earn ${cleared[userId]}.`);
    else lines.push('FATE complete!');
  }
  for (const l of lines) log(userId, l);
  return { ok: true, lines, damage: dmg, cleared: !!cleared, reward: cleared ? cleared[userId] || null : null, fate: viewOf(db.prepare('SELECT * FROM fates WHERE id = ?').get(f.id), nightMult) };
}

function claimRewards(f) {
  const G = require('./game');
  const RL = require('./relic');
  const GC = require('./gc');
  const rank = rankOf(f);
  const rankIdx = f.rank;
  const hits = db.prepare('SELECT user_id, damage FROM fate_hits WHERE fate_id = ?').all(f.id);
  const out = {};
  for (const h of hits) {
    const c = getChar(h.user_id);
    if (!c) continue;
    const night = G.nightForChar(c);
    const nightMult = night.active ? night.mult : 1;
    const exp = Math.round(f.level * 7 * rank.reward * nightMult);
    const gold = Math.round(f.level * 3.5 * rank.reward * nightMult);
    const seals = 10 + rankIdx * 10;
    const lbPts = rank.lb;
    const aether = RL.onFate(h.user_id, rankIdx);
    db.prepare('UPDATE chars SET gold = gold + ?, lb = lb + ? WHERE user_id = ?').run(gold, lbPts, h.user_id);
    G.addExp(c, exp);
    G.addGems(h.user_id, rank.gems);
    GC.addSeals(h.user_id, seals);
    require('./guild').addProgress(h.user_id, Math.max(1, f.level), 5);
    const parts = [`${G.fmt(gold)} Crowns`, `${G.fmt(exp)} exp`, `${lbPts} Limit Break points`, `${seals} seals`];
    if (aether) parts.push(`${aether} Aethercite`);
    const petCharm = require('./pets').fateReward(h.user_id, rankIdx, nightMult);
    if (petCharm) parts.push(`a ${petCharm}`);
    out[h.user_id] = parts.join(', ');
    log(h.user_id, `${f.name} cleared: ${out[h.user_id]}.`);
    require('./story').onEvent(h.user_id, 'fate', { areaId: f.area_id });
    const TL = require('./titles');
    TL.addStat(h.user_id, 'fates_cleared', 1);
    if (rankIdx >= 2) TL.addStat(h.user_id, 'hard_fates_cleared', 1);
    TL.check(h.user_id);
  }
  return out;
}

module.exports = { RANKS, RANKS_BY_KEY: Object.fromEntries(RANKS.map(r => [r.key, r])), ensure, activeIn, view, attack, viewOf, spawn };
void parse; void LB;
