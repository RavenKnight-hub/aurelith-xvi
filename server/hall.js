'use strict';
// Home and guild hall: player home showcases, guestbooks and the shared guild
// hall views. Homes and guild halls themselves are bought elsewhere: homes on
// the World Map (Explore -> Housing) and guild halls on the Guild page.
const { db, getChar, log, now } = require('./db');
const WD = require('./worlddata');
const MD = require('./mountdata');
const { PETS: PET_DEFS } = require('./petdata');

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

db.exec(`
CREATE TABLE IF NOT EXISTS hall_showcase (
  user_id INTEGER PRIMARY KEY,
  quote TEXT NOT NULL DEFAULT '',
  trophy TEXT NOT NULL DEFAULT '',
  updated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS hall_guestbook (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hall_type TEXT NOT NULL,
  owner_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  author_name TEXT NOT NULL,
  message TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hall_guestbook_owner ON hall_guestbook (hall_type, owner_id, id DESC);
CREATE TABLE IF NOT EXISTS hall_guild (
  guild_id INTEGER PRIMARY KEY,
  quote TEXT NOT NULL DEFAULT '',
  updated INTEGER NOT NULL DEFAULT 0
);
`);

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function text(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function usernameOf(userId) {
  const u = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  return u ? u.username : 'Unknown';
}

function showcaseFor(userId) {
  const char = getChar(userId);
  if (!char) return null;
  const sc = db.prepare('SELECT * FROM hall_showcase WHERE user_id = ?').get(userId) || {};
  const mountDef = char.mount ? MD.BY_KEY[char.mount] : null;
  const petDef = char.pet_key ? PET_BY_KEY[char.pet_key] : null;
  let petLevel = null;
  if (petDef) {
    const row = db.prepare('SELECT level FROM user_pets WHERE user_id = ? AND pet_key = ?').get(userId, char.pet_key);
    petLevel = row ? row.level : Math.max(1, char.pet_level || 1);
  }
  return {
    username: usernameOf(userId),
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

function guestbookFor(hallType, ownerId) {
  return db.prepare(`SELECT id, author_id, author_name, message, created FROM hall_guestbook
    WHERE hall_type = ? AND owner_id = ? ORDER BY id DESC LIMIT ?`).all(hallType, ownerId, GUESTBOOK_LIMIT)
    .map(r => ({ id: r.id, authorId: r.author_id, authorName: r.author_name, message: r.message, created: r.created }));
}

function homeView(userId) {
  const home = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(userId);
  if (!home) return null;
  const region = WD.REGION_INDEX[home.region_id];
  const continent = WD.CONTINENT_BY_ID[home.continent_id];
  return {
    ownerName: usernameOf(userId),
    name: home.name,
    style: home.style,
    regionName: region ? region.name : home.region_id,
    continentName: continent ? continent.name : home.continent_id,
    level: home.level,
    visitors: home.visitors || 0,
    created: home.created,
    showcase: showcaseFor(userId),
    guestbook: guestbookFor('home', userId),
  };
}

function crestOf(guild) {
  const own = parse(guild.crest, null);
  return own && own.symbol ? { symbol: own.symbol, color: own.color || '#c8a44a' } : { symbol: '✦', color: '#c8a44a' };
}

function guildHallView(guild) {
  if (!guild) return null;
  const members = db.prepare('SELECT COUNT(*) c FROM chars WHERE guild_id = ?').get(guild.id).c;
  const gh = db.prepare('SELECT * FROM hall_guild WHERE guild_id = ?').get(guild.id) || {};
  const featured = db.prepare(`SELECT c.user_id FROM chars c JOIN users u ON u.id = c.user_id
    WHERE c.guild_id = ? AND COALESCE(u.npc, 0) = 0 ORDER BY c.level DESC, c.user_id ASC LIMIT 6`).all(guild.id);
  return {
    guildId: guild.id,
    name: guild.name,
    tag: guild.tag,
    level: guild.level,
    crest: crestOf(guild),
    leaderName: usernameOf(guild.leader),
    members,
    land: !!guild.land,
    quote: gh.quote || '',
    featured: featured.map(r => showcaseFor(r.user_id)).filter(Boolean),
    guestbook: guild.land ? guestbookFor('guild', guild.id) : [],
  };
}

function guildFor(userId) {
  const char = getChar(userId);
  if (!char || !char.guild_id) return null;
  return db.prepare('SELECT * FROM guilds WHERE id = ?').get(char.guild_id) || null;
}

function view(userId) {
  const home = homeView(userId);
  const guild = guildFor(userId);
  const hall = guild ? guildHallView(guild) : null;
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

function saveShowcase(userId, body = {}) {
  const quote = text(body.quote, QUOTE_MAX);
  const trophy = body.trophy === undefined ? undefined : String(body.trophy || '').trim();
  if (trophy !== undefined && trophy !== '' && !TROPHIES.includes(trophy)) {
    return { error: 'Pick a trophy from the list.' };
  }
  const existing = db.prepare('SELECT * FROM hall_showcase WHERE user_id = ?').get(userId);
  const nextTrophy = trophy === undefined ? (existing ? existing.trophy : '') : trophy;
  db.prepare(`INSERT INTO hall_showcase (user_id, quote, trophy, updated) VALUES (?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET quote = excluded.quote, trophy = excluded.trophy, updated = excluded.updated`)
    .run(userId, quote, nextTrophy, now());
  log(userId, 'Updated the home showcase.');
  return { ok: true, text: 'Showcase saved.', showcase: showcaseFor(userId) };
}

function visitHome(viewerId, rawName) {
  const name = String(rawName || '').trim().toLowerCase().slice(0, 25);
  if (!name) return { error: 'Enter a player name.' };
  const target = db.prepare('SELECT id, username FROM users WHERE username_lc = ?').get(name);
  if (!target) return { error: 'No player has that name.' };
  const home = db.prepare('SELECT * FROM world_housing WHERE user_id = ?').get(target.id);
  if (!home) return { error: `${target.username} does not own a home yet.` };
  if (target.id === viewerId) return { error: 'That is your own home. Open it from My Home.' };
  db.prepare('UPDATE world_housing SET visitors = visitors + 1 WHERE user_id = ?').run(target.id);
  return {
    ok: true,
    home: homeView(target.id),
    canSign: true,
    text: `You visit ${home.name} in ${home.region_id ? (WD.REGION_INDEX[home.region_id]?.name || home.region_id) : 'the wilds'}.`,
  };
}

function signGuestbook(userId, body = {}) {
  const targetType = body.targetType === 'guild' ? 'guild' : 'home';
  const message = text(body.message, MESSAGE_MAX);
  if (!message) return { error: 'Write a message first.' };
  const authorName = usernameOf(userId);
  let ownerId;

  if (targetType === 'home') {
    const name = String(body.name || '').trim().toLowerCase().slice(0, 25);
    if (!name) return { error: 'No home was picked.' };
    const target = db.prepare('SELECT id FROM users WHERE username_lc = ?').get(name);
    if (!target) return { error: 'No player has that name.' };
    if (target.id === userId) return { error: 'You cannot sign your own guestbook.' };
    const home = db.prepare('SELECT 1 FROM world_housing WHERE user_id = ?').get(target.id);
    if (!home) return { error: 'That player does not own a home yet.' };
    ownerId = target.id;
  } else {
    const guildName = String(body.name || '').trim().slice(0, 60);
    const guild = guildName ? db.prepare('SELECT * FROM guilds WHERE lower(name) = lower(?)').get(guildName) : null;
    if (!guild) return { error: 'No guild has that name.' };
    if (!guild.land) return { error: 'That guild does not have a guild hall yet.' };
    const char = getChar(userId);
    if (!char || char.guild_id !== guild.id) return { error: 'Only members of that guild can sign its hall guestbook.' };
    ownerId = guild.id;
  }

  const last = db.prepare(`SELECT created FROM hall_guestbook
    WHERE hall_type = ? AND owner_id = ? AND author_id = ? ORDER BY id DESC LIMIT 1`).get(targetType, ownerId, userId);
  if (last && now() - last.created < SIGN_COOLDOWN_MS) {
    const wait = Math.ceil((SIGN_COOLDOWN_MS - (now() - last.created)) / 1000);
    return { error: `You just signed this guestbook. Wait ${wait} seconds before you sign again.` };
  }

  const info = db.prepare(`INSERT INTO hall_guestbook (hall_type, owner_id, author_id, author_name, message, created)
    VALUES (?,?,?,?,?,?)`).run(targetType, ownerId, userId, authorName, message, now());
  log(userId, targetType === 'guild' ? 'Signed a guild hall guestbook.' : 'Signed a home guestbook.');
  return { ok: true, text: 'Guestbook signed.', id: Number(info.lastInsertRowid), home: targetType === 'home' ? homeView(ownerId) : null };
}

function deleteEntry(userId, body = {}) {
  const id = parseInt(body.id, 10) || 0;
  const row = db.prepare('SELECT * FROM hall_guestbook WHERE id = ?').get(id);
  if (!row) return { error: 'That guestbook entry was not found.' };
  let allowed = row.author_id === userId;
  if (row.hall_type === 'home') {
    if (row.owner_id === userId) allowed = true;
  } else {
    const char = getChar(userId);
    const guild = db.prepare('SELECT * FROM guilds WHERE id = ?').get(row.owner_id);
    if (guild && guild.leader === userId) allowed = true;
    if (char && char.guild_id === row.owner_id && guild && guild.leader === userId) allowed = true;
  }
  if (!allowed) return { error: 'You cannot delete that guestbook entry.' };
  db.prepare('DELETE FROM hall_guestbook WHERE id = ?').run(id);
  return { ok: true, text: 'Guestbook entry removed.', home: row.hall_type === 'home' ? homeView(row.owner_id) : null };
}

function saveGuildQuote(userId, body = {}) {
  const guild = guildFor(userId);
  if (!guild) return { error: 'You are not in a guild.' };
  if (guild.leader !== userId) return { error: 'Only the guild leader can change the guild hall message.' };
  if (!guild.land) return { error: 'Your guild has not bought a guild hall yet.' };
  const quote = text(body.quote, QUOTE_MAX);
  db.prepare(`INSERT INTO hall_guild (guild_id, quote, updated) VALUES (?,?,?)
    ON CONFLICT(guild_id) DO UPDATE SET quote = excluded.quote, updated = excluded.updated`)
    .run(guild.id, quote, now());
  log(userId, 'Updated the guild hall message.');
  return { ok: true, text: 'Guild hall message saved.' };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) { console.error('Hall route failed:', e); if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500); }
  };
  app.get('/api/hall', auth, safe((req, res) => res.json(view(req.userId))));
  app.get('/api/hall/visit', auth, safe((req, res) => {
    const r = visitHome(req.userId, req.query.name);
    if (r.error) return bad(res, r.error);
    res.json(r);
  }));
  app.post('/api/hall/showcase', auth, safe((req, res) => {
    const r = saveShowcase(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/hall/guestbook', auth, safe((req, res) => {
    const r = signGuestbook(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/hall/guestbook/delete', auth, safe((req, res) => {
    const r = deleteEntry(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/hall/guild/quote', auth, safe((req, res) => {
    const r = saveGuildQuote(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
}

module.exports = {
  register, view, showcaseFor, homeView, guildHallView, saveShowcase, visitHome,
  signGuestbook, deleteEntry, saveGuildQuote, TROPHIES, MESSAGE_MAX, QUOTE_MAX,
};
