'use strict';
// Title catalog for Aurelith XVI: Echoes of the Astral Tide. It holds every title already in the game plus
// 212 new titles. Every title belongs to one section, has one rarity and has
// its own colour. Mythic titles are the rarest and get a special effect.

const { CLASSES } = require('./classes');

const RARITIES = [
  { key: 'common', label: 'Common', order: 0 },
  { key: 'uncommon', label: 'Uncommon', order: 1 },
  { key: 'rare', label: 'Rare', order: 2 },
  { key: 'epic', label: 'Epic', order: 3 },
  { key: 'legendary', label: 'Legendary', order: 4 },
  { key: 'mythic', label: 'Mythic', order: 5, effect: 'mythic' },
];
const RARITY = Object.fromEntries(RARITIES.map(r => [r.key, r]));

const SECTIONS = [
  { key: 'story', label: 'Story Titles', note: 'Titles earned from The Sundered Oath story saga.' },
  { key: 'quest', label: 'Quest Titles', note: 'Titles earned by finishing normal quests. Some quest titles have hidden requirements.' },
  { key: 'raid', label: 'Raid and Trial Titles', note: 'Titles from duties in Raids, Trials, Duty Finder and parties.' },
  { key: 'class', label: 'Class Titles', note: 'Titles for reaching level 300 with a class.' },
  { key: 'dungeon', label: 'Dungeon Titles', note: 'Titles from dungeon maps and their bosses, including a few hidden ones.' },
  { key: 'fate', label: 'FATE Titles', note: 'Titles from clearing FATEs, including Hard and Extreme FATEs.' },
  { key: 'company', label: 'Grand Company Titles', note: 'Titles from Grand Company rank, seals and service to your order.' },
  { key: 'guild', label: 'Guild Titles', note: 'Titles from guild level and guild leadership.' },
  { key: 'profession', label: 'Profession Titles', note: 'Titles from gathering and crafting professions.' },
  { key: 'relic', label: 'Relic Titles', note: 'Titles from the eight stages of the relic weapon quest.' },
  { key: 'collection', label: 'Collection Titles', note: 'Titles from the Mounts and Pets collections.' },
  { key: 'hunt', label: 'Hunt Titles', note: 'Titles from monsters slain, character level and area bosses.' },
  { key: 'exploration', label: 'Exploration Titles', note: 'Titles from visiting the lands of Aurelith XVI: Echoes of the Astral Tide.' },
  { key: 'casino', label: 'Casino Titles', note: 'Titles from wins in the Casino.' },
  { key: 'peerage', label: 'The Gilded Peerage', note: 'Nobility titles from real-money support in the Gil Shop. Approved payments count. The highest rank opens at $2,000 in total approved payments.' },
  { key: 'hidden', label: 'Hidden Titles', note: 'Titles with hidden requirements. The way to earn them is not shown.' },
  { key: 'staff', label: 'Staff Titles', note: 'Titles tied to staff roles. They are set by role and can be equipped by players with that role.' },
];

function C(name, req, rarity) { return { name, req, rarity }; }
function Q(n, rarity) { return { type: 'quests', count: n }; }
function K(n, rarity) { return { type: 'kills', count: n }; }

const DEFS = [
  {
    section: 'story', existing: true, items: [
      C('Star-Touched', { type: 'story', chapter: 3 }, 'rare'),
      C('Starfall Witness', { type: 'story', chapter: 7 }, 'rare'),
      C('Ironbane', { type: 'story', chapter: 15 }, 'rare'),
      C('Skyfire Bearer', { type: 'story', chapter: 21 }, 'epic'),
      C('Serpentbreaker', { type: 'story', chapter: 30 }, 'epic'),
      C('Shadowbane', { type: 'story', chapter: 39 }, 'epic'),
      C('Voidwarden', { type: 'story', chapter: 45 }, 'legendary'),
      C('Astral Guardian', { type: 'story', chapter: 48 }, 'legendary'),
      C('Abyssal Light', { type: 'story', chapter: 51 }, 'legendary'),
      C('Starward Legend', { type: 'story', chapter: 53 }, 'mythic'),
    ],
  },
  {
    section: 'quest', items: [
      C('Fresh Contract', Q(10), 'common'),
      C('Odd-Job Expert', Q(25), 'common'),
      C('Coin and Errand', Q(50), 'common'),
      C('Hundred Quests', Q(100), 'uncommon'),
      C('Reliable Hand', Q(250), 'uncommon'),
      C('Questbound', Q(500), 'uncommon'),
      C('Thousand Deeds', Q(1000), 'rare'),
      C('Pathwalker', Q(2500), 'rare'),
      C('Errand Ascendant', Q(5000), 'epic'),
      C('Myriad Tasks', Q(10000), 'epic'),
      C('Legend of Labor', Q(25000), 'legendary'),
      C('Imperishable Toil', Q(50000), 'legendary'),
      C('Century of Quests', Q(100000), 'legendary'),
      C('Endless Errands', Q(250000), 'mythic'),
      C('The Last Errand', Q(500000), 'mythic'),
      { ...C('Lucky Thirteenth', Q(13), 'uncommon'), secret: true },
      { ...C('Seventy-Seven Signs', Q(77), 'rare'), secret: true },
      { ...C('Triple Hundred Whim', Q(333), 'rare'), secret: true },
      { ...C('Jackpot Errand', Q(777), 'epic'), secret: true },
      { ...C('Siege of Errands', Q(1337), 'epic'), secret: true },
      { ...C('Twin Paths', Q(2222), 'rare'), secret: true },
      { ...C('Fourfold Fortune', Q(4444), 'epic'), secret: true },
      { ...C('Lucky Sevenfold', Q(7777), 'legendary'), secret: true },
      { ...C('Counting Stars', Q(12345), 'epic'), secret: true },
      { ...C('No Rest for the Bold', Q(20000), 'legendary'), secret: true },
      { ...C('The Unlisted Task', Q(77777), 'mythic'), secret: true },
    ],
  },
  {
    section: 'raid', items: [
      C('Duty Novice', { type: 'duty', mode: 'normal', count: 10 }, 'common'),
      C('Duty Regular', { type: 'duty', mode: 'normal', count: 50 }, 'common'),
      C('Duty Devoted', { type: 'duty', mode: 'normal', count: 100 }, 'uncommon'),
      C('Vault Runner', { type: 'duty', mode: 'normal', count: 250 }, 'rare'),
      C('Reliquary Raider', { type: 'duty', mode: 'normal', count: 500 }, 'epic'),
      C('Sanctum Stalwart', { type: 'duty', mode: 'normal', count: 1000 }, 'legendary'),
      C('Savage Aspirant', { type: 'duty', mode: 'savage', count: 1 }, 'uncommon'),
      C('Savage Breaker', { type: 'duty', mode: 'savage', count: 10 }, 'rare'),
      C('Savage Sovereign', { type: 'duty', mode: 'savage', count: 50 }, 'epic'),
      C('Crucible Conqueror', { type: 'duty', mode: 'savage', count: 100 }, 'legendary'),
      C('Ultimate Echo', { type: 'duty', mode: 'ultimate', count: 5 }, 'epic'),
      C('Reborn in Fire', { type: 'duty', mode: 'ultimate', count: 10 }, 'legendary'),
      C('Worldbreaker', { type: 'duty', mode: 'ultimate', count: 25 }, 'mythic'),
      C('Alliance Scout', { type: 'duty', mode: 'alliance', count: 1 }, 'common'),
      C('Court Visitor', { type: 'duty', mode: 'alliance', count: 10 }, 'uncommon'),
      C('Alliance Champion', { type: 'duty', mode: 'alliance', count: 50 }, 'rare'),
      C('Crown of Courts', { type: 'duty', mode: 'alliance', count: 100 }, 'epic'),
      C('Chaos Toucher', { type: 'duty', mode: 'chaotic', count: 1 }, 'uncommon'),
      C('Unbound', { type: 'duty', mode: 'chaotic', count: 10 }, 'rare'),
      C('Chaos Incarnate', { type: 'duty', mode: 'chaotic', count: 50 }, 'epic'),
      C('Trial Taker', { type: 'duty', mode: 'trial', count: 1 }, 'common'),
      C('Echo Hunter', { type: 'duty', mode: 'trial', count: 25 }, 'uncommon'),
      C('Extreme Exponent', { type: 'duty', mode: 'trial', count: 100 }, 'epic'),
      C('Warden of Every Road', { type: 'dutyAreas', count: 18 }, 'legendary'),
      { ...C('Legend', { type: 'duty', mode: 'ultimate', count: 1 }, 'mythic'), existing: true },
    ],
  },
  {
    section: 'class', items: [
      C('Arena Blade', { type: 'class', cls: 'Gladiator', level: 300 }, 'epic'),
      C('Bloody Axe', { type: 'class', cls: 'Marauder', level: 300 }, 'epic'),
      C('Oathshield', { type: 'class', cls: 'Paladin', level: 300 }, 'epic'),
      C('Raging Fell', { type: 'class', cls: 'Warrior', level: 300 }, 'epic'),
      C('Abyss Edge', { type: 'class', cls: 'Dark Knight', level: 300 }, 'epic'),
      C('Lionheart Gunner', { type: 'class', cls: 'Gunbreaker', level: 300 }, 'epic'),
      C('Elemental Voice', { type: 'class', cls: 'Conjurer', level: 300 }, 'epic'),
      C('Pale Healer', { type: 'class', cls: 'White Mage', level: 300 }, 'epic'),
      C('Tome Strategist', { type: 'class', cls: 'Scholar', level: 300 }, 'epic'),
      C('Star Reader', { type: 'class', cls: 'Astrologian', level: 300 }, 'epic'),
      C('Prism Medic', { type: 'class', cls: 'Sage', level: 300 }, 'epic'),
      C('Iron Fist', { type: 'class', cls: 'Pugilist', level: 300 }, 'epic'),
      C('Lance of Dawn', { type: 'class', cls: 'Lancer', level: 300 }, 'epic'),
      C('Shadow Step', { type: 'class', cls: 'Rogue', level: 300 }, 'epic'),
      C('Twin Fists', { type: 'class', cls: 'Monk', level: 300 }, 'epic'),
      C('Sky Piercer', { type: 'class', cls: 'Dragoon', level: 300 }, 'epic'),
      C('Mist Walker', { type: 'class', cls: 'Ninja', level: 300 }, 'epic'),
      C('Blade of Honor', { type: 'class', cls: 'Samurai', level: 300 }, 'epic'),
      C('Soul Reaper', { type: 'class', cls: 'Reaper', level: 300 }, 'epic'),
      C('Twin Fang', { type: 'class', cls: 'Viper', level: 300 }, 'epic'),
      C('Hawk Eye', { type: 'class', cls: 'Archer', level: 300 }, 'epic'),
      C('Battle Ballad', { type: 'class', cls: 'Bard', level: 300 }, 'epic'),
      C('Gunwright', { type: 'class', cls: 'Machinist', level: 300 }, 'epic'),
      C('Crimson Dancer', { type: 'class', cls: 'Dancer', level: 300 }, 'epic'),
      C('Ember Caster', { type: 'class', cls: 'Thaumaturge', level: 300 }, 'epic'),
      C('Rune Caller', { type: 'class', cls: 'Arcanist', level: 300 }, 'epic'),
      C('Meteor Sage', { type: 'class', cls: 'Black Mage', level: 300 }, 'epic'),
      C('Egi Master', { type: 'class', cls: 'Summoner', level: 300 }, 'epic'),
      C('Crimson Fencer', { type: 'class', cls: 'Red Mage', level: 300 }, 'epic'),
      C('Living Canvas', { type: 'class', cls: 'Pictomancer', level: 300 }, 'epic'),
    ],
  },
  {
    section: 'dungeon', items: [
      C('Map Reader', { type: 'dungeon', count: 1 }, 'common'),
      C('Dungeon Delver', { type: 'dungeon', count: 5 }, 'common'),
      C('Cartographer\'s Bane', { type: 'dungeon', count: 10 }, 'uncommon'),
      C('Hall Sweeper', { type: 'dungeon', count: 25 }, 'uncommon'),
      C('Depth Seeker', { type: 'dungeon', count: 50 }, 'rare'),
      C('Map Master', { type: 'dungeon', count: 100 }, 'rare'),
      C('Labyrinth Lord', { type: 'dungeon', count: 250 }, 'epic'),
      C('Underworld Regular', { type: 'dungeon', count: 500 }, 'epic'),
      C('Dungeon Legend', { type: 'dungeon', count: 1000 }, 'legendary'),
      { ...C('Unlucky Floor', { type: 'dungeon', count: 13 }, 'uncommon'), secret: true },
      { ...C('Room 77', { type: 'dungeon', count: 77 }, 'rare'), secret: true },
      { ...C('Basement Monarch', { type: 'dungeon', count: 333 }, 'epic'), secret: true },
    ],
  },
  {
    section: 'fate', items: [
      C('FATE Walker', { type: 'fate', count: 1 }, 'common'),
      C('FATE Friend', { type: 'fate', count: 10 }, 'common'),
      C('FATE Chaser', { type: 'fate', count: 50 }, 'uncommon'),
      C('FATE Hunter', { type: 'fate', count: 100 }, 'rare'),
      C('FATE Stalwart', { type: 'fate', count: 250 }, 'epic'),
      C('FATE Breaker', { type: 'fate', count: 500 }, 'epic'),
      C('FATE Incarnate', { type: 'fate', count: 1000 }, 'legendary'),
      C('Hard Road', { type: 'fateHard', count: 25 }, 'rare'),
      C('Tempest Tamer', { type: 'fateHard', count: 100 }, 'epic'),
      { ...C('Lucky Fate', { type: 'fate', count: 777 }, 'epic'), secret: true },
    ],
  },
  {
    section: 'company', items: [
      C('Order Recruit', { type: 'gcRank', rank: 1 }, 'common'),
      C('Company Scout', { type: 'gcRank', rank: 2 }, 'common'),
      C('Company Sergeant', { type: 'gcRank', rank: 4 }, 'uncommon'),
      C('Banner Bearer', { type: 'gcRank', rank: 6 }, 'rare'),
      C('Order Lieutenant', { type: 'gcRank', rank: 8 }, 'rare'),
      C('Order Captain', { type: 'gcRank', rank: 10 }, 'epic'),
      C('Tidewatch Admiral', { type: 'gcCompanyRank', company: 'tidewatch', rank: 10 }, 'legendary'),
      C('Ashfall Marshal', { type: 'gcCompanyRank', company: 'ashfall', rank: 10 }, 'legendary'),
      C('Thornwood High Warden', { type: 'gcCompanyRank', company: 'thornwood', rank: 10 }, 'legendary'),
      C('Seal Collector', { type: 'gcSeals', seals: 10000 }, 'uncommon'),
      C('Seal Sovereign', { type: 'gcSeals', seals: 50000 }, 'epic'),
      C('Seal Eternal', { type: 'gcSeals', seals: 90000 }, 'legendary'),
      { ...C('Grand Champion', { type: 'gcRank', rank: 11 }, 'legendary'), existing: true },
    ],
  },
  {
    section: 'guild', items: [
      C('Free Company Recruit', { type: 'guildLevel', level: 1 }, 'common'),
      C('Company Stalwart', { type: 'guildLevel', level: 5 }, 'uncommon'),
      C('Banner of the Guild', { type: 'guildLevel', level: 10 }, 'uncommon'),
      C('Guild Vanguard', { type: 'guildLevel', level: 15 }, 'rare'),
      C('Guild Pillar', { type: 'guildLevel', level: 20 }, 'rare'),
      C('Guild Paragon', { type: 'guildLevel', level: 25 }, 'epic'),
      C('Guild Ascendant', { type: 'guildLevel', level: 30 }, 'legendary'),
      C('Guild Founder', { type: 'guildLeader', level: 10 }, 'rare'),
      { ...C('Seventh Banner', { type: 'guildLevel', level: 7 }, 'rare'), secret: true },
      { ...C('Crown of the Free Company', { type: 'guildLeader', level: 30 }, 'mythic'), secret: true },
    ],
  },
  {
    section: 'profession', items: [
      C('Apprentice Gatherer', { type: 'profAnyGather', level: 10 }, 'common'),
      C('Deep Miner', { type: 'profLevel', prof: 'miner', level: 30 }, 'uncommon'),
      C('Green Thumb', { type: 'profLevel', prof: 'botanist', level: 30 }, 'uncommon'),
      C('Patient Angler', { type: 'profLevel', prof: 'fisher', level: 30 }, 'uncommon'),
      C('Journeyman Crafter', { type: 'profAnyCraft', level: 30 }, 'uncommon'),
      C('Master Blacksmith', { type: 'profLevel', prof: 'blacksmith', level: 50 }, 'rare'),
      C('Master Armorer', { type: 'profLevel', prof: 'armorer', level: 50 }, 'rare'),
      C('Master Goldsmith', { type: 'profLevel', prof: 'goldsmith', level: 50 }, 'rare'),
      C('Master Alchemist', { type: 'profLevel', prof: 'alchemist', level: 50 }, 'rare'),
      C('Grand Artisan', { type: 'profAll', level: 50 }, 'legendary'),
    ],
  },
  {
    section: 'relic', items: [
      C('Warden\'s Bond', { type: 'relicStage', stage: 1 }, 'uncommon'),
      C('Zenith Forged', { type: 'relicStage', stage: 2 }, 'rare'),
      C('Atma Awakened', { type: 'relicStage', stage: 3 }, 'rare'),
      C('Animus Tempered', { type: 'relicStage', stage: 4 }, 'epic'),
      C('Novus Starlight', { type: 'relicStage', stage: 5 }, 'epic'),
      C('Nexus Sovereign', { type: 'relicStage', stage: 6 }, 'legendary'),
      C('Zodiac Chosen', { type: 'relicStage', stage: 7 }, 'legendary'),
      C('Zeta Eternal', { type: 'relicStage', stage: 8 }, 'mythic'),
    ],
  },
  {
    section: 'collection', items: [
      C('Stable Hand', { type: 'mounts', count: 5 }, 'common'),
      C('Mount Collector', { type: 'mounts', count: 25 }, 'common'),
      C('Beast Tamer', { type: 'mounts', count: 50 }, 'uncommon'),
      C('Skyborne Collector', { type: 'mounts', count: 100 }, 'rare'),
      C('Legend of the Saddle', { type: 'mounts', count: 200 }, 'epic'),
      C('Mount Sovereign', { type: 'mounts', count: 300 }, 'legendary'),
      C('Pet Keeper', { type: 'pets', count: 5 }, 'common'),
      C('Familiar Friend', { type: 'pets', count: 10 }, 'common'),
      C('Charm Collector', { type: 'pets', count: 15 }, 'uncommon'),
      C('Menagerie Curator', { type: 'pets', count: 25 }, 'rare'),
      C('Familiar Master', { type: 'pets', count: 34 }, 'epic'),
      { ...C('Celestial Bond', { type: 'hasItem', itemId: 'mount_bahamut' }, 'mythic'), secret: true },
    ],
  },
  {
    section: 'hunt', items: [
      C('Monster Hunter', K(100), 'common'),
      C('Field Hand', K(500), 'common'),
      C('Slayer', K(1000), 'uncommon'),
      C('Beast Bane', K(5000), 'uncommon'),
      C('Monster Marshal', K(10000), 'rare'),
      C('Slaughterer', K(25000), 'rare'),
      C('Dread Hunter', K(50000), 'epic'),
      C('Hundred Thousand Blades', K(100000), 'epic'),
      C('Apex Predator', K(250000), 'legendary'),
      C('Uncrowned Slayer', K(500000), 'legendary'),
      C('Endless Hunt', K(1000000), 'mythic'),
      C('Seasoned Adventurer', { type: 'level', level: 50 }, 'common'),
      C('Veteran', { type: 'level', level: 100 }, 'uncommon'),
      C('Elite', { type: 'level', level: 300 }, 'rare'),
      C('Champion', { type: 'level', level: 600 }, 'epic'),
      C('Paragon', { type: 'level', level: 1000 }, 'legendary'),
      C('Boss Breaker', { type: 'bosses', count: 10 }, 'uncommon'),
      C('Titan Toppler', { type: 'bosses', count: 50 }, 'epic'),
    ],
  },
  {
    section: 'exploration', items: [
      C('Wanderer', { type: 'areas', count: 5 }, 'common'),
      C('Pathfinder', { type: 'areas', count: 10 }, 'uncommon'),
      C('World Walker', { type: 'areas', count: 18 }, 'epic'),
    ],
  },
  {
    section: 'casino', items: [
      C('Lucky Streak', { type: 'casinoWins', count: 10 }, 'common'),
      C('House Breaker', { type: 'casinoWins', count: 100 }, 'rare'),
      C('Casino Legend', { type: 'casinoWins', count: 1000 }, 'legendary'),
    ],
  },
  {
    section: 'peerage', items: [
      C('Squire', { type: 'spend', amount: 1 }, 'common'),
      C('Ser', { type: 'spend', amount: 5 }, 'common'),
      C('Temple Knight', { type: 'spend', amount: 7 }, 'common'),
      C('Baronet', { type: 'spend', amount: 10 }, 'common'),
      C('Castellan', { type: 'spend', amount: 15 }, 'uncommon'),
      C('Baron', { type: 'spend', amount: 25 }, 'uncommon'),
      C('Seneschal', { type: 'spend', amount: 35 }, 'uncommon'),
      C('Viscount', { type: 'spend', amount: 50 }, 'uncommon'),
      C('Burgrave', { type: 'spend', amount: 75 }, 'rare'),
      C('Count', { type: 'spend', amount: 100 }, 'rare'),
      C('Landgrave', { type: 'spend', amount: 175 }, 'rare'),
      C('Marquis', { type: 'spend', amount: 250 }, 'rare'),
      C('Elector', { type: 'spend', amount: 375 }, 'epic'),
      C('Margrave', { type: 'spend', amount: 500 }, 'epic'),
      C('Legatus', { type: 'spend', amount: 625 }, 'epic'),
      C('Duke', { type: 'spend', amount: 750 }, 'epic'),
      C('Lord Commander', { type: 'spend', amount: 875 }, 'legendary'),
      C('Archduke', { type: 'spend', amount: 1000 }, 'legendary'),
      C('Lord Speaker', { type: 'spend', amount: 1125 }, 'legendary'),
      C('Grand Duke', { type: 'spend', amount: 1250 }, 'legendary'),
      C('Knight of the Round', { type: 'spend', amount: 1375 }, 'legendary'),
      C('Prince', { type: 'spend', amount: 1500 }, 'legendary'),
      C('Sovereign', { type: 'spend', amount: 1750 }, 'legendary'),
      C('Emperor', { type: 'spend', amount: 2000 }, 'mythic'),
    ],
  },
  {
    section: 'hidden', items: [
      { ...C('Whim of the Wind', K(13), 'common'), secret: true },
      { ...C('The Long Watch', K(1000), 'uncommon'), secret: true },
      { ...C('A Stranger\'s Luck', Q(77), 'rare'), secret: true },
      { ...C('Second Sunrise', { type: 'fate', count: 10 }, 'common'), secret: true },
      { ...C('Hidden Path', { type: 'dungeon', count: 25 }, 'rare'), secret: true },
      { ...C('The Quiet Oath', { type: 'guildLevel', level: 7 }, 'rare'), secret: true },
      { ...C('Ashen Secret', { type: 'gcRank', rank: 6 }, 'rare'), secret: true },
      { ...C('Unspoken Name', { type: 'profAnyCraft', level: 50 }, 'epic'), secret: true },
      { ...C('Star in the Dark', { type: 'story', chapter: 48 }, 'epic'), secret: true },
      { ...C('The Last Secret', { type: 'combo', all: [Q(500), { type: 'fate', count: 50 }, { type: 'duty', mode: 'savage', count: 10 }, { type: 'bosses', count: 10 }] }, 'mythic'), secret: true },
    ],
  },
  {
    section: 'staff', existing: true, items: [
      C('Lead Game Master', { type: 'role', roles: ['owner'] }, 'mythic'),
      C('Shadow Monarch', { type: 'role', roles: ['owner'] }, 'mythic'),
      C('Administrator', { type: 'role', roles: ['admin'] }, 'legendary'),
      C('Community Manager', { type: 'role', roles: ['community'] }, 'legendary'),
      C('Moderator', { type: 'role', roles: ['moderator'] }, 'epic'),
      C('Player Support', { type: 'role', roles: ['support'] }, 'rare'),
    ],
  },
];

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    return Math.round(255 * c).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const CATALOG = [];
for (const group of DEFS) {
  for (const item of group.items) {
    CATALOG.push({
      name: item.name,
      section: group.section,
      rarity: item.rarity,
      req: item.req,
      secret: !!item.secret,
      existing: !!(item.existing || group.existing),
      id: slug(item.name),
    });
  }
}

// Give every title its own colour. No two titles share a colour.
const usedColors = new Set();
const usedIds = new Set();
const usedNames = new Set();
for (let i = 0; i < CATALOG.length; i++) {
  const t = CATALOG[i];
  if (usedNames.has(t.name.toLowerCase())) throw new Error(`Duplicate title name: ${t.name}`);
  if (usedIds.has(t.id)) throw new Error(`Duplicate title id: ${t.id}`);
  usedNames.add(t.name.toLowerCase());
  usedIds.add(t.id);
  const sat = t.rarity === 'common' ? 42 : t.rarity === 'uncommon' ? 55 : t.rarity === 'rare' ? 68 : t.rarity === 'epic' ? 80 : t.rarity === 'legendary' ? 90 : 100;
  const light = t.rarity === 'common' ? 68 : t.rarity === 'uncommon' ? 71 : t.rarity === 'rare' ? 70 : t.rarity === 'epic' ? 72 : t.rarity === 'legendary' ? 74 : 78;
  let hue = (i * 137.508 + 19) % 360;
  let color = hslToHex(hue, sat, light);
  let guard = 0;
  while (usedColors.has(color) && guard < 720) {
    hue = (hue + 0.61) % 360;
    color = hslToHex(hue, sat, light);
    guard++;
  }
  usedColors.add(color);
  t.color = color;
  t.color2 = hslToHex((hue + 22) % 360, 100, 88);
  t.rarityLabel = RARITY[t.rarity].label;
  t.rarityOrder = RARITY[t.rarity].order;
  t.effect = RARITY[t.rarity].effect || null;
}

const BY_ID = Object.fromEntries(CATALOG.map(t => [t.id, t]));
const BY_NAME = Object.fromEntries(CATALOG.map(t => [t.name, t]));
const NEW_COUNT = CATALOG.filter(t => !t.existing).length;
const EXISTING_COUNT = CATALOG.filter(t => t.existing).length;

if (CATALOG.length !== 230) throw new Error(`Title catalog must have 230 entries, got ${CATALOG.length}`);
if (NEW_COUNT !== 212) throw new Error(`Title catalog must have 212 new titles, got ${NEW_COUNT}`);
if (usedColors.size !== CATALOG.length) throw new Error('Title colours must be unique');
if (CLASSES.length !== 30) throw new Error(`Class title list expects 30 classes, got ${CLASSES.length}`);

module.exports = {
  TITLES: CATALOG, BY_ID, BY_NAME, SECTIONS, RARITIES, RARITY,
  NEW_COUNT, EXISTING_COUNT, TOTAL: CATALOG.length,
};
