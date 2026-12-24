'use strict';
// Async Postgres port of server/guildboss.js. The SQLite module stays in server/.
const { get, all, run, getChar, log, now } = require('./db');
const G = require('./game');
const CL = require('../classes');
const GUILD = require('./guild');
const MOUNTS = require('./mounts');

const MAX_FIGHTS_PER_DAY = 2;
const FIGHT_MS = 30 * 60 * 1000;
const ATTACK_MS = 1500;
const BOSS_ATTACK_CHANCE = 0.18;
const MAX_CATCHUP_TICKS = 40;
const BOSS_NAMES = ['Ashen Warden', 'Drowned Colossus', 'Stormbound Behemoth', 'Cinder Tyrant', 'Void Sovereign'];

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function dayKey(ts = now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function nextReset(ts = now()) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

async function memberCount(guildId) {
  const row = await get('SELECT COUNT(*)::int AS c FROM chars WHERE guild_id = $1', [guildId]);
  return row.c;
}

function bossAttack(level) {
  return 10 + level * 1.4;
}

function bossDefence(level) {
  return level * 2;
}

function bossEvasion(level) {
  return level;
}

function bossAccuracy(level) {
  return 12 + level;
}

async function postSystemChat(guildId, message) {
  await run('INSERT INTO chat (user_id,username,channel,message,created,mount,area_id,target,system,guild_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [0, 'Guild Shrine', 'guild', message, now(), '', 0, null, 1, guildId]);
}

async function activeFight(guildId) {
  return (await get("SELECT * FROM guild_boss_fights WHERE guild_id = $1 AND status = 'active' ORDER BY id DESC LIMIT 1", [guildId])) || null;
}

async function finishFight(fight, status) {
  const t = now();
  let rewards = null;
  if (status === 'defeated') {
    const g = await get('SELECT * FROM guilds WHERE id = $1', [fight.guild_id]);
    const credits = 2500 + (g ? g.level : 1) * 500;
    const guildExp = 1200 + (g ? g.level : 1) * 300;
    const wheels = parse(g ? g.wheels : '{}', {});
    wheels[2] = (wheels[2] || 0) + 1;
    const extraWheel = Math.random() < 0.4;
    if (extraWheel) wheels[3] = (wheels[3] || 0) + 1;
    const member = await get('SELECT user_id FROM chars WHERE guild_id = $1 ORDER BY user_id LIMIT 1', [fight.guild_id]);
    if (g && member) {
      await run('UPDATE guilds SET wheels = $1 WHERE id = $2', [JSON.stringify(wheels), g.id]);
      await GUILD.addProgress(member.user_id, guildExp, credits);
    } else if (g) {
      await run('UPDATE guilds SET credits = credits + $1, wheels = $2 WHERE id = $3', [credits, JSON.stringify(wheels), g.id]);
    }
    const actualCredits = Math.round(credits * (g && g.land ? 1.05 : 1));
    rewards = {
      credits: actualCredits,
      guildExp,
      wheels: extraWheel ? { 2: 1, 3: 1 } : { 2: 1, 3: 0 },
    };
    await run("UPDATE guild_boss_fights SET status = 'defeated', hp = 0, ended = $1, rewards = $2 WHERE id = $3",
      [t, JSON.stringify(rewards), fight.id]);
    const wheelText = extraWheel ? '1 Grade 2 Aetherial Wheel and 1 Grade 3 Aetherial Wheel' : '1 Grade 2 Aetherial Wheel';
    const line = `The guild boss ${fight.name} is defeated! The guild earns ${actualCredits} Guild Credits, ${guildExp} guild experience and ${wheelText}.`;
    await postSystemChat(fight.guild_id, line);
    for (const p of await all('SELECT user_id FROM guild_boss_participants WHERE fight_id = $1', [fight.id])) {
      await log(p.user_id, line);
      // Each fighter has a small chance to find a secret guild Shrine mount.
      await MOUNTS.guildShrineDrop(p.user_id);
    }
  } else {
    await run("UPDATE guild_boss_fights SET status = 'expired', ended = $1 WHERE id = $2", [t, fight.id]);
    const line = `The guild boss ${fight.name} has left the Shrine. Time ran out and the fight is over.`;
    await postSystemChat(fight.guild_id, line);
    for (const p of await all('SELECT user_id FROM guild_boss_participants WHERE fight_id = $1', [fight.id])) {
      await log(p.user_id, line);
    }
  }
  return rewards;
}

// Resolve auto attacks for one fight up to the current time.
async function tickFight(fight) {
  if (!fight || fight.status !== 'active') return;
  if (now() >= fight.ends) { await finishFight(fight, 'expired'); return; }
  const t = now();
  const rows = await all("SELECT * FROM guild_boss_participants WHERE fight_id = $1 AND status = 'fighting'", [fight.id]);
  if (!rows.length) return;
  let hp = fight.hp;
  let changed = false;

  for (const p of rows) {
    if (hp <= 0) break;
    const char = await getChar(p.user_id);
    if (!char || char.guild_id !== fight.guild_id) {
      await run("UPDATE guild_boss_participants SET status = 'left' WHERE fight_id = $1 AND user_id = $2", [fight.id, p.user_id]);
      changed = true;
      continue;
    }
    const stats = await G.statsFor(char);
    const magic = CL.classInfo(char.class).magic;
    let php = Math.max(0, Math.min(stats.health, char.health_now || 0));
    if (php <= 0) {
      await run("UPDATE guild_boss_participants SET status = 'dead', died = $1 WHERE fight_id = $2 AND user_id = $3", [t, fight.id, p.user_id]);
      changed = true;
      continue;
    }
    let next = p.next_tick || t;
    let damage = p.damage;
    let status = 'fighting';
    let died = null;
    let ticks = 0;
    while (next <= t && ticks < MAX_CATCHUP_TICKS) {
      // Player auto attack.
      const strikes = G.playerHits(stats, { defence: bossDefence(fight.level), evasion: bossEvasion(fight.level) }, magic, php / stats.health);
      let dmg = 0;
      for (const h of strikes) if (h.hit) dmg += h.dmg;
      dmg = Math.max(1, Math.round(dmg * (1 + (Number(stats.bossSlayer) || 0) / 100)));
      hp = Math.max(0, hp - dmg);
      damage += dmg;
      changed = true;
      // Boss attacks back.
      if (hp > 0 && Math.random() < BOSS_ATTACK_CHANCE) {
        const m = G.incomingHit(stats, bossAttack(fight.level), bossAccuracy(fight.level), stats.evasion, 'physical', null);
        if (m.hit) php = Math.max(0, php - m.dmg);
      }
      if (php > 0 && stats.regen > 0) php = Math.min(stats.health, php + stats.regen);
      if (php <= 0) {
        php = 0;
        status = 'dead';
        died = next;
        break;
      }
      next += ATTACK_MS;
      ticks++;
      if (hp <= 0) break;
    }
    if (status === 'dead') {
      await run('UPDATE chars SET health_now = 0, hp_at = $1 WHERE user_id = $2', [died || t, p.user_id]);
      await run("UPDATE guild_boss_participants SET damage = $1, status = 'dead', died = $2, next_tick = $3 WHERE fight_id = $4 AND user_id = $5",
        [damage, died || t, next, fight.id, p.user_id]);
      await log(p.user_id, `The guild boss ${fight.name} struck you down. You cannot rejoin this fight.`);
    } else {
      if (ticks > 0) {
        await run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [php, t, p.user_id]);
      }
      const nextTick = next <= t ? t + ATTACK_MS : next;
      await run('UPDATE guild_boss_participants SET damage = $1, next_tick = $2 WHERE fight_id = $3 AND user_id = $4',
        [damage, nextTick, fight.id, p.user_id]);
    }
  }

  if (hp <= 0) {
    await finishFight({ ...fight, hp: 0 }, 'defeated');
  } else if (changed) {
    await run('UPDATE guild_boss_fights SET hp = $1 WHERE id = $2', [hp, fight.id]);
    if (now() >= fight.ends) await finishFight({ ...fight, hp }, 'expired');
  }
}

async function tickGuild(guildId) {
  const f = await activeFight(guildId);
  if (f) await tickFight(f);
}

async function tickAll() {
  const fights = await all("SELECT * FROM guild_boss_fights WHERE status = 'active'");
  for (const f of fights) await tickFight(f);
}

async function summon(userId) {
  const g = await GUILD.guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const char = await getChar(userId);
  if (g.leader !== userId && char.guild_rank !== 'Leader') return { error: 'Only the guild leader can summon the guild boss.' };
  await tickGuild(g.id);
  if (await activeFight(g.id)) return { error: 'A guild boss fight is already running at the Shrine.' };
  const day = dayKey();
  const used = (await get('SELECT COUNT(*)::int AS c FROM guild_boss_fights WHERE guild_id = $1 AND day_key = $2', [g.id, day])).c;
  if (used >= MAX_FIGHTS_PER_DAY) return { error: 'Your guild has used both guild boss fights for today. Come back after 00:00 UTC.' };
  const members = await memberCount(g.id);
  const level = 10 + g.level * 3;
  const maxHp = 15000 + g.level * 2500 + members * 5000;
  const name = BOSS_NAMES[(g.id + used) % BOSS_NAMES.length];
  const t = now();
  const info = await run(`INSERT INTO guild_boss_fights (guild_id, day_key, name, level, max_hp, hp, started, ends, status, summoned_by, created)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$10) RETURNING id`,
  [g.id, day, name, level, maxHp, maxHp, t, t + FIGHT_MS, userId, t]);
  await postSystemChat(g.id, `The guild boss ${name} has been summoned and is ready to fight at the Shrine!`);
  await tickGuild(g.id);
  return { ok: true, fightId: Number(info.lastInsertRowid), name };
}

async function join(userId) {
  const g = await GUILD.guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  await tickGuild(g.id);
  const fight = await activeFight(g.id);
  if (!fight) return { error: 'No guild boss fight is running at the Shrine.' };
  const existing = await get('SELECT * FROM guild_boss_participants WHERE fight_id = $1 AND user_id = $2', [fight.id, userId]);
  if (existing) {
    if (existing.status === 'dead') return { error: 'You fell in this fight and cannot rejoin. Wait for the next fight.' };
    if (existing.status === 'left') return { error: 'You are not in this fight.' };
    return { ok: true, already: true };
  }
  const char = await getChar(userId);
  if (!char || char.health_now <= 0) return { error: 'You are knocked out. Heal before you join the fight.' };
  const u = await get('SELECT username FROM users WHERE id = $1', [userId]);
  const t = now();
  await run(`INSERT INTO guild_boss_participants (fight_id, user_id, username, damage, status, joined, next_tick)
    VALUES ($1,$2,$3,0,'fighting',$4,$5)`, [fight.id, userId, u ? u.username : 'Member', t, t]);
  await log(userId, `You joined the fight against the guild boss ${fight.name}. Auto attack started.`);
  await tickGuild(g.id);
  return { ok: true, joined: true };
}

async function fightView(f) {
  if (!f) return null;
  const participants = (await all('SELECT user_id, username, damage, status, joined, died FROM guild_boss_participants WHERE fight_id = $1 ORDER BY damage DESC, joined ASC', [f.id]))
    .map(p => ({ userId: p.user_id, username: p.username, damage: p.damage, status: p.status, joined: p.joined, died: p.died }));
  return {
    id: f.id, name: f.name, level: f.level, hp: f.hp, maxHp: f.max_hp,
    started: f.started, ends: f.ends, ended: f.ended, status: f.status,
    rewards: parse(f.rewards, null), participants,
  };
}

async function view(userId) {
  const g = await GUILD.guildFor(userId);
  if (!g) return null;
  await tickGuild(g.id);
  const char = await getChar(userId);
  const stats = await G.statsFor(char);
  const day = dayKey();
  const fightsToday = (await get('SELECT COUNT(*)::int AS c FROM guild_boss_fights WHERE guild_id = $1 AND day_key = $2', [g.id, day])).c;
  const active = await activeFight(g.id);
  const last = (await get('SELECT * FROM guild_boss_fights WHERE guild_id = $1 ORDER BY id DESC LIMIT 1', [g.id])) || null;
  const activeView = await fightView(active);
  const lastView = await fightView(last);
  let my = null;
  const row = active ? await get('SELECT * FROM guild_boss_participants WHERE fight_id = $1 AND user_id = $2', [active.id, userId]) : null;
  if (row) my = { status: row.status, damage: row.damage };
  if (activeView) {
    activeView.my = my ? { ...my, health: char.health_now, maxHealth: stats.health } : null;
  }
  return {
    fightsToday, maxFights: MAX_FIGHTS_PER_DAY, resetsAt: nextReset(),
    isLeader: g.leader === userId || char.guild_rank === 'Leader',
    active: activeView,
    last: lastView && (!activeView || lastView.id !== activeView.id) ? lastView : null,
    maxHealth: stats.health,
  };
}

module.exports = {
  MAX_FIGHTS_PER_DAY, FIGHT_MS, ATTACK_MS, summon, join, view, tickAll, tickFight, tickGuild,
};
