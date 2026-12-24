'use strict';
// Async Postgres port of server/pets.js. The SQLite module stays in server/.
// Pet collection, equipped effects and pet drops.
const { get, all, run, transaction, getChar, addItem, removeInvId, seed, log, now } = require('./db');
const MD = require('../mountdata');
const { isKeeper } = require('./mounts');
const { PETS: ALL } = require('../petdata');
const B = require('./boosts');
const TITLES = require('./titles');
const HIDDEN_SOURCE_TEXT = 'Source hidden. Only RavenKnight can see how to get it.';
function sourceView(p, keeper) {
  return p.hiddenSource && !keeper ? HIDDEN_SOURCE_TEXT : p.source;
}

const BY_KEY = Object.fromEntries(ALL.map(p => [p.key, p]));
const MAX_LEVEL = 300;
const GIFT_ITEM = 'red_starlight_gift_bag';
const BASE_GIFT_CHANCE = 0.01;

function def(key) { return BY_KEY[key] || null; }

async function owns(userId, key) {
  return !!await get('SELECT 1 AS x FROM user_pets WHERE user_id = $1 AND pet_key = $2', [userId, key]);
}

async function ownedKeys(userId) {
  const rows = await all('SELECT pet_key FROM user_pets WHERE user_id = $1 ORDER BY acquired', [userId]);
  return rows.map(r => r.pet_key);
}

async function active(userId, charArg) {
  const char = charArg || await getChar(userId);
  if (!char || !char.pet_key) return null;
  const d = BY_KEY[char.pet_key];
  if (!d) return null;
  const row = await get('SELECT level, exp FROM user_pets WHERE user_id = $1 AND pet_key = $2', [userId, char.pet_key]);
  const level = row ? row.level : Math.max(1, char.pet_level || 1);
  const exp = row ? row.exp : (char.pet_exp || 0);
  const keeper = await isKeeper(userId);
  const masked = !!d.hiddenSource && !keeper;
  return {
    key: d.key, name: d.name, level, exp, need: level * 60,
    effect: d.effect, effectText: d.effectText, source: sourceView(d, keeper), sourceType: masked ? 'secret' : d.sourceType,
    hiddenSource: !!d.hiddenSource, keeper,
  };
}

async function listFor(userId) {
  const owned = new Set(await ownedKeys(userId));
  const keeper = await isKeeper(userId);
  return ALL.map(p => {
    const masked = !!p.hiddenSource && !keeper;
    return {
      key: p.key, name: p.name, effect: p.effect, effectText: p.effectText, maxText: p.maxText,
      sourceType: masked ? 'secret' : p.sourceType, source: sourceView(p, keeper),
      price: (!masked && p.price) || 0, itemId: masked ? null : p.itemId, owned: owned.has(p.key),
      hiddenSource: !!p.hiddenSource, keeper,
    };
  });
}

// Equipped pet bonus for one effect. Effects do not stack with each other.
async function bonus(char, effectKey, perLevel) {
  if (!char || !char.pet_key) return 0;
  const d = BY_KEY[char.pet_key];
  if (!d || d.effect !== effectKey) return 0;
  const per = perLevel != null ? perLevel : d.per2;
  const row = await get('SELECT level FROM user_pets WHERE user_id = $1 AND pet_key = $2', [char.user_id, char.pet_key]);
  const level = row ? row.level : Math.max(1, char.pet_level || 1);
  const base = Math.min(25, Math.floor(level / 2) * per);
  return Math.round(base * (1 + B.pct(char, 'summoner') / 100));
}

async function grant(userId, key, sourceLabel) {
  const d = BY_KEY[key];
  if (!d) return { error: 'Unknown pet.' };
  return transaction(async () => {
    if (await owns(userId, key)) return { ok: true, added: false, equipped: false, def: d };
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    await run('INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES ($1,$2,1,0,$3,$4)',
      [userId, key, now(), sourceLabel || '']);
    const equipped = !(char && char.pet_key);
    if (equipped && char) {
      await run('UPDATE chars SET pet_key = $1, pet_level = 1, pet_exp = 0 WHERE user_id = $2', [key, userId]);
    }
    await TITLES.check(userId);
    return { ok: true, added: true, equipped, def: d };
  });
}

async function buy(userId, key) {
  const d = BY_KEY[key];
  if (!d) return { error: 'Unknown pet.' };
  if (d.sourceType !== 'gil') return { error: 'That pet does not come from the Gil Shop.' };
  return transaction(async () => {
    if (await owns(userId, key)) return { error: 'You already have that pet.' };
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char || char.tokens < d.price) return { error: 'You do not have enough Gil.' };
    await run('UPDATE chars SET tokens = tokens - $1 WHERE user_id = $2', [d.price, userId]);
    const g = await grant(userId, key, 'Gil Shop');
    return { ok: true, pet: d.name, equipped: g.equipped };
  });
}

async function equip(userId, key) {
  const d = BY_KEY[key];
  if (!d) return { error: 'Unknown pet.' };
  return transaction(async () => {
    const row = await get('SELECT level, exp FROM user_pets WHERE user_id = $1 AND pet_key = $2 FOR UPDATE', [userId, key]);
    if (!row) return { error: 'You do not have that pet yet.' };
    await run('UPDATE chars SET pet_key = $1, pet_level = $2, pet_exp = $3 WHERE user_id = $4',
      [key, row.level, row.exp, userId]);
    return { ok: true, pet: d.name };
  });
}

async function release(userId) {
  const char = await getChar(userId);
  if (!char || !char.pet_key) return { error: 'You have no active pet.' };
  const d = BY_KEY[char.pet_key];
  await run('DELETE FROM user_pets WHERE user_id = $1 AND pet_key = $2', [userId, char.pet_key]);
  await run('UPDATE chars SET pet_key = NULL, pet_level = 1, pet_exp = 0 WHERE user_id = $1', [userId]);
  return { ok: true, pet: d ? d.name : char.pet_key };
}

async function addPetExp(userId, expGain) {
  return transaction(async () => {
    const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char || !char.pet_key) return;
    const row = await get('SELECT level, exp FROM user_pets WHERE user_id = $1 AND pet_key = $2 FOR UPDATE', [userId, char.pet_key]);
    if (!row) return;
    let pexp = row.exp + Math.max(1, Math.floor(expGain * 0.2));
    let pl = row.level;
    while (pl < MAX_LEVEL && pexp >= pl * 60) { pexp -= pl * 60; pl++; }
    if (pl >= MAX_LEVEL) pexp = 0;
    await run('UPDATE user_pets SET level = $1, exp = $2 WHERE user_id = $3 AND pet_key = $4', [pl, pexp, userId, char.pet_key]);
    await run('UPDATE chars SET pet_level = $1, pet_exp = $2 WHERE user_id = $3', [pl, pexp, userId]);
  });
}

async function giveCharm(userId, key) {
  const d = BY_KEY[key];
  if (!d || !d.itemId) return null;
  if (await owns(userId, key)) return null;
  await addItem(userId, d.itemId, 1);
  return seed.ITEMS[d.itemId].name;
}

// Pet charms from field monsters in the listed areas. 0.2% per kill for each
// pet that can drop in that area.
async function monsterDropCharm(userId, areaId, dropMult) {
  for (const d of ALL) {
    if (d.sourceType !== 'drop' || !(d.areas || []).includes(areaId) || await owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, 0.002 * (dropMult || 1))) {
      const name = await giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

async function fateReward(userId, rankIdx, dropMult = 1) {
  const rates = [0.03, 0.03, 0.03, 0.05, 0.08];
  const rate = rates[rankIdx] || 0.03;
  for (const d of ALL) {
    if (d.sourceType !== 'fate' || !(d.fateRanks || []).includes(rankIdx) || await owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, rate * (dropMult || 1))) {
      const name = await giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

async function bossReward(userId, areaId, dropMult = 1) {
  for (const d of ALL) {
    if (d.sourceType !== 'boss' || !(areaId >= d.bossAreas[0] && areaId <= d.bossAreas[1]) || await owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, 0.02 * (dropMult || 1))) {
      const name = await giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

async function dungeonReward(userId, where, dropMult = 1) {
  for (const d of ALL) {
    if (d.sourceType !== 'dungeon' || d.dungeon !== where || await owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, (where === 'boss' ? 0.03 : 0.02) * (dropMult || 1))) {
      const name = await giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

async function dutyReward(userId, mode, dropMult = 1) {
  const out = [];
  for (const d of ALL) {
    if (d.sourceType !== 'raid' || await owns(userId, d.key)) continue;
    const ok = d.raidModes === 'any' || (Array.isArray(d.raidModes) && d.raidModes.includes(mode));
    if (!ok) continue;
    const rate = d.raidModes === 'any' ? 0.03 : 0.05;
    if (Math.random() < Math.min(1, rate * (dropMult || 1))) {
      const name = await giveCharm(userId, d.key);
      if (name) {
        out.push(name);
        await log(userId, `Pet charm found: ${name}. Use it from your Inventory to add the pet.`);
      }
    }
  }
  return out;
}

// Equipped pet finds a Red Starlight Gift Bag after a won field battle.
async function giftDrop(char) {
  const pet = await active(char.user_id, char);
  if (!pet) return null;
  const mult = 1 + ((await bonus(char, 'gift')) + MD.bonusForChar(char, 'gift')) / 100;
  if (Math.random() < Math.min(1, BASE_GIFT_CHANCE * mult)) return pet.name;
  return null;
}

async function useItem(userId, row, itemDef) {
  return transaction(async () => {
    if (itemDef.id === GIFT_ITEM) {
      await removeInvId(userId, row.id, 1);
      await addItem(userId, 'gem', 3);
      await addItem(userId, 'jade', 4);
      const lines = ['You open the Red Starlight Gift Bag. 3 Gems and 4 Spiritstones spill out.'];
      let charm = false;
      if (!await owns(userId, 'starlight')) {
        await addItem(userId, 'pet_starlight', 1);
        charm = true;
        lines.push('You also find a Red Starlight Sprite Charm. Use it from your Inventory to add the pet.');
      } else {
        await addItem(userId, 'gem', 2);
        await addItem(userId, 'jade', 2);
        lines.push('Your Red Starlight Sprite is already with you, so the charm turns into 2 extra Gems and 2 extra Spiritstones.');
      }
      await log(userId, lines.join(' '));
      return { lines, pet: null, charm };
    }
    if (!itemDef.petKey) return { error: 'That item cannot be used.' };
    const d = BY_KEY[itemDef.petKey];
    if (!d) return { error: 'Unknown pet.' };
    if (await owns(userId, d.key)) return { error: 'You already have that pet.' };
    await removeInvId(userId, row.id, 1);
    const g = await grant(userId, d.key, itemDef.name);
    const lines = [`${d.name} joins your pet collection${g.equipped ? ' and is now equipped' : ''}.`];
    await log(userId, lines.join(' '));
    return { lines, pet: d.key };
  });
}

module.exports = {
  ALL, BY_KEY, GIFT_ITEM, BASE_GIFT_CHANCE, MAX_LEVEL,
  def, owns, ownedKeys, active, listFor, bonus, grant, buy, equip, release, addPetExp,
  giveCharm, monsterDropCharm, fateReward, bossReward, dungeonReward, dutyReward, giftDrop, useItem,
};
