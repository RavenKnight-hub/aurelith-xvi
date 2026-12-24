'use strict';
// Async Postgres port of server/mounts.js. The SQLite module stays in server/.
// Mount collection, ownership, secret sources and mount drops.
const { get, all, run, transaction, getChar, addItem, log } = require('./db');
const MD = require('../mountdata');
const TITLES = require('./titles');
const { MOUNTS, BY_KEY } = MD;

// The game owner is the only account that sees secret mount and pet sources.
async function isKeeper(userId) {
  if (!userId) return false;
  const u = await get('SELECT username_lc, role FROM users WHERE id = $1', [userId]);
  return !!u && (u.username_lc === 'ravenknight' || u.role === 'owner');
}

async function owns(userId, key) {
  return !!await get('SELECT 1 AS x FROM items WHERE owner = $1 AND item_id = $2 LIMIT 1', [userId, key]);
}

async function ownedKeys(userId) {
  const rows = await all("SELECT DISTINCT item_id FROM items WHERE owner = $1 AND item_id LIKE 'mount_%'", [userId]);
  return rows.map(r => r.item_id).filter(k => BY_KEY[k]);
}

async function grant(userId, key, sourceLabel) {
  const m = BY_KEY[key];
  if (!m) return null;
  if (m.exclusive && !(await isKeeper(userId))) return null;
  return transaction(async () => {
    // Lock the character row when it exists so two drops cannot add the same mount twice.
    await get('SELECT 1 AS x FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (await owns(userId, key)) return null;
    await addItem(userId, key, 1);
    await TITLES.check(userId);
    return {
      key, name: m.displayName, displayName: m.displayName, rarity: m.rarity, rarityName: m.rarityName,
      celestial: m.rarity === 'celestial', hiddenSource: !!m.hiddenSource, sourceType: m.sourceType,
      sourceLabel: sourceLabel || '',
    };
  });
}

// Public mount list for the Mounts page. Secret data never leaves the server
// for other players: they only receive the hidden-source message.
async function listFor(userId) {
  const keeper = await isKeeper(userId);
  const owned = new Set(await ownedKeys(userId));
  const char = await getChar(userId);
  const activeKey = char ? char.mount : null;
  return MOUNTS.map(m => {
    const masked = m.hiddenSource && !keeper;
    return {
      key: m.key, name: m.displayName, itemName: m.name,
      rarity: m.rarity, rarityName: m.rarityName, rarityColor: m.rarityColor,
      effectText: m.effectText,
      source: masked ? 'Source hidden. Only RavenKnight can see how to get it.' : m.source,
      hiddenSource: !!m.hiddenSource, keeper,
      owned: owned.has(m.key), active: activeKey === m.key,
      exclusive: !!m.exclusive, celestial: m.rarity === 'celestial',
    };
  });
}

// Field battles: regular monster drops and extremely rare low drops.
async function monsterDrop(char, dropMult) {
  const userId = char.user_id;
  for (const m of MOUNTS) {
    if (m.sourceType !== 'drop' && m.sourceType !== 'rareDrop') continue;
    if (m.area !== char.area_id || await owns(userId, m.key)) continue;
    const chance = Math.min(0.25, m.chance * (dropMult || 1));
    if (Math.random() < chance) {
      const got = await grant(userId, m.key, m.sourceType === 'rareDrop' ? 'Extremely rare monster drop' : 'Monster drop');
      if (got) {
        await log(userId, `Mount drop: ${got.name} (${got.rarityName})! Use it from the Mounts page to summon it.`);
        return got;
      }
    }
  }
  return null;
}

// Difficult duties: one new mount can drop for each member on a clear.
async function dutyDrop(userId, run) {
  if (!run || !['savage', 'ultimate', 'chaotic'].includes(run.mode)) return null;
  for (const m of MOUNTS) {
    if (m.sourceType !== 'raid' || m.legacy) continue;
    if (m.area !== run.area_id || !Array.isArray(m.raidModes) || !m.raidModes.includes(run.mode)) continue;
    if (await owns(userId, m.key)) continue;
    if (Math.random() < Math.min(1, m.chance * (Number(run.night_mult) || 1))) {
      const got = await grant(userId, m.key, 'Raid drop');
      if (got) {
        await log(userId, `Mount drop: ${got.name} (${got.rarityName})! Use it from the Mounts page to summon it.`);
        return got;
      }
    }
  }
  return null;
}

// Guild Shrine: a small chance for each fighter when the guild boss falls.
async function guildShrineDrop(userId) {
  for (const m of MOUNTS) {
    if (m.sourceType !== 'guildShrine' || await owns(userId, m.key)) continue;
    if (Math.random() < m.chance) {
      const got = await grant(userId, m.key, 'Guild Shrine boss');
      if (got) {
        await log(userId, `Guild Shrine mount drop: ${got.name} (${got.rarityName})! Use it from the Mounts page to summon it.`);
        return got;
      }
    }
  }
  return null;
}

async function stableFor(userId) {
  const list = MOUNTS.filter(m => m.sourceType === 'guildStable');
  return Promise.all(list.map(async m => ({
    key: m.key, name: m.displayName, itemName: m.name,
    rarity: m.rarity, rarityName: m.rarityName, rarityColor: m.rarityColor,
    effectText: m.effectText, cost: m.cost, guildRank: m.guildRank, owned: await owns(userId, m.key),
  })));
}

async function buyStable(userId, key) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char || !char.guild_id) return { error: 'You are not in a guild.' };
    const m = BY_KEY[key];
    if (!m || m.sourceType !== 'guildStable') return { error: 'The guild stable does not sell that mount.' };
    if (await owns(userId, key)) return { error: 'You already own that mount.' };
    const g = await get('SELECT * FROM guilds WHERE id = $1 FOR UPDATE', [char.guild_id]);
    if (!g) return { error: 'You are not in a guild.' };
    if (g.level < m.guildRank) return { error: `Your guild must reach rank ${m.guildRank} for that mount.` };
    if (g.credits < m.cost) return { error: `That mount costs ${m.cost.toLocaleString('en-GB')} Guild Credits.` };
    await run('UPDATE guilds SET credits = credits - $1 WHERE id = $2', [m.cost, g.id]);
    const got = await grant(userId, key, 'Guild stable');
    if (!got) return { error: 'That mount could not be added to your collection.' };
    await log(userId, `Bought ${got.name} (${got.rarityName}) from the guild stable.`);
    return { ok: true, ...got };
  });
}

module.exports = {
  MOUNTS, BY_KEY, isKeeper, owns, ownedKeys, grant, listFor,
  monsterDrop, dutyDrop, guildShrineDrop, stableFor, buyStable,
};
