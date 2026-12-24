'use strict';
// Permanent integration test for the new world, trade and community APIs.
// Starts its own server on a free port, creates two test accounts in the local
// database, checks the main endpoints, and removes all test data at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, createChar, addItem, seed } = require('../server/db');

const ROOT = path.join(__dirname, '..');
const USERS = { A: 'WorldcheckA', B: 'WorldcheckB' };
const GUILD_NAME = 'Worldcheck Guild';
let BASE = '';
let CASINO_SNAPSHOT = null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function bootServer() {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join('server', 'index.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${log.slice(-800)}`);
    try {
      if ((await fetch(`${BASE}/api/site`)).ok) return child;
    } catch { /* server still starting */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`Server did not start in 20s: ${log.slice(-800)}`);
}

async function stopServer(child) {
  if (!child) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function cleanupFixtures() {
  const names = Object.values(USERS).map((u) => u.toLowerCase());
  const ids = db.prepare('SELECT id FROM users WHERE username_lc IN (?, ?)').all(...names).map((r) => r.id);
  const gids = db.prepare(`SELECT id FROM guilds WHERE leader IN (${ids.map(() => '?').join(',') || 'NULL'}) OR name = ?`)
    .all(...ids, GUILD_NAME).map((r) => r.id);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader'];
  db.transaction(() => {
    for (const uid of ids) {
      db.prepare('DELETE FROM mail_attachments WHERE mail_id IN (SELECT id FROM mail WHERE sender_id = ? OR recipient_id = ?)').run(uid, uid);
      db.prepare('DELETE FROM support_ticket_messages WHERE author_id = ? OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)').run(uid, uid);
    }
    for (const gid of gids) {
      for (const t of tables) if (t !== 'guilds' && colsOf(t).includes('guild_id')) db.prepare(`DELETE FROM ${t} WHERE guild_id = ?`).run(gid);
    }
    for (const uid of ids) {
      for (const t of tables) {
        if (t === 'users') continue;
        const cols = colsOf(t);
        for (const col of ownerCols) if (cols.includes(col)) db.prepare(`DELETE FROM ${t} WHERE ${col} = ?`).run(uid);
      }
    }
    for (const gid of gids) db.prepare('DELETE FROM guilds WHERE id = ?').run(gid);
    for (const uid of ids) db.prepare('DELETE FROM users WHERE id = ?').run(uid);
    if (CASINO_SNAPSHOT) {
      db.prepare('UPDATE casino_tournaments SET prize_pool = ? WHERE id = ?').run(CASINO_SNAPSHOT.prizePool, CASINO_SNAPSHOT.id);
    }
  })();
}

function setupFixtures() {
  const t = Date.now();
  const out = {};
  for (const [key, username] of Object.entries(USERS)) {
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, created, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', t, t);
    const uid = Number(info.lastInsertRowid);
    createChar(uid, null, 'Gladiator');
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    db.prepare('UPDATE chars SET level = 20, gold = 2000000, gems_json = ?, gp = 200, gp_at = 0 WHERE user_id = ?').run('{"diamond":2}', uid);
    out[key] = { id: uid, token };
  }
  return out;
}

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (err) {
    throw new Error(`${method} ${pathname}: ${err.message}`);
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function ok(token, method, pathname, body) {
  const r = await call(token, method, pathname, body);
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 180)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token, pathname) {
  const r = await call(token, 'GET', pathname);
  assert.equal(r.status, 200, `GET ${pathname} returned ${r.status}: ${r.data.error || ''}`);
  return r.data;
}

const steps = [
  ['world: state exposes the class saga summary', async ({ A }) => {
    const s = await read(A, '/api/state');
    assert.ok(s.classStory, 'state.classStory is missing');
    assert.equal(s.classStory.total, 24);
  }],
  ['world: three continents with 300 sites and 150 lore entries', async ({ A }) => {
    const w = await read(A, '/api/world');
    assert.equal(w.continents.length, 3);
    for (const c of w.continents) {
      assert.equal(c.regions.length, 10, `${c.id} region count`);
      assert.equal(c.loreTotal, 50, `${c.id} lore count`);
    }
    const sites = w.continents.flatMap((c) => c.regions.flatMap((r) => r.sites));
    assert.equal(sites.length, 300);
    assert.equal(w.continents.reduce((n, c) => n + c.loreTotal, 0), 150);
  }],
  ['world: select continent, explore sites and recover lore', async ({ A }) => {
    const sel = await ok(A, 'POST', '/api/world/continent', { continentId: 'valenmark' });
    assert.equal(sel.continentId, 'valenmark');
    const before = await read(A, '/api/world');
    const valenmark = before.continents.find((c) => c.id === 'valenmark');
    const firstRegion = valenmark.regions[0];
    assert.equal(firstRegion.sites[0].name, 'Undiscovered Site', 'site details stay hidden before discovery');
    assert.equal(firstRegion.sites[1].locked, true, 'later sites in a region start locked');
    assert.equal(valenmark.regions[1].locked, true, 'next region starts locked');
    await ok(A, 'POST', '/api/world/explore', { siteId: 'valenmark:r1:s1' });
    const skipped = await call(A, 'POST', '/api/world/explore', { siteId: 'valenmark:r1:s3' });
    assert.equal(skipped.status, 400, 'cannot skip a site in the same region');
    assert.match(skipped.data.error, /earlier site/i);
    const nextRegion = await call(A, 'POST', '/api/world/explore', { siteId: 'valenmark:r2:s1' });
    assert.equal(nextRegion.status, 400, 'cannot enter the next region early');
    assert.match(nextRegion.data.error, /level 41|Discover all/i);
    const afterFirst = await read(A, '/api/world');
    const foundFirst = afterFirst.continents.find((c) => c.id === 'valenmark').regions[0].sites[0];
    assert.equal(foundFirst.found, true);
    assert.notEqual(foundFirst.name, 'Undiscovered Site', 'surveyed site reveals its real name');
    const second = await ok(A, 'POST', '/api/world/explore', { siteId: 'valenmark:r1:s2' });
    assert.ok(second.lore && second.lore.id, 'second survey should recover one lore entry');
    const lore = await read(A, '/api/world/lore');
    assert.equal(lore.total, 150);
    assert.ok(lore.found >= 1);
  }],
  ['orbs: each orb upgrades only one matching rarity and basic orbs stop at Fine', async ({ A }) => {
    assert.deepEqual(['orb_basic', 'orb_greater', 'orb_master', 'orb_legendary'].map((id) => seed.ITEMS[id].rarity), [1, 2, 3, 4], 'there is one orb for each rarity step');
    const uid = db.prepare('SELECT user_id FROM sessions WHERE token = ?').get(A).user_id;
    const gearId = addItem(uid, seed.CLASS_GEAR.Gladiator[0], 1, { rarity: 0 });
    addItem(uid, 'orb_basic', 2);
    addItem(uid, 'orb_greater', 1);
    addItem(uid, 'orb_master', 1);
    addItem(uid, 'orb_legendary', 1);
    const inv = await read(A, '/api/state');
    assert.equal(inv.inventory.find((i) => i.itemId === 'orb_basic').orbRarity, 1, 'inventory exposes orb tier for matching');
    const first = await ok(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_basic' });
    assert.equal(first.rarity, 'Fine');
    assert.equal(first.steps, 1);
    const again = await call(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_basic' });
    assert.equal(again.status, 400, 'a second basic orb must not raise Fine gear');
    assert.match(again.data.error, /cannot upgrade Fine gear/i);
    assert.match(again.data.error, /Great Craftsman's Orb/i);
    const wrong = await call(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_legendary' });
    assert.equal(wrong.status, 400, 'a higher orb must not skip rarity steps');
    const fine = await ok(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_greater' });
    assert.equal(fine.rarity, 'Superior');
    const superior = await ok(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_master' });
    assert.equal(superior.rarity, 'Radiant');
    const legendary = await ok(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_legendary' });
    assert.equal(legendary.rarity, 'Legendary');
    const maxed = await call(A, 'POST', '/api/orb', { invId: gearId, orb: 'orb_basic' });
    assert.equal(maxed.status, 400);
    assert.match(maxed.data.error, /already Legendary/i);
  }],
  ['world: buy and dig a treasure map', async ({ A }) => {
    const bought = await ok(A, 'POST', '/api/world/treasure/buy', {});
    assert.ok(bought.map && bought.map.id);
    const dug = await ok(A, 'POST', '/api/world/treasure/dig', { id: bought.map.id });
    assert.ok(dug.item && dug.item.id);
  }],
  ['world: join an active world event', async ({ A }) => {
    const ev = await ok(A, 'POST', '/api/world/event/join', { continentId: 'valenmark' });
    assert.ok(ev.gains);
  }],
  ['world: buy a home and read it back', async ({ A }) => {
    await ok(A, 'POST', '/api/world/housing/buy', { continentId: 'valenmark', regionId: 'valenmark:r1', name: 'Test Cottage' });
    const housing = await read(A, '/api/world/housing');
    assert.equal(housing.mine && housing.mine.name, 'Test Cottage');
  }],
  ['world: tower climb, class saga, achievements and profile card', async ({ A }) => {
    const climb = await ok(A, 'POST', '/api/world/tower/climb', {});
    assert.equal(typeof climb.floor, 'number');
    const saga = await read(A, '/api/world/classstory');
    assert.equal(saga.total, 24);
    assert.equal(saga.chapters.length, 24);
    const ach = await read(A, '/api/world/achievements');
    assert.equal(ach.total, 241);
    assert.equal(ach.milestones.length, 156);
    assert.equal(ach.list.some((a) => a.secret), false, 'normal players must not see secret achievements');
    assert.equal(JSON.stringify(ach).includes('secret_level_100'), false, 'secret achievement keys must stay hidden');
    const card = await ok(A, 'POST', '/api/world/profile', { bio: 'Permanent test card', favorite: 'qadresh' });
    assert.equal(card.card.favorite, 'qadresh');
  }],
  ['trade: post, list and cancel a crafting commission', async ({ A }) => {
    const c = await ok(A, 'POST', '/api/world/commissions/create', { kind: 'gear', slot: 'weapon', tier: 0, qty: 1, reward: 500, note: 'test' });
    const list = await read(A, '/api/world/commissions');
    assert.ok(list.myOpen.some((x) => x.id === c.id), 'own open commission should be listed');
    await ok(A, 'POST', '/api/world/commissions/cancel', { id: c.id });
  }],
  ['trade: add, list and remove a gem socket', async ({ A }) => {
    const sock = await read(A, '/api/world/socketing');
    const gear = sock.gear.find((g) => g.equipped) || sock.gear[0];
    assert.ok(gear, 'no gear to socket');
    await ok(A, 'POST', '/api/world/socketing/add', { invId: gear.invId, gem: 'diamond' });
    const after = await read(A, '/api/world/socketing');
    const row = after.gear.find((g) => g.invId === gear.invId);
    assert.ok(row.sockets.includes('diamond'));
    await ok(A, 'POST', '/api/world/socketing/remove', { invId: gear.invId, index: row.sockets.indexOf('diamond') });
  }],
  ['trade: open a player shop, list an item and unlist it', async ({ A }) => {
    await ok(A, 'POST', '/api/world/shops/open', { name: 'Test Shop', motto: 'Permanent test shop' });
    const shops = await read(A, '/api/world/shops');
    assert.equal(shops.mine && shops.mine.name, 'Test Shop');
    const item = shops.inventory.find((i) => i.kind === 'potion') || shops.inventory[0];
    assert.ok(item, 'test shop has no item to list');
    await ok(A, 'POST', '/api/world/shops/list', { invId: item.id, qty: 1, price: 100 });
    const view = await read(A, `/api/world/shops/view?user=${USERS.A}`);
    assert.equal(view.items.length, 1);
    await ok(A, 'POST', '/api/world/shops/unlist', { id: view.items[0].id });
  }],
  ['trade: market desk buy order and price alert', async ({ A }) => {
    await ok(A, 'POST', '/api/world/marketdesk/buyorder', { itemId: 'small_heal', qty: 1, price: 50 });
    let desk = await read(A, '/api/world/marketdesk');
    const order = desk.myBuyOrders.find((o) => o.itemId === 'small_heal' && o.price === 50);
    assert.ok(order, 'buy order missing');
    await ok(A, 'POST', '/api/world/marketdesk/cancel', { id: order.id });
    await ok(A, 'POST', '/api/world/marketdesk/watch', { itemId: 'small_heal', maxPrice: 100 });
    desk = await read(A, '/api/world/marketdesk');
    assert.ok(desk.watchlist.some((w) => w.itemId === 'small_heal'));
    await ok(A, 'POST', '/api/world/marketdesk/watch', { itemId: 'small_heal', maxPrice: 0 });
  }],
  ['trade: gather from a rare node', async ({ A }) => {
    const rare = await read(A, '/api/world/raregather');
    const node = rare.nodes.find((n) => n.selected && n.active && !n.gathered);
    assert.ok(node, 'no rare node for the selected continent');
    const got = await ok(A, 'POST', '/api/world/raregather/gather', { key: node.key });
    assert.ok(got.text);
  }],
  ['trade: mastery data and wardrobe look equip', async ({ A }) => {
    const mastery = await read(A, '/api/world/mastery');
    assert.ok(mastery.professions.length >= 7);
    assert.ok(mastery.recipes.length > 0);
    const wr = await read(A, '/api/world/wardrobe');
    const look = wr.owned.find((o) => o.slot === 'weapon');
    assert.ok(look, 'no weapon look collected');
    await ok(A, 'POST', '/api/world/wardrobe/equip', { slot: 'weapon', itemId: look.itemId });
    const after = await read(A, '/api/world/wardrobe');
    assert.ok(after.looks.some((l) => l.slot === 'weapon' && l.itemId === look.itemId));
  }],
  ['trade: daily casino cup entry', async ({ A }) => {
    const cup = await read(A, '/api/world/casino');
    assert.ok(cup.name && Array.isArray(cup.entries));
    const row = db.prepare('SELECT id, prize_pool FROM casino_tournaments WHERE day_key = ?').get(new Date().toISOString().slice(0, 10));
    if (row) CASINO_SNAPSHOT = { id: row.id, prizePool: row.prize_pool };
    const entered = await ok(A, 'POST', '/api/world/casino/enter', {});
    assert.equal(typeof entered.score, 'number');
    assert.ok(entered.tournament && entered.tournament.myEntry);
  }],
  ['community: friend request and accept', async ({ A, B }) => {
    await ok(A, 'POST', '/api/world/friends/request', { username: USERS.B });
    const fb = await read(B, '/api/world/friends');
    const incoming = fb.incoming.find((x) => x.username === USERS.A);
    assert.ok(incoming, 'friend request missing');
    await ok(B, 'POST', '/api/world/friends/respond', { id: incoming.id, accept: true });
    const fa = await read(A, '/api/world/friends');
    assert.ok(fa.friends.some((x) => x.username === USERS.B));
  }],
  ['community: mentor profile, request, accept and session', async ({ A, B }) => {
    await ok(A, 'POST', '/api/world/mentor/register', { bio: 'Test mentor ready to help new players.', specialties: ['dungeons'] });
    const mb = await read(B, '/api/world/mentor');
    assert.ok(mb.mentors.some((m) => m.username === USERS.A));
    await ok(B, 'POST', '/api/world/mentor/request', { mentorName: USERS.A });
    const ma = await read(A, '/api/world/mentor');
    const incoming = ma.incoming.find((x) => x.username === USERS.B);
    assert.ok(incoming, 'mentor request missing');
    await ok(A, 'POST', '/api/world/mentor/respond', { id: incoming.id, accept: true });
    const session = await ok(A, 'POST', '/api/world/mentor/session', { id: incoming.id });
    assert.ok(session.text);
  }],
  ['community: guild create, hall found, airship, war and projects', async ({ A }) => {
    const guild = await ok(A, 'POST', '/api/guild/create', { name: GUILD_NAME, tag: 'WCG' });
    assert.ok(guild.state.user.guild, 'guild was not created');
    await ok(A, 'POST', '/api/world/guildhall/found', { name: 'Test Guild Hall', continentId: 'valenmark', regionId: 'crownlands', style: 'stone' });
    const hall = await read(A, '/api/world/guildhall');
    assert.equal(hall.hall && hall.hall.name, 'Test Guild Hall');
    const ex = await read(A, '/api/world/expeditions');
    assert.ok(ex.routes.length >= 3);
    await ok(A, 'POST', '/api/world/expeditions/launch', { routeId: ex.routes[0].id });
    const ex2 = await read(A, '/api/world/expeditions');
    assert.equal(ex2.active.length, 1);
    const war = await read(A, '/api/world/guildwar');
    assert.equal(war.continents.length, 3);
    const fight = await ok(A, 'POST', '/api/world/guildwar/fight', { continentId: 'valenmark' });
    assert.ok(fight.points > 0);
    const projects = await read(A, '/api/world/projects');
    assert.ok(projects.projects.length >= 5);
    const work = await ok(A, 'POST', '/api/world/projects/contribute', { key: projects.projects[0].key, kind: 'work' });
    assert.ok(work.added > 0);
  }],
  ['community: event create, signup, leave, cancel and rankings', async ({ A, B }) => {
    const ev = await ok(A, 'POST', '/api/world/events/create', {
      title: 'Worldcheck Meetup', description: 'Permanent test event', continentId: 'valenmark', regionId: 'crownlands',
      starts: Date.now() + 3600000, durationMin: 60, capacity: 10,
    });
    assert.ok(ev.id);
    await ok(B, 'POST', '/api/world/events/signup', { id: ev.id });
    await ok(B, 'POST', '/api/world/events/leave', { id: ev.id });
    const list = await read(A, '/api/world/events');
    assert.ok(list.events.some((e) => e.id === ev.id));
    await ok(A, 'POST', '/api/world/events/cancel', { id: ev.id });
    const after = await read(A, '/api/world/events');
    assert.ok(!after.events.some((e) => e.id === ev.id));
    const rankings = await read(A, '/api/world/rankings');
    assert.ok(rankings.byClass.length > 0);
    assert.ok(Array.isArray(rankings.byArea) && Array.isArray(rankings.tower) && Array.isArray(rankings.explore));
  }],
];

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  try {
    cleanupFixtures();
    child = await bootServer();
    const fixtures = setupFixtures();
    const tokens = { A: fixtures.A.token, B: fixtures.B.token };
    for (const [name, fn] of steps) {
      try {
        await fn(tokens);
        passed++;
        console.log(`PASS ${name}`);
      } catch (err) {
        failed++;
        console.log(`FAIL ${name}\n  ${String(err.message || err).split('\n')[0]}`);
      }
    }
  } catch (err) {
    failed++;
    console.log(`ERROR ${err.message || err}`);
  } finally {
    try { cleanupFixtures(); } catch (err) { console.log(`CLEANUP ERROR ${err.message || err}`); failed++; }
    await stopServer(child);
    try { db.close(); } catch { /* already closed */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
