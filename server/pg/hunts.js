'use strict';
// Async Postgres port of server/hunts.js (Daily Hunts and Elite Marks).
const { get, all, run, getChar, log } = require('./db');
const G = require('./game');
const CL = require('../classes');
const now = () => Date.now();
const fmt = G.fmt;

const BOOK_TIERS = [
  { tier: 1, name: 'Bronze Hunt Book', threshold: 30, reward: { gold: 1200, gems: 2, jade: 0 } },
  { tier: 2, name: 'Silver Hunt Book', threshold: 90, reward: { gold: 3500, gems: 5, jade: 5 } },
  { tier: 3, name: 'Gold Hunt Book', threshold: 160, reward: { gold: 9000, gems: 10, jade: 15 } },
];
const DAILY_POINTS = 10;
const ELITE_POINTS = 30;
const DAILY_TARGETS = 3;
const ELITE_TARGETS = 4;

function dayKey(t = now()) {
  return new Date(t).toISOString().slice(0, 10);
}

function dayEnds(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d + 1);
}

function weekKey(t = now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return new Date(mon).toISOString().slice(0, 10);
}

function weeklyResetAt(t = now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return mon + 7 * 86400000;
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function areaMobs(areaId) {
  const list = (G.MOBS || []).filter((m) => m.areaId === areaId);
  return list.length ? list : (G.MOBS || []);
}

function dailyTargets(char, t = now()) {
  const day = dayKey(t);
  const areaId = char.area_id;
  const area = G.AREA_BY_ID[areaId] || G.AREAS[0] || { id: areaId, name: 'Wilds' };
  const mobs = areaMobs(areaId);
  const out = [];
  for (let i = 0; i < DAILY_TARGETS; i++) {
    const mob = mobs.length ? mobs[(hash(`hunt:${day}:${areaId}:${i}`) + i) % mobs.length] : { name: 'Wild Beast', level: char.level || 1 };
    const level = Math.max(1, Number(mob.level) || Number(char.level) || 1);
    out.push({
      kind: 'daily', id: `daily:${day}:${areaId}:${i}`, index: i,
      name: `${mob.name} Hunt`, mobName: mob.name,
      areaId, areaName: area.name || '', level,
      hp: 130 + level * 55,
      attack: 4 + Math.round(level * 0.7),
      defence: 2 + Math.round(level * 0.7),
      evasion: 2 + Math.round(level * 0.35),
      reward: { gold: 180 + level * 30, exp: 35 + level * 6, gems: 0 },
      points: DAILY_POINTS, repeatable: true,
      note: 'Repeatable. The first hunt of each target each day adds progress to your weekly Hunt Book.',
    });
  }
  return out;
}

function eliteTargets(char, t = now()) {
  const week = weekKey(t);
  const areaId = char.area_id;
  const area = G.AREA_BY_ID[areaId] || G.AREAS[0] || { id: areaId, name: 'Wilds' };
  const mobs = areaMobs(areaId);
  const titles = ['Elite Mark', 'Veteran Mark', 'Champion Mark', 'Alpha Mark'];
  const out = [];
  for (let i = 0; i < ELITE_TARGETS; i++) {
    const mob = mobs.length ? mobs[(hash(`elite:${week}:${areaId}:${i}`) + i * 2) % mobs.length] : { name: 'Dread Beast', level: char.level || 1 };
    const level = Math.max(1, Number(char.level) + 4 + i * 2);
    out.push({
      kind: 'elite', id: `elite:${week}:${areaId}:${i}`, index: i,
      name: `${titles[i] || 'Elite Mark'}: ${mob.name}`, mobName: mob.name,
      areaId, areaName: area.name || '', level,
      hp: 520 + level * 140,
      attack: 8 + Math.round(level * 1.1),
      defence: 5 + Math.round(level * 1.2),
      evasion: 3 + Math.round(level * 0.55),
      reward: { gold: 700 + level * 85, exp: 120 + level * 22, gems: 2 },
      points: ELITE_POINTS, repeatable: false,
      note: 'One defeat each week. Defeat it for Hunt Book progress and a larger reward.',
    });
  }
  return out;
}

async function weeklyRow(userId, week = weekKey()) {
  await run(`INSERT INTO hunt_weekly (user_id, week_key, points, daily_kills, elite_kills, updated)
    VALUES ($1,$2,0,0,0,$3) ON CONFLICT (user_id, week_key) DO NOTHING`, [userId, week, now()]);
  return get('SELECT * FROM hunt_weekly WHERE user_id = $1 AND week_key = $2', [userId, week]);
}

async function addPoints(userId, week, points, kind) {
  await weeklyRow(userId, week);
  const daily = kind === 'daily' ? 1 : 0;
  const elite = kind === 'elite' ? 1 : 0;
  await run('UPDATE hunt_weekly SET points = points + $1, daily_kills = daily_kills + $2, elite_kills = elite_kills + $3, updated = $4 WHERE user_id = $5 AND week_key = $6',
    [points, daily, elite, now(), userId, week]);
  return weeklyRow(userId, week);
}

async function bookTiers(userId, week, points) {
  const claimed = new Set((await all('SELECT tier FROM hunt_book_claims WHERE user_id = $1 AND week_key = $2', [userId, week])).map((r) => Number(r.tier)));
  return BOOK_TIERS.map((t) => {
    const isClaimed = claimed.has(t.tier);
    return {
      ...t, reward: { ...t.reward },
      claimed: isClaimed,
      claimable: !isClaimed && points >= t.threshold,
      canClaim: !isClaimed && points >= t.threshold,
    };
  });
}

async function view(userId, char) {
  if (char === undefined) char = await getChar(userId);
  if (!char) return null;
  const t = now();
  const day = dayKey(t);
  const week = weekKey(t);
  const row = await weeklyRow(userId, week);
  const dailyClaimed = new Set((await all('SELECT target_id FROM hunt_daily_claims WHERE user_id = $1 AND day_key = $2', [userId, day])).map((r) => r.target_id));
  const eliteClaimed = new Set((await all('SELECT target_id FROM hunt_elite_claims WHERE user_id = $1 AND week_key = $2', [userId, week])).map((r) => r.target_id));
  const daily = dailyTargets(char, t).map((x) => ({ ...x, killedToday: dailyClaimed.has(x.id), claimedToday: dailyClaimed.has(x.id) }));
  const elite = eliteTargets(char, t).map((x) => ({ ...x, defeated: eliteClaimed.has(x.id), claimedThisWeek: eliteClaimed.has(x.id), canHunt: !eliteClaimed.has(x.id) }));
  const tiers = await bookTiers(userId, week, row.points);
  const nextTier = tiers.find((x) => !x.claimed) || null;
  const area = G.AREA_BY_ID[char.area_id] || G.AREAS[0] || { id: char.area_id, name: 'Wilds' };
  return {
    area: { id: char.area_id, name: area.name || '' },
    charLevel: char.level,
    dayKey: day,
    dayResetsAt: dayEnds(day),
    weekKey: week,
    week,
    resetsAt: weeklyResetAt(t),
    points: row.points,
    dailyKills: row.daily_kills,
    eliteKills: row.elite_kills,
    daily,
    elite,
    book: { name: 'Weekly Hunt Book', points: row.points, tiers, nextTier },
    bookTiers: tiers,
    dailyPoints: DAILY_POINTS,
    elitePoints: ELITE_POINTS,
    maxPoints: DAILY_TARGETS * DAILY_POINTS * 7 + ELITE_TARGETS * ELITE_POINTS,
  };
}

async function fightTarget(char, target) {
  const stats = await G.statsFor(char);
  const magic = CL.classInfo(char.class).magic;
  const targetStats = { defence: target.defence, evasion: target.evasion };
  let hp = target.hp;
  let rounds = 0;
  let dealt = 0;
  let taken = 0;
  let php = stats.health;
  while (hp > 0 && rounds < 30) {
    rounds++;
    const hits = G.playerHits(stats, targetStats, magic, 1);
    let dmg = 0;
    for (const hit of hits) if (hit.hit) dmg += hit.dmg;
    dmg = Math.max(1, dmg);
    hp -= dmg;
    dealt += dmg;
    if (hp <= 0) break;
    const hit = G.incomingHit(stats, target.attack, 4 + target.level, stats.evasion, 'physical', G.elementForArea(char.area_id));
    if (hit.hit) {
      const hurt = Math.max(1, Math.min(Math.round(hit.dmg), 8 + target.level));
      taken += hurt;
      php = Math.max(1, php - hurt);
    }
  }
  return { won: hp <= 0, rounds, dealt, taken };
}

async function attack(userId, body = {}) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const kind = String(body.kind || '').trim();
  const id = String(body.id || '').trim();
  if (kind !== 'daily' && kind !== 'elite') return { error: 'Pick a daily hunt or an elite mark.' };
  if (!id) return { error: 'Pick a hunt target.' };
  const t = now();
  const week = weekKey(t);
  const day = dayKey(t);
  const target = kind === 'daily'
    ? dailyTargets(char, t).find((x) => x.id === id)
    : eliteTargets(char, t).find((x) => x.id === id);
  if (!target) return { error: 'That hunt is not available here today.' };

  if (kind === 'elite') {
    const done = await get('SELECT 1 AS x FROM hunt_elite_claims WHERE user_id = $1 AND week_key = $2 AND target_id = $3', [userId, week, id]);
    if (done) return { error: 'That elite mark is already defeated this week.' };
  }

  const fight = await fightTarget(char, target);
  if (!fight.won) {
    return {
      ok: true, won: false, kind, target: { id: target.id, name: target.name, level: target.level },
      rounds: fight.rounds, dealt: fight.dealt, taken: fight.taken,
      reward: { gold: 0, exp: 0, gems: 0 }, bookProgress: false, points: (await weeklyRow(userId, week)).points,
      healthNow: char.health_now,
      text: `${target.name} holds its ground after ${fight.rounds} rounds. You take ${fight.taken} damage, but you stay on your feet. Try again.`,
      view: await view(userId, char), state: null,
    };
  }

  await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [target.reward.gold, userId]);
  if (target.reward.gems > 0) await G.addGems(userId, target.reward.gems);
  if (target.reward.exp > 0) await G.addExp(char, target.reward.exp);

  let bookProgress = false;
  if (kind === 'daily') {
    const info = await run('INSERT INTO hunt_daily_claims (user_id, day_key, target_id, claimed_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING target_id',
      [userId, day, id, t]);
    bookProgress = !!info.changes;
    if (bookProgress) await addPoints(userId, week, DAILY_POINTS, 'daily');
  } else {
    const info = await run('INSERT INTO hunt_elite_claims (user_id, week_key, target_id, claimed_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING target_id',
      [userId, week, id, t]);
    if (!info.changes) return { error: 'That elite mark is already defeated this week.' };
    bookProgress = true;
    await addPoints(userId, week, ELITE_POINTS, 'elite');
  }

  const row = await weeklyRow(userId, week);
  const parts = [`${fmt(target.reward.gold)} Crowns`, `${fmt(target.reward.exp)} exp`];
  if (target.reward.gems) parts.push(`${target.reward.gems} gems`);
  const text = `You defeat ${target.name} in ${fight.rounds} round${fight.rounds === 1 ? '' : 's'}. Reward: ${parts.join(', ')}.${bookProgress ? ` Weekly Hunt Book +${target.points} points.` : ' Weekly Hunt Book progress already claimed for this target today.'}`;
  return {
    ok: true, won: true, kind,
    target: { id: target.id, name: target.name, level: target.level },
    rounds: fight.rounds, dealt: fight.dealt, taken: fight.taken,
    reward: { ...target.reward },
    bookProgress, points: row.points,
    text,
    view: await view(userId, await getChar(userId)), state: null,
  };
}

async function claimBook(userId, body = {}) {
  const tierNum = parseInt(body.tier ?? body.tierId, 10);
  const def = BOOK_TIERS.find((x) => x.tier === tierNum);
  if (!def) return { error: 'Pick a valid Hunt Book reward.' };
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const week = weekKey();
  const row = await weeklyRow(userId, week);
  if (row.points < def.threshold) {
    return { error: `${def.name} needs ${def.threshold} Hunt Book points. You have ${row.points}.` };
  }
  const already = await get('SELECT 1 AS x FROM hunt_book_claims WHERE user_id = $1 AND week_key = $2 AND tier = $3', [userId, week, def.tier]);
  if (already) return { error: `${def.name} is already claimed this week.` };
  const info = await run('INSERT INTO hunt_book_claims (user_id, week_key, tier, claimed_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING tier',
    [userId, week, def.tier, now()]);
  if (!info.changes) return { error: `${def.name} is already claimed this week.` };
  await run('UPDATE chars SET gold = gold + $1, jade = jade + $2 WHERE user_id = $3',
    [def.reward.gold, def.reward.jade, userId]);
  if (def.reward.gems > 0) await G.addGems(userId, def.reward.gems);
  const parts = [`${fmt(def.reward.gold)} Crowns`, `${def.reward.gems} gems`];
  if (def.reward.jade) parts.push(`${fmt(def.reward.jade)} Spiritstone`);
  const text = `Claimed ${def.name}: ${parts.join(', ')}.`;
  try { await log(userId, text); } catch { /* log is optional */ }
  return { ok: true, tier: def.tier, name: def.name, reward: { ...def.reward }, text, view: await view(userId, await getChar(userId)), state: null };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Hunts route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/hunts', auth, safe(async (req, res) => {
    res.json(await view(req.userId, await getChar(req.userId)));
  }));
  app.post('/api/hunts/attack', auth, safe(async (req, res) => {
    const body = req.body || {};
    const r = await attack(req.userId, {
      kind: clean ? clean(body.kind, 12) : body.kind,
      id: clean ? clean(body.id, 80) : body.id,
    });
    if (r.error) return bad(res, r.error);
    if (stateFor) r.state = await stateFor(req.userId);
    res.json(r);
  }));
  app.post('/api/hunts/book/claim', auth, safe(async (req, res) => {
    const r = await claimBook(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    if (stateFor) r.state = await stateFor(req.userId);
    res.json(r);
  }));
}

module.exports = {
  register, view, attack, claimBook, dailyTargets, eliteTargets,
  dayKey, dayEnds, weekKey, weeklyResetAt, BOOK_TIERS, DAILY_POINTS, ELITE_POINTS,
};
