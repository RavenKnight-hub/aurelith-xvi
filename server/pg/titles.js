'use strict';
// Async Postgres port of server/titles.js. The SQLite module stays in server/.
// Title awarding, equip state and catalog view.
const { get, all, run, transaction, getChar, log, now } = require('./db');
const TD = require('../titledata');
const MD = require('../mountdata');
const GC = require('../gcdata');

const TITLES = TD.TITLES;
const BY_ID = TD.BY_ID;
const BY_NAME = TD.BY_NAME;

const ROLE_LABEL = {
  owner: 'Lead Game Master', admin: 'Administrator', community: 'Community Manager',
  moderator: 'Moderator', support: 'Player Support',
};
const MODE_LABEL = {
  normal: 'Normal', savage: 'Savage', ultimate: 'Ultimate',
  alliance: 'Alliance', chaotic: 'Chaotic', trial: 'Trial (Extreme)',
};
const PROF_LABEL = {
  miner: 'Miner', botanist: 'Botanist', fisher: 'Fisher',
  blacksmith: 'Blacksmith', armorer: 'Armorer', goldsmith: 'Goldsmith', alchemist: 'Alchemist',
};
const GATHER_KEYS = ['miner', 'botanist', 'fisher'];
const CRAFT_KEYS = ['blacksmith', 'armorer', 'goldsmith', 'alchemist'];
const ALL_PROFS = [...GATHER_KEYS, ...CRAFT_KEYS];
const RELIC_NAMES = [
  'Relic of the Warden', 'Zenith Relic', 'Atma Relic', 'Animus Relic',
  'Novus Relic', 'Nexus Relic', 'Zodiac Relic', 'Zeta Relic',
];
const COMPANY_NAME = Object.fromEntries(GC.COMPANIES.map(c => [c.key, c.name]));

const fmt = (n) => Number(n || 0).toLocaleString('en-GB');
const num = (have, need, text) => ({ earned: have >= need, progress: Math.min(have, need), target: need, text });

function titleInfo(t) {
  return {
    id: t.id, name: t.name, section: t.section, rarity: t.rarity, rarityLabel: t.rarityLabel,
    rarityOrder: t.rarityOrder, color: t.color, color2: t.color2, effect: t.effect, secret: !!t.secret,
    existing: !!t.existing,
  };
}

function fallbackInfo(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  const hex = (n) => Math.round(n).toString(16).padStart(2, '0');
  const color = `#${hex(128 + 90 * Math.cos((h * Math.PI) / 180))}${hex(128 + 90 * Math.cos(((h + 120) * Math.PI) / 180))}${hex(128 + 90 * Math.cos(((h + 240) * Math.PI) / 180))}`;
  return {
    id: null, name, section: 'custom', rarity: 'common', rarityLabel: 'Title', rarityOrder: 0,
    color, color2: '#ffffff', effect: null, secret: false, existing: false,
  };
}

function infoByTitle(name) {
  if (!name) return null;
  const t = BY_NAME[name];
  return t ? titleInfo(t) : fallbackInfo(name);
}

async function markArea(userId, areaId) {
  await run(`INSERT INTO title_counters (user_id, stat, value) VALUES ($1, $2, 1)
    ON CONFLICT (user_id, stat) DO UPDATE SET value = 1`, [userId, `area_seen_${Number(areaId) || 1}`]);
}

async function markAreaForDuty(userId, areaId) {
  await run(`INSERT INTO title_counters (user_id, stat, value) VALUES ($1, $2, 1)
    ON CONFLICT (user_id, stat) DO UPDATE SET value = 1`, [userId, `duty_area_${Number(areaId) || 1}`]);
}

async function addStat(userId, stat, n = 1) {
  await run(`INSERT INTO title_counters (user_id, stat, value) VALUES ($1, $2, $3)
    ON CONFLICT (user_id, stat) DO UPDATE SET value = title_counters.value + excluded.value`,
  [userId, stat, Math.max(0, Number(n) || 0)]);
}

async function buildContext(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const user = await get('SELECT role FROM users WHERE id = $1', [userId]) || { role: 'player' };
  const gcm = await get('SELECT company, rank, seals FROM gc_members WHERE user_id = $1', [userId]) || null;
  const guild = char.guild_id ? await get('SELECT id, level, leader FROM guilds WHERE id = $1', [char.guild_id]) || null : null;
  const profs = await all('SELECT prof, level FROM professions WHERE user_id = $1', [userId]);
  const prof = Object.fromEntries(profs.map(p => [p.prof, p.level]));
  const relic = await get('SELECT stage FROM relic WHERE user_id = $1', [userId]);
  const pets = (await get('SELECT COUNT(*)::int AS c FROM user_pets WHERE user_id = $1', [userId])).c;
  const mountKeys = (await all("SELECT DISTINCT item_id FROM items WHERE owner = $1 AND item_id LIKE 'mount_%'", [userId]))
    .map(r => r.item_id).filter(k => MD.BY_KEY[k]);
  const spend = (await get("SELECT COALESCE(SUM(amount), 0)::bigint AS s FROM gil_orders WHERE user_id = $1 AND status = 'paid'", [userId])).s;
  const counterRows = await all('SELECT stat, value FROM title_counters WHERE user_id = $1', [userId]);
  const counters = Object.fromEntries(counterRows.map(r => [r.stat, r.value]));
  const seenAreas = counterRows.filter(r => r.stat.startsWith('area_seen_') && r.value > 0).length;
  const dutyAreas = counterRows.filter(r => r.stat.startsWith('duty_area_') && r.value > 0).length;
  const ownedMounts = new Set(mountKeys);
  return {
    userId, char, role: user.role || 'player', gc: gcm, guild, prof, relicStage: relic ? relic.stage : 0,
    pets, ownedMounts, mountCount: ownedMounts.size, spend, counters, seenAreas, dutyAreas,
  };
}

function evaluate(req, ctx) {
  const c = ctx.char;
  switch (req.type) {
    case 'story': return num(c.story_done || 0, req.chapter, `Finish Story Chapter ${req.chapter}.`);
    case 'quests': return num(c.quests_done || 0, req.count, `Complete ${fmt(req.count)} normal quests.`);
    case 'kills': return num(c.kills || 0, req.count, `Defeat ${fmt(req.count)} monsters.`);
    case 'level': return num(c.level || 0, req.level, `Reach character level ${fmt(req.level)}.`);
    case 'class': {
      const have = c.class === req.cls ? (c.level || 0) : 0;
      return num(have, req.level, `Reach level ${fmt(req.level)} as a ${req.cls}.`);
    }
    case 'duty': {
      const have = ctx.counters[`duty_mode_${req.mode}`] || 0;
      return num(have, req.count, `Clear ${fmt(req.count)} ${MODE_LABEL[req.mode] || req.mode} duty${req.count === 1 ? '' : ' missions'}.`);
    }
    case 'dutyAreas': return num(ctx.dutyAreas, req.count, `Clear a duty in all ${req.count} areas.`);
    case 'fate': return num(ctx.counters.fates_cleared || 0, req.count, `Clear ${fmt(req.count)} FATE${req.count === 1 ? '' : 's'}.`);
    case 'fateHard': return num(ctx.counters.hard_fates_cleared || 0, req.count, `Clear ${fmt(req.count)} Hard or Extreme FATEs.`);
    case 'dungeon': return num(ctx.counters.dungeons_cleared || 0, req.count, `Defeat ${fmt(req.count)} dungeon boss${req.count === 1 ? '' : 'es'}.`);
    case 'gcRank': {
      const have = ctx.gc ? ctx.gc.rank : 0;
      const rankName = GC.RANKS[req.rank] || 'rank';
      return num(have, req.rank, `Reach Grand Company rank ${rankName}.`);
    }
    case 'gcCompanyRank': {
      const match = ctx.gc && ctx.gc.company === req.company;
      const have = match ? ctx.gc.rank : 0;
      const rankName = GC.RANKS[req.rank] || 'rank';
      return num(have, req.rank, `Serve the ${COMPANY_NAME[req.company] || req.company} and reach ${rankName}.`);
    }
    case 'gcSeals': return num(ctx.gc ? ctx.gc.seals : 0, req.seals, `Earn ${fmt(req.seals)} Company Seals in your Grand Company.`);
    case 'guildLevel': {
      const have = ctx.guild ? ctx.guild.level : 0;
      return num(have, req.level, `Reach guild level ${req.level}.`);
    }
    case 'guildLeader': {
      const lead = !!ctx.guild && ctx.guild.leader === ctx.userId;
      const have = lead ? ctx.guild.level : 0;
      return num(have, req.level, `Lead a guild to level ${req.level}.`);
    }
    case 'profLevel': return num(ctx.prof[req.prof] || 0, req.level, `Reach level ${req.level} as a ${PROF_LABEL[req.prof] || req.prof}.`);
    case 'profAnyGather': {
      const have = Math.max(0, ...GATHER_KEYS.map(k => ctx.prof[k] || 0));
      return num(have, req.level, `Reach level ${req.level} in Miner, Botanist or Fisher.`);
    }
    case 'profAnyCraft': {
      const have = Math.max(0, ...CRAFT_KEYS.map(k => ctx.prof[k] || 0));
      return num(have, req.level, `Reach level ${req.level} in Blacksmith, Armorer, Goldsmith or Alchemist.`);
    }
    case 'profAll': {
      const have = Math.min(...ALL_PROFS.map(k => ctx.prof[k] || 0));
      return num(have, req.level, `Reach level ${req.level} in all seven professions.`);
    }
    case 'relicStage': return num(ctx.relicStage, req.stage, `Complete relic stage ${req.stage}: ${RELIC_NAMES[req.stage - 1] || 'Relic'}.`);
    case 'mounts': return num(ctx.mountCount, req.count, `Own ${fmt(req.count)} mounts.`);
    case 'pets': return num(ctx.pets, req.count, `Own ${fmt(req.count)} pets.`);
    case 'hasItem': {
      const have = ctx.ownedMounts.has(req.itemId) ? 1 : 0;
      return num(have, 1, 'Own a certain rare mount.');
    }
    case 'bosses': return num(ctx.counters.bosses_killed || 0, req.count, `Defeat ${fmt(req.count)} area bosses.`);
    case 'areas': return num(ctx.seenAreas, req.count, `Visit ${req.count} of the 18 areas of Aurelith XVI: Echoes of the Astral Tide.`);
    case 'casinoWins': return num(ctx.counters.casino_wins || 0, req.count, `Win ${fmt(req.count)} Casino games.`);
    case 'spend': return num(ctx.spend, req.amount, `Give $${fmt(req.amount)} in total through approved Gil Shop payments.`);
    case 'role': {
      const earned = req.roles.includes(ctx.role);
      const text = `Staff role: ${req.roles.map(r => ROLE_LABEL[r] || r).join(' or ')}.`;
      return { earned, progress: earned ? 1 : 0, target: 1, text };
    }
    case 'combo': {
      const parts = req.all.map(r => evaluate(r, ctx));
      const done = parts.filter(p => p.earned).length;
      return { earned: done === parts.length, progress: done, target: parts.length, text: 'Complete several rare deeds.' };
    }
    default:
      return { earned: false, progress: 0, target: null, text: 'Unknown requirement.' };
  }
}

async function sync(userId) {
  return transaction(async () => {
    // Lock the character row so two checks cannot grant and log the same title twice.
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return [];
    await markArea(userId, char.area_id);
    const ctx = await buildContext(userId);
    const owned = new Map((await all('SELECT title_id, earned FROM user_titles WHERE user_id = $1', [userId]))
      .map(r => [r.title_id, r.earned]));
    const newly = [];
    const grantRow = async (t) => {
      if (owned.has(t.id)) return;
      const info = await run(
        'INSERT INTO user_titles (user_id, title_id, earned) VALUES ($1, $2, $3) ON CONFLICT (user_id, title_id) DO NOTHING RETURNING title_id',
        [userId, t.id, now()],
      );
      owned.set(t.id, now());
      if (!info.changes) return;
      if (t.req.type === 'story') {
        await run(
          'INSERT INTO story_titles (user_id, title, chapter, earned) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, title) DO NOTHING',
          [userId, t.name, t.req.chapter, now()],
        );
      }
      await log(userId, `Title earned: ${t.name} (${t.rarityLabel}). Equip it on the Titles page.`);
      newly.push(t);
    };
    // Titles earned before this system are kept.
    for (const row of await all('SELECT title FROM story_titles WHERE user_id = $1', [userId])) {
      const t = BY_NAME[row.title];
      if (t) await grantRow(t);
    }
    if (char.title === 'Legend' && BY_NAME.Legend) await grantRow(BY_NAME.Legend);
    for (const t of TITLES) {
      if (owned.has(t.id)) continue;
      if (t.req.type === 'role') continue; // role titles follow the current staff role
      if (evaluate(t.req, ctx).earned) await grantRow(t);
    }
    return newly;
  });
}

async function check(userId) {
  return sync(userId);
}

async function grantByName(userId, name, opts = {}) {
  const t = BY_NAME[name];
  if (!t) return null;
  await transaction(async () => {
    const info = await run(
      'INSERT INTO user_titles (user_id, title_id, earned) VALUES ($1, $2, $3) ON CONFLICT (user_id, title_id) DO NOTHING RETURNING title_id',
      [userId, t.id, now()],
    );
    if (info.changes) {
      if (t.req.type === 'story') {
        await run(
          'INSERT INTO story_titles (user_id, title, chapter, earned) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, title) DO NOTHING',
          [userId, t.name, t.req.chapter, now()],
        );
      }
      await log(userId, `Title earned: ${t.name} (${t.rarityLabel}). Equip it on the Titles page.`);
    }
    if (opts.autoEquip) {
      const char = await getChar(userId);
      if (char && !char.title) await run('UPDATE chars SET title = $1 WHERE user_id = $2', [t.name, userId]);
    }
  });
  return t;
}

async function equip(userId, ident) {
  const key = String(ident || '').trim();
  const t = BY_ID[key] || BY_NAME[key];
  if (!t) return { error: 'No such title.' };
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return { error: 'No character.' };
    await markArea(userId, char.area_id);
    const ctx = await buildContext(userId);
    let earned = false;
    if (t.req.type === 'role') {
      earned = evaluate(t.req, ctx).earned;
    } else {
      const row = await get('SELECT 1 AS x FROM user_titles WHERE user_id = $1 AND title_id = $2', [userId, t.id]);
      earned = !!row || evaluate(t.req, ctx).earned;
      if (earned && !row) await sync(userId);
    }
    if (!earned) {
      return { error: t.req.type === 'role' ? 'That title is for a different staff role.' : 'You have not earned that title.' };
    }
    await run('UPDATE chars SET title = $1 WHERE user_id = $2', [t.name, userId]);
    await log(userId, `Title equipped: ${t.name}.`);
    return { ok: true, title: titleInfo(t) };
  });
}

async function unequip(userId) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return { error: 'No character.' };
    if (!char.title) return { error: 'You have no title equipped.' };
    await run('UPDATE chars SET title = NULL WHERE user_id = $1', [userId]);
    await log(userId, 'Title removed.');
    return { ok: true };
  });
}

async function view(userId) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return null;
    await markArea(userId, char.area_id);
    await sync(userId);
    const ctx = await buildContext(userId);
    const owned = new Set((await all('SELECT title_id FROM user_titles WHERE user_id = $1', [userId])).map(r => r.title_id));
    const titles = TITLES.map(t => {
      const ev = evaluate(t.req, ctx);
      const earned = t.req.type === 'role' ? ev.earned : owned.has(t.id);
      const secret = !!t.secret;
      return {
        ...titleInfo(t),
        earned,
        equipped: char.title === t.name,
        source: secret ? 'Hidden' : ev.text,
        progress: secret ? null : ev.progress,
        target: secret ? null : ev.target,
      };
    });
    const sectionCounts = {};
    for (const t of titles) {
      const s = sectionCounts[t.section] || (sectionCounts[t.section] = { earned: 0, total: 0 });
      s.total++;
      if (t.earned) s.earned++;
    }
    const sections = TD.SECTIONS.map(s => ({
      key: s.key, label: s.label,
      note: s.key === 'peerage'
        ? `Nobility titles from real-money support in the Gil Shop. Approved payments count. You have spent $${fmt(ctx.spend)} in total. The highest rank opens at $2,000.`
        : s.note,
      earned: sectionCounts[s.key]?.earned || 0,
      total: sectionCounts[s.key]?.total || 0,
    }));
    const equippedTitle = char.title || null;
    const eq = equippedTitle ? infoByTitle(equippedTitle) : null;
    return {
      ok: true, titles, sections, rarities: TD.RARITIES,
      total: TD.TOTAL, newCount: TD.NEW_COUNT, existingCount: TD.EXISTING_COUNT,
      earnedCount: titles.filter(t => t.earned).length,
      equippedTitle, equippedId: eq ? eq.id : null, equippedInfo: eq,
      spend: ctx.spend, spendCap: 2000,
    };
  });
}

async function bump(userId, stat, n = 1) {
  await addStat(userId, stat, n);
  try {
    const W = require('./world');
    await W.checkMilestones(userId);
  } catch { /* milestones optional */ }
  return check(userId);
}

async function seeArea(userId, areaId) {
  await markArea(userId, areaId);
  return check(userId);
}

async function onDutyClear(userId, mode, areaId) {
  await addStat(userId, `duty_mode_${mode}`, 1);
  await markAreaForDuty(userId, areaId);
  return check(userId);
}

async function countEarned(userId) {
  return transaction(async () => {
    const char = await get('SELECT 1 AS x FROM chars WHERE user_id = $1', [userId]);
    if (!char) return 0;
    await sync(userId);
    const owned = new Set((await all('SELECT title_id FROM user_titles WHERE user_id = $1', [userId])).map(r => r.title_id));
    const ctx = await buildContext(userId);
    let n = 0;
    for (const t of TITLES) {
      if (t.req.type === 'role' ? evaluate(t.req, ctx).earned : owned.has(t.id)) n++;
    }
    return n;
  });
}

module.exports = {
  TOTAL: TD.TOTAL, NEW_COUNT: TD.NEW_COUNT, EXISTING_COUNT: TD.EXISTING_COUNT,
  RARITIES: TD.RARITIES, SECTIONS: TD.SECTIONS, TITLES,
  infoByTitle, titleInfo, evaluate, sync, check, grantByName, view, equip, unequip,
  bump, addStat, seeArea, onDutyClear, countEarned,
};
