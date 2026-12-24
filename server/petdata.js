'use strict';
// All 34 pets. Effects are per 2 pet levels and cap at +25 (or +25%) at pet
// level 50 for +1 effects and pet level 26 for +2 effects. Summoner Precision
// raises the active pet bonus.

const EFFECTS = {
  attack: { per2: 1, desc: '+1 attack per 2 pet levels', max: '+25 attack' },
  exp: { per2: 2, desc: '+2% experience per 2 pet levels', max: '+25%' },
  gold: { per2: 2, desc: '+2% Crowns per 2 pet levels', max: '+25%' },
  drop: { per2: 1, desc: '+1% monster drop rate per 2 pet levels', max: '+25%' },
  jade: { per2: 2, desc: '+2% Spiritstone drop chance per 2 pet levels', max: '+25%' },
  gem: { per2: 2, desc: '+2% gem drop chance per 2 pet levels', max: '+25%' },
  gift: { per2: 2, desc: '+2% Red Starlight Gift Bag chance per 2 pet levels', max: '+25%' },
};

const RAW = [
  // --- Gil Shop (13) -------------------------------------------------------
  { key: 'wolf', name: 'Wolf Pup', effect: 'attack', sourceType: 'gil', price: 10, source: 'Buy for 10 Gil in the Gil Shop or on the Pets page.' },
  { key: 'lamb', name: 'Lamb', effect: 'exp', sourceType: 'gil', price: 10, source: 'Buy for 10 Gil in the Gil Shop or on the Pets page.' },
  { key: 'dragon', name: 'Dragon Hatchling', effect: 'gold', sourceType: 'gil', price: 20, source: 'Buy for 20 Gil in the Gil Shop or on the Pets page.' },
  { key: 'cactling', name: 'Cactling Buddy', effect: 'attack', sourceType: 'gil', price: 15, source: 'Buy for 15 Gil in the Gil Shop or on the Pets page.' },
  { key: 'dodolet', name: 'Dodolet Chick', effect: 'exp', sourceType: 'gil', price: 15, source: 'Buy for 15 Gil in the Gil Shop or on the Pets page.' },
  { key: 'flanling', name: 'Flanling', effect: 'gold', sourceType: 'gil', price: 25, source: 'Buy for 25 Gil in the Gil Shop or on the Pets page.' },
  { key: 'coeurlisk', name: 'Coeurlisk Kitten', effect: 'drop', sourceType: 'gil', price: 40, source: 'Buy for 40 Gil in the Gil Shop or on the Pets page.' },
  { key: 'spriglet', name: 'Spriglet', effect: 'exp', sourceType: 'gil', price: 30, source: 'Buy for 30 Gil in the Gil Shop or on the Pets page.' },
  { key: 'shellkin', name: 'Shellkin', effect: 'gold', sourceType: 'gil', price: 35, source: 'Buy for 35 Gil in the Gil Shop or on the Pets page.' },
  { key: 'cloudfeather', name: 'Cloudfeather', effect: 'drop', sourceType: 'gil', price: 50, source: 'Buy for 50 Gil in the Gil Shop or on the Pets page.' },
  { key: 'wivreling', name: 'Wivreling', effect: 'attack', sourceType: 'gil', price: 45, source: 'Buy for 45 Gil in the Gil Shop or on the Pets page.' },
  { key: 'marshcroak', name: 'Marshcroak', effect: 'jade', sourceType: 'gil', price: 35, source: 'Buy for 35 Gil in the Gil Shop or on the Pets page.' },
  { key: 'lanternkin', name: 'Lanternkin', effect: 'gift', sourceType: 'gil', price: 80, source: 'Buy for 80 Gil in the Gil Shop or on the Pets page.' },

  // --- Monster drops (8) ---------------------------------------------------
  { key: 'mossback', name: 'Mossback Tortoise', effect: 'gold', sourceType: 'drop', areas: [1, 2], source: 'Monster drop in Green Meadows or Whispering Woods.' },
  { key: 'squirrel', name: 'Thicket Squirrel', effect: 'exp', sourceType: 'drop', areas: [1, 2, 3], source: 'Monster drop in Green Meadows, Whispering Woods or Goblin Caves.' },
  { key: 'moth', name: 'Lantern Moth', effect: 'jade', sourceType: 'drop', areas: [4, 5, 6], source: 'Monster drop in Riverside Ruins, Ashen Wastes or Frozen Pass.' },
  { key: 'ashhound', name: 'Ash Hound', effect: 'attack', sourceType: 'drop', areas: [5, 6, 7], source: 'Monster drop in Ashen Wastes, Frozen Pass or Sunken Temple.' },
  { key: 'coralcrab', name: 'Coral Crab', effect: 'gem', sourceType: 'drop', areas: [7, 8, 9], source: 'Monster drop in Sunken Temple, Bandit Hold or Mossy Highlands.' },
  { key: 'hawk', name: 'Highland Hawk', effect: 'drop', sourceType: 'drop', areas: [9, 10, 11, 12], source: 'Monster drop in Mossy Highlands, Blighted Marsh, Crystal Caverns or Dragon\'s Spine.' },
  { key: 'riftwisp', name: 'Rift Wisp', effect: 'gift', sourceType: 'drop', areas: [13, 14, 15], source: 'Monster drop in Shadowed Keep, Emberforge or Void Rift.' },
  { key: 'astralowl', name: 'Astral Owl', effect: 'drop', sourceType: 'drop', areas: [16, 17, 18], source: 'Monster drop in Celestial Spire, Abyssal Depths or Eternity\'s End.' },

  // --- FATEs (4) -----------------------------------------------------------
  { key: 'foal', name: 'Meadow Foal', effect: 'exp', sourceType: 'fate', fateRanks: [0, 1], source: 'Chance reward from Easy or Normal FATE clears.' },
  { key: 'falcon', name: 'Gale Falcon', effect: 'drop', sourceType: 'fate', fateRanks: [2], source: 'Chance reward from Hard FATE clears.' },
  { key: 'ray', name: 'Tempest Ray', effect: 'gem', sourceType: 'fate', fateRanks: [3], source: 'Chance reward from Very Hard FATE clears.' },
  { key: 'colt', name: 'Comet Colt', effect: 'gift', sourceType: 'fate', fateRanks: [4], source: 'Chance reward from Extreme FATE clears.' },

  // --- Area bosses (3) -----------------------------------------------------
  { key: 'lion', name: 'Ashmane Lion', effect: 'attack', sourceType: 'boss', bossAreas: [1, 6], source: 'Chance drop from area bosses in areas 1 to 6.' },
  { key: 'tide', name: 'Tide Serpent', effect: 'drop', sourceType: 'boss', bossAreas: [7, 12], source: 'Chance drop from area bosses in areas 7 to 12.' },
  { key: 'voidling', name: 'Void Stalker', effect: 'gift', sourceType: 'boss', bossAreas: [13, 18], source: 'Chance drop from area bosses in areas 13 to 18.' },

  // --- Dungeons (2) --------------------------------------------------------
  { key: 'cryptbat', name: 'Crypt Bat', effect: 'gem', sourceType: 'dungeon', dungeon: 'boss', source: 'Chance drop from dungeon bosses.' },
  { key: 'mimic', name: 'Mimic Pup', effect: 'drop', sourceType: 'dungeon', dungeon: 'chest', source: 'Chance from dungeon chests.' },

  // --- Raids and duties (2) ------------------------------------------------
  { key: 'dutydrake', name: 'Duty Drake', effect: 'exp', sourceType: 'raid', raidModes: 'any', source: 'Chance reward from any duty clear (Normal, Trial, Savage, Ultimate, Alliance or Chaotic).' },
  { key: 'wyrmling', name: 'Savage Wyrmling', effect: 'drop', sourceType: 'raid', raidModes: ['savage', 'ultimate', 'chaotic'], source: 'Chance reward from Savage, Ultimate or Chaotic duty clears.' },

  // --- Grand Company (1) ---------------------------------------------------
  { key: 'mastiff', name: 'Company Mastiff', effect: 'gold', sourceType: 'gc', source: 'Buy from any Grand Company quartermaster for 3,000 seals. Needs Sergeant rank.' },

  // --- Red Starlight Gift Bag (1) ------------------------------------------
  { key: 'starlight', name: 'Red Starlight Sprite', effect: 'gift', sourceType: 'gift', source: 'Use the Red Starlight Sprite Charm from a Red Starlight Gift Bag, found by your equipped pet.' },
];

// Secret pet sources. Only RavenKnight can see how to get these pets.
const HIDDEN_PET_KEYS = new Set([
  'moth', 'ashhound', 'coralcrab', 'hawk', 'riftwisp', 'astralowl',
  'falcon', 'ray', 'colt', 'lion', 'tide', 'voidling',
  'cryptbat', 'mimic', 'dutydrake', 'wyrmling',
]);

const PETS = RAW.map(p => ({
  ...p,
  itemId: p.sourceType === 'gil' ? null : `pet_${p.key}`,
  effectText: EFFECTS[p.effect].desc,
  maxText: EFFECTS[p.effect].max,
  per2: EFFECTS[p.effect].per2,
  hiddenSource: HIDDEN_PET_KEYS.has(p.key),
}));

module.exports = { EFFECTS, PETS, HIDDEN_PET_KEYS };
