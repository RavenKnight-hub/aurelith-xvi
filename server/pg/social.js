'use strict';
// Async Postgres helpers for the social world profile card and extra rankings.
// The full social world module stays in server/socialworld.js until ported.
const { get, all, getChar } = require('./db');
const seed = require('../seed');
const CL = require('../classes');

const CONTINENTS = {
  valenmark: {
    name: 'Valenmark',
    regions: [
      { id: 'crownlands', name: 'Crownlands' }, { id: 'mistfall', name: 'Mistfall Coast' },
      { id: 'thornwood', name: 'Thornwood' }, { id: 'ashenmarch', name: 'Ashen Marches' },
      { id: 'sunken_dales', name: 'Sunken Dales' }, { id: 'highvale', name: 'Highvale' },
      { id: 'riverwatch', name: 'Riverwatch' }, { id: 'amberfields', name: 'Amberfields' },
      { id: 'kingsroad', name: 'Kingsroad' }, { id: 'westwatch', name: 'Westwatch' },
    ],
  },
  isenreach: {
    name: 'Isenreach',
    regions: [
      { id: 'frostspine', name: 'Frostspine' }, { id: 'iron_steppe', name: 'Iron Steppe' },
      { id: 'glacier_crown', name: 'Glacier Crown' }, { id: 'ashfall_tundra', name: 'Ashfall Tundra' },
      { id: 'pale_sound', name: 'Pale Sound' }, { id: 'wintergate', name: 'Wintergate' },
      { id: 'starfall_basin', name: 'Starfall Basin' }, { id: 'rimehold', name: 'Rimehold' },
      { id: 'coldharbor', name: 'Coldharbor' }, { id: 'white_expanse', name: 'White Expanse' },
    ],
  },
  qadresh: {
    name: 'Qadresh',
    regions: [
      { id: 'sunsteppe', name: 'Sunsteppe' }, { id: 'jade_harbor', name: 'Jade Harbor' },
      { id: 'dunes_of_qar', name: 'Dunes of Qar' }, { id: 'storm_isles', name: 'Storm Isles' },
      { id: 'ember_coast', name: 'Ember Coast' }, { id: 'silk_road', name: 'Silk Road' },
      { id: 'red_canyon', name: 'Red Canyon' }, { id: 'pearl_bay', name: 'Pearl Bay' },
      { id: 'monsoon_hills', name: 'Monsoon Hills' }, { id: 'far_isles', name: 'Far Isles' },
    ],
  },
};

const HALL_STYLES = [
  { key: 'stone', name: 'Stone Keep', desc: 'Thick walls and a warm hearth.' },
  { key: 'timber', name: 'Timber Lodge', desc: 'A tall hall of oak and iron.' },
  { key: 'marble', name: 'Marble Hall', desc: 'Pale stone with gilded arches.' },
  { key: 'obsidian', name: 'Obsidian Bastion', desc: 'Dark glass towers above the gate.' },
];
const HALL_MAX_LEVEL = 10;

function continentName(id) { return CONTINENTS[id] ? CONTINENTS[id].name : id; }
function regionName(continentId, regionId) {
  const c = CONTINENTS[continentId];
  const r = c && c.regions.find((x) => x.id === regionId);
  return r ? r.name : regionId;
}
function styleDef(key) { return HALL_STYLES.find((s) => s.key === key) || HALL_STYLES[0]; }

async function hallView(hall) {
  if (!hall) return null;
  const g = await get('SELECT name, tag FROM guilds WHERE id = $1', [hall.guild_id]);
  const nextCost = hall.level < HALL_MAX_LEVEL ? hall.level * 10000 : null;
  return {
    guildId: hall.guild_id, guildName: g ? g.name : '', guildTag: g ? g.tag : '',
    name: hall.name, continentId: hall.continent_id, continentName: continentName(hall.continent_id),
    regionId: hall.region_id, regionName: regionName(hall.continent_id, hall.region_id),
    style: hall.style, styleName: styleDef(hall.style).name,
    level: hall.level, maxLevel: HALL_MAX_LEVEL, nextLevelCost: nextCost,
    created: hall.created, updated: hall.updated,
    perk: `Hall level ${hall.level}: a grand meeting place for the guild and a place on your profile card.`,
  };
}

async function rankingsExtra() {
  const classes = CL.CLASSES.map((c) => c.name);
  const classMap = new Map(classes.map((name) => [name, []]));
  const classRows = await all(`SELECT u.username, c.class, c.level, c.exp, c.kills, COALESCE(g.tag, '') AS tag
    FROM chars c JOIN users u ON u.id = c.user_id LEFT JOIN guilds g ON g.id = c.guild_id
    WHERE u.npc = 0 ORDER BY c.level DESC, c.exp DESC, c.kills DESC`);
  for (const r of classRows) {
    if (!classMap.has(r.class)) classMap.set(r.class, []);
    const list = classMap.get(r.class);
    if (list.length < 25) list.push({ username: r.username, level: r.level, exp: r.exp, kills: r.kills, tag: r.tag });
  }
  const byClass = [...classMap.entries()].map(([className, entries]) => ({ className, entries }));

  const areas = seed.AREAS || [];
  const areaMap = new Map(areas.map((a) => [a.id, []]));
  const areaRows = await all(`SELECT ak.area_id, ak.kills, u.username
    FROM area_kills ak JOIN users u ON u.id = ak.user_id
    WHERE u.npc = 0 ORDER BY ak.kills DESC, u.username_lc ASC`);
  for (const r of areaRows) {
    if (!areaMap.has(r.area_id)) areaMap.set(r.area_id, []);
    const list = areaMap.get(r.area_id);
    if (list.length < 25) list.push({ username: r.username, kills: r.kills });
  }
  const areasById = Object.fromEntries(areas.map((a) => [a.id, a.name]));
  const byArea = [...areaMap.entries()].map(([areaId, entries]) => ({
    areaId, name: areasById[areaId] || `Area ${areaId}`, entries,
  })).sort((a, b) => a.areaId - b.areaId);

  const tower = await all(`SELECT u.username, t.best, t.floor, t.cleared
    FROM world_tower t JOIN users u ON u.id = t.user_id WHERE u.npc = 0
    ORDER BY t.best DESC, t.cleared DESC, u.username_lc ASC LIMIT 50`);
  const explore = (await all(`SELECT u.username, COUNT(*)::int AS sites
    FROM world_explore e JOIN users u ON u.id = e.user_id WHERE u.npc = 0
    GROUP BY u.id, u.username, u.username_lc ORDER BY sites DESC, u.username_lc ASC LIMIT 50`))
    .map((r) => ({ username: r.username, sites: r.sites, pct: Math.min(100, Math.round((r.sites / 300) * 100)) }));
  return { byClass, byArea, tower, explore };
}

async function profileCard(userId) {
  const acceptedFriends = (await get("SELECT COUNT(*)::int AS c FROM friends WHERE status = 'accepted' AND (requester = $1 OR recipient = $1)", [userId])).c;
  const char = await getChar(userId);
  let guildHall = null;
  if (char && char.guild_id) {
    const hall = await get('SELECT * FROM guild_halls WHERE guild_id = $1', [char.guild_id]);
    if (hall) guildHall = await hallView(hall);
  }
  const mentorSessions = (await get('SELECT COUNT(*)::int AS c FROM mentor_sessions WHERE mentor = $1 OR mentee = $1', [userId])).c;
  const mentees = (await get("SELECT COUNT(*)::int AS c FROM mentor_links WHERE mentor = $1 AND status = 'accepted'", [userId])).c;
  const friends = (await all(`SELECT f.requester, f.recipient, u1.username AS rname, u2.username AS pname
    FROM friends f JOIN users u1 ON u1.id = f.requester JOIN users u2 ON u2.id = f.recipient
    WHERE f.status = 'accepted' AND (f.requester = $1 OR f.recipient = $1) ORDER BY f.id DESC LIMIT 12`, [userId]))
    .map((f) => ({ username: f.requester === userId ? f.pname : f.rname }));
  return { friendsCount: acceptedFriends, friends, guildHall, mentorSessions, mentees };
}

module.exports = { rankingsExtra, profileCard };
