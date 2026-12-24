'use strict';
// 324 mounts. Every mount has a rarity, passive bonuses and a source.
// Mounts with hiddenSource keep their source secret from everyone except RavenKnight.

const RARITIES = {
  common:    { name: 'Common',    color: '#b7c0c8', min: 1,  max: 3 },
  uncommon:  { name: 'Uncommon',  color: '#7fd48c', min: 3,  max: 6 },
  rare:      { name: 'Rare',      color: '#62b6ff', min: 6,  max: 10 },
  highrare:  { name: 'High Rare', color: '#b784ff', min: 9,  max: 14 },
  epic:      { name: 'Epic',      color: '#ff9f45', min: 13, max: 20 },
  legendary: { name: 'Legendary', color: '#ffd166', min: 20, max: 30 },
  mythic:    { name: 'Mythic',    color: '#ff6b8b', min: 30, max: 42 },
  celestial: { name: 'Celestial', color: '#9feaff', min: 50, max: 100 },
};
const RARITY_ORDER = ['common', 'uncommon', 'rare', 'highrare', 'epic', 'legendary', 'mythic', 'celestial'];

const EFFECTS = {
  attack:  { name: 'Attack',        text: (v) => `+${v}% attack power` },
  defense: { name: 'Defence',       text: (v) => `+${v}% defence and magic defence` },
  health:  { name: 'Vitality',      text: (v) => `+${v}% maximum health` },
  crit:    { name: 'Critical Hit',  text: (v) => `+${v}% critical hit chance` },
  exp:     { name: 'Experience',    text: (v) => `+${v}% experience from field monsters` },
  gold:    { name: 'Crowns',        text: (v) => `+${v}% Crowns from field monsters` },
  drop:    { name: 'Drop Rate',     text: (v) => `+${v}% field monster drop rate` },
  gem:     { name: 'Gem Luck',      text: (v) => `+${v}% gem drop chance in field battles` },
  jade:    { name: 'Spiritstone Luck', text: (v) => `+${v}% Spiritstone drop chance in field battles` },
  boss:    { name: 'Boss Slayer',   text: (v) => `+${v}% damage to bosses` },
  seals:   { name: 'Seal Hunter',   text: (v) => `+${v}% Company Seals from field kills` },
  gift:    { name: 'Starlight Luck', text: (v) => `+${v}% Red Starlight Gift Bag chance` },
};
const EFFECT_KEYS = Object.keys(EFFECTS);

const GC_RANKS = [
  'Recruit', 'Outrider', 'Scout', 'Sentry', 'Sergeant', 'Senior Sergeant',
  'Watch Sergeant', 'Banner Sergeant', 'Lieutenant', 'First Lieutenant', 'Captain', 'Commander',
];
const GC_COMPANIES = {
  tidewatch: 'Tidewatch Concord',
  ashfall: 'Ashfall Legion',
  thornwood: 'Thornwood Wardens',
};

const AREA_NAMES = [
  'Green Meadows', 'Whispering Woods', 'Goblin Caves', 'Riverside Ruins', 'Ashen Wastes', 'Frozen Pass',
  'Sunken Temple', 'Bandit Hold', 'Mossy Highlands', 'Blighted Marsh', 'Crystal Caverns', "Dragon's Spine",
  'Shadowed Keep', 'Emberforge', 'Void Rift', 'Celestial Spire', 'Abyssal Depths', "Eternity's End",
];

// The 18 legacy raid mounts. Areas 2, 5 and 7 keep their Grand Company names.
const LEGACY_NAMES = {
  1: 'Meadow Warden', 2: 'Elder Treant', 3: 'Goblin Chieftain', 4: 'Sunken Knight',
  5: 'Cinder Titan', 6: 'Frost Giant', 7: 'Storm-Eye', 8: 'Bandit Lord', 9: 'Skyward Roc',
  10: 'Bog Queen', 11: 'Prismatic Wyrm', 12: 'Elder Drake', 13: 'Lord of Ash',
  14: 'Emberforge Colossus', 15: 'The Devourer', 16: 'Celestial Arbiter',
  17: 'Abyss Sovereign', 18: 'The Endless One',
};
const LEGACY_GC = { 2: 'thornwood', 5: 'ashfall', 7: 'tidewatch' };

const PREFIXES = [
  'Dawn', 'Dusk', 'Astral', 'Ember', 'Frost', 'Storm', 'Verdant', 'Sable', 'Gilded', 'Silver',
  'Crimson', 'Azure', 'Ivory', 'Obsidian', 'Lunar', 'Solar', 'Radiant', 'Umbral', 'Tidal', 'Cinder',
  'Glacier', 'Tempest', 'Thorn', 'Mystic', 'Spectral', 'Iron', 'Jade', 'Amber', 'Violet', 'Scarlet',
  'Cloud', 'Abyssal', 'Aurelian', 'Hallowed', 'Wandering', 'Royal', 'Ancient', 'Blazing', 'Silent', 'Thunder',
  'Celestine', 'Opaline', 'Runic', 'Sunken', 'Howling', 'Molten', 'Fabled', 'Moonlit',
];
const NOUNS = [
  'Charger', 'Drake', 'Griffin', 'Skywhale', 'Behemoth', 'Hippogryph', 'Direwolf', 'Lion', 'Panther', 'Bear',
  'Falcon', 'Owl', 'Serpent', 'Wyvern', 'Tortoise', 'Crab', 'Fox', 'Stag', 'Ram', 'Boar',
  'Carbuncle', 'Golem', 'Automaton', 'Skiff', 'Cloudray', 'Whale', 'Raptor', 'Hound', 'Strider', 'Dreadnought',
  'Runewalker', 'Wardrake', 'Prowler', 'Longneck', 'Tunneler', 'Skyfin',
];

const usedNames = new Set(['Bahamut']);
let nameCursor = 0;
function nextName() {
  for (let tries = 0; tries < 20000; tries++) {
    const n = nameCursor++;
    const p = PREFIXES[n % PREFIXES.length];
    const q = NOUNS[(n * 7 + Math.floor(n / PREFIXES.length) * 5) % NOUNS.length];
    const name = `${p} ${q}`;
    if (!usedNames.has(name)) { usedNames.add(name); return name; }
  }
  throw new Error('Mount names are exhausted.');
}

const repeat = (value, count) => Array.from({ length: count }, () => value);
let seq = 0;
function makeEffects(rarity, order) {
  const range = RARITIES[rarity];
  const rIdx = RARITY_ORDER.indexOf(rarity);
  const s = order == null ? seq : order;
  const key = EFFECT_KEYS[(s * 5 + rIdx * 2) % EFFECT_KEYS.length];
  const value = range.min + ((s * 3 + rIdx) % (range.max - range.min + 1));
  const out = [{ key, value }];
  if (['highrare', 'epic', 'legendary', 'mythic'].includes(rarity)) {
    const key2 = EFFECT_KEYS[(s * 5 + rIdx * 2 + 5) % EFFECT_KEYS.length];
    if (key2 !== key) out.push({ key: key2, value: Math.max(1, Math.round(value * 0.45)) });
  }
  return out;
}
function effectText(effects) {
  return effects.map(e => EFFECTS[e.key].text(e.value)).join(', ');
}

const MOUNTS = [];
const BY_KEY = {};

function addMount(def) {
  const itemName = def.itemName || `${def.displayName} Whistle`;
  const full = Object.assign({}, def, {
    itemId: def.key,
    name: itemName,
    itemName,
    rarityName: RARITIES[def.rarity].name,
    rarityColor: RARITIES[def.rarity].color,
    effectText: effectText(def.effects),
    hiddenSource: !!def.hiddenSource,
  });
  MOUNTS.push(full);
  BY_KEY[full.key] = full;
  return full;
}

// --- 1 to 18: legacy raid mounts (one per area) ------------------------------
for (let area = 1; area <= 18; area++) {
  const rarity = area <= 6 ? 'uncommon' : area <= 12 ? 'rare' : 'highrare';
  const gc = LEGACY_GC[area];
  const raidText = `Savage floor 4, Ultimate or Chaotic raid clear in ${AREA_NAMES[area - 1]}.`;
  addMount({
    key: `mount_${area}`, displayName: LEGACY_NAMES[area], rarity,
    effects: makeEffects(rarity, seq++),
    sourceType: 'raid', legacy: true, area, raidModes: ['savage', 'ultimate', 'chaotic'],
    hiddenSource: false,
    source: gc ? `${GC_COMPANIES[gc]} quartermaster (5,000 seals, First Lieutenant) or ${raidText}` : `Guaranteed mount from a ${raidText}`,
    gcLegacyCompany: gc || null,
  });
}

// --- Next 36: new Grand Company mounts (12 per company) ---------------------
let keyNum = 19;
const gcRarities = repeat('uncommon', 5).concat(repeat('rare', 4), repeat('highrare', 2), ['epic']);
const gcRanks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 11];
const gcCosts = [2000, 3000, 4500, 6000, 8000, 10000, 13000, 16000, 20000, 25000, 32000, 40000];
for (const company of ['tidewatch', 'ashfall', 'thornwood']) {
  for (let i = 0; i < 12; i++) {
    const rarity = gcRarities[i];
    addMount({
      key: `mount_${keyNum++}`, displayName: nextName(), rarity,
      effects: makeEffects(rarity, seq++),
      sourceType: 'gc', gcCompany: company, price: gcCosts[i], rankReq: gcRanks[i],
      hiddenSource: false,
      source: `Buy from the ${GC_COMPANIES[company]} quartermaster for ${gcCosts[i]} Company Seals. Needs ${GC_RANKS[gcRanks[i]]} rank.`,
    });
  }
}

// --- 76: difficult raid drops (Savage, Ultimate and Chaotic) ----------------
const raidModesLabels = { savage: 'Savage', ultimate: 'Ultimate', chaotic: 'Chaotic' };
const raidBase = { rare: 0.022, highrare: 0.016, epic: 0.010, legendary: 0.005, mythic: 0.002 };
const raidPlan = [
  ...repeat('rare', 8), ...repeat('highrare', 10), ...repeat('epic', 8),
  ...repeat('highrare', 4), ...repeat('epic', 12), ...repeat('legendary', 8), ...repeat('mythic', 2),
  ...repeat('epic', 6), ...repeat('legendary', 12), ...repeat('mythic', 6),
];
for (let i = 0; i < raidPlan.length; i++) {
  const rarity = raidPlan[i];
  const modes = i < 26 ? ['savage', 'ultimate', 'chaotic'] : i < 52 ? ['ultimate', 'chaotic'] : ['ultimate'];
  const area = (i % 18) + 1;
  const factor = 0.8 + ((seq * 7) % 5) * 0.1;
  const chance = Math.round(raidBase[rarity] * factor * 10000) / 10000;
  addMount({
    key: `mount_${keyNum++}`, displayName: nextName(), rarity,
    effects: makeEffects(rarity, seq++),
    sourceType: 'raid', area, raidModes: modes, chance,
    hiddenSource: i >= 16,
    source: `Chance drop from ${modes.map(x => raidModesLabels[x]).join(', ')} duties in ${AREA_NAMES[area - 1]}.`,
  });
}

// --- 86: field monster drops ------------------------------------------------
const fieldBase = { common: 0.012, uncommon: 0.007, rare: 0.0035, highrare: 0.0018, epic: 0.0008 };
const fieldPlan = [
  ...repeat('common', 30), ...repeat('uncommon', 28), ...repeat('rare', 16),
  ...repeat('highrare', 8), ...repeat('epic', 4),
];
for (let i = 0; i < fieldPlan.length; i++) {
  const rarity = fieldPlan[i];
  const area = (i % 18) + 1;
  const factor = 0.85 + ((seq * 3) % 4) * 0.1;
  const chance = Math.round(fieldBase[rarity] * factor * 100000) / 100000;
  addMount({
    key: `mount_${keyNum++}`, displayName: nextName(), rarity,
    effects: makeEffects(rarity, seq++),
    sourceType: 'drop', area, chance,
    hiddenSource: i >= 18,
    source: `Monster drop in ${AREA_NAMES[area - 1]}.`,
  });
}

// --- 49: extremely rare low drops -------------------------------------------
const rareBase = { highrare: 0.0005, epic: 0.0003, legendary: 0.00015, mythic: 0.00006 };
const rarePlan = [
  ...repeat('highrare', 16), ...repeat('epic', 16), ...repeat('legendary', 12), ...repeat('mythic', 5),
];
for (let i = 0; i < rarePlan.length; i++) {
  const rarity = rarePlan[i];
  const area = (i % 18) + 1;
  const factor = 0.8 + ((seq * 3) % 5) * 0.1;
  const chance = Math.round(rareBase[rarity] * factor * 1000000) / 1000000;
  addMount({
    key: `mount_${keyNum++}`, displayName: nextName(), rarity,
    effects: makeEffects(rarity, seq++),
    sourceType: 'rareDrop', area, chance,
    hiddenSource: true,
    source: `Extremely rare monster drop in ${AREA_NAMES[area - 1]}.`,
  });
}

// --- 22: guild stable mounts (bought with Guild Credits) --------------------
const stablePlan = [
  ...repeat('rare', 8), ...repeat('highrare', 6), ...repeat('epic', 4), ...repeat('legendary', 3), ...repeat('mythic', 1),
];
for (let i = 0; i < stablePlan.length; i++) {
  const rarity = stablePlan[i];
  const cost = Math.round((4000 + i * 2200) / 500) * 500;
  const guildRank = Math.min(20, 1 + Math.floor(i * 0.65));
  addMount({
    key: `mount_${keyNum++}`, displayName: nextName(), rarity,
    effects: makeEffects(rarity, seq++),
    sourceType: 'guildStable', cost, guildRank,
    hiddenSource: false,
    source: `Buy from your guild's stable in the Shrine tab for ${cost.toLocaleString('en-GB')} Guild Credits. Needs guild rank ${guildRank}.`,
  });
}

// --- 36: guild Shrine boss drops (secret) -----------------------------------
const shrineBase = { rare: 0.025, highrare: 0.015, epic: 0.007, legendary: 0.003, mythic: 0.001 };
const shrinePlan = [
  ...repeat('rare', 10), ...repeat('highrare', 10), ...repeat('epic', 8),
  ...repeat('legendary', 5), ...repeat('mythic', 3),
];
for (let i = 0; i < shrinePlan.length; i++) {
  const rarity = shrinePlan[i];
  const factor = 0.8 + ((seq * 3) % 4) * 0.1;
  const chance = Math.round(shrineBase[rarity] * factor * 10000) / 10000;
  addMount({
    key: `mount_${keyNum++}`, displayName: nextName(), rarity,
    effects: makeEffects(rarity, seq++),
    sourceType: 'guildShrine', chance,
    hiddenSource: true,
    source: 'Chance reward to fighters who help defeat the guild boss at the Guild Shrine.',
  });
}

// --- 1 special Celestial mount: Bahamut -------------------------------------
const BAHAMUT_EFFECTS = [
  { key: 'attack', value: 50 }, { key: 'defense', value: 50 }, { key: 'health', value: 50 },
  { key: 'crit', value: 12 }, { key: 'exp', value: 100 }, { key: 'gold', value: 100 },
  { key: 'drop', value: 75 }, { key: 'gem', value: 75 }, { key: 'jade', value: 75 },
  { key: 'boss', value: 100 }, { key: 'seals', value: 100 }, { key: 'gift', value: 100 },
];
addMount({
  key: 'mount_bahamut', itemName: 'Bahamut', displayName: 'Bahamut', rarity: 'celestial',
  effects: BAHAMUT_EFFECTS, sourceType: 'owner', exclusive: true, hiddenSource: true,
  source: 'Owner gift. Only RavenKnight can own and ride Bahamut.',
});

if (MOUNTS.length < 320) throw new Error(`Expected at least 320 mounts, got ${MOUNTS.length}.`);

function itemDefs() {
  const out = {};
  for (const m of MOUNTS) {
    out[m.key] = {
      id: m.key, name: m.name, kind: 'mount', price: 0,
      rarityName: m.rarityName, rarity: m.rarity, displayName: m.displayName,
      exclusive: !!m.exclusive, hiddenSource: !!m.hiddenSource,
      desc: `${m.rarityName} mount. ${m.effectText}.`,
    };
  }
  return out;
}

function bonusesOf(mountKey) {
  const m = BY_KEY[mountKey];
  const out = {};
  if (!m) return out;
  for (const e of m.effects) out[e.key] = (out[e.key] || 0) + e.value;
  return out;
}
function bonusesForChar(char) {
  return char && char.mount ? bonusesOf(char.mount) : {};
}
function bonusForChar(char, key) {
  return bonusesForChar(char)[key] || 0;
}
function displayNameFor(mountKey) {
  const m = BY_KEY[mountKey];
  return m ? m.displayName : '';
}

module.exports = {
  RARITIES, RARITY_ORDER, EFFECTS, MOUNTS, BY_KEY, GC_RANKS, GC_COMPANIES, AREA_NAMES,
  BAHAMUT_KEY: 'mount_bahamut', BAHAMUT_EFFECTS,
  itemDefs, effectText, bonusesOf, bonusesForChar, bonusForChar, displayNameFor,
};
