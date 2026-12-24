'use strict';
// Static generated content for the three continents. Everything here is
// deterministic so every player sees the same world, regions, sites and lore.
const CL = require('./classes');

const CONTINENT_DEFS = [
  {
    id: 'valenmark', name: 'Valenmark', epithet: 'The Verdant Crown',
    color: '#7f9b58', accent: '#d8c27a', mapX: 23, mapY: 57,
    lore: 'A temperate land of old forests, river valleys and broken crowns. Its people farm the dales, guard the mountain passes and keep watch over coasts that face the western deep.',
    regionNames: ['Crownlands', 'Mistfall Coast', 'Thornwood', 'Ashen Marches', 'Sunken Dales', 'Embervale', 'Greywatch Hills', 'Lilymere', 'Old Kings Road', 'Stormbreak Cliffs'],
  },
  {
    id: 'isenreach', name: 'Isenreach', epithet: 'The Frozen Dominion',
    color: '#9db8c7', accent: '#e8eef2', mapX: 49, mapY: 24,
    lore: 'A northern empire of ice, iron and long winters. Dark citadels rise from frozen craters and the pale roads carry traders, soldiers and exiles across the snow.',
    regionNames: ['Frostspine', 'Iron Steppe', 'Glacier Crown', 'Ashfall Tundra', 'Pale Sound', 'Winters Gate', 'Rimewood', 'Hollow Fjords', 'Cinder Peaks', 'Aurora Basin'],
  },
  {
    id: 'qadresh', name: 'Qadresh', epithet: 'The Golden Expanse',
    color: '#c49a58', accent: '#e1c885', mapX: 77, mapY: 48,
    lore: 'A vast eastern land of sun-baked steppe, desert cities, river deltas and jade islands. Caravans cross the dunes while traders and sailors crowd the lantern-lit harbors.',
    regionNames: ['Sunsteppe', 'Jade Harbor', 'Dunes of Qar', 'Storm Isles', 'Ember Coast', 'Silken Road', 'Moonfall Oasis', 'Tigers Ridge', 'Lantern Isles', 'Golden Delta'],
  },
];

const REGION_FLAVOR = [
  'Rolling country crossed by old trade paths and dotted with watch posts.',
  'A hard frontier where travelers keep close to the fire and the road.',
  'A quiet landscape of hidden valleys, old ruins and half-remembered songs.',
  'A wealthy district of markets, shrines and guarded storehouses.',
  'A wild stretch where the weather turns fast and few maps agree.',
];

const SITE_KINDS = [
  ['watchtower', 'Watchtower'], ['shrine', 'Old Shrine'], ['cove', 'Hidden Cove'],
  ['ruin', 'Ruined Hall'], ['cavern', 'Crystal Cavern'], ['camp', 'Wayside Camp'],
  ['circle', 'Stone Circle'], ['vault', 'Forgotten Vault'], ['field', 'Old Battleground'],
  ['peak', 'Skyline Peak'],
];
const SITE_PREFIX = ['Broken', 'Silent', 'Sunken', 'Gilded', 'Frozen', 'Whispering', 'Ashen', 'Verdant', 'Starlit', 'Forgotten'];
const SITE_DESC = {
  watchtower: 'An old signal tower with a wide view over the surrounding land.',
  shrine: 'A weathered shrine where travelers leave small offerings.',
  cove: 'A sheltered inlet reachable only at low tide.',
  ruin: 'The fallen hall of a forgotten ruler or order.',
  cavern: 'A glowing cave system that runs deep beneath the hills.',
  camp: 'An abandoned camp with signs of a recent fire.',
  circle: 'Standing stones marked with worn star patterns.',
  vault: 'A sealed stone vault with a stubborn lock.',
  field: 'An overgrown field where an ancient battle ended.',
  peak: 'A high lookout that shows the whole region below.',
};
const LORE_THEMES = ['Founding', 'Old Road', 'Beasts', 'Lost Expedition', 'Whispers'];
const LORE_TEXT = [
  (r, c) => `The first settlers of ${r} raised their banner in ${c} after a long winter. Their road is still walked today.`,
  (r, c) => `Traders once crossed ${r} with lanterns and bells. They marked every safe camp on the road through ${c}.`,
  (r, c) => `Hunters say the oldest creatures of ${r} remember the founding of ${c}. Some still guard hidden hollows.`,
  (r, c) => `An expedition left ${r} to map the edge of ${c}. The leaders never returned, but their notes did.`,
  (r, c) => `Locals of ${r} tell of a light that moves across the hills at night. Old songs call it the watcher of ${c}.`,
];

const LEVEL_POS = [
  [22, 22], [50, 16], [78, 24],
  [20, 44], [50, 40], [80, 44],
  [22, 66], [50, 62], [78, 68],
  [50, 86],
];

const CONTINENTS = [];
const REGIONS = [];
const SITES = [];
const LORE = [];
const SITE_INDEX = {};
const REGION_INDEX = {};
const LORE_INDEX = {};

CONTINENT_DEFS.forEach((def, ci) => {
  const continent = {
    id: def.id, name: def.name, epithet: def.epithet, color: def.color,
    accent: def.accent, mapX: def.mapX, mapY: def.mapY, lore: def.lore, regions: [],
  };
  def.regionNames.forEach((rName, ri) => {
    const regionId = `${def.id}:r${ri + 1}`;
    const rid = regionId;
    const [x, y] = LEVEL_POS[ri];
    const px = Math.max(10, Math.min(90, x + (ci - 1) * 4));
    const py = Math.max(10, Math.min(90, y + (ci % 2 === 0 ? 2 : -1)));
    const region = {
      id: rid, continentId: def.id, name: rName, desc: REGION_FLAVOR[(ri + ci) % REGION_FLAVOR.length],
      level: 1 + ri * 40 + ci * 15, x: px, y: py, sites: [], lore: [],
    };
    SITE_KINDS.forEach(([kind, kindLabel], si) => {
      const name = `${SITE_PREFIX[(si + ri + ci) % SITE_PREFIX.length]} ${kindLabel}`;
      const site = {
        id: `${rid}:s${si + 1}`, continentId: def.id, regionId: rid, regionName: rName,
        name, kind, desc: SITE_DESC[kind],
      };
      region.sites.push(site);
      SITES.push(site);
      SITE_INDEX[site.id] = { site, region, continent };
    });
    LORE_THEMES.forEach((theme, li) => {
      const title = theme === 'Founding' ? `The Founding of ${rName}`
        : theme === 'Old Road' ? `The Old Road of ${rName}`
          : theme === 'Beasts' ? `Beasts of ${rName}`
            : theme === 'Lost Expedition' ? `The Lost Expedition of ${rName}`
              : `Whispers of ${rName}`;
      const entry = {
        id: `${rid}:l${li + 1}`, continentId: def.id, regionId: rid, regionName: rName,
        title, text: LORE_TEXT[li](rName, def.name),
      };
      region.lore.push(entry);
      LORE.push(entry);
      LORE_INDEX[entry.id] = { entry, region, continent };
    });
    continent.regions.push(region);
    REGIONS.push(region);
    REGION_INDEX[rid] = region;
  });
  CONTINENTS.push(continent);
});

const CONTINENT_BY_ID = Object.fromEntries(CONTINENTS.map(c => [c.id, c]));

// ---- Endless Tower -------------------------------------------------------
const TOWER_PREFIX = ['Ashen', 'Frostbound', 'Tempest', 'Gilded', 'Obsidian', 'Sunken', 'Starlit', 'Bloodmoon', 'Stormwrought', 'Eternal'];
const TOWER_CREATURES = ['Warden', 'Colossus', 'Wyrm', 'Sentinel', 'Chimera', 'Archon', 'Basilisk', 'Gargoyle', 'Manticore', 'Revenant'];

function towerFloor(n) {
  const floor = Math.max(1, Math.min(10000000, Math.floor(Number(n) || 1)));
  const a = (floor - 1) % TOWER_PREFIX.length;
  const b = Math.floor((floor - 1) / TOWER_PREFIX.length) % TOWER_CREATURES.length;
  const name = `${TOWER_PREFIX[a]} ${TOWER_CREATURES[b]}`;
  return {
    floor, name, level: floor * 3,
    hp: Math.round(90 * Math.pow(floor, 1.28)),
    atk: Math.round(9 * Math.pow(floor, 1.16)),
    def: Math.round(2 * Math.pow(floor, 1.08)),
    accuracy: Math.round(6 + floor * 1.5),
    evasion: Math.round(3 + floor * 1.2),
    reward: {
      gold: floor * 200,
      exp: floor * 120,
      jade: 1 + Math.floor(floor / 10),
    },
  };
}

const TOWER_MILESTONES = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000].map(floor => ({
  floor,
  label: `Floor ${floor}${floor % 10 === 0 ? ' — treasure map' : ''}`,
}));

// ---- Achievements --------------------------------------------------------
const ACHIEVEMENTS = [];
function tiers(metric, category, names, descFn, needs, baseGold, baseJade) {
  needs.forEach((need, i) => {
    const def = {
      key: `${metric}_${i + 1}`, name: names[i], desc: descFn(need), category, metric, need,
      points: (i + 1) * 10,
      reward: { gold: baseGold * (i + 1) * (i + 1), jade: baseJade * (i + 1) },
    };
    if (i === needs.length - 1) def.reward.item = 'orb_basic';
    ACHIEVEMENTS.push(def);
  });
}
const numeral = (n) => n.toLocaleString('en-GB');

tiers('wins', 'Combat', ['First Victory', 'Seasoned Fighter', 'Battle Legend', 'Undying Champion'],
  n => `Win ${numeral(n)} field battles.`, [5, 50, 500, 5000], 250, 1);
tiers('kills', 'Combat', ['Monster Hunter', 'Dread Slayer', 'Landscape of Bones', 'The Endless Hunt'],
  n => `Defeat ${numeral(n)} monsters.`, [25, 250, 2500, 25000], 200, 1);
tiers('level', 'Combat', ['Rising Star', 'Veteran', 'Paragon', 'Living Legend'],
  n => `Reach level ${numeral(n)}.`, [10, 50, 200, 1000], 300, 2);
tiers('tower_best', 'Endless Tower', ['Tower Climber', 'Hall of Steps', 'Sky Breaker', 'Beyond the Summit'],
  n => `Reach floor ${numeral(n)} of the Endless Tower.`, [5, 25, 100, 500], 400, 2);
tiers('sites', 'Exploration', ['Pathfinder', 'Trail Blazer', 'Master Cartographer', 'The World Walked'],
  n => `Discover ${numeral(n)} sites across the three continents.`, [10, 50, 150, 300], 350, 2);
tiers('explore_pct', 'Exploration', ['First Steps', 'Half the Map', 'Known Lands', 'Every Horizon'],
  n => `Discover ${numeral(n)}% of all sites in the three continents.`, [10, 50, 90, 100], 500, 3);
tiers('lore', 'Exploration', ['Curious Mind', 'Keeper of Tales', 'Lore Master', 'The Complete Codex'],
  n => `Collect ${numeral(n)} lore entries in the world codex.`, [10, 50, 100, 150], 350, 2);
tiers('commissions', 'Trade', ['Helping Hand', 'Reliable Crafter', 'Guild Artisan', 'Master of Commissions'],
  n => `Complete ${numeral(n)} crafting commissions.`, [1, 10, 50, 200], 300, 2);
tiers('shops_sold', 'Trade', ['Open for Business', 'Corner Shop', 'Market Staple', 'Merchant Prince'],
  n => `Sell ${numeral(n)} items from your player shop.`, [1, 10, 50, 200], 300, 2);
tiers('market_trades', 'Trade', ['Market Regular', 'Trade Broker', 'Market Maker', 'Golden Ledger'],
  n => `Complete ${numeral(n)} market or shop trades.`, [5, 50, 250, 1000], 250, 2);
tiers('masterworks', 'Trade', ['First Masterwork', 'Fine Hands', 'Forge Renown', 'Legendary Artisan'],
  n => `Craft ${numeral(n)} masterwork items.`, [1, 10, 50, 250], 400, 2);
tiers('rare_gathers', 'Trade', ['Rare Find', 'Node Hunter', 'Deep Vein', 'Song of the Gatherer'],
  n => `Gather from ${numeral(n)} rare nodes.`, [5, 25, 100, 500], 300, 2);
tiers('wardrobe', 'Collection', ['New Look', 'Fashion Forward', 'Wardrobe Keeper', 'Timeless Style'],
  n => `Unlock ${numeral(n)} gear looks in your wardrobe.`, [5, 25, 100, 250], 250, 1);
tiers('friends', 'Social', ['New Friend', 'Circle of Trust', 'Wide Company', 'The Whole Realm'],
  n => `Have ${numeral(n)} accepted friends.`, [1, 5, 20, 50], 200, 1);
tiers('mentees', 'Social', ['First Pupil', 'Patient Guide', 'Order of Mentors', 'Lamp of the Realm'],
  n => `Guide ${numeral(n)} accepted students.`, [1, 3, 10, 25], 300, 2);
tiers('mentor_sessions', 'Social', ['Shared Wisdom', 'Steady Guide', 'Teacher of Teachers', 'A Thousand Lessons'],
  n => `Complete ${numeral(n)} mentor sessions.`, [1, 5, 25, 100], 250, 2);
tiers('events_hosted', 'Social', ['Host', 'Town Crier', 'Festival Keeper', 'Voice of the Continents'],
  n => `Complete ${numeral(n)} community events as host.`, [1, 5, 20, 50], 300, 2);
tiers('events_attended', 'Social', ['Guest', 'Regular Guest', 'Event Regular', 'Every Banner'],
  n => `Attend ${numeral(n)} completed community events.`, [1, 10, 50, 200], 250, 2);
tiers('guild_points', 'Guild', ['Guild Hand', 'Guild Pillar', 'Guild Champion', 'Guild Eternal'],
  n => `Earn ${numeral(n)} guild war and guild project points.`, [50, 500, 2000, 10000], 350, 2);
tiers('casino_tournaments', 'Casino', ['Lucky Seat', 'Table Regular', 'High Roller', 'Crown of Chance'],
  n => `Enter ${numeral(n)} casino tournaments.`, [1, 5, 25, 100], 300, 2);

const LADDER_DESC = {
  level: n => `Reach level ${numeral(n)}.`,
  kills: n => `Defeat ${numeral(n)} monsters.`,
  quests: n => `Complete ${numeral(n)} quests.`,
  wins: n => `Win ${numeral(n)} field battles.`,
  crafts: n => `Craft ${numeral(n)} items.`,
  masterworks: n => `Craft ${numeral(n)} masterwork items.`,
  sites: n => `Discover ${numeral(n)} sites across the three continents.`,
  lore: n => `Collect ${numeral(n)} lore entries in the world codex.`,
  tower_best: n => `Reach floor ${numeral(n)} of the Endless Tower.`,
  explore_pct: n => `Discover ${numeral(n)}% of all sites in the three continents.`,
  friends: n => `Have ${numeral(n)} accepted friends.`,
  mentees: n => `Guide ${numeral(n)} accepted students.`,
  mentor_sessions: n => `Complete ${numeral(n)} mentor sessions.`,
  events_hosted: n => `Complete ${numeral(n)} community events as host.`,
  events_attended: n => `Attend ${numeral(n)} completed community events.`,
  guild_points: n => `Earn ${numeral(n)} guild war and guild project points.`,
  casino_tournaments: n => `Enter ${numeral(n)} casino tournaments.`,
  commissions: n => `Complete ${numeral(n)} crafting commissions.`,
  shops_sold: n => `Sell ${numeral(n)} items from your player shop.`,
  market_trades: n => `Complete ${numeral(n)} market or shop trades.`,
  rare_gathers: n => `Gather from ${numeral(n)} rare nodes.`,
  wardrobe: n => `Unlock ${numeral(n)} gear looks in your wardrobe.`,
  dungeons: n => `Defeat ${numeral(n)} dungeon bosses.`,
  bosses: n => `Defeat ${numeral(n)} area bosses.`,
  fates: n => `Clear ${numeral(n)} FATEs.`,
  mounts: n => `Own ${numeral(n)} mounts.`,
  pets: n => `Own ${numeral(n)} pets.`,
};

// Extra tiers use their own keys so the original 80 achievements keep their keys.
function extraTiers(metric, category, names, needs, baseGold, baseJade) {
  names.forEach((name, i) => {
    const need = needs[i];
    ACHIEVEMENTS.push({
      key: `${metric}_more_${i + 1}`, name, desc: (LADDER_DESC[metric] || (n => `Reach ${numeral(n)} ${metric}.`))(need),
      category, metric, need, points: 15 + i * 5,
      reward: { gold: baseGold * (i + 1), jade: baseJade },
    });
  });
}

extraTiers('level', 'Combat',
  ['Fresh Adventurer', 'Seasoned Path', 'High Hero', 'Century Champion', 'Grand Hero', 'Mythic Traveler', 'Astral Champion', 'Legend of Ages', 'Timeless Paragon', 'Eternal Sovereign'],
  [5, 25, 75, 100, 150, 300, 500, 750, 1500, 2500], 180, 1);
extraTiers('kills', 'Combat',
  ['First Blood', 'Beast Bane', 'Hundred Hunt', 'Relentless Hunter', 'Thousand Slayer', 'Horde Breaker', 'Ten Thousand Fangs', 'Legendary Hunter', 'The Unending Hunt'],
  [1, 10, 100, 500, 1000, 5000, 10000, 50000, 100000], 100, 1);
extraTiers('quests', 'Quests',
  ['First Errand', 'Helping Hand', 'Local Hero', 'Trusted Worker', 'Quest Runner', 'Hundred Deeds', 'Village Champion', 'Region Hero', 'Thousand Quests', 'Legendary Helper', 'Master Adventurer', 'Ten Thousand Tales'],
  [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000], 120, 1);
extraTiers('wins', 'Combat',
  ['First Field Win', 'Warband Victor', 'Hundred Victories', 'Thousand Triumphs', 'Field Sovereign', 'Ten Thousand Banners'],
  [1, 10, 100, 1000, 2500, 10000], 120, 1);
extraTiers('crafts', 'Trade',
  ['First Craft', 'Apprentice Hands', 'Workshop Regular', 'Skilled Maker', 'Seasoned Crafter', 'Master Artisan', 'Grand Maker', 'Thousand Crafts', 'Five Thousand Works'],
  [1, 10, 50, 100, 250, 500, 1000, 2500, 5000], 100, 1);
extraTiers('masterworks', 'Trade',
  ['Fine Work', 'Master Craft', 'Hundred Masterworks', 'Masterwork Legend', 'Thousand Masterworks'],
  [5, 25, 100, 500, 1000], 200, 2);
extraTiers('sites', 'Exploration',
  ['First Discovery', 'Little Explorer', 'Region Scout', 'Well Traveled', 'Continent Walker', 'World Seeker', 'Almost Everywhere'],
  [1, 5, 25, 75, 100, 200, 250], 150, 1);
extraTiers('lore', 'Exploration',
  ['First Page', 'Story Seeker', 'Lore Collector', 'Codex Reader', 'Codex Scholar', 'Nearly Complete Codex'],
  [1, 5, 25, 75, 125, 140], 150, 1);
extraTiers('tower_best', 'Endless Tower',
  ['First Floor', 'Tower Scout', 'Tower Adept', 'Tower Veteran', 'Tower Master', 'Tower Grandmaster', 'Tower Legend', 'Thousand Floors'],
  [1, 15, 30, 75, 150, 300, 750, 1000], 180, 1);
extraTiers('explore_pct', 'Exploration',
  ['First Survey', 'Road Starter', 'Quarter Map', 'Most of the Map', 'World Wanderer', 'Near Complete', 'Last Horizons'],
  [1, 5, 25, 60, 75, 80, 95], 150, 1);
extraTiers('friends', 'Social',
  ['Good Company', 'Friendly Circle', 'Social Pillar', 'Many Allies'],
  [2, 10, 25, 35], 150, 1);
extraTiers('guild_points', 'Guild',
  ['Guild Helper', 'Guild Builder', 'Guild Standard', 'Guild Legend', 'Guild Titan', 'Guild Myth'],
  [10, 100, 1000, 5000, 25000, 50000], 150, 1);
extraTiers('casino_tournaments', 'Casino',
  ['Cup Contender', 'Cup Regular', 'Cup Champion', 'Cup Legend'],
  [10, 50, 250, 500], 150, 1);
extraTiers('rare_gathers', 'Trade',
  ['Rare Touch', 'Rare Node Regular', 'Deep Harvester', 'Rare Node Master', 'Thousand Rare Nodes'],
  [1, 10, 50, 250, 1000], 140, 1);
extraTiers('commissions', 'Trade',
  ['Commission Runner', 'Commission Expert', 'Commission Master', 'Commission Legend'],
  [5, 25, 100, 500], 140, 1);
extraTiers('shops_sold', 'Trade',
  ['Shop Starter', 'Shop Keeper', 'Shop Owner', 'Shop Legend'],
  [5, 25, 100, 500], 140, 1);
extraTiers('market_trades', 'Trade',
  ['First Trade', 'Market Trader', 'Market Veteran', 'Market Master', 'Trade Legend'],
  [1, 10, 100, 500, 2500], 140, 1);
extraTiers('wardrobe', 'Collection',
  ['First Look', 'Style Starter', 'Wardrobe Curator', 'Fashion Legend'],
  [1, 10, 50, 150], 140, 1);
extraTiers('mentees', 'Social',
  ['Second Student', 'Small Class', 'Master Mentor', 'Fifty Students'],
  [2, 5, 15, 50], 150, 1);
extraTiers('mentor_sessions', 'Social',
  ['Ten Lessons', 'Fifty Lessons', 'Hundred Fifty Lessons', 'Five Hundred Lessons'],
  [10, 50, 150, 500], 150, 1);
extraTiers('events_hosted', 'Social',
  ['Party Host', 'Event Planner', 'Festival Master', 'Hundred Gatherings'],
  [2, 10, 25, 100], 150, 1);
extraTiers('events_attended', 'Social',
  ['Return Guest', 'Event Friend', 'Event Champion', 'Hundred Events', 'Five Hundred Events'],
  [2, 5, 25, 100, 500], 140, 1);
extraTiers('dungeons', 'Endgame',
  ['Dungeon Delver', 'Dungeon Runner', 'Dungeon Veteran', 'Dungeon Champion', 'Dungeon Master', 'Dungeon Legend'],
  [1, 5, 25, 100, 250, 500], 180, 1);
extraTiers('bosses', 'Endgame',
  ['Boss Breaker', 'Boss Hunter', 'Boss Slayer', 'Boss Conqueror', 'Boss Sovereign', 'Boss Legend'],
  [1, 5, 25, 100, 250, 500], 180, 1);
extraTiers('fates', 'Endgame',
  ['Fate Starter', 'Fate Regular', 'Fate Champion', 'Fate Master', 'Thousand Fates'],
  [1, 10, 50, 250, 1000], 150, 1);
extraTiers('mounts', 'Collection',
  ['First Mount', 'Stable Starter', 'Mount Collector', 'Stable Keeper', 'Hundred Mounts', 'Mount Master', 'Three Hundred Mounts'],
  [1, 5, 15, 50, 100, 200, 300], 200, 2);
extraTiers('pets', 'Collection',
  ['First Pet', 'Pet Friend', 'Pet Collector', 'Pet Keeper', 'All Pets'],
  [1, 5, 15, 25, 34], 150, 1);

// Secret achievements are filtered out on the server for everyone except RavenKnight.
const SECRET_ACHIEVEMENTS = [
  { key: 'secret_level_100', name: "Keeper's Ascent", desc: 'Reach level 100.', category: 'Secret', metric: 'level', need: 100 },
  { key: 'secret_level_500', name: 'Crown of Shadows', desc: 'Reach level 500.', category: 'Secret', metric: 'level', need: 500 },
  { key: 'secret_kills_1000', name: 'Quiet Reaper', desc: 'Defeat 1,000 monsters.', category: 'Secret', metric: 'kills', need: 1000 },
  { key: 'secret_kills_10000', name: 'Bone Sovereign', desc: 'Defeat 10,000 monsters.', category: 'Secret', metric: 'kills', need: 10000 },
  { key: 'secret_quests_100', name: 'Unwritten Path', desc: 'Complete 100 quests.', category: 'Secret', metric: 'quests', need: 100 },
  { key: 'secret_quests_1000', name: 'The Thousand Roads', desc: 'Complete 1,000 quests.', category: 'Secret', metric: 'quests', need: 1000 },
  { key: 'secret_sites_all', name: 'Every Stone Known', desc: 'Discover all 300 sites.', category: 'Secret', metric: 'sites', need: 300 },
  { key: 'secret_lore_all', name: 'The Closed Codex', desc: 'Recover all 150 lore entries.', category: 'Secret', metric: 'lore', need: 150 },
  { key: 'secret_tower_100', name: 'Above the Clouds', desc: 'Reach floor 100 of the Endless Tower.', category: 'Secret', metric: 'tower_best', need: 100 },
  { key: 'secret_tower_500', name: 'The Silent Summit', desc: 'Reach floor 500 of the Endless Tower.', category: 'Secret', metric: 'tower_best', need: 500 },
  { key: 'secret_wins_500', name: 'Unbroken Banner', desc: 'Win 500 field battles.', category: 'Secret', metric: 'wins', need: 500 },
  { key: 'secret_crafts_500', name: 'Hand of Creation', desc: 'Craft 500 items.', category: 'Secret', metric: 'crafts', need: 500 },
  { key: 'secret_masterworks_100', name: 'Perfect Form', desc: 'Craft 100 masterwork items.', category: 'Secret', metric: 'masterworks', need: 100 },
  { key: 'secret_mounts_all', name: 'The Starlit Stable', desc: 'Own all 324 mounts.', category: 'Secret', metric: 'mounts', need: 324 },
  { key: 'secret_pets_all', name: 'All the Small Companions', desc: 'Own all 34 pets.', category: 'Secret', metric: 'pets', need: 34 },
  { key: 'secret_guild_10000', name: 'Pillar of the Guild', desc: 'Earn 10,000 guild points.', category: 'Secret', metric: 'guild_points', need: 10000 },
  { key: 'secret_friends_50', name: 'A Circle Unbroken', desc: 'Have 50 accepted friends.', category: 'Secret', metric: 'friends', need: 50 },
  { key: 'secret_explore_100', name: 'No Map Left', desc: 'Discover 100% of all sites.', category: 'Secret', metric: 'explore_pct', need: 100 },
  { key: 'secret_events_50', name: 'Voice of the Realm', desc: 'Complete 50 community events as host.', category: 'Secret', metric: 'events_hosted', need: 50 },
  { key: 'secret_mentor_100', name: 'A Hundred Lanterns', desc: 'Complete 100 mentor sessions.', category: 'Secret', metric: 'mentor_sessions', need: 100 },
].map(def => ({
  ...def, secret: true, points: 50,
  reward: { gold: 5000, jade: 10, item: 'orb_basic' },
}));
SECRET_ACHIEVEMENTS.forEach(def => ACHIEVEMENTS.push(def));

const ACHIEVEMENT_BY_KEY = Object.fromEntries(ACHIEVEMENTS.map(a => [a.key, a]));

// ---- Class saga ----------------------------------------------------------
const CHAPTER_TITLES = [
  'The First Oath', 'Dust on the Road', 'A Test of Steel', 'The Quiet Village', 'A Promise Kept',
  'The Broken Standard', 'Under the Old Bridge', 'The Stolen Relic', 'A Debt Unpaid', 'The Long Watch',
  'Ashes of a Rival', 'The Hidden Master', 'A Song in the Dark', 'The Iron Gate', 'The River Crossing',
  'Shadows in the Pass', 'The Forsaken Camp', 'A Crown of Thorns', 'The Storm Answers', 'The Last Disciple',
  'Before the Gate', 'The Heart of the Matter', 'The Final Lesson', 'A Legend of Your Own',
];
const ROLE_TRAIT = {
  Tank: 'You stand at the front and hold the line.',
  Healer: 'You mend what is broken and keep hope alive.',
  DPS: 'You strike true and end the fight.',
};

const CLASS_NAMES = CL.CLASSES.map(c => c.name).concat(CL.OWNER_CLASS);
const storyCache = {};

function classStory(cls) {
  const name = String(cls || CL.DEFAULT_CLASS);
  if (storyCache[name]) return storyCache[name];
  const info = CL.classInfo(name);
  const magic = info.magic ? 'You bend the hidden currents with every spell.' : 'You trust your weapon and your footing.';
  const trait = ROLE_TRAIT[info.role] || ROLE_TRAIT.DPS;
  const chapters = CHAPTER_TITLES.map((title, i) => {
    const n = i + 1;
    const levelReq = 1 + (n - 1) * 4;
    let objectives;
    if (n === 1) {
      objectives = [
        { key: 'kills', label: 'Defeat monsters in the field', need: 5 },
        { key: 'wins', label: 'Win field battles', need: 2 },
      ];
    } else if (n % 2 === 1) {
      objectives = [
        { key: 'kills', label: 'Defeat monsters in the field', need: 5 + n * 4 },
        { key: 'wins', label: 'Win field battles', need: 2 + n },
        { key: 'sites', label: 'Discover sites on the continents', need: Math.max(2, Math.floor(n / 2)) },
      ];
    } else {
      const extras = [
        { key: 'lore', label: 'Recover lore entries', need: Math.max(1, Math.floor(n / 3)) },
        { key: 'crafts', label: 'Craft items with professions', need: Math.max(1, Math.floor(n / 2)) },
        { key: 'tower_best', label: 'Climb floors in the Endless Tower', need: Math.max(2, Math.floor(n / 2)) },
        { key: 'wins', label: 'Win field battles', need: 3 + n },
        { key: 'sites', label: 'Discover sites on the continents', need: n * 2 },
      ];
      objectives = [
        { key: 'kills', label: 'Defeat monsters in the field', need: 8 + n * 5 },
        extras[(n / 2 - 1) % extras.length],
      ];
    }
    const text = n === 1
      ? `A letter bearing the seal of the ${name} order reaches you. ${trait} ${magic} Your first trial begins in the hills beyond the capital.`
      : n === 24
        ? `The final chapter of the ${name} saga calls you back to where it began. Every lesson, every ally and every wound now points to one last test. ${trait}`
        : `Chapter ${n} of the ${name} path takes you farther from home. Rumors speak of ${title.toLowerCase()} and a foe who knows your name before you arrive. ${magic}`;
    return {
      n, title, text, levelReq, objectives,
      reward: { gold: 400 * n * n, exp: 250 * n * n, jade: 2 * n },
    };
  });
  storyCache[name] = chapters;
  return chapters;
}

// ---- Milestones ----------------------------------------------------------
// Milestones unlock automatically and announce once in global chat.
const MILESTONES = [];
const MILESTONE_DEFS = [
  ['level', 'Combat', [5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000],
    n => `Level ${n}`, n => `Reach level ${n}.`, n => `{name} reached level ${n}!`],
  ['kills', 'Combat', [1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000],
    n => `${n} Monsters`, n => `Defeat ${n} monsters.`, (n, one) => one ? `{name} defeated 1 monster!` : `{name} defeated ${n} monsters!`],
  ['quests', 'Quests', [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000],
    n => `${n} Quests`, n => `Complete ${n} quests.`, (n, one) => one ? `{name} completed 1 quest!` : `{name} completed ${n} quests!`],
  ['wins', 'Combat', [1, 10, 50, 100, 500, 1000, 5000],
    n => `${n} Field Wins`, n => `Win ${n} field battles.`, (n, one) => one ? `{name} won 1 field battle!` : `{name} won ${n} field battles!`],
  ['crafts', 'Trade', [1, 10, 50, 100, 500, 1000],
    n => `${n} Crafted Items`, n => `Craft ${n} items.`, (n, one) => one ? `{name} crafted 1 item!` : `{name} crafted ${n} items!`],
  ['masterworks', 'Trade', [1, 10, 25, 100, 500],
    n => `${n} Masterworks`, n => `Craft ${n} masterwork items.`, (n, one) => one ? `{name} crafted 1 masterwork item!` : `{name} crafted ${n} masterwork items!`],
  ['sites', 'Exploration', [10, 50, 100, 200, 300],
    n => `${n} Sites`, n => `Discover ${n} sites across the three continents.`, n => `{name} discovered ${n} sites!`],
  ['lore', 'Exploration', [10, 50, 100, 150],
    n => `${n} Lore Entries`, n => `Recover ${n} lore entries.`, n => `{name} recovered ${n} lore entries!`],
  ['tower_best', 'Endless Tower', [5, 10, 25, 50, 100, 250, 500, 1000],
    n => `Tower Floor ${n}`, n => `Reach floor ${n} of the Endless Tower.`, n => `{name} reached floor ${n} of the Endless Tower!`],
  ['explore_pct', 'Exploration', [10, 50, 90, 100],
    n => `${n}% Explored`, n => `Explore ${n}% of all sites.`, n => `{name} explored ${n}% of the world!`],
  ['dungeons', 'Endgame', [1, 10, 50, 100],
    n => `${n} Dungeon Bosses`, n => `Defeat ${n} dungeon bosses.`, (n, one) => one ? `{name} defeated 1 dungeon boss!` : `{name} defeated ${n} dungeon bosses!`],
  ['bosses', 'Endgame', [1, 10, 50, 100],
    n => `${n} Area Bosses`, n => `Defeat ${n} area bosses.`, (n, one) => one ? `{name} defeated 1 area boss!` : `{name} defeated ${n} area bosses!`],
  ['fates', 'Endgame', [1, 10, 50, 100],
    n => `${n} FATEs`, n => `Clear ${n} FATEs.`, (n, one) => one ? `{name} cleared 1 FATE!` : `{name} cleared ${n} FATEs!`],
  ['mounts', 'Collection', [1, 10, 50, 100, 200, 300],
    n => `${n} Mounts`, n => `Own ${n} mounts.`, (n, one) => one ? `{name} collected 1 mount!` : `{name} collected ${n} mounts!`],
  ['pets', 'Collection', [1, 5, 10, 20, 34],
    n => `${n} Pets`, n => `Own ${n} pets.`, (n, one) => one ? `{name} collected 1 pet!` : `{name} collected ${n} pets!`],
  ['guild_points', 'Guild', [10, 100, 1000, 10000],
    n => `${n} Guild Points`, n => `Earn ${n} guild points.`, n => `{name} earned ${n} guild points!`],
  ['friends', 'Social', [1, 5, 20, 50],
    n => `${n} Friends`, n => `Make ${n} friends.`, (n, one) => one ? `{name} made 1 friend!` : `{name} made ${n} friends!`],
  ['commissions', 'Trade', [1, 10, 50, 200],
    n => `${n} Commissions`, n => `Complete ${n} crafting commissions.`, (n, one) => one ? `{name} completed 1 commission!` : `{name} completed ${n} commissions!`],
  ['rare_gathers', 'Trade', [5, 25, 100, 500],
    n => `${n} Rare Gathers`, n => `Gather from ${n} rare nodes.`, n => `{name} gathered from ${n} rare nodes!`],
  ['casino_tournaments', 'Casino', [1, 5, 25, 100],
    n => `${n} Casino Cups`, n => `Enter ${n} casino tournaments.`, (n, one) => one ? `{name} entered 1 casino tournament!` : `{name} entered ${n} casino tournaments!`],
  ['wardrobe', 'Collection', [1, 5, 25, 100],
    n => `${n} Wardrobe Looks`, n => `Unlock ${n} gear looks.`, (n, one) => one ? `{name} unlocked 1 wardrobe look!` : `{name} unlocked ${n} wardrobe looks!`],
  ['market_trades', 'Trade', [1, 10, 50, 250],
    n => `${n} Market Trades`, n => `Complete ${n} market trades.`, (n, one) => one ? `{name} completed 1 market trade!` : `{name} completed ${n} market trades!`],
  ['shops_sold', 'Trade', [1, 10, 50, 200],
    n => `${n} Shop Sales`, n => `Sell ${n} items from your player shop.`, (n, one) => one ? `{name} sold 1 item from their shop!` : `{name} sold ${n} items from their shop!`],
  ['mentees', 'Social', [1, 3, 10, 25],
    n => `${n} Mentees`, n => `Guide ${n} accepted students.`, (n, one) => one ? `{name} now guides 1 student!` : `{name} now guides ${n} students!`],
  ['mentor_sessions', 'Social', [1, 5, 25, 100],
    n => `${n} Mentor Sessions`, n => `Complete ${n} mentor sessions.`, (n, one) => one ? `{name} completed 1 mentor session!` : `{name} completed ${n} mentor sessions!`],
  ['events_hosted', 'Social', [1, 5, 20, 50],
    n => `${n} Events Hosted`, n => `Complete ${n} community events as host.`, (n, one) => one ? `{name} hosted 1 community event!` : `{name} hosted ${n} community events!`],
  ['events_attended', 'Social', [1, 10, 50, 200],
    n => `${n} Events Attended`, n => `Attend ${n} completed community events.`, (n, one) => one ? `{name} attended 1 community event!` : `{name} attended ${n} community events!`],
];
for (const [metric, category, needs, nameFn, descFn, msgFn] of MILESTONE_DEFS) {
  needs.forEach((need, i) => {
    const n = numeral(need);
    const tier = i + 1;
    MILESTONES.push({
      key: `ms_${metric}_${need}`, metric, category, need, kind: 'Milestone',
      name: nameFn(n), desc: descFn(n), message: msgFn(n, need === 1),
      // Higher tiers pay better Crowns and more Spiritstone.
      reward: { gold: 100 * tier * tier + Math.min(100000, need * 2), jade: tier },
    });
  });
}
const MILESTONE_BY_KEY = Object.fromEntries(MILESTONES.map(m => [m.key, m]));

const METRIC_LABELS = {
  kills: 'Monsters defeated', wins: 'Field wins', level: 'Level', tower_best: 'Tower floor',
  sites: 'Sites discovered', lore: 'Lore entries', explore_pct: 'World explored %',
  wardrobe: 'Wardrobe looks', commissions: 'Commissions done', shops_sold: 'Shop items sold',
  market_trades: 'Market trades', rare_gathers: 'Rare nodes gathered', masterworks: 'Masterworks crafted',
  friends: 'Friends', mentees: 'Mentees', mentor_sessions: 'Mentor sessions',
  events_hosted: 'Events hosted', events_attended: 'Events attended', guild_points: 'Guild points',
  casino_tournaments: 'Casino tournaments', crafts: 'Items crafted', quests: 'Quests completed',
  dungeons: 'Dungeon bosses defeated', bosses: 'Area bosses defeated', fates: 'FATEs cleared',
  mounts: 'Mounts owned', pets: 'Pets owned',
};

module.exports = {
  CONTINENTS, CONTINENT_BY_ID, REGIONS, REGION_INDEX, SITES, SITE_INDEX, LORE, LORE_INDEX,
  ACHIEVEMENTS, ACHIEVEMENT_BY_KEY, SECRET_ACHIEVEMENTS, MILESTONES, MILESTONE_BY_KEY,
  TOWER_MILESTONES, towerFloor, classStory, CLASS_NAMES,
  METRIC_LABELS, SITES_TOTAL: SITES.length, LORE_TOTAL: LORE.length,
};
