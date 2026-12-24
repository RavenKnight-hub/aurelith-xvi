'use strict';
// Async Postgres port of server/hall.js. The SQLite module stays in server/.
// Home and guild hall: player home showcases, guestbooks and the shared guild
// hall views. Homes and guild halls themselves are bought elsewhere: homes on
// the World Map (Explore -> Housing) and guild halls on the Guild page.
const { get, all, run, transaction, getChar, log, now } = require('./db');
const WD = require('../worlddata');
const MD = require('../mountdata');
const { PETS: PET_DEFS } = require('../petdata');

const PET_BY_KEY = Object.fromEntries(PET_DEFS.map(p => [p.key, p]));
const TROPHIES = [
  'Adventurer', 'Boss Slayer', 'Master Crafter', 'Trophy Collector',
  'World Explorer', 'Lore Keeper', 'Guild Champion',
];
const MESSAGE_MAX = 200;
const QUOTE_MAX = 200;
const GUESTBOOK_LIMIT = 30;
const SIGN_COOLDOWN_MS = 30 * 1000;
const HOME_COST = 50000;

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function text(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

async function usernameOf(userId) {
  const u = await get('SELECT username FROM users WHERE id = $1', [userId]);
  return u ? u.username : 'Unknown';
}

async function showcaseFor(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const sc = await get('SELECT * FROM hall_showcase WHERE user_id = $1', [userId]) || {};
  const mountDef = char.mount ? MD.BY_KEY[char.mount] : null;
  const petDef = char.pet_key ? PET_BY_KEY[char.pet_key] : null;
  let petLevel = null;
  if (petDef) {
    const row = await get('SELECT level FROM user_pets WHERE user_id = $1 AND pet_key = $2', [userId, char.pet_key]);
    petLevel = row ? row.level : Math.max(1, char.pet_level || 1);
  }
  return {
    username: await usernameOf(userId),
    className: char.class,
    level: char.level,
    title: char.title || null,
    mount: mountDef ? (mountDef.displayName || mountDef.name || null) : null,
    mountRarity: mountDef ? (mountDef.rarityName || null) : null,
    pet: petDef ? petDef.name : null,
    petLevel,
    trophy: sc.trophy || '',
    quote: sc.quote || '',
    updated: sc.updated || 0,
  };
}

async function guestbookFor(hallType, ownerId) {
  const rows = await all(`SELECT id, author_id, author_name, message, created FROM hall_guestbook
    WHERE hall_type = $1 AND owner_id = $2 ORDER BY id DESC LIMIT $3`, [hallType, ownerId, GUESTBOOK_LIMIT]);
  return rows.map(r => ({ id: r.id, authorId: r.author_id, authorName: r.author_name, message: r.message, created: r.created }));
}

async function homeView(userId) {
  const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [userId]);
  if (!home) return null;
  const region = WD.REGION_INDEX[home.region_id];
  const continent = WD.CONTINENT_BY_ID[home.continent_id];
  return {
    ownerName: await usernameOf(userId),
    name: home.name,
    style: home.style,
    regionName: region ? region.name : home.region_id,
    continentName: continent ? continent.name : home.continent_id,
    level: home.level,
    visitors: home.visitors || 0,
    created: home.created,
    showcase: await showcaseFor(userId),
    guestbook: await guestbookFor('home', userId),
  };
}

function crestOf(guild) {
  const own = parse(guild.crest, null);
  return own && own.symbol ? { symbol: own.symbol, color: own.color || '#c8a44a' } : { symbol: '✦', color: '#c8a44a' };
}

async function guildHallView(guild) {
  if (!guild) return null;
  const members = (await get('SELECT COUNT(*)::int AS c FROM chars WHERE guild_id = $1', [guild.id])).c;
  const gh = await get('SELECT * FROM hall_guild WHERE guild_id = $1', [guild.id]) || {};
  const featured = await all(`SELECT c.user_id FROM chars c JOIN users u ON u.id = c.user_id
    WHERE c.guild_id = $1 AND COALESCE(u.npc, 0) = 0 ORDER BY c.level DESC, c.user_id ASC LIMIT 6`, [guild.id]);
  const featuredViews = (await Promise.all(featured.map(r => showcaseFor(r.user_id)))).filter(Boolean);
  return {
    guildId: guild.id,
    name: guild.name,
    tag: guild.tag,
    level: guild.level,
    crest: crestOf(guild),
    leaderName: await usernameOf(guild.leader),
    members,
    land: !!guild.land,
    quote: gh.quote || '',
    featured: featuredViews,
    guestbook: guild.land ? await guestbookFor('guild', guild.id) : [],
  };
}

async function guildFor(userId) {
  const char = await getChar(userId);
  if (!char || !char.guild_id) return null;
  return get('SELECT * FROM guilds WHERE id = $1', [char.guild_id]) || null;
}

async function view(userId) {
  const home = await homeView(userId);
  const guild = await guildFor(userId);
  const hall = guild ? await guildHallView(guild) : null;
  if (hall) hall.isLeader = guild.leader === userId;
  return {
    ok: true,
    myHome: home,
    myGuildHall: hall,
    trophies: TROPHIES,
    homeCost: HOME_COST,
    limits: { message: MESSAGE_MAX, quote: QUOTE_MAX },
  };
}

async function saveShowcase(userId, body = {}) {
  const quote = text(body.quote, QUOTE_MAX);
  const trophy = body.trophy === undefined ? undefined : String(body.trophy || '').trim();
  if (trophy !== undefined && trophy !== '' && !TROPHIES.includes(trophy)) {
    return { error: 'Pick a trophy from the list.' };
  }
  await transaction(async () => {
    const existing = await get('SELECT * FROM hall_showcase WHERE user_id = $1', [userId]);
    const nextTrophy = trophy === undefined ? (existing ? existing.trophy : '') : trophy;
    await run(`INSERT INTO hall_showcase (user_id, quote, trophy, updated) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id) DO UPDATE SET quote = excluded.quote, trophy = excluded.trophy, updated = excluded.updated`,
      [userId, quote, nextTrophy, now()]);
    await log(userId, 'Updated the home showcase.');
  });
  return { ok: true, text: 'Showcase saved.', showcase: await showcaseFor(userId) };
}

async function visitHome(viewerId, rawName) {
  const name = String(rawName || '').trim().toLowerCase().slice(0, 25);
  if (!name) return { error: 'Enter a player name.' };
  const target = await get('SELECT id, username FROM users WHERE username_lc = $1', [name]);
  if (!target) return { error: 'No player has that name.' };
  const home = await get('SELECT * FROM world_housing WHERE user_id = $1', [target.id]);
  if (!home) return { error: `${target.username} does not own a home yet.` };
  if (target.id === viewerId) return { error: 'That is your own home. Open it from My Home.' };
  await run('UPDATE world_housing SET visitors = visitors + 1 WHERE user_id = $1', [target.id]);
  return {
    ok: true,
    home: await homeView(target.id),
    canSign: true,
    text: `You visit ${home.name} in ${home.region_id ? (WD.REGION_INDEX[home.region_id]?.name || home.region_id) : 'the wilds'}.`,
  };
}

async function signGuestbook(userId, body = {}) {
  const targetType = body.targetType === 'guild' ? 'guild' : 'home';
  const message = text(body.message, MESSAGE_MAX);
  if (!message) return { error: 'Write a message first.' };
  const authorName = await usernameOf(userId);
  let ownerId;

  if (targetType === 'home') {
    const name = String(body.name || '').trim().toLowerCase().slice(0, 25);
    if (!name) return { error: 'No home was picked.' };
    const target = await get('SELECT id FROM users WHERE username_lc = $1', [name]);
    if (!target) return { error: 'No player has that name.' };
    if (target.id === userId) return { error: 'You cannot sign your own guestbook.' };
    const home = await get('SELECT 1 AS x FROM world_housing WHERE user_id = $1', [target.id]);
    if (!home) return { error: 'That player does not own a home yet.' };
    ownerId = target.id;
  } else {
    const guildName = String(body.name || '').trim().slice(0, 60);
    const guild = guildName ? await get('SELECT * FROM guilds WHERE lower(name) = lower($1)', [guildName]) : null;
    if (!guild) return { error: 'No guild has that name.' };
    if (!guild.land) return { error: 'That guild does not have a guild hall yet.' };
    const char = await getChar(userId);
    if (!char || char.guild_id !== guild.id) return { error: 'Only members of that guild can sign its hall guestbook.' };
    ownerId = guild.id;
  }

  const last = await get(`SELECT created FROM hall_guestbook
    WHERE hall_type = $1 AND owner_id = $2 AND author_id = $3 ORDER BY id DESC LIMIT 1`,
  [targetType, ownerId, userId]);
  const current = now();
  if (last && current - last.created < SIGN_COOLDOWN_MS) {
    const wait = Math.ceil((SIGN_COOLDOWN_MS - (current - last.created)) / 1000);
    return { error: `You just signed this guestbook. Wait ${wait} seconds before you sign again.` };
  }

  const info = await run(`INSERT INTO hall_guestbook (hall_type, owner_id, author_id, author_name, message, created)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
  [targetType, ownerId, userId, authorName, message, current]);
  await log(userId, targetType === 'guild' ? 'Signed a guild hall guestbook.' : 'Signed a home guestbook.');
  return {
    ok: true,
    text: 'Guestbook signed.',
    id: Number(info.lastInsertRowid),
    home: targetType === 'home' ? await homeView(ownerId) : null,
  };
}

async function deleteEntry(userId, body = {}) {
  const id = parseInt(body.id, 10) || 0;
  const row = await get('SELECT * FROM hall_guestbook WHERE id = $1', [id]);
  if (!row) return { error: 'That guestbook entry was not found.' };
  let allowed = row.author_id === userId;
  if (row.hall_type === 'home') {
    if (row.owner_id === userId) allowed = true;
  } else {
    const char = await getChar(userId);
    const guild = await get('SELECT * FROM guilds WHERE id = $1', [row.owner_id]);
    if (guild && guild.leader === userId) allowed = true;
    if (char && char.guild_id === row.owner_id && guild && guild.leader === userId) allowed = true;
  }
  if (!allowed) return { error: 'You cannot delete that guestbook entry.' };
  await run('DELETE FROM hall_guestbook WHERE id = $1', [id]);
  return {
    ok: true,
    text: 'Guestbook entry removed.',
    home: row.hall_type === 'home' ? await homeView(row.owner_id) : null,
  };
}

async function saveGuildQuote(userId, body = {}) {
  const guild = await guildFor(userId);
  if (!guild) return { error: 'You are not in a guild.' };
  if (guild.leader !== userId) return { error: 'Only the guild leader can change the guild hall message.' };
  if (!guild.land) return { error: 'Your guild has not bought a guild hall yet.' };
  const quote = text(body.quote, QUOTE_MAX);
  await transaction(async () => {
    await run(`INSERT INTO hall_guild (guild_id, quote, updated) VALUES ($1,$2,$3)
      ON CONFLICT (guild_id) DO UPDATE SET quote = excluded.quote, updated = excluded.updated`,
      [guild.id, quote, now()]);
    await log(userId, 'Updated the guild hall message.');
  });
  return { ok: true, text: 'Guild hall message saved.' };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) { console.error('Hall route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/hall', auth, safe(async (req, res) => res.json(await view(req.userId))));
  app.get('/api/hall/visit', auth, safe(async (req, res) => {
    const r = await visitHome(req.userId, req.query.name);
    if (r.error) return bad(res, r.error);
    res.json(r);
  }));
  app.post('/api/hall/showcase', auth, safe(async (req, res) => {
    const r = await saveShowcase(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined });
  }));
  app.post('/api/hall/guestbook', auth, safe(async (req, res) => {
    const r = await signGuestbook(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined });
  }));
  app.post('/api/hall/guestbook/delete', auth, safe(async (req, res) => {
    const r = await deleteEntry(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined });
  }));
  app.post('/api/hall/guild/quote', auth, safe(async (req, res) => {
    const r = await saveGuildQuote(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: stateFor ? await stateFor(req.userId) : undefined });
  }));
}

module.exports = {
  register, view, showcaseFor, homeView, guildHallView, saveShowcase, visitHome,
  signGuestbook, deleteEntry, saveGuildQuote, TROPHIES, MESSAGE_MAX, QUOTE_MAX,
};
