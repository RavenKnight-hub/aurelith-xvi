'use strict';
// Limit Break is a long-term unlock. Players collect Limit Break points from
// duties, FATEs, dungeon bosses and area bosses. Each rank takes much longer
// than the one before it.
const RANKS = [
  { rank: 1, at: 1000, name: 'Limit Break I', dps: 0.06, heal: 0.4, guard: 0.2 },
  { rank: 2, at: 5000, name: 'Limit Break II', dps: 0.09, heal: 0.6, guard: 0.3 },
  { rank: 3, at: 15000, name: 'Limit Break III', dps: 0.12, heal: 0.8, guard: 0.4 },
];

// Points for a cleared duty, by mode.
const DUTY_POINTS = { normal: 15, trial: 20, savage: 45, ultimate: 100, alliance: 35, chaotic: 60 };
const DUNGEON_BOSS_POINTS = 8;
const AREA_BOSS_POINTS = 5;
const FATE_POINTS = [2, 4, 8, 14, 25];

// Inside a duty the bar fills slowly from party attacks.
const BAR_MAX = 100;
const BAR_PER_ATTACK = 2;
const BAR_PER_NPC_ATTACK = 1;

function rankOf(points) {
  let cur = null;
  for (const r of RANKS) if (points >= r.at) cur = r;
  return cur;
}

function info(char) {
  const points = Number(char && char.lb) || 0;
  const r = rankOf(points);
  const next = RANKS.find(x => x.at > points) || null;
  const prevAt = r ? r.at : 0;
  return {
    points,
    rank: r ? r.rank : 0,
    rankName: r ? r.name : 'Locked',
    unlocked: !!r,
    nextAt: next ? next.at : null,
    nextName: next ? next.name : null,
    prevAt,
    pct: next ? Math.min(100, Math.floor(((points - prevAt) / (next.at - prevAt)) * 100)) : 100,
    dps: r ? r.dps : 0,
    heal: r ? r.heal : 0,
    guard: r ? r.guard : 0,
  };
}

const ACTION = { Tank: 'Shield Wall', Healer: 'Starfall', DPS: 'Final Blast' };

module.exports = {
  RANKS, DUTY_POINTS, DUNGEON_BOSS_POINTS, AREA_BOSS_POINTS, FATE_POINTS,
  BAR_MAX, BAR_PER_ATTACK, BAR_PER_NPC_ATTACK, ACTION, rankOf, info,
};
