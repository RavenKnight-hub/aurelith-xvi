'use strict';
// Classes and jobs. Each one sets a party role: Tank, Healer or DPS.
const CLASSES = [
  { name: 'Gladiator', role: 'Tank' },
  { name: 'Marauder', role: 'Tank' },
  { name: 'Paladin', role: 'Tank' },
  { name: 'Warrior', role: 'Tank' },
  { name: 'Dark Knight', role: 'Tank' },
  { name: 'Gunbreaker', role: 'Tank' },
  { name: 'Conjurer', role: 'Healer' },
  { name: 'White Mage', role: 'Healer' },
  { name: 'Scholar', role: 'Healer' },
  { name: 'Astrologian', role: 'Healer' },
  { name: 'Sage', role: 'Healer' },
  { name: 'Pugilist', role: 'DPS' },
  { name: 'Lancer', role: 'DPS' },
  { name: 'Rogue', role: 'DPS' },
  { name: 'Monk', role: 'DPS' },
  { name: 'Dragoon', role: 'DPS' },
  { name: 'Ninja', role: 'DPS' },
  { name: 'Samurai', role: 'DPS' },
  { name: 'Reaper', role: 'DPS' },
  { name: 'Viper', role: 'DPS' },
  { name: 'Archer', role: 'DPS' },
  { name: 'Bard', role: 'DPS' },
  { name: 'Machinist', role: 'DPS' },
  { name: 'Dancer', role: 'DPS' },
  { name: 'Thaumaturge', role: 'DPS' },
  { name: 'Arcanist', role: 'DPS' },
  { name: 'Black Mage', role: 'DPS' },
  { name: 'Summoner', role: 'DPS' },
  { name: 'Red Mage', role: 'DPS' },
  { name: 'Pictomancer', role: 'DPS' },
];

// Magic classes use Intelligence for damage. All others use Strength.
const MAGIC_CLASSES = new Set([
  'Conjurer', 'White Mage', 'Scholar', 'Astrologian', 'Sage',
  'Thaumaturge', 'Arcanist', 'Black Mage', 'Summoner', 'Red Mage', 'Pictomancer', 'Necromancer',
]);

const OWNER_CLASS = 'Necromancer';
const DEFAULT_CLASS = 'Gladiator';
const CLASS_BY_NAME = Object.fromEntries(CLASSES.map(c => [c.name, c]));

function classInfo(name) {
  if (name === OWNER_CLASS) return { name: OWNER_CLASS, role: 'DPS', magic: true };
  const c = CLASS_BY_NAME[name] || CLASS_BY_NAME[DEFAULT_CLASS];
  return { ...c, magic: MAGIC_CLASSES.has(c.name) };
}

module.exports = { CLASSES, OWNER_CLASS, DEFAULT_CLASS, classInfo };
