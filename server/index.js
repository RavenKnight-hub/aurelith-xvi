'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
// All server routes use the async Postgres layer under server/pg/.
const PDB = require('./pg/db');
const CORE = require('./pg/coreextra');
const CHATADMIN = require('./pg/chatadmin');
const PARTYRAID = require('./pg/partyraid');
const EVERWATCH = require('./pg/everwatch');
const PG_COURIER = require('./pg/mail');
const PG_TOKENS = require('./pg/tokens');
const PG_GUILD = require('./pg/guild');
const PG_GB = require('./pg/guildboss');
const PG_FATES = require('./pg/fates');
const PG_STORY = require('./pg/story');
const PG_ENDGAME = require('./pg/endgame');
const G = require('./pg/game');
const QL = require('./quests');
const R = require('./raids');
const CL = require('./classes');
const P = require('./pg/passive');
const GC = require('./pg/gc');
const B = require('./pg/boosts');
const QOL = require('./pg/qol');
const GA = require('./pg/gauges');
const LBM = require('./limitbreak');
const PROF = require('./pg/professions');
const PETS = require('./pg/pets');
const MOUNTS = require('./pg/mounts');
const TITLES = require('./pg/titles');
const TICKETS = require('./pg/tickets');
const WORLD = require('./pg/world');
const TRADE = require('./pg/trade');
const SOCIAL = require('./pg/socialworld');
const HUNTS = require('./pg/hunts');
const STICKERS = require('./pg/stickers');
const RETAINERS = require('./pg/retainers');
const WORKSHOP = require('./pg/workshop');
const CARDS = require('./pg/cards');
const RACING = require('./pg/racing');
const DUMMY = require('./pg/dummy');
const EXTRACTION = require('./pg/extraction');
const EXPLORATION = require('./pg/exploration');
const LOADOUTS = require('./pg/loadouts');
const PVP = require('./pg/pvp');
const VANGUARD = require('./pg/vanguard');
const TRIAD = require('./pg/triad');
const EVENTS = require('./pg/events');
const TOTP = require('./totp');
const COOKING = require('./pg/cooking');
const FISHING = require('./pg/fishing');
const GUILDPROJECTS = require('./pg/guildprojects');
const PETBATTLES = require('./pg/petbattles');
const HALL = require('./pg/hall');

// Email confirmation. A key is optional: without it the link is shown on screen.
const MAIL_KEY = process.env.RESEND_API_KEY || '';
const MAIL_FROM = process.env.MAIL_FROM || 'Aurelith XVI: Echoes of the Astral Tide <noreply@lyrania.co.uk>';

const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');

// The real player address, not the proxy. Cloudflare sends it in its own header.
// X-Forwarded-For is used as a fallback, and only its right-most public entry.
function clientIp(req) {
  const direct = req.headers['cf-connecting-ip'] || req.headers['x-real-ip'];
  if (direct) return String(direct).trim();
  const list = String(req.headers['x-forwarded-for'] || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  const isPrivate = (ip) => /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(ip);
  for (let i = list.length - 1; i >= 0; i--) {
    if (!isPrivate(list[i])) return list[i];
  }
  return list[list.length - 1] || req.socket.remoteAddress || 'unknown';
}

// Session cookie options. The Secure flag is on when the site is served over
// HTTPS (directly or through a proxy that sets X-Forwarded-Proto) or when
// BASE_URL is an HTTPS address. Local HTTP development stays without it.
function sessionCookieOptions(req) {
  const https = req.secure || /^https:\/\//i.test(BASE_URL);
  return { httpOnly: true, sameSite: 'lax', secure: https };
}

function siteUrl(req) {
  if (BASE_URL) return BASE_URL;
  const host = req.get('x-forwarded-host') || req.get('host');
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  return `${proto}://${host}`;
}

function verifyLink(req, t) {
  return `${siteUrl(req)}/verify?token=${encodeURIComponent(t)}`;
}

async function sendVerifyMail(email, username, link) {
  if (!MAIL_KEY) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${MAIL_KEY}` },
      body: JSON.stringify({
        from: MAIL_FROM,
        to: email,
        subject: 'Confirm your Aurelith XVI: Echoes of the Astral Tide account',
        html: `<p>Welcome to Aurelith XVI: Echoes of the Astral Tide, ${username}.</p><p><a href="${link}">Confirm your account</a></p><p>If you did not sign up, ignore this email.</p>`,
      }),
    });
    return r.ok;
  } catch { return false; }
}

const { ITEMS, MOBS, AREAS, SHOP_STOCK, MOB_BY_ID, AREA_BY_ID } = G;
const { TIERS, SLOTS, starterGearFor, gearId } = require('./seed');
const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
const now = () => Date.now();

app.use('/api/avatar', express.json({ limit: '400kb' }));
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());
app.use(express.static(PUBLIC, { extensions: ['html'] }));

// ---------- helpers -------------------------------------------------------
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const newSalt = () => crypto.randomBytes(8).toString('hex');
const token = () => crypto.randomBytes(24).toString('hex');

function clean(s, max = 40) { return String(s ?? '').trim().slice(0, max); }
function bad(res, msg, code = 400) { return res.status(code).json({ error: msg }); }

async function auth(req, res, next) {
  try {
    const t = req.cookies?.aurelith_session;
    if (!t) return bad(res, 'Not logged in.', 401);
    const row = await PDB.get('SELECT user_id FROM sessions WHERE token = $1', [t]);
    if (!row) return bad(res, 'Session expired. Please log in again.', 401);
    const flag = await PDB.get('SELECT banned, ban_reason FROM users WHERE id = $1', [row.user_id]);
    if (flag && flag.banned) {
      await PDB.run('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
      return bad(res, `This account is banned${flag.ban_reason ? `: ${flag.ban_reason}` : '.'}`, 403);
    }
    req.userId = row.user_id;
    await PDB.run('UPDATE users SET last_seen = $1 WHERE id = $2', [now(), req.userId]);
    const ch = await PDB.getChar(req.userId);
    if (!ch) return bad(res, 'No character.', 401);
    req.char = ch;
    next();
  } catch (e) {
    console.error('Auth lookup failed:', e);
    if (!res.headersSent) return bad(res, 'Something went wrong. Try again.', 500);
  }
}

function shopStockFor(char) {
  const ids = [...SHOP_STOCK, ...starterGearFor(char.class)];
  return ids.filter(id => ITEMS[id]).map(id => ({
    id, name: ITEMS[id].name, price: ITEMS[id].price, desc: ITEMS[id].desc || '',
    kind: ITEMS[id].kind, rarity: 0, cls: ITEMS[id].cls || null,
  }));
}

async function stateFor(userId) {
  try { await PG_TOKENS.settle(userId); } catch (e) { console.error('Token chest settle failed', e); }
  await regen(userId);
  const char = await PDB.getChar(userId);
  const snap = await G.playerSnapshot(userId);
  const area = AREA_BY_ID[char.area_id] || AREAS[0];
  const night = G.nightForChar(char);
  return {
    user: snap,
    inventory: await G.inventoryFor(userId),
    area,
    areas: AREAS,
    night,
    mobs: MOBS.filter(m => m.areaId === area.id).map(m => ({
      id: m.id, name: m.name, areaId: m.areaId, level: m.level,
      health: night.active ? Math.round(m.health * night.mult) : m.health,
      baseHealth: m.health, nightHealth: Math.round(m.health * G.NIGHT_MULT),
      element: m.element, magic: m.magic,
    })),
    duties: await PG_ENDGAME.decorateDuties(userId, R.dutyList(area.id, char.level)),
    boss: await CORE.bossFor(area.id, undefined, night),
    fate: await PG_FATES.activeIn(area.id, night.active ? night.mult : 1),
    logs: await PDB.recentLogs(userId, 40),
    online: await PDB.onlineCount(),
    news: await PDB.all('SELECT * FROM news ORDER BY created DESC, id DESC LIMIT 6'),
    shopStock: shopStockFor(char),
    pets: await PETS.listFor(userId),
    mounts: await MOUNTS.listFor(userId),
    isKeeper: await MOUNTS.isKeeper(userId),
    templeCosts: { jade: 10 },
    boostDefs: B.LIST,
    boostInfo: B.info(char),
    mailUnread: await PG_COURIER.unreadCount(userId),
    supportTickets: await TICKETS.activeCount(userId),
    mailNotice: await PG_COURIER.latestNotice(userId),
    supportNotice: await TICKETS.latestSupportReply(userId),
    classStory: await WORLD.classStorySummary(userId),
  };
}

// ---------- pets & bosses -------------------------------------------------
async function regen(userId) {
  const char = await PDB.getChar(userId);
  if (!char) return;
  const stats = await G.statsFor(char);
  if (char.health_now >= stats.health) {
    await PDB.run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [stats.health, now(), userId]);
  } else {
    const since = char.hp_at || now();
    const gained = Math.floor((now() - since) / 3000);
    if (gained > 0) {
      const hp = Math.min(stats.health, char.health_now + gained);
      await PDB.run('UPDATE chars SET health_now = $1, hp_at = $2 WHERE user_id = $3', [hp, now(), userId]);
    }
  }
  await PROF.regenGp(await PDB.getChar(userId));
}

// ---------- auth routes ---------------------------------------------------
app.post('/api/register', async (req, res) => {
  const username = clean(req.body.username, 25);
  const email = clean(req.body.email, 80).toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm || '');
  const gender = ['Male', 'Female', 'Non-Binary'].includes(req.body.gender) ? req.body.gender : 'Male';
  const refCode = clean(req.body.ref, 10);
  const wanted = clean(req.body.class, 30);
  const className = CL.CLASSES.some(c => c.name === wanted) ? wanted : CL.DEFAULT_CLASS;

  if (!/^[A-Za-z]{4,25}$/.test(username)) return bad(res, 'Username must be 4 to 25 letters, no numbers or symbols.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email address.');
  if (password.length < 5) return bad(res, 'Password must be at least 5 characters.');
  if (password !== confirm) return bad(res, 'Passwords do not match.');
  if (!req.body.tos) return bad(res, 'You must accept the Terms of Service.');
  if (await PDB.get('SELECT id FROM users WHERE username_lc = $1', [username.toLowerCase()])) return bad(res, 'That username is already taken.');
  if (await PDB.get('SELECT id FROM users WHERE email = $1', [email])) return bad(res, 'That email already has an account.');
  // Three accounts an hour and ten a day from one address.
  const ip = clientIp(req);
  const perHour = (await PDB.get('SELECT COUNT(*)::int AS c FROM users WHERE ip = $1 AND created > $2', [ip, now() - 3600000])).c;
  const perDay = (await PDB.get('SELECT COUNT(*)::int AS c FROM users WHERE ip = $1 AND created > $2', [ip, now() - 86400000])).c;
  if (perHour >= 3 || perDay >= 10) return bad(res, 'Too many accounts from this address. Try again later.');

  const salt = newSalt();
  const vt = token();
  await PDB.transaction(async () => {
    const info = await PDB.run('INSERT INTO users (username,username_lc,email,pass,gender,ref_code,ip,created,last_seen,verify_token) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
      [username, username.toLowerCase(), email, `${salt}:${hash(password, salt)}`, gender, refCode || null, ip, now(), now(), vt]);
    const id = info.lastInsertRowid;
    await PDB.setLedgerContext({ source: 'New account', actorId: id, actorName: username });
    await PDB.createChar(id, refCode, className);
    const t = token();
    await PDB.run('INSERT INTO sessions (token,user_id,created) VALUES ($1,$2,$3)', [t, id, now()]);
    res.cookie('aurelith_session', t, { ...sessionCookieOptions(req), maxAge: 30 * 864e5 });
  });
  const link = verifyLink(req, vt);
  const sent = await sendVerifyMail(email, username, link);
  res.json({ ok: true, emailSent: sent, verifyPath: `/verify?token=${encodeURIComponent(vt)}` });
});

app.get('/verify', async (req, res) => {
  const t = String(req.query.token || '');
  const u = t ? await PDB.get('SELECT id FROM users WHERE verify_token = $1', [t]) : null;
  if (!u) return res.redirect('/?verify=bad');
  await PDB.run('UPDATE users SET verified = 1, verify_token = NULL WHERE id = $1', [u.id]);
  res.redirect('/game?verified=1');
});

app.post('/api/resend', auth, async (req, res) => {
  const user = await PDB.get('SELECT id, username, email, verified, verify_token FROM users WHERE id = $1', [req.userId]);
  if (!user) return bad(res, 'No account.');
  if (user.verified) return bad(res, 'Your email is already confirmed.');
  const vt = user.verify_token || token();
  await PDB.run('UPDATE users SET verify_token = $1 WHERE id = $2', [vt, user.id]);
  const link = verifyLink(req, vt);
  const sent = await sendVerifyMail(user.email, user.username, link);
  res.json({ ok: true, emailSent: sent, verifyPath: `/verify?token=${encodeURIComponent(vt)}` });
});

const TOTP_FAILS = new Map();
async function userTotp(userId) {
  return PDB.get('SELECT id, username, totp_secret, totp_enabled, totp_recovery, totp_last_step FROM users WHERE id = $1', [userId]);
}
function recoveryHashes(json) {
  try { const list = JSON.parse(json || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}

app.post('/api/login', async (req, res) => {
  const username = clean(req.body.username, 25).toLowerCase();
  const password = String(req.body.password || '');
  const user = await PDB.get('SELECT * FROM users WHERE username_lc = $1', [username]);
  if (!user) return bad(res, 'Wrong username or password.');
  const [salt, stored] = user.pass.split(':');
  if (hash(password, salt) !== stored) return bad(res, 'Wrong username or password.');
  if (user.banned) return bad(res, `This account is banned${user.ban_reason ? `: ${user.ban_reason}` : '.'}`, 403);
  if (user.totp_enabled) {
    const fail = TOTP_FAILS.get(user.id);
    if (fail && fail.count >= 5 && fail.until > now()) {
      return res.status(429).json({ error: 'Too many wrong authenticator codes. Wait 5 minutes.' });
    }
    const code = String(req.body.code || '').trim();
    if (!code) return res.json({ ok: false, twoFactor: true, error: 'Enter the code from your authenticator app.' });
    let passed = false;
    let matchedCounter = null;
    let usedRecovery = false;
    if (/^\d{6}$/.test(code)) {
      const v = TOTP.verify(user.totp_secret, code);
      if (v.ok && v.counter > (user.totp_last_step || 0)) { passed = true; matchedCounter = v.counter; }
    } else {
      const hash = TOTP.hashRecovery(code);
      const list = recoveryHashes(user.totp_recovery);
      if (list.includes(hash)) {
        passed = true; usedRecovery = true;
        await PDB.run('UPDATE users SET totp_recovery = $1 WHERE id = $2', [JSON.stringify(list.filter((h) => h !== hash)), user.id]);
      }
    }
    if (!passed) {
      const prev = TOTP_FAILS.get(user.id);
      const count = (prev && prev.until > now() ? prev.count : 0) + 1;
      TOTP_FAILS.set(user.id, { count, until: now() + 5 * 60000 });
      return res.json({ ok: false, twoFactor: true, error: 'That authenticator code is not valid. Try again.' });
    }
    if (matchedCounter !== null) await PDB.run('UPDATE users SET totp_last_step = $1 WHERE id = $2', [matchedCounter, user.id]);
    TOTP_FAILS.delete(user.id);
  }
  const t = token();
  await PDB.transaction(async () => {
    await PDB.run('INSERT INTO sessions (token,user_id,created) VALUES ($1,$2,$3)', [t, user.id, now()]);
    await PDB.run('UPDATE users SET last_seen = $1 WHERE id = $2', [now(), user.id]);
  });
  res.cookie('aurelith_session', t, {
    ...sessionCookieOptions(req),
    maxAge: req.body.remember ? 365 * 864e5 : 864e5,
  });
  res.json({ ok: true });
});

app.get('/api/security/authenticator', auth, async (req, res) => {
  const u = await userTotp(req.userId);
  res.json({ enabled: !!(u && u.totp_enabled), recoveryCodesLeft: recoveryHashes(u ? u.totp_recovery : '[]').length });
});

app.post('/api/security/authenticator/setup', auth, async (req, res) => {
  const u = await userTotp(req.userId);
  if (!u) return bad(res, 'No character.');
  if (u.totp_enabled) return bad(res, 'Authenticator app is already on. Turn it off first to set up a new one.');
  const secret = TOTP.generateSecret();
  await PDB.run("UPDATE users SET totp_secret = $1, totp_enabled = 0, totp_recovery = '[]', totp_last_step = 0 WHERE id = $2", [secret, req.userId]);
  res.json({ ok: true, secret, issuer: 'Aurelith XVI: Echoes of the Astral Tide', account: u.username, otpauthUrl: TOTP.otpauthUrl(u.username, secret) });
});

app.post('/api/security/authenticator/enable', auth, async (req, res) => {
  const u = await userTotp(req.userId);
  if (!u) return bad(res, 'No character.');
  if (u.totp_enabled) return bad(res, 'Authenticator app is already on.');
  if (!u.totp_secret) return bad(res, 'Start the authenticator setup first.');
  const v = TOTP.verify(u.totp_secret, req.body?.code);
  if (!v.ok) return bad(res, 'That code is not valid. Check the time on your phone and try again.');
  const codes = TOTP.generateRecoveryCodes(8);
  await PDB.run('UPDATE users SET totp_enabled = 1, totp_recovery = $1, totp_last_step = 0 WHERE id = $2',
    [JSON.stringify(codes.map(TOTP.hashRecovery)), req.userId]);
  res.json({ ok: true, recoveryCodes: codes });
});

app.post('/api/security/authenticator/disable', auth, async (req, res) => {
  const u = await userTotp(req.userId);
  if (!u) return bad(res, 'No character.');
  if (!u.totp_enabled) return bad(res, 'Authenticator app is not on.');
  const code = String(req.body?.code || '').trim();
  let ok = false;
  if (/^\d{6}$/.test(code)) {
    const v = TOTP.verify(u.totp_secret, code);
    ok = v.ok && v.counter > (u.totp_last_step || 0);
  } else if (code) {
    ok = recoveryHashes(u.totp_recovery).includes(TOTP.hashRecovery(code));
  }
  if (!ok) return bad(res, 'Enter a valid current code or recovery code to turn off the authenticator.');
  await PDB.run("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_recovery = '[]', totp_last_step = 0 WHERE id = $1", [req.userId]);
  res.json({ ok: true });
});

app.post('/api/logout', async (req, res) => {
  const t = req.cookies?.aurelith_session;
  if (t) await PDB.run('DELETE FROM sessions WHERE token = $1', [t]);
  res.clearCookie('aurelith_session', sessionCookieOptions(req));
  res.json({ ok: true });
});

app.post('/api/forgot', async (req, res) => {
  const username = clean(req.body.username, 25).toLowerCase();
  const email = clean(req.body.email, 80).toLowerCase();
  const user = await PDB.get('SELECT * FROM users WHERE username_lc = $1 AND email = $2', [username, email]);
  if (!user) return bad(res, 'No account matches that username and email.');
  const pw = crypto.randomBytes(4).toString('hex');
  const salt = newSalt();
  await PDB.run('UPDATE users SET pass = $1 WHERE id = $2', [`${salt}:${hash(pw, salt)}`, user.id]);
  res.json({ ok: true, message: `A new password has been sent to ${email}. (Demo build: your new password is ${pw}.)` });
});

// ---------- public data ---------------------------------------------------
app.get('/api/site', async (req, res) => {
  res.json({
    online: await PDB.onlineCount(),
    news: await PDB.all("SELECT * FROM news WHERE kind = 'news' ORDER BY created DESC, id DESC LIMIT 5"),
    updates: await PDB.all("SELECT * FROM news WHERE kind = 'update' ORDER BY created DESC, id DESC LIMIT 3"),
    loggedIn: !!(req.cookies?.aurelith_session && await PDB.get('SELECT 1 AS x FROM sessions WHERE token = $1', [req.cookies.aurelith_session])),
  });
});

app.get('/api/state', auth, async (req, res) => {
  res.json(await stateFor(req.userId));
});

app.get('/api/areas', auth, async (req, res) => res.json({ areas: AREAS, mobs: MOBS }));

// ---------- travel & combat ----------------------------------------------
app.post('/api/travel', auth, async (req, res) => {
  const areaId = parseInt(req.body.areaId, 10);
  const area = AREA_BY_ID[areaId];
  if (!area) return bad(res, 'No such area.');
  await PDB.transaction(async () => {
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    if (!char) return bad(res, 'No character.');
    if (char.level < area.reqLevel) return bad(res, `You must be level ${area.reqLevel} to travel to ${area.name}.`);
    if (char.area_id === areaId) return bad(res, 'You are already there.');
    // Leaving an area costs 1 platinum for each level of the area you are in.
    const cut = await PG_GUILD.effect(req.userId, 'travel');
    const cost = Math.max(0, Math.round(char.area_id * 1000000 * (1 - cut / 100)));
    if (char.gold < cost) return bad(res, `Leaving this area costs ${cost / 1000000}p Crowns.`);
    await PDB.run('UPDATE chars SET area_id = $1, gold = gold - $2 WHERE user_id = $3', [areaId, cost, req.userId]);
    await PDB.run('DELETE FROM logs WHERE user_id = $1', [req.userId]);
    await PDB.log(req.userId, `You travel to ${area.name}.`);
    await TITLES.seeArea(req.userId, areaId);
    res.json({ ok: true, area, cost });
  });
});

async function saveTimezoneSetting(userId, body = {}) {
  const off = G.clampTzOffset(body.offsetMinutes ?? body.tzOffset);
  if (off === null) return null;
  const char = await PDB.getChar(userId);
  if (!char) return null;
  const settings = G.parse(char.settings, {});
  let changed = false;
  if (settings.tzOffset !== off) { settings.tzOffset = off; changed = true; }
  const name = body.tzName ? clean(body.tzName, 80) : '';
  if (name && settings.tzName !== name) { settings.tzName = name; changed = true; }
  if (changed) await PDB.run('UPDATE chars SET settings = $1 WHERE user_id = $2', [JSON.stringify(settings), userId]);
  return off;
}

const lastFight = new Map();
const ATTACK_COOLDOWN = 1900;

app.post('/api/fight', auth, async (req, res) => {
  const mobId = clean(req.body.mobId, 20);
  if (!MOB_BY_ID[mobId] && !/^(raid|trial)_\d+/.test(mobId)) return bad(res, 'No such monster.');
  if (now() - (lastFight.get(req.userId) || 0) < ATTACK_COOLDOWN) {
    return bad(res, 'Your action timer is still running.');
  }
  if (G.clampTzOffset(req.body.tzOffset) !== null) await saveTimezoneSetting(req.userId, { offsetMinutes: req.body.tzOffset });
  const r = await G.fightOnce(req.userId, mobId);
  if (r.error) return bad(res, r.error);
  lastFight.set(req.userId, now());
  res.json({ ...r, state: await stateFor(req.userId) });
});

app.post('/api/auto', auth, async (req, res) => {
  const mobId = clean(req.body.mobId, 20);
  if (!MOB_BY_ID[mobId]) return bad(res, 'No such monster.');
  if (G.clampTzOffset(req.body.tzOffset) !== null) await saveTimezoneSetting(req.userId, { offsetMinutes: req.body.tzOffset });
  const r = await G.autoFight(req.userId, mobId, req.body.count);
  res.json({ ...r, state: await stateFor(req.userId) });
});

app.post('/api/heal', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row) return bad(res, 'Item not found.');
    const def = ITEMS[row.item_id];
    if (!def || def.kind !== 'potion') return bad(res, 'That is not a potion.');
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    if (!char) return bad(res, 'No character.');
    const stats = await G.statsFor(char);
    if (char.health_now >= stats.health) return bad(res, 'You are already at full health.');
    const healed = Math.round(def.heal * (1 + await PG_GUILD.effect(req.userId, 'potion') / 100) * (1 + await GC.bonus(req.userId, 'heal') * 0.15));
    await PDB.run('UPDATE chars SET health_now = $1 WHERE user_id = $2', [Math.min(stats.health, char.health_now + healed), req.userId]);
    await PDB.removeInvId(req.userId, invId, 1);
    res.json({ ok: true, healed, state: await stateFor(req.userId) });
  });
});

// ---------- equipment -----------------------------------------------------
app.post('/api/equip', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row) return bad(res, 'Item not found.');
    const def = ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') return bad(res, 'You cannot equip that.');
    const char = await PDB.getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    if (def.cls && def.cls !== char.class) return bad(res, `That gear is for ${def.cls} only.`);
    if (char.level < def.reqLevel) return bad(res, `You need level ${def.reqLevel} for that.`);
    const equipped = await PDB.all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [req.userId]);
    const same = equipped.find(i => ITEMS[i.item_id]?.slot === def.slot);
    if (same) {
      if (same.id === row.id) return bad(res, 'That item is already equipped.');
      await PDB.run('UPDATE items SET equipped = 0 WHERE id = $1', [same.id]);
    }
    await PDB.run('UPDATE items SET equipped = 1 WHERE id = $1', [row.id]);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });
});

app.post('/api/unequip', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  await PDB.run('UPDATE items SET equipped = 0 WHERE id = $1 AND owner = $2', [invId, req.userId]);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

const upgradeCost = (inst) => {
  const def = ITEMS[inst.item_id];
  return Math.round((def.price * 0.35) * (1 + inst.upgrade * 0.6));
};

app.post('/api/upgrade', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  const times = G.clamp(parseInt(req.body.times, 10) || 1, 1, 100);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row) return bad(res, 'Item not found.');
    if (!ITEMS[row.item_id] || ITEMS[row.item_id].kind !== 'gear') return bad(res, 'Only gear can be upgraded.');
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    if (!char) return bad(res, 'No character.');
    let inst = { ...row };
    let paid = 0;
    let done = 0;
    let gold = char.gold;
    while (done < times && inst.upgrade < 200) {
      const cost = upgradeCost(inst);
      if (gold < cost) break;
      gold -= cost; paid += cost;
      inst.upgrade++; done++;
    }
    if (!done) return bad(res, 'You cannot afford the next upgrade.');
    await PDB.run('UPDATE chars SET gold = $1 WHERE user_id = $2', [gold, req.userId]);
    await PDB.run('UPDATE items SET upgrade = $1 WHERE id = $2', [inst.upgrade, row.id]);
    res.json({ ok: true, levels: done, paid, state: await stateFor(req.userId) });
  });
});

app.post('/api/orb', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  const orb = clean(req.body.orb, 20);
  const orbDef = ITEMS[orb];
  if (!orbDef || orbDef.kind !== 'orb') return bad(res, 'Choose an orb.');
  await PDB.transaction(async () => {
    if (await PDB.countItem(req.userId, orb) < 1) return bad(res, 'You do not have that orb.');
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row) return bad(res, 'Item not found.');
    const def = ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') return bad(res, 'Only gear can take an orb.');
    const current = Number(row.rarity) || 0;
    if (current >= 4) return bad(res, 'That gear is already Legendary.');
    const next = current + 1;
    if (Number(orbDef.rarity) !== next) {
      const needed = Object.values(ITEMS).find((it) => it.kind === 'orb' && Number(it.rarity) === next);
      return bad(res, `${orbDef.name} cannot upgrade ${G.RARITY[current]} gear.${needed ? ` Use ${needed.name}.` : ''}`);
    }
    await PDB.removeItem(req.userId, orb, 1);
    await PDB.run('UPDATE items SET rarity = $1 WHERE id = $2', [next, row.id]);
    res.json({ ok: true, steps: 1, rarity: G.RARITY[next], state: await stateFor(req.userId) });
  });
});

// ---------- shop, temple, quests -----------------------------------------
app.post('/api/shop/buy', auth, async (req, res) => {
  const itemId = clean(req.body.itemId, 20);
  const qty = G.clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
  const def = ITEMS[itemId];
  await PDB.transaction(async () => {
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    if (!char) return bad(res, 'No character.');
    const allowed = SHOP_STOCK.includes(itemId) || starterGearFor(char.class).includes(itemId);
    if (!def || !allowed) return bad(res, 'The shop does not sell that.');
    if (def.cls && def.cls !== char.class) return bad(res, `That gear is for ${def.cls} only.`);
    const cost = def.price * qty;
    if (char.gold < cost) return bad(res, 'You cannot afford that.');
    await PDB.setLedgerContext({ source: 'Shop purchase', actorId: req.userId, targetName: 'NPC Shop', note: `${qty} x ${def.name}` });
    await PDB.run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [cost, req.userId]);
    await PDB.addItem(req.userId, itemId, qty);
    res.json({ ok: true, cost, state: await stateFor(req.userId) });
  });
});

app.post('/api/shop/sell', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  const qty = G.clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row || row.equipped) return bad(res, 'You cannot sell that.');
    const def = ITEMS[row.item_id];
    if (!def) return bad(res, 'Item not found.');
    if (def.relic) return bad(res, 'Relic weapons cannot be sold.');
    if (def.kind === 'mount') return bad(res, 'Mounts cannot be sold. They stay in your collection.');
    const take = Math.min(qty, row.qty);
    const value = Math.round(def.price * 0.4) * take;
    await PDB.setLedgerContext({ source: 'Shop sale', actorId: req.userId, targetName: 'NPC Shop', note: `${take} x ${def.name}` });
    await PDB.removeInvId(req.userId, invId, take);
    await PDB.run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [value, req.userId]);
    res.json({ ok: true, value, state: await stateFor(req.userId) });
  });
});

const TEMPLE_SKILLS = {
  health: { name: 'Vitality', desc: '+2% health per level', max: 150 },
  attack: { name: 'Might', desc: '+2% attack per level', max: 150 },
  defence: { name: 'Fortitude', desc: '+2% defence per level', max: 150 },
  accuracy: { name: 'Focus', desc: '+2% accuracy per level', max: 150 },
  evasion: { name: 'Agility', desc: '+2% evasion per level', max: 150 },
};

app.get('/api/temple', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  const temple = G.parse(char.temple, {});
  res.json({
    jade: char.jade,
    skills: Object.entries(TEMPLE_SKILLS).map(([key, s]) => ({
      key, ...s, level: temple[key] || 0,
      cost: Math.round(10 * Math.pow((temple[key] || 0) + 1, 1.6)),
    })),
  });
});

app.post('/api/temple', auth, async (req, res) => {
  const key = clean(req.body.skill, 20);
  if (!TEMPLE_SKILLS[key]) return bad(res, 'Unknown skill.');
  await PDB.transaction(async () => {
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    if (!char) return bad(res, 'No character.');
    const temple = G.parse(char.temple, {});
    const level = temple[key] || 0;
    if (level >= TEMPLE_SKILLS[key].max) return bad(res, 'That skill is at its maximum.');
    const cost = Math.round(10 * Math.pow(level + 1, 1.6));
    if (char.jade < cost) return bad(res, `You need ${cost} Spiritstone.`);
    temple[key] = level + 1;
    await PDB.run('UPDATE chars SET jade = jade - $1, temple = $2 WHERE user_id = $3', [cost, JSON.stringify(temple), req.userId]);
    res.json({ ok: true, level: level + 1, state: await stateFor(req.userId) });
  });
});

app.post('/api/quest/accept', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  if (char.quest_id > 0) return bad(res, 'You already have a quest. Drop it first.');
  const next = QL.questAt(char.quests_done + 1);
  if (!next) return bad(res, 'You have finished every quest.');
  await PDB.run('UPDATE chars SET quest_id = $1, quest_progress = 0 WHERE user_id = $2', [next.id, req.userId]);
  res.json({ ok: true, quest: next, state: await stateFor(req.userId) });
});

app.post('/api/quest/drop', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char || !(char.quest_id > 0)) return bad(res, 'You have no quest to drop.');
  await PDB.run('UPDATE chars SET quest_id = 0, quest_progress = 0 WHERE user_id = $1', [req.userId]);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

app.post('/api/quest/handin', auth, async (req, res) => {
  await PDB.transaction(async () => {
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    const quest = char && char.quest_id > 0 ? QL.questAt(char.quest_id) : null;
    if (!quest) return bad(res, 'You have no quest to hand in.');
    if (char.quest_progress < quest.count) return bad(res, `You still need ${quest.count - char.quest_progress} more.`);
    await PDB.run('UPDATE chars SET gold = gold + $1, jade = jade + $2, quests_done = quests_done + 1, quest_id = 0, quest_progress = 0 WHERE user_id = $3',
      [quest.reward.gold, quest.reward.jade, req.userId]);
    if (quest.reward.gems) await G.addGems(req.userId, quest.reward.gems);
    await G.addExp(char, quest.reward.exp);
    await PG_GUILD.addProgress(req.userId, Math.max(1, Math.round(quest.reward.exp / 5)), 5);
    await GC.addSeals(req.userId, 30);
    await PG_STORY.onEvent(req.userId, 'quest', {});
    await TITLES.check(req.userId);
    const next = QL.questAt(char.quests_done + 2);
    res.json({ ok: true, reward: quest.reward, next: next ? next.id : null, state: await stateFor(req.userId) });
  });
});

// ---------- story saga -----------------------------------------------------
app.post('/api/story/start', auth, async (req, res) => {
  const r = await PG_STORY.begin(req.userId);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, story: r.view, state: await stateFor(req.userId) });
});

app.post('/api/story/advance', auth, async (req, res) => {
  const r = await PG_STORY.advance(req.userId);
  if (r.error) return bad(res, r.error);
  res.json({ ...r, state: await stateFor(req.userId) });
});

app.post('/api/story/title', auth, async (req, res) => {
  const r = await PG_STORY.setTitle(req.userId, clean(req.body.title, 40));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

// ---------- titles ---------------------------------------------------------
app.get('/api/titles', auth, async (req, res) => {
  const r = await TITLES.view(req.userId);
  if (!r) return bad(res, 'No character.');
  res.json(r);
});

app.post('/api/titles/equip', auth, async (req, res) => {
  const r = await TITLES.equip(req.userId, clean(req.body.id || req.body.title, 80));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, title: r.title, state: await stateFor(req.userId) });
});

app.post('/api/titles/unequip', auth, async (req, res) => {
  const r = await TITLES.unequip(req.userId);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

// ---------- boosts & pets -------------------------------------------------
app.post('/api/boosts/buy', auth, async (req, res) => {
  const r = await B.buyBoost(await PDB.getChar(req.userId), clean(req.body.key, 30), parseInt(req.body.option, 10));
  if (r.error) return bad(res, r.error);
  res.json({ ...r, ok: true, state: await stateFor(req.userId) });
});

app.post('/api/boosts/autos', auth, async (req, res) => {
  const r = await B.buyAutos(await PDB.getChar(req.userId), parseInt(req.body.qty, 10));
  if (r.error) return bad(res, r.error);
  res.json({ ...r, ok: true, state: await stateFor(req.userId) });
});

app.post('/api/boosts/reset', auth, async (req, res) => {
  const r = await B.reset(await PDB.getChar(req.userId));
  if (r.error) return bad(res, r.error);
  res.json({ ...r, ok: true, state: await stateFor(req.userId) });
});

app.post('/api/qol/buy', auth, async (req, res) => {
  const r = await QOL.buy(req.userId, clean(req.body.item, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ...r, ok: true, state: await stateFor(req.userId) });
});

app.post('/api/pet/buy', auth, async (req, res) => {
  const r = await PETS.buy(req.userId, clean(req.body.key, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, pet: r.pet, equipped: r.equipped, state: await stateFor(req.userId) });
});

app.post('/api/pet/equip', auth, async (req, res) => {
  const r = await PETS.equip(req.userId, clean(req.body.key, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, pet: r.pet, state: await stateFor(req.userId) });
});

app.post('/api/pet/release', auth, async (req, res) => {
  const r = await PETS.release(req.userId);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, pet: r.pet, state: await stateFor(req.userId) });
});

app.post('/api/item/use', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row) return bad(res, 'Item not found.');
    const def = ITEMS[row.item_id];
    if (!def || def.kind !== 'pet') return bad(res, 'That item cannot be used.');
    const r = await PETS.useItem(req.userId, row, def);
    if (r.error) return bad(res, r.error);
    res.json({ ok: true, lines: r.lines || [], pet: r.pet || null, state: await stateFor(req.userId) });
  });
});

// ---------- market --------------------------------------------------------
async function marketList(viewerId) {
  const rows = await PDB.all(`SELECT m.*, u.username FROM market m LEFT JOIN users u ON u.id = m.seller WHERE m.expires > $1 ORDER BY m.side DESC, m.price ASC LIMIT 200`, [now()]);
  return rows.map(r => ({
    id: r.id, itemId: r.item_id,
    name: G.itemName({ item_id: r.item_id, rarity: r.rarity || 0, upgrade: r.upgrade || 0 }),
    seller: r.seller ? r.username : 'Travelling Merchant',
    mine: r.seller === viewerId, qty: r.qty, price: r.price, side: r.side, kind: ITEMS[r.item_id]?.kind || 'gear',
    rarity: r.rarity || 0, upgrade: r.upgrade || 0, cls: ITEMS[r.item_id]?.cls || null, expires: r.expires,
    iLvl: (ITEMS[r.item_id]?.kind || 'gear') === 'gear'
      ? G.gearPower({ item_id: r.item_id, rarity: r.rarity || 0, upgrade: r.upgrade || 0 }) : 0,
  }));
}

app.get('/api/market', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  const list = await marketList(req.userId);
  // Players only see gear for their class. Own listings stay visible so they can cancel them.
  const visible = list.filter(l => l.mine || l.kind !== 'gear' || !l.cls || l.cls === char.class);
  res.json({ listings: visible, gold: char.gold });
});

app.post('/api/market/list', auth, async (req, res) => {
  const invId = parseInt(req.body.invId, 10);
  const qty = G.clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
  const price = Math.max(1, parseInt(req.body.price, 10) || 0);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM items WHERE id = $1 AND owner = $2 FOR UPDATE', [invId, req.userId]);
    if (!row || row.equipped) return bad(res, 'You cannot sell that.');
    if (ITEMS[row.item_id]?.relic) return bad(res, 'Relic weapons cannot be put on the market.');
    if (ITEMS[row.item_id]?.kind === 'mount') return bad(res, 'Mounts cannot be put on the market.');
    const take = Math.min(qty, row.qty);
    if (take < 1) return bad(res, 'Nothing to list.');
    if (!await PDB.removeInvId(req.userId, invId, take)) return bad(res, 'Item not found.');
    await PDB.run('INSERT INTO market (seller,item_id,qty,price,side,created,expires,rarity,upgrade) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [req.userId, row.item_id, take, price, 'sell', now(), now() + 7 * 86400000, row.rarity || 0, row.upgrade || 0]);
    await TRADE.recordMarketTrade(row.item_id, price, take, 'list');
    res.json({ ok: true, state: await stateFor(req.userId) });
  });
});

app.post('/api/market/buy', auth, async (req, res) => {
  const id = parseInt(req.body.id, 10);
  const qty = G.clamp(parseInt(req.body.qty, 10) || 1, 1, 999);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM market WHERE id = $1 AND expires > $2 FOR UPDATE', [id, now()]);
    if (!row) return bad(res, 'That listing has gone.');
    if (row.seller === req.userId) return bad(res, 'You cannot buy your own listing.');
    const take = Math.min(qty, row.qty);
    const cost = row.price * take;
    const char = await PDB.get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
    if (!char) return bad(res, 'No character.');
    const def = ITEMS[row.item_id];
    if (def?.kind === 'gear' && def.cls && def.cls !== char.class) {
      return bad(res, `That gear is for ${def.cls} only.`);
    }
    if (char.gold < cost) return bad(res, `That costs ${G.fmt(cost)}c Crowns.`);
    const buyer = await PDB.get('SELECT username FROM users WHERE id = $1', [req.userId]);
    const sellerUser = row.seller > 0 ? await PDB.get('SELECT username FROM users WHERE id = $1', [row.seller]) : null;
    const sellerName = row.seller > 0 ? ((sellerUser && sellerUser.username) || '') : 'Market';
    await PDB.setLedgerContext({ source: 'Market purchase', actorId: req.userId, actorName: (buyer && buyer.username) || '', targetId: row.seller > 0 ? row.seller : null, targetName: sellerName || 'Market', note: `${take} x ${def ? def.name : row.item_id}` });
    await PDB.run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2', [cost, req.userId]);
    if (row.seller > 0 && await PDB.getChar(row.seller)) {
      await PDB.run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [Math.floor(cost * 0.95), row.seller]);
      await PDB.log(row.seller, `Your market listing sold: ${take} x ${ITEMS[row.item_id]?.name} for ${G.fmt(cost)}c Crowns.`);
    }
    await PDB.addItem(req.userId, row.item_id, take, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
    await TRADE.recordMarketTrade(row.item_id, row.price, take, 'buy');
    if (row.qty <= take) await PDB.run('DELETE FROM market WHERE id = $1', [id]);
    else await PDB.run('UPDATE market SET qty = qty - $1 WHERE id = $2', [take, id]);
    res.json({ ok: true, cost, state: await stateFor(req.userId) });
  });
});

app.post('/api/market/cancel', auth, async (req, res) => {
  const id = parseInt(req.body.id, 10);
  await PDB.transaction(async () => {
    const row = await PDB.get('SELECT * FROM market WHERE id = $1 AND seller = $2 FOR UPDATE', [id, req.userId]);
    if (!row) return bad(res, 'Listing not found.');
    await PDB.addItem(req.userId, row.item_id, row.qty, { rarity: row.rarity || 0, upgrade: row.upgrade || 0 });
    await PDB.run('DELETE FROM market WHERE id = $1', [id]);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });
});

// ---------- Gil Shop ------------------------------------------------------
const GIL_ZELLE_PHONE = '9047295894';
const GIL_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'];
const GIL_BULK = [[20, 5], [50, 10], [100, 15], [200, 20], [500, 25], [1000, 30], [2000, 35], [5000, 40]];

// ---------- grand companies ------------------------------------------------ 
app.get('/api/company', auth, async (req, res) => {
  const data = await GC.view(req.userId);
  const rosters = {};
  for (const c of GC.COMPANIES) {
    rosters[c.key] = await PDB.all(`SELECT u.username, c.level, m.rank, m.seals FROM gc_members m
      JOIN users u ON u.id = m.user_id JOIN chars c ON c.user_id = m.user_id
      WHERE m.company = $1 ORDER BY m.rank DESC, m.seals DESC, c.level DESC`, [c.key]);
  }
  data.rosters = rosters;
  res.json(data);
});

app.post('/api/company/join', auth, async (req, res) => {
  const r = await GC.join(req.userId, clean(req.body.company, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, ...(await GC.view(req.userId)), state: await stateFor(req.userId) });
});

app.post('/api/company/change', auth, async (req, res) => {
  const r = await GC.change(req.userId, clean(req.body.company, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, ...(await GC.view(req.userId)), state: await stateFor(req.userId) });
});

app.post('/api/company/buy', auth, async (req, res) => {
  const r = await GC.buy(req.userId, clean(req.body.itemId, 40));
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, ...(await GC.view(req.userId)), state: await stateFor(req.userId) });
});

app.post('/api/company/deliver', auth, async (req, res) => {
  const r = await GC.deliver(req.userId, parseInt(req.body.invId, 10) || 0);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, seals: r.seals, ...(await GC.view(req.userId)), state: await stateFor(req.userId) });
});

// ---------- class meter, FATEs, relic, professions, Duty Finder --------------
app.post('/api/gauge/release', auth, async (req, res) => {
  const r = await GA.release(req.userId);
  if (r.error) return bad(res, r.error);
  await PDB.log(req.userId, r.text);
  res.json({ ok: true, text: r.text, healed: r.healed || 0, state: await stateFor(req.userId) });
});

app.get('/api/professions', auth, async (req, res) => {
  res.json(await PROF.view(req.userId, await PDB.getChar(req.userId)));
});

app.post('/api/professions/gather', auth, async (req, res) => {
  const r = await PROF.gather(req.userId, clean(req.body.prof, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ...r, view: await PROF.view(req.userId, await PDB.getChar(req.userId)), state: await stateFor(req.userId) });
});

app.post('/api/professions/timed', auth, async (req, res) => {
  const r = await PROF.timedGather(req.userId, clean(req.body.prof, 20));
  if (r.error) return bad(res, r.error);
  res.json({ ...r, view: await PROF.view(req.userId, await PDB.getChar(req.userId)), state: await stateFor(req.userId) });
});

app.post('/api/professions/craft', auth, async (req, res) => {
  const r = await PROF.craft(req.userId, req.body || {});
  if (r.error) return bad(res, r.error);
  res.json({ ...r, view: await PROF.view(req.userId, await PDB.getChar(req.userId)), state: await stateFor(req.userId) });
});

// ---------- passive tree ----------------------------------------------------
app.get('/api/passive', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  res.json(await P.view(req.userId, char.class, char.level));
});

app.post('/api/passive/alloc', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  const r = await P.alloc(req.userId, char.class, char.level, req.body.node);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, ...(await P.view(req.userId, char.class, char.level)), state: await stateFor(req.userId) });
});

app.post('/api/passive/respec', auth, async (req, res) => {
  await P.respec(req.userId);
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  res.json({ ok: true, ...(await P.view(req.userId, char.class, char.level)), state: await stateFor(req.userId) });
});

app.get('/api/passive/tree', auth, async (req, res) => {
  const r = P.treeView(String(req.query.class || ''));
  if (r.error) return bad(res, r.error);
  res.json(r);
});

app.post('/api/passive/loadout', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  const action = String(req.body.action || '');
  const r = action === 'save'
    ? await P.saveLoadout(req.userId, char.class, char.level, req.body.slot)
    : action === 'load'
      ? await P.loadLoadout(req.userId, char.class, char.level, req.body.slot)
      : { error: 'Pick save or load.' };
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, ...(await P.view(req.userId, char.class, char.level)), state: await stateFor(req.userId) });
});

app.post('/api/passive/import', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  const r = await P.importBuild(req.userId, char.class, char.level, req.body.code, !!req.body.load);
  if (r.error) return bad(res, r.error);
  if (r.loaded) return res.json({ ok: true, loaded: true, ...(await P.view(req.userId, char.class, char.level)), state: await stateFor(req.userId) });
  res.json({ ok: true, preview: r.preview });
});

async function isStaffUser(userId) {
  const row = await PDB.get('SELECT role FROM users WHERE id = $1', [userId]);
  return !!(row && row.role && row.role !== 'player');
}

app.get('/api/tickets', auth, async (req, res) => {
  const isStaff = await isStaffUser(req.userId);
  res.json({
    mine: await TICKETS.listMine(req.userId),
    queue: isStaff ? await TICKETS.listQueue() : [],
    categories: TICKETS.CATEGORIES,
    isStaff,
    queueCount: isStaff ? await TICKETS.queueCount() : 0,
  });
});

app.get('/api/tickets/ticket', auth, async (req, res) => {
  const isStaff = await isStaffUser(req.userId);
  const r = await TICKETS.getTicket(req.userId, req.query.id, isStaff);
  if (r.error) return bad(res, r.error);
  res.json({ ...r, isStaff });
});

app.post('/api/tickets/create', auth, async (req, res) => {
  const r = await TICKETS.createTicket(req.userId, req.body || {});
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, id: r.id, state: await stateFor(req.userId) });
});

app.post('/api/tickets/reply', auth, async (req, res) => {
  const isStaff = await isStaffUser(req.userId);
  const r = await TICKETS.replyTicket(req.userId, req.body?.id, req.body?.body, isStaff);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

app.post('/api/tickets/status', auth, async (req, res) => {
  const isStaff = await isStaffUser(req.userId);
  const r = await TICKETS.setStatus(req.userId, req.body?.id, req.body?.status, isStaff);
  if (r.error) return bad(res, r.error);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

app.post('/api/mount', auth, async (req, res) => {
  const itemId = clean(req.body.itemId, 40);
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  if (!itemId || char.mount === itemId) {
    await PDB.run('UPDATE chars SET mount = NULL WHERE user_id = $1', [req.userId]);
    return res.json({ ok: true, state: await stateFor(req.userId) });
  }
  const def = ITEMS[itemId];
  if (!def || def.kind !== 'mount') return bad(res, 'That is not a mount.');
  if (def.exclusive && !await MOUNTS.isKeeper(req.userId)) return bad(res, 'That mount is not available to you.');
  const owned = await PDB.get('SELECT id FROM items WHERE owner = $1 AND item_id = $2 LIMIT 1', [req.userId, itemId]);
  if (!owned) return bad(res, 'You do not own that mount.');
  await PDB.run('UPDATE chars SET mount = $1 WHERE user_id = $2', [itemId, req.userId]);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

app.post('/api/settings', auth, async (req, res) => {
  const char = await PDB.getChar(req.userId);
  if (!char) return bad(res, 'No character.');
  const settings = G.parse(char.settings, {});
  if (['ember', 'parchment', 'midnight'].includes(req.body.theme)) settings.theme = req.body.theme;
  if (['default', 'wide', 'crystal', 'shadow'].includes(req.body.layout)) {
    settings.layout = req.body.layout;
    settings.wide = req.body.layout !== 'default';
  } else if (typeof req.body.wide === 'boolean') {
    settings.wide = req.body.wide;
    settings.layout = req.body.wide ? 'wide' : 'default';
  }
  await PDB.run('UPDATE chars SET settings = $1 WHERE user_id = $2', [JSON.stringify(settings), req.userId]);
  res.json({ ok: true, state: await stateFor(req.userId) });
});

app.post('/api/timezone', auth, async (req, res) => {
  const off = await saveTimezoneSetting(req.userId, req.body);
  if (off === null) return bad(res, 'That time zone is not valid.');
  res.json({ ok: true, night: G.nightForChar(await PDB.getChar(req.userId)) });
});

// ---------- world expansion -----------------------------------------------
const worldHelpers = { auth, bad, stateFor, clean };
CORE.register(app, worldHelpers);
CHATADMIN.register(app, worldHelpers);
PARTYRAID.register(app, worldHelpers);
EVERWATCH.register(app, worldHelpers);
WORLD.register(app, worldHelpers);
TRADE.register(app, worldHelpers);
SOCIAL.register(app, worldHelpers);
PG_ENDGAME.register(app, worldHelpers);
HUNTS.register(app, worldHelpers);
STICKERS.register(app, worldHelpers);
RETAINERS.register(app, worldHelpers);
WORKSHOP.register(app, worldHelpers);
CARDS.register(app, worldHelpers);
RACING.register(app, worldHelpers);
DUMMY.register(app, worldHelpers);
EXTRACTION.register(app, worldHelpers);
EXPLORATION.register(app, worldHelpers);
LOADOUTS.register(app, worldHelpers);
PVP.register(app, worldHelpers);
VANGUARD.register(app, worldHelpers);
TRIAD.register(app, worldHelpers);
EVENTS.register(app, worldHelpers);
PG_TOKENS.register(app, worldHelpers);
COOKING.register(app, worldHelpers);
FISHING.register(app, worldHelpers);
GUILDPROJECTS.register(app, worldHelpers);
PETBATTLES.register(app, worldHelpers);
HALL.register(app, worldHelpers);

// ---------- page fallbacks ------------------------------------------------
app.get('/game', async (req, res) => res.sendFile(path.join(PUBLIC, 'game.html')));
app.get('/play', async (req, res) => res.sendFile(path.join(PUBLIC, 'game.html')));
app.use((req, res) => res.status(404).sendFile(path.join(PUBLIC, '404.html')));

(async () => {
  await PDB.init();
  // Remove old Travelling Merchant listings and history for dead currency items.
  await PDB.run("DELETE FROM market WHERE seller = 0 AND side = 'sell' AND item_id IN ('gem', 'jade')");
  await PDB.run("DELETE FROM market_history WHERE item_id = 'token'");
  if ((await PDB.get('SELECT COUNT(*)::int AS c FROM market')).c === 0) {
    await PDB.run('INSERT INTO market (seller,item_id,qty,price,side,created,expires) VALUES (0,$1,$2,$3,$4,$5,$6)',
      ['heal', 5, 800, 'sell', now(), now() + 30 * 86400000]);
  }
  await PARTYRAID.ensureNpcs();
  const dfTimer = setInterval(() => { Promise.resolve().then(async () => { await PARTYRAID.sweepExpiredDuties(); await PARTYRAID.matchDutyFinder(); }).catch((e) => console.error('Duty Finder tick failed', e)); }, 3000);
  if (dfTimer.unref) dfTimer.unref();
  const gbTimer = setInterval(() => { Promise.resolve().then(() => PG_GB.tickAll()).catch((e) => console.error('Guild boss tick failed', e)); }, 2000);
  if (gbTimer.unref) gbTimer.unref();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Aurelith XVI: Echoes of the Astral Tide running on http://0.0.0.0:${PORT}`);
  });
})().catch((error) => {
  console.error('Server start failed:', error.message);
  process.exit(1);
});
