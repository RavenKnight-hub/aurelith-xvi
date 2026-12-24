'use strict';
/**
 * Static game data. Everything the world contains lives here.
 */
const { CLASSES, OWNER_CLASS } = require('./classes');

const AREAS = [
  { id: 1, name: 'Green Meadows', reqLevel: 1, travel: 0, desc: 'Rolling grass and quiet farm tracks where every adventurer starts.' },
  { id: 2, name: 'Whispering Woods', reqLevel: 3, travel: 25, desc: 'Old trees that lean close together. Something moves between them.' },
  { id: 3, name: 'Goblin Caves', reqLevel: 6, travel: 120, desc: 'Damp tunnels lit by stolen lanterns and goblin cook fires.' },
  { id: 4, name: 'Riverside Ruins', reqLevel: 10, travel: 400, desc: 'Broken bridges and drowned halls half sunk in slow brown water.' },
  { id: 5, name: 'Ashen Wastes', reqLevel: 15, travel: 1200, desc: 'Grey dust to the horizon, and heat that never lifts.' },
  { id: 6, name: 'Frozen Pass', reqLevel: 21, travel: 3000, desc: 'A knife of wind between two white cliffs. Bring a cloak.' },
  { id: 7, name: 'Sunken Temple', reqLevel: 28, travel: 7000, desc: 'A temple that went under with its priests still inside.' },
  { id: 8, name: 'Bandit Hold', reqLevel: 35, travel: 15000, desc: 'A stockade of sharpened logs and stolen banners.' },
  { id: 9, name: 'Mossy Highlands', reqLevel: 42, travel: 30000, desc: 'Green terraces of old stone, loud with hawks.' },
  { id: 10, name: 'Blighted Marsh', reqLevel: 50, travel: 60000, desc: 'Water the colour of tea, and a smell you do not forget.' },
  { id: 11, name: 'Crystal Caverns', reqLevel: 60, travel: 120000, desc: 'Light bends strangely here. So does the floor plan.' },
  { id: 12, name: "Dragon's Spine", reqLevel: 72, travel: 250000, desc: 'A ridge of black rock studded with scales the size of doors.' },
  { id: 13, name: 'Shadowed Keep', reqLevel: 85, travel: 500000, desc: 'A fortress whose windows were bricked up from the inside.' },
  { id: 14, name: 'Emberforge', reqLevel: 100, travel: 1000000, desc: 'An endless forge under a mountain, still running with no smiths.' },
  { id: 15, name: 'Void Rift', reqLevel: 120, travel: 2200000, desc: 'A tear in the world that breathes out cold, quiet nothing.' },
  { id: 16, name: 'Celestial Spire', reqLevel: 150, travel: 5000000, desc: 'A tower of pale stone that goes up past the weather.' },
  { id: 17, name: 'Abyssal Depths', reqLevel: 200, travel: 12000000, desc: 'The bottom of an ocean that has no bottom.' },
  { id: 18, name: "Eternity's End", reqLevel: 300, travel: 30000000, desc: 'Where time runs out and the last things wait to be fought.' },
];

// Each area owns 300 levels: area 1 is 1-300, area 2 is 301-600, and so on.
for (const area of AREAS) area.reqLevel = (area.id - 1) * 300 + 1;

// Ten describing words for each area. They give every monster a local flavour.
const AREA_ADJECTIVES = {
  1: ['Verdant', 'Dewy', 'Sunlit', 'Mossy', 'Clover', 'Tame', 'Bright', 'Windblown', 'Bramble', 'Golden'],
  2: ['Whispering', 'Leafy', 'Barkbound', 'Twilight', 'Fern', 'Shadowed', 'Ancient', 'Creeping', 'Hollow', 'Thorned'],
  3: ['Scuttling', 'Cavern', 'Gloom', 'Emberlit', 'Stone', 'Tunnelled', 'Crooked', 'Sooty', 'Rattling', 'Deep'],
  4: ['Drowned', 'River', 'Broken', 'Silt', 'Weathered', 'Flooded', 'Ruined', 'Reed', 'Coldwater', 'Pale'],
  5: ['Ashen', 'Cinder', 'Scorched', 'Dust', 'Ember', 'Cracked', 'Blistered', 'Wasted', 'Smouldering', 'Dry'],
  6: ['Frozen', 'Icebound', 'Snow', 'Glacier', 'Frost', 'Bitter', 'Crystal', 'Hoarfrost', 'Numbing', 'White'],
  7: ['Sunken', 'Coral', 'Drowned', 'Tideworn', 'Abyssal', 'Chanted', 'Pearl', 'Deepwater', 'Hallowed', 'Ancient'],
  8: ['Bandit', 'Raiding', 'Stolen', 'Iron', 'Scarlet', 'Ruffian', 'Bold', 'Cutthroat', 'Drunken', 'Rusted'],
  9: ['Mossy', 'Highland', 'Storm', 'Skybound', 'Cliff', 'Windworn', 'Rugged', 'Heather', 'Cloud', 'Craggy'],
  10: ['Blighted', 'Bog', 'Rot', 'Fen', 'Plague', 'Mire', 'Sickly', 'Murky', 'Reeking', 'Pale'],
  11: ['Crystal', 'Prism', 'Gleaming', 'Shard', 'Refracted', 'Glittering', 'Glass', 'Luminous', 'Faceted', 'Singing'],
  12: ['Draconic', 'Scaled', 'Wyrm', 'Spined', 'Smoking', 'Crag', 'Fire', 'Skyrending', 'Ironhide', 'Thunderous'],
  13: ['Shadowed', 'Cursed', 'Gaunt', 'Hollow', 'Silent', 'Vampiric', 'Grave', 'Sable', 'Mourning', 'Locked'],
  14: ['Molten', 'Forge', 'Magma', 'Iron', 'Slag', 'Blazing', 'Anvil', 'Cinder', 'Hammered', 'Smelting'],
  15: ['Void', 'Rift', 'Null', 'Unmade', 'Starless', 'Writhing', 'Empty', 'Chaos', 'Endless', 'Pale'],
  16: ['Celestial', 'Astral', 'Starborn', 'Aether', 'Hallowed', 'Seraphic', 'Radiant', 'Zenith', 'Cloudpiercing', 'Dawn'],
  17: ['Abyssal', 'Trench', 'Kraken', 'Drowned', 'Bone', 'Darkwater', 'Pressure', 'Ancient', 'Leviathan', 'Cold'],
  18: ['Timeless', 'Eternal', 'Final', 'Unending', 'Chronal', 'Last', 'Voidworn', 'Morrowless', 'Enduring', 'Forgotten'],
};

// Original creature names with the same feel as Final Fantasy XIV monsters.
const CREATURES = [
  'Dodolet', 'Cactling', 'Morboling', 'Ahrimite', 'Coeurlisk', 'Emberbomb', 'Flanling', 'Wivreling', 'Ochling', 'Gobkin',
  'Spriglet', 'Sylphling', 'Paissaling', 'Whiskerfin', 'Shellkin', 'Finfolk', 'Featherkin', 'Scaleborn', 'Ironclad', 'Stormbeak',
  'Webclaw', 'Longneck', 'Cloudfeather', 'Cogling', 'Skyscreamer', 'Marshcroak', 'Ivorytusk', 'Plumebeak', 'Lanternkin', 'Titanhorn',
];

const BOSS_NAMES = {
  1: 'Meadow Warden', 2: 'Elder Treant', 3: 'Goblin Chieftain', 4: 'Sunken Knight',
  5: 'Ash Titan', 6: 'Frost Giant', 7: 'Leviathan Eye', 8: 'Bandit Lord',
  9: 'Skyward Roc', 10: 'Bog Queen', 11: 'Prismatic Wyrm', 12: 'Elder Drake',
  13: 'Lord of Ash', 14: 'Emberforge Colossus', 15: 'The Devourer', 16: 'Celestial Arbiter',
  17: 'Abyss Sovereign', 18: 'The Endless One',
};

// Every area has one element. Mobs and raid bosses in the area attack with it.
const AREA_ELEMENT = {
  1: 'earth', 2: 'wind', 3: 'earth', 4: 'water', 5: 'fire', 6: 'ice',
  7: 'water', 8: 'earth', 9: 'wind', 10: 'water', 11: 'lightning', 12: 'fire',
  13: 'ice', 14: 'fire', 15: 'lightning', 16: 'lightning', 17: 'water', 18: 'ice',
};

// --- Mobs -----------------------------------------------------------------
// Each mob is generated from its area level so the numbers stay consistent.
// Every area has 300 monsters. Later monsters in the list hit harder and pay more.
const MOBS = [];
for (const area of AREAS) {
  const adjectives = AREA_ADJECTIVES[area.id];
  for (let i = 0; i < 300; i++) {
    const group = Math.floor(i / 10);
    const name = `${adjectives[i % 10]} ${CREATURES[(group + area.id) % CREATURES.length]}`;
    const level = (area.id - 1) * 300 + i + 1;
    const growth = 1 + i * 0.002;
    MOBS.push({
      id: `${area.id}_${i + 1}`,
      name,
      areaId: area.id,
      element: AREA_ELEMENT[area.id] || 'earth',
      magic: i % 4 === 0,
      level,
      health: Math.round((18 + level * 17) * growth),
      attack: Math.round((5 + level * 3.1) * growth),
      defence: Math.round((1 + level * 2.1) * growth),
      accuracy: Math.round((4 + level * 1.4) * (1 + i * 0.0006)),
      evasion: Math.round((2 + level * 1.1) * (1 + i * 0.0006)),
      exp: Math.floor(level * 5 * 1.3 * growth),
      gold: Math.floor(level * 2 * 1.3 * growth),
    });
  }
}

// --- Gear -----------------------------------------------------------------
const SLOTS = [
  { key: 'weapon', name: 'Sword', power: 1.0, base: 'weapon' },
  { key: 'shield', name: 'Shield', power: 0.62, base: 'armour' },
  { key: 'helmet', name: 'Helm', power: 0.55, base: 'armour' },
  { key: 'body', name: 'Plate', power: 0.78, base: 'armour' },
  { key: 'legs', name: 'Greaves', power: 0.6, base: 'armour' },
  { key: 'boots', name: 'Boots', power: 0.45, base: 'armour' },
  { key: 'gauntlets', name: 'Gauntlets', power: 0.4, base: 'armour' },
  { key: 'cape', name: 'Cape', power: 0.35, base: 'armour' },
  { key: 'ring', name: 'Ring', power: 0.3, base: 'armour' },
  { key: 'amulet', name: 'Amulet', power: 0.3, base: 'armour' },
  { key: 'bracelet', name: 'Bracelet', power: 0.25, base: 'armour' },
  { key: 'earring', name: 'Earring', power: 0.25, base: 'armour' },
];

const TIERS = [
  { name: 'Rusty', req: 1, power: 7, price: 90 },
  { name: 'Iron', req: 5, power: 15, price: 500 },
  { name: 'Steel', req: 12, power: 28, price: 2200 },
  { name: 'Silver', req: 22, power: 45, price: 8500 },
  { name: 'Obsidian', req: 35, power: 68, price: 30000 },
  { name: 'Mithril', req: 50, power: 96, price: 105000 },
  { name: 'Runite', req: 70, power: 135, price: 380000 },
  { name: 'Dragonbone', req: 95, power: 186, price: 1400000 },
  { name: 'Starmetal', req: 130, power: 255, price: 5500000 },
  { name: 'Eternal', req: 180, power: 350, price: 24000000 },
];

// Every class has its own gear. The owner class is included too.
const GEAR_CLASSES = [...CLASSES.map(c => c.name), OWNER_CLASS];
const classSlug = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const gearId = (slotKey, tier, cls) => `${slotKey}_${tier}_${classSlug(cls)}`;

const ITEMS = {};
const GEAR_IDS = [];
const CLASS_GEAR = {};
for (const cls of GEAR_CLASSES) {
  CLASS_GEAR[cls] = [];
  for (let t = 0; t < TIERS.length; t++) {
    const tier = TIERS[t];
    for (const slot of SLOTS) {
      const id = gearId(slot.key, t, cls);
      ITEMS[id] = {
        id, name: `${tier.name} ${cls} ${slot.name}`, kind: 'gear', slot: slot.key, cls, tier: t,
        power: Math.round(tier.power * slot.power), reqLevel: tier.req,
        price: Math.round(tier.price * (0.6 + slot.power)),
      };
      GEAR_IDS.push(id);
      CLASS_GEAR[cls].push(id);
    }
  }
}

const STARTER_SLOTS = ['weapon', 'shield', 'helmet', 'body', 'boots'];
const starterGearFor = (cls) => STARTER_SLOTS.map(slot => gearId(slot, 0, cls)).filter(id => ITEMS[id]);

Object.assign(ITEMS, {
  small_heal: { id: 'small_heal', name: 'Minor Healing Draught', kind: 'potion', heal: 60, price: 40, desc: 'Restores 60 health between fights.' },
  heal: { id: 'heal', name: 'Healing Draught', kind: 'potion', heal: 220, price: 160, desc: 'Restores 220 health between fights.' },
  greater_heal: { id: 'greater_heal', name: 'Greater Healing Draught', kind: 'potion', heal: 900, price: 700, desc: 'Restores 900 health between fights.' },
  orb_basic: { id: 'orb_basic', name: "Craftsman's Orb", kind: 'orb', rarity: 1, price: 2500, desc: 'Upgrades Common gear to Fine. Only works on Common gear.' },
  orb_greater: { id: 'orb_greater', name: "Great Craftsman's Orb", kind: 'orb', rarity: 2, price: 12000, desc: 'Upgrades Fine gear to Superior. Only works on Fine gear.' },
  orb_master: { id: 'orb_master', name: "Master Craftsman's Orb", kind: 'orb', rarity: 3, price: 60000, desc: 'Upgrades Superior gear to Radiant. Only works on Superior gear.' },
  orb_legendary: { id: 'orb_legendary', name: "Grand Craftsman's Orb", kind: 'orb', rarity: 4, price: 300000, desc: 'Upgrades Radiant gear to Legendary. Only works on Radiant gear.' },
  gem: { id: 'gem', name: 'Gem', kind: 'material', price: 400, desc: 'A cut Gem. Socket it into gear on the Trade Hub Socketing tab for +10 Attack, +8 Defence and +20 Health. Combine 10 Gems into a Greater Gem.' },
  gem_t2: { id: 'gem_t2', name: 'Greater Gem', kind: 'material', price: 4000, desc: 'A Greater Gem made from 10 Gems. Socket it into gear for +24 Attack, +18 Defence and +45 Health. Combine 10 into a Grand Gem with a 50% chance.' },
  gem_t3: { id: 'gem_t3', name: 'Grand Gem', kind: 'material', price: 40000, desc: 'A Grand Gem made from 10 Greater Gems. Socket it into gear for +60 Attack, +45 Defence and +110 Health.' },
  jade: { id: 'jade', name: 'Spiritstone', kind: 'material', price: 250, desc: 'A socketable Spiritstone. Socket it into gear on the Trade Hub Socketing tab for +12 Speed, +6 Defence and +30 Health. Combine 10 Spiritstones into a Greater Spiritstone. Temple Spiritstone is a separate currency.' },
  jade_t2: { id: 'jade_t2', name: 'Greater Spiritstone', kind: 'material', price: 2500, desc: 'A Greater Spiritstone made from 10 Spiritstones. Socket it into gear for +28 Speed, +14 Defence and +70 Health. Combine 10 into a Grand Spiritstone with a 50% chance.' },
  jade_t3: { id: 'jade_t3', name: 'Grand Spiritstone', kind: 'material', price: 25000, desc: 'A Grand Spiritstone made from 10 Greater Spiritstones. Socket it into gear for +68 Speed, +34 Defence and +170 Health.' },
  token: { id: 'token', name: 'Token', kind: 'material', price: 2500, desc: 'A rare monster drop. Tokens count for the current month. At the start of next month (00:00 UTC) they become one treasure chest that opens automatically, from Common (1-2 Tokens) to Mystic (25 or more). More Tokens give better rewards.' },
});

// 100 dungeon maps. Each one is a key to its own dungeon.
const MAP_DATA = require('./maps');
for (const m of MAP_DATA.MAPS) {
  ITEMS[m.itemId] = {
    id: m.itemId, name: m.itemName, kind: 'map', map: m.n, price: m.price, desc: m.desc,
  };
}

// Every mount from mountdata: 324 collectible mounts, each with a rarity and bonus.
Object.assign(ITEMS, require('./mountdata').itemDefs());

// Pet charms for the 34 pets that do not come from the Gil Shop. The item text
// does not list the source, because some pet sources are secret.
for (const p of require('./petdata').PETS) {
  if (!p.itemId) continue;
  ITEMS[p.itemId] = {
    id: p.itemId, name: `${p.name} Charm`, kind: 'pet', petKey: p.key, price: 2500,
    desc: `A charm for ${p.name}. Use it to add this pet to your collection.`,
  };
}
ITEMS.red_starlight_gift_bag = {
  id: 'red_starlight_gift_bag', name: 'Red Starlight Gift Bag', kind: 'pet', price: 1000,
  desc: 'Found by your equipped pet. Use it to open 3 Gems, 4 Spiritstones and a Red Starlight Sprite Charm. If you already own the sprite, the charm gives 2 extra Gems and 2 extra Spiritstones.',
};

const SHOP_STOCK = ['small_heal', 'heal', 'greater_heal'];

const NEWS = [
  {
    kind: 'update', title: 'Cooking, Fishing and new side systems', author: 'RavenKnight', date: 'December 21st',
    body: 'Additions\n- Cooking turns fish and herbs into food with short battle bonuses.\n- Fishing is a timed cast-and-strike mini-game at four fishing spots.\n- Guild Upgrades add shared guild projects. Every member gets the bonus.\n- Pet Battles are solo duels against wild game pets.\n- Home & Hall shows player showcase cards, home visits, guestbooks and guild halls.\n- Some dug treasure maps wake a guardian who guards a bonus chamber.\n- The Help page and wiki now describe these features.',
  },
  {
    kind: 'news', title: 'Crystal Vanguard and Triad Warfront', author: 'RavenKnight', date: 'December 20th',
    body: 'Two new player-versus-player modes are open.\n\nCrystal Vanguard is a team battle for control of the field. Triad Warfront is a three-team war for the centre.\n\nBoth modes use real players only. No computer players fill the teams. Talk with your team in Team chat and plan your next move.',
  },
  {
    kind: 'news', title: 'A closer look at the new systems', author: 'RavenKnight', date: 'December 12th',
    body: 'New achievements and milestones now reward you for brave play and steady progress.\n\nDiscovery gates hide some areas until you meet their conditions. Orbs give a new way to grow stronger, with one-step upgrades that are easy to read.\n\nGrand Company chat and Staff chat are now open for company and staff talk.',
  },
  {
    kind: 'news', title: 'Thank you for a great launch', author: 'RavenKnight', date: 'December 1st',
    body: 'Thank you for playing Aurelith XVI: Echoes of the Astral Tide. Your reports help us find and fix problems. Please keep sending them through Problem?! when something looks wrong.\n\nPlay fair, keep one account per person, and have fun out there.',
  },
  {
    kind: 'update', title: 'New game systems and login security', author: 'RavenKnight', date: 'December 20th',
    body: 'Additions\n- Crystal Vanguard and Triad Warfront are open for real-player PvP.\n- Team chat, Grand Company chat and Staff chat are ready.\n- Achievements, milestones, discovery gates and orbs are live.\n- You can now protect your login with a free authenticator app.\n\nChanges\n- The login page now shows the newest news and updates first.\n- Chat messages keep their history when you change pages.\n\nFixes\n- Fixed small text and layout problems on the login page.',
  },
  {
    kind: 'update', title: 'Crystal Vanguard launch update', author: 'RavenKnight', date: 'December 8th',
    body: 'Additions\n- Crystal Vanguard opens with team-based objectives.\n- Triad Warfront opens with three teams and one battlefield.\n- Team chat lets you talk with your side during a match.\n\nFixes\n- Fixed cases where match teams did not refill with real players.\n- Fixed reward errors after a match ended.',
  },
  {
    kind: 'update', title: 'Free authenticator app login', author: 'RavenKnight', date: 'December 1st',
    body: 'Additions\n- You can add a free authenticator app to your account.\n- The game shows a setup key for your app.\n- You get 8 recovery codes when you turn on the authenticator.\n- You can turn the authenticator off at any time with a current code.\n\nChanges\n- Login asks for your 6-digit code when the authenticator is on.\n- A used code cannot be used again.\n\nFixes\n- Five wrong codes lock login for 5 minutes to slow down guessing.',
  },
];

module.exports = {
  AREAS, MOBS, BOSS_NAMES, AREA_ELEMENT, SLOTS, TIERS, ITEMS, GEAR_IDS, SHOP_STOCK, NEWS,
  GEAR_CLASSES, CLASS_GEAR, classSlug, gearId, starterGearFor,
};
