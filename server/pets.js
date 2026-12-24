'use strict';
// Pet collection, equipped effects and pet drops.
const { db, getChar, addItem, removeInvId, log, now } = require('./db');
const seed = require('./seed');
const MD = require('./mountdata');
const { isKeeper } = require('./mounts');
const { PETS: ALL } = require('./petdata');
const HIDDEN_SOURCE_TEXT = 'Source hidden. Only RavenKnight can see how to get it.';
function sourceView(p, keeper) {
  return p.hiddenSource && !keeper ? HIDDEN_SOURCE_TEXT : p.source;
}

const BY_KEY = Object.fromEntries(ALL.map(p => [p.key, p]));
const MAX_LEVEL = 300;
const GIFT_ITEM = 'red_starlight_gift_bag';
const BASE_GIFT_CHANCE = 0.01;

// Older characters hold one pet on the chars row. Move it into the collection.
function migrateLegacy() {
  for (const c of db.prepare('SELECT user_id, pet_key, pet_level, pet_exp FROM chars WHERE pet_key IS NOT NULL').all()) {
    if (!BY_KEY[c.pet_key]) continue;
    db.prepare('INSERT OR IGNORE INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES (?,?,?,?,?,?)')
      .run(c.user_id, c.pet_key, Math.max(1, c.pet_level || 1), c.pet_exp || 0, now(), 'Existing pet');
  }
}
migrateLegacy();

function def(key) { return BY_KEY[key] || null; }

function owns(userId, key) {
  return !!db.prepare('SELECT 1 FROM user_pets WHERE user_id = ? AND pet_key = ?').get(userId, key);
}

function ownedKeys(userId) {
  return db.prepare('SELECT pet_key FROM user_pets WHERE user_id = ? ORDER BY acquired').all(userId).map(r => r.pet_key);
}

function active(userId, charArg) {
  const char = charArg || getChar(userId);
  if (!char || !char.pet_key) return null;
  const d = BY_KEY[char.pet_key];
  if (!d) return null;
  const row = db.prepare('SELECT level, exp FROM user_pets WHERE user_id = ? AND pet_key = ?').get(userId, char.pet_key);
  const level = row ? row.level : Math.max(1, char.pet_level || 1);
  const exp = row ? row.exp : (char.pet_exp || 0);
  const keeper = isKeeper(userId);
  const masked = !!d.hiddenSource && !keeper;
  return {
    key: d.key, name: d.name, level, exp, need: level * 60,
    effect: d.effect, effectText: d.effectText, source: sourceView(d, keeper), sourceType: masked ? 'secret' : d.sourceType,
    hiddenSource: !!d.hiddenSource, keeper,
  };
}

function listFor(userId) {
  const owned = new Set(ownedKeys(userId));
  const keeper = isKeeper(userId);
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
function bonus(char, effectKey, perLevel) {
  if (!char || !char.pet_key) return 0;
  const d = BY_KEY[char.pet_key];
  if (!d || d.effect !== effectKey) return 0;
  const per = perLevel != null ? perLevel : d.per2;
  const row = db.prepare('SELECT level FROM user_pets WHERE user_id = ? AND pet_key = ?').get(char.user_id, char.pet_key);
  const level = row ? row.level : Math.max(1, char.pet_level || 1);
  const base = Math.min(25, Math.floor(level / 2) * per);
  const B = require('./boosts');
  return Math.round(base * (1 + B.pct(char, 'summoner') / 100));
}

function grant(userId, key, sourceLabel) {
  const d = BY_KEY[key];
  if (!d) return { error: 'Unknown pet.' };
  if (owns(userId, key)) return { ok: true, added: false, equipped: false, def: d };
  const char = getChar(userId);
  db.prepare('INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES (?,?,1,0,?,?)')
    .run(userId, key, now(), sourceLabel || '');
  const equipped = !char.pet_key;
  if (equipped) db.prepare('UPDATE chars SET pet_key = ?, pet_level = 1, pet_exp = 0 WHERE user_id = ?').run(key, userId);
  require('./titles').check(userId);
  return { ok: true, added: true, equipped, def: d };
}

function buy(userId, key) {
  const d = BY_KEY[key];
  if (!d) return { error: 'Unknown pet.' };
  if (d.sourceType !== 'gil') return { error: 'That pet does not come from the Gil Shop.' };
  if (owns(userId, key)) return { error: 'You already have that pet.' };
  const char = getChar(userId);
  if (char.tokens < d.price) return { error: 'You do not have enough Gil.' };
  db.prepare('UPDATE chars SET tokens = tokens - ? WHERE user_id = ?').run(d.price, userId);
  const g = grant(userId, key, 'Gil Shop');
  return { ok: true, pet: d.name, equipped: g.equipped };
}

function equip(userId, key) {
  const d = BY_KEY[key];
  if (!d) return { error: 'Unknown pet.' };
  const row = db.prepare('SELECT level, exp FROM user_pets WHERE user_id = ? AND pet_key = ?').get(userId, key);
  if (!row) return { error: 'You do not have that pet yet.' };
  db.prepare('UPDATE chars SET pet_key = ?, pet_level = ?, pet_exp = ? WHERE user_id = ?').run(key, row.level, row.exp, userId);
  return { ok: true, pet: d.name };
}

function release(userId) {
  const char = getChar(userId);
  if (!char || !char.pet_key) return { error: 'You have no active pet.' };
  const d = BY_KEY[char.pet_key];
  db.prepare('DELETE FROM user_pets WHERE user_id = ? AND pet_key = ?').run(userId, char.pet_key);
  db.prepare('UPDATE chars SET pet_key = NULL, pet_level = 1, pet_exp = 0 WHERE user_id = ?').run(userId);
  return { ok: true, pet: d ? d.name : char.pet_key };
}

function addPetExp(userId, expGain) {
  const char = getChar(userId);
  if (!char || !char.pet_key) return;
  const row = db.prepare('SELECT level, exp FROM user_pets WHERE user_id = ? AND pet_key = ?').get(userId, char.pet_key);
  if (!row) return;
  let pexp = row.exp + Math.max(1, Math.floor(expGain * 0.2));
  let pl = row.level;
  while (pl < MAX_LEVEL && pexp >= pl * 60) { pexp -= pl * 60; pl++; }
  if (pl >= MAX_LEVEL) pexp = 0;
  db.prepare('UPDATE user_pets SET level = ?, exp = ? WHERE user_id = ? AND pet_key = ?').run(pl, pexp, userId, char.pet_key);
  db.prepare('UPDATE chars SET pet_level = ?, pet_exp = ? WHERE user_id = ?').run(pl, pexp, userId);
}

function giveCharm(userId, key) {
  const d = BY_KEY[key];
  if (!d || !d.itemId) return null;
  if (owns(userId, key)) return null;
  addItem(userId, d.itemId, 1);
  return seed.ITEMS[d.itemId].name;
}

// Pet charms from field monsters in the listed areas. 0.2% per kill for each
// pet that can drop in that area.
function monsterDropCharm(userId, areaId, dropMult) {
  for (const d of ALL) {
    if (d.sourceType !== 'drop' || !(d.areas || []).includes(areaId) || owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, 0.002 * (dropMult || 1))) {
      const name = giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

function fateReward(userId, rankIdx, dropMult = 1) {
  const rates = [0.03, 0.03, 0.03, 0.05, 0.08];
  const rate = rates[rankIdx] || 0.03;
  for (const d of ALL) {
    if (d.sourceType !== 'fate' || !(d.fateRanks || []).includes(rankIdx) || owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, rate * (dropMult || 1))) {
      const name = giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

function bossReward(userId, areaId, dropMult = 1) {
  for (const d of ALL) {
    if (d.sourceType !== 'boss' || !(areaId >= d.bossAreas[0] && areaId <= d.bossAreas[1]) || owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, 0.02 * (dropMult || 1))) {
      const name = giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

function dungeonReward(userId, where, dropMult = 1) {
  for (const d of ALL) {
    if (d.sourceType !== 'dungeon' || d.dungeon !== where || owns(userId, d.key)) continue;
    if (Math.random() < Math.min(1, (where === 'boss' ? 0.03 : 0.02) * (dropMult || 1))) {
      const name = giveCharm(userId, d.key);
      if (name) return name;
    }
  }
  return null;
}

function dutyReward(userId, mode, dropMult = 1) {
  const out = [];
  for (const d of ALL) {
    if (d.sourceType !== 'raid' || owns(userId, d.key)) continue;
    const ok = d.raidModes === 'any' || (Array.isArray(d.raidModes) && d.raidModes.includes(mode));
    if (!ok) continue;
    const rate = d.raidModes === 'any' ? 0.03 : 0.05;
    if (Math.random() < Math.min(1, rate * (dropMult || 1))) {
      const name = giveCharm(userId, d.key);
      if (name) {
        out.push(name);
        log(userId, `Pet charm found: ${name}. Use it from your Inventory to add the pet.`);
      }
    }
  }
  return out;
}

// Equipped pet finds a Red Starlight Gift Bag after a won field battle.
function giftDrop(char) {
  const pet = active(char.user_id, char);
  if (!pet) return null;
  const mult = 1 + (bonus(char, 'gift') + MD.bonusForChar(char, 'gift')) / 100;
  if (Math.random() < Math.min(1, BASE_GIFT_CHANCE * mult)) return pet.name;
  return null;
}

function useItem(userId, row, itemDef) {
  if (itemDef.id === GIFT_ITEM) {
    removeInvId(userId, row.id, 1);
    addItem(userId, 'gem', 3);
    addItem(userId, 'jade', 4);
    const lines = ['You open the Red Starlight Gift Bag. 3 Gems and 4 Spiritstones spill out.'];
    let charm = false;
    if (!owns(userId, 'starlight')) {
      addItem(userId, 'pet_starlight', 1);
      charm = true;
      lines.push('You also find a Red Starlight Sprite Charm. Use it from your Inventory to add the pet.');
    } else {
      addItem(userId, 'gem', 2);
      addItem(userId, 'jade', 2);
      lines.push('Your Red Starlight Sprite is already with you, so the charm turns into 2 extra Gems and 2 extra Spiritstones.');
    }
    log(userId, lines.join(' '));
    return { lines, pet: null, charm };
  }
  if (!itemDef.petKey) return { error: 'That item cannot be used.' };
  const d = BY_KEY[itemDef.petKey];
  if (!d) return { error: 'Unknown pet.' };
  if (owns(userId, d.key)) return { error: 'You already have that pet.' };
  removeInvId(userId, row.id, 1);
  const g = grant(userId, d.key, itemDef.name);
  const lines = [`${d.name} joins your pet collection${g.equipped ? ' and is now equipped' : ''}.`];
  log(userId, lines.join(' '));
  return { lines, pet: d.key };
}

module.exports = {
  ALL, BY_KEY, GIFT_ITEM, BASE_GIFT_CHANCE, MAX_LEVEL,
  def, owns, ownedKeys, active, listFor, bonus, grant, buy, equip, release, addPetExp,
  giveCharm, monsterDropCharm, fateReward, bossReward, dungeonReward, dutyReward, giftDrop, useItem,
};
