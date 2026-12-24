'use strict';
/**
 * The 100 dungeon maps. Every map owns a rarity, a size, a boss and a look.
 */

// Eight rarity tiers. The palette and decoration key give each tier its own look.
const RARITIES = [
  {
    key: 'common', name: 'Common', index: 0, from: 1, to: 20, stat: 1.00, reward: 1.0,
    bossHp: 5.0, bossAtk: 1.05, dp: 30, decor: 'cracks',
    palette: { paper: '#f2ebd8', floor: '#fbf6e8', ink: '#2a2823', rock: '#8a8371', accent: '#a9791c', alert: '#9b2c22' },
  },
  {
    key: 'uncommon', name: 'Uncommon', index: 1, from: 21, to: 35, stat: 1.08, reward: 1.4,
    bossHp: 5.6, bossAtk: 1.12, dp: 70, decor: 'moss',
    palette: { paper: '#e4ecd6', floor: '#f4f8e9', ink: '#21301f', rock: '#6d7f5c', accent: '#3f7f34', alert: '#8f2f24' },
  },
  {
    key: 'rare', name: 'Rare', index: 2, from: 36, to: 50, stat: 1.18, reward: 2.0,
    bossHp: 6.3, bossAtk: 1.20, dp: 140, decor: 'water',
    palette: { paper: '#dbe8f2', floor: '#f0f7fc', ink: '#1c2c3b', rock: '#587a94', accent: '#2a6ba8', alert: '#a12a2a' },
  },
  {
    key: 'epic', name: 'Epic', index: 3, from: 51, to: 64, stat: 1.30, reward: 2.9,
    bossHp: 7.2, bossAtk: 1.30, dp: 260, decor: 'runes',
    palette: { paper: '#e6dcf2', floor: '#f7f1fd', ink: '#2b1e3e', rock: '#7a6596', accent: '#7338ab', alert: '#b02562' },
  },
  {
    key: 'legendary', name: 'Legendary', index: 4, from: 65, to: 77, stat: 1.45, reward: 4.2,
    bossHp: 8.2, bossAtk: 1.42, dp: 450, decor: 'embers',
    palette: { paper: '#f4e6cc', floor: '#fdf5e3', ink: '#3a2a12', rock: '#a3803f', accent: '#c07a12', alert: '#b03018' },
  },
  {
    key: 'mythic', name: 'Mythic', index: 5, from: 78, to: 88, stat: 1.62, reward: 6.0,
    bossHp: 9.4, bossAtk: 1.56, dp: 750, decor: 'bones',
    palette: { paper: '#f0dcdd', floor: '#fdf0f0', ink: '#391519', rock: '#97464e', accent: '#a81f2c', alert: '#c41818' },
  },
  {
    key: 'ancient', name: 'Ancient', index: 6, from: 89, to: 96, stat: 1.82, reward: 8.5,
    bossHp: 10.8, bossAtk: 1.72, dp: 1200, decor: 'gears',
    palette: { paper: '#d8e6df', floor: '#eef7f1', ink: '#172a26', rock: '#4d7969', accent: '#a8761f', alert: '#9a2a20' },
  },
  {
    key: 'celestial', name: 'Celestial', index: 7, from: 97, to: 100, stat: 2.05, reward: 12.0,
    bossHp: 12.5, bossAtk: 1.90, dp: 2000, decor: 'stars',
    palette: { paper: '#e4e5f6', floor: '#f7f7ff', ink: '#191c48', rock: '#6f74b3', accent: '#c49a22', alert: '#b02548' },
  },
];

const RARITY_BY_KEY = Object.fromEntries(RARITIES.map(r => [r.key, r]));

const MAP_NAMES = [
  // Common (1-20)
  'Weathered Crypt', 'Mossy Cellar', 'Old Watchpost', 'Collapsed Mine', 'Damp Sewers',
  'Ruined Chapel', 'Bramble Hollow', 'Forgotten Barrow', 'Lantern Warren', 'Flooded Storeroom',
  'Dusty Granary', 'Stone Kennels', 'Broken Aqueduct', 'Gravewood Hut', 'Ratkin Burrow',
  'Ash-Stained Kiln', 'Sleeping Barracks', 'Hollow Oak Vault', 'Pebble Grotto', 'Rusted Cistern',
  // Uncommon (21-35)
  'Whispering Catacomb', 'Gloomcap Grotto', 'Ivy-Choked Cloister', 'Sunken Shrine', 'Howling Tunnels',
  'Emberglass Forge', 'Thornmail Stockade', 'Moonlit Ossuary', "Serpent's Coil", 'Frostbitten Cellar',
  "Smuggler's Landing", 'Bramble Labyrinth', 'Drowned Bell Tower', 'Cinderwatch Keep', 'Murmuring Wells',
  // Rare (36-50)
  'Sapphire Undercroft', "Stormcaller's Spire", 'Gilded Mausoleum', 'Obsidian Larder', 'The Weeping Vault',
  'Manticore Pits', 'Silvervein Galleries', 'Wraithlight Cloister', 'Coralbone Grotto', 'Clockwork Sanctum',
  'Nightglass Conservatory', 'Ironroot Bastion', 'Sunken Cathedral', 'Venomweb Hollow', 'Wyrmling Hatchery',
  // Epic (51-64)
  'Violet Obsidian Rift', 'The Shattered Athenaeum', 'Dreadmoss Labyrinth', 'Astral Menagerie', 'Bloodmoon Reliquary',
  'Crystalheart Foundry', 'Stormforged Citadel', 'The Hollow Crown', "Necromancer's Folly", "Leviathan's Ribcage",
  'Prismshadow Maze', 'Emberwrought Tomb', 'The Pale Menagerie', 'Duskfang Sanctum',
  // Legendary (65-77)
  'Dragonfire Sanctum', 'The Everburning Kiln', "Titan's Fallen Hall", 'Celestial Armory', 'The Starving Abyss',
  'Gilded Hydra Vault', 'Phoenix Ash Cloister', 'The Unbroken Seal', "Stormking's Aerie", 'Voidmarrow Tunnels',
  'The Moonlit Inquisition', "Seraph's Fallen Choir", "King's Bane Bastille",
  // Mythic (78-88)
  'The Devouring Dark', 'Ragnarok Cellar', 'The Silent Throne', 'Abyssal Crown Vault', "Chronomancer's Prison",
  "The World-Eater's Den", 'Obsidian Apocalypse', 'Riftborn Menagerie', 'The Last Labyrinth', 'Doomhollow', 'The Screaming Gate',
  // Ancient (89-96)
  'The First Vault', 'Tongue of the World', 'The Eternity Engine', 'Godshade Necropolis', 'The Timeworn Sepulchre',
  "Leviathan's Final Rest", 'The Unmade Citadel', 'Throne of Forgotten Kings',
  // Celestial (97-100)
  'The Astral Zenith', 'Halo of the Fallen Star', 'The Firmament Breach', "Eternity's Heart",
];

const BOSS_PREFIX = ['Dread', 'Elder', 'Cursed', 'Ancient', 'Iron', 'Sundered', 'Pale', 'Infernal', 'Silent', 'Void'];
const BOSS_SUFFIX = ['Warden', 'Tyrant', 'Colossus', 'Revenant', 'Behemoth', 'Lich', 'Wyrm', 'Golem', 'Stalker', 'Monarch'];
const MOB_ADJ = ['Crypt', 'Gloom', 'Cinder', 'Rot', 'Moss', 'Dread', 'Rime', 'Shade', 'Stone', 'Ember'];
const MOB_NOUN = ['Spawn', 'Crawler', 'Wight', 'Hound', 'Fiend', 'Horror', 'Stalker', 'Brute', 'Thrall', 'Revenant'];
const ELEMENTS = ['earth', 'fire', 'water', 'wind', 'ice', 'lightning'];

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rarityFor(n) {
  return RARITIES.find(r => n >= r.from && n <= r.to) || RARITIES[0];
}

const MAPS = MAP_NAMES.map((name, i) => {
  const n = i + 1;
  const rarity = rarityFor(n);
  const rng = mulberry32(0x9e3779b1 ^ Math.imul(n, 2654435761));
  const baseRooms = 50 + ((n - 1) * 950) / 99;
  const jitter = (n === 1 || n === 100) ? 0 : (rng() - 0.5) * baseRooms * 0.10;
  const rooms = Math.max(50, Math.min(1000, Math.round(baseRooms + jitter)));
  const level = Math.round(5 + ((n - 1) * 295) / 99);
  const bossLevel = level + 3 + rarity.index * 2;
  const element = ELEMENTS[(n * 5) % ELEMENTS.length];
  const prefix = BOSS_PREFIX[Math.floor((n - 1) / 10)];
  const suffix = BOSS_SUFFIX[(n - 1) % 10];
  const mobAdj = MOB_ADJ[(n - 1) % MOB_ADJ.length];
  const mobNoun = MOB_NOUN[(Math.floor((n - 1) / MOB_ADJ.length) + n) % MOB_NOUN.length];
  const costDP = Math.round(rarity.dp * (1 + ((n - rarity.from) * 0.04)));
  const price = 5000 + (n - 1) * 750;
  return {
    n, name, rarity, rooms, level, bossLevel, bossName: `${prefix} ${suffix}`,
    mobName: `${mobAdj} ${mobNoun}`, element,
    maxMobs: Math.max(25, Math.min(100, Math.round(25 + n * 0.75))),
    itemId: `map_${n}`, itemName: `${rarity.name} Map: ${name}`,
    costDP, price,
    desc: `Map ${n}: ${name}. ${rarity.name} rarity. ${rooms} rooms. Monsters are level ${level}. Boss: ${prefix} ${suffix} (level ${bossLevel}).`,
  };
});

const MAP_BY_N = Object.fromEntries(MAPS.map(m => [m.n, m]));

function mapDef(n) { return MAP_BY_N[Number(n)] || null; }
function itemId(n) { return `map_${n}`; }
function buyCost(n) { const d = mapDef(n); return d ? d.costDP : 0; }

module.exports = { MAPS, MAP_BY_N, RARITIES, RARITY_BY_KEY, mapDef, itemId, buyCost, rarityFor, mulberry32 };
