'use strict';
// The guild Shrine: the Leader summons a guild boss. Members join one fight and
// auto attack it. The boss hits back. A fallen member cannot rejoin that fight.
const { db, getChar, now, log } = require('./db');
const G = require('./game');
const CL = require('./classes');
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

function memberCount(guildId) {
  return db.prepare('SELECT COUNT(*) c FROM chars WHERE guild_id = ?').get(guildId).c;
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

function postSystemChat(guildId, message) {
  db.prepare('INSERT INTO chat (user_id,username,channel,message,created,mount,area_id,target,system,guild_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(0, 'Guild Shrine', 'guild', message, now(), '', 0, null, 1, guildId);
}

function activeFight(guildId) {
  return db.prepare("SELECT * FROM guild_boss_fights WHERE guild_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(guildId) || null;
}

function finishFight(fight, status) {
  const t = now();
  let rewards = null;
  if (status === 'defeated') {
    const g = db.prepare('SELECT * FROM guilds WHERE id = ?').get(fight.guild_id);
    const credits = 2500 + (g ? g.level : 1) * 500;
    const guildExp = 1200 + (g ? g.level : 1) * 300;
    const wheels = parse(g ? g.wheels : '{}', {});
    wheels[2] = (wheels[2] || 0) + 1;
    const extraWheel = Math.random() < 0.4;
    if (extraWheel) wheels[3] = (wheels[3] || 0) + 1;
    const member = db.prepare('SELECT user_id FROM chars WHERE guild_id = ? ORDER BY user_id LIMIT 1').get(fight.guild_id);
    if (g && member) {
      db.prepare('UPDATE guilds SET wheels = ? WHERE id = ?').run(JSON.stringify(wheels), g.id);
      GUILD.addProgress(member.user_id, guildExp, credits);
    } else if (g) {
      db.prepare('UPDATE guilds SET credits = credits + ?, wheels = ? WHERE id = ?').run(credits, JSON.stringify(wheels), g.id);
    }
    const actualCredits = Math.round(credits * (g && g.land ? 1.05 : 1));
    rewards = {
      credits: actualCredits,
      guildExp,
      wheels: extraWheel ? { 2: 1, 3: 1 } : { 2: 1, 3: 0 },
    };
    db.prepare("UPDATE guild_boss_fights SET status = 'defeated', hp = 0, ended = ?, rewards = ? WHERE id = ?")
      .run(t, JSON.stringify(rewards), fight.id);
    const wheelText = extraWheel ? '1 Grade 2 Aetherial Wheel and 1 Grade 3 Aetherial Wheel' : '1 Grade 2 Aetherial Wheel';
    const line = `The guild boss ${fight.name} is defeated! The guild earns ${actualCredits} Guild Credits, ${guildExp} guild experience and ${wheelText}.`;
    postSystemChat(fight.guild_id, line);
    for (const p of db.prepare('SELECT user_id FROM guild_boss_participants WHERE fight_id = ?').all(fight.id)) {
      log(p.user_id, line);
      // Each fighter has a small chance to find a secret guild Shrine mount.
      MOUNTS.guildShrineDrop(p.user_id);
    }
  } else {
    db.prepare("UPDATE guild_boss_fights SET status = 'expired', ended = ? WHERE id = ?").run(t, fight.id);
    const line = `The guild boss ${fight.name} has left the Shrine. Time ran out and the fight is over.`;
    postSystemChat(fight.guild_id, line);
    for (const p of db.prepare('SELECT user_id FROM guild_boss_participants WHERE fight_id = ?').all(fight.id)) {
      log(p.user_id, line);
    }
  }
  return rewards;
}

// Resolve auto attacks for one fight up to the current time.
function tickFight(fight) {
  if (!fight || fight.status !== 'active') return;
  if (now() >= fight.ends) { finishFight(fight, 'expired'); return; }
  const t = now();
  const rows = db.prepare("SELECT * FROM guild_boss_participants WHERE fight_id = ? AND status = 'fighting'").all(fight.id);
  if (!rows.length) return;
  let hp = fight.hp;
  let changed = false;

  for (const p of rows) {
    if (hp <= 0) break;
    const char = getChar(p.user_id);
    if (!char || char.guild_id !== fight.guild_id) {
      db.prepare("UPDATE guild_boss_participants SET status = 'left' WHERE fight_id = ? AND user_id = ?").run(fight.id, p.user_id);
      changed = true;
      continue;
    }
    const stats = G.statsFor(char);
    const magic = CL.classInfo(char.class).magic;
    let php = Math.max(0, Math.min(stats.health, char.health_now || 0));
    if (php <= 0) {
      db.prepare("UPDATE guild_boss_participants SET status = 'dead', died = ? WHERE fight_id = ? AND user_id = ?").run(t, fight.id, p.user_id);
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
      db.prepare('UPDATE chars SET health_now = 0, hp_at = ? WHERE user_id = ?').run(died || t, p.user_id);
      db.prepare("UPDATE guild_boss_participants SET damage = ?, status = 'dead', died = ?, next_tick = ? WHERE fight_id = ? AND user_id = ?")
        .run(damage, died || t, next, fight.id, p.user_id);
      log(p.user_id, `The guild boss ${fight.name} struck you down. You cannot rejoin this fight.`);
    } else {
      if (ticks > 0) {
        db.prepare('UPDATE chars SET health_now = ?, hp_at = ? WHERE user_id = ?').run(php, t, p.user_id);
      }
      const nextTick = next <= t ? t + ATTACK_MS : next;
      db.prepare('UPDATE guild_boss_participants SET damage = ?, next_tick = ? WHERE fight_id = ? AND user_id = ?')
        .run(damage, nextTick, fight.id, p.user_id);
    }
  }

  if (hp <= 0) {
    finishFight({ ...fight, hp: 0 }, 'defeated');
  } else if (changed) {
    db.prepare('UPDATE guild_boss_fights SET hp = ? WHERE id = ?').run(hp, fight.id);
    if (now() >= fight.ends) finishFight({ ...fight, hp }, 'expired');
  }
}

function tickGuild(guildId) {
  const f = activeFight(guildId);
  if (f) tickFight(f);
}

function tickAll() {
  const fights = db.prepare("SELECT * FROM guild_boss_fights WHERE status = 'active'").all();
  for (const f of fights) tickFight(f);
}

function summon(userId) {
  const g = GUILD.guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  const char = getChar(userId);
  if (g.leader !== userId && char.guild_rank !== 'Leader') return { error: 'Only the guild leader can summon the guild boss.' };
  tickGuild(g.id);
  if (activeFight(g.id)) return { error: 'A guild boss fight is already running at the Shrine.' };
  const day = dayKey();
  const used = db.prepare('SELECT COUNT(*) c FROM guild_boss_fights WHERE guild_id = ? AND day_key = ?').get(g.id, day).c;
  if (used >= MAX_FIGHTS_PER_DAY) return { error: 'Your guild has used both guild boss fights for today. Come back after 00:00 UTC.' };
  const members = memberCount(g.id);
  const level = 10 + g.level * 3;
  const maxHp = 15000 + g.level * 2500 + members * 5000;
  const name = BOSS_NAMES[(g.id + used) % BOSS_NAMES.length];
  const t = now();
  const info = db.prepare(`INSERT INTO guild_boss_fights (guild_id, day_key, name, level, max_hp, hp, started, ends, status, summoned_by, created)
    VALUES (?,?,?,?,?,?,?,?,'active',?,?)`).run(g.id, day, name, level, maxHp, maxHp, t, t + FIGHT_MS, userId, t);
  postSystemChat(g.id, `The guild boss ${name} has been summoned and is ready to fight at the Shrine!`);
  tickGuild(g.id);
  return { ok: true, fightId: Number(info.lastInsertRowid), name };
}

function join(userId) {
  const g = GUILD.guildFor(userId);
  if (!g) return { error: 'You are not in a guild.' };
  tickGuild(g.id);
  const fight = activeFight(g.id);
  if (!fight) return { error: 'No guild boss fight is running at the Shrine.' };
  const existing = db.prepare('SELECT * FROM guild_boss_participants WHERE fight_id = ? AND user_id = ?').get(fight.id, userId);
  if (existing) {
    if (existing.status === 'dead') return { error: 'You fell in this fight and cannot rejoin. Wait for the next fight.' };
    if (existing.status === 'left') return { error: 'You are not in this fight.' };
    return { ok: true, already: true };
  }
  const char = getChar(userId);
  if (!char || char.health_now <= 0) return { error: 'You are knocked out. Heal before you join the fight.' };
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  const t = now();
  db.prepare(`INSERT INTO guild_boss_participants (fight_id, user_id, username, damage, status, joined, next_tick)
    VALUES (?,?,?,0,'fighting',?,?)`).run(fight.id, userId, u ? u.username : 'Member', t, t);
  log(userId, `You joined the fight against the guild boss ${fight.name}. Auto attack started.`);
  tickGuild(g.id);
  return { ok: true, joined: true };
}

function fightView(f) {
  if (!f) return null;
  const participants = db.prepare('SELECT user_id, username, damage, status, joined, died FROM guild_boss_participants WHERE fight_id = ? ORDER BY damage DESC, joined ASC').all(f.id)
    .map(p => ({ userId: p.user_id, username: p.username, damage: p.damage, status: p.status, joined: p.joined, died: p.died }));
  return {
    id: f.id, name: f.name, level: f.level, hp: f.hp, maxHp: f.max_hp,
    started: f.started, ends: f.ends, ended: f.ended, status: f.status,
    rewards: parse(f.rewards, null), participants,
  };
}

function view(userId) {
  const g = GUILD.guildFor(userId);
  if (!g) return null;
  tickGuild(g.id);
  const char = getChar(userId);
  const stats = G.statsFor(char);
  const day = dayKey();
  const fightsToday = db.prepare('SELECT COUNT(*) c FROM guild_boss_fights WHERE guild_id = ? AND day_key = ?').get(g.id, day).c;
  const active = activeFight(g.id);
  const last = db.prepare('SELECT * FROM guild_boss_fights WHERE guild_id = ? ORDER BY id DESC LIMIT 1').get(g.id) || null;
  const activeView = fightView(active);
  const lastView = fightView(last);
  let my = null;
  const row = active ? db.prepare('SELECT * FROM guild_boss_participants WHERE fight_id = ? AND user_id = ?').get(active.id, userId) : null;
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
