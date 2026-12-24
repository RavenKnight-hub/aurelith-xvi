'use strict';
// Postgres integration test for retainers, company workshop/submersibles and events.
// Starts the real server on a free port, uses temporary Postgres-only accounts
// and removes all fixture rows by user ID and guild ID at the end.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const PDB = require('../server/pg/db');
require('../server/pg/professions');
const { gearId } = require('../server/seed');

const ROOT = path.join(__dirname, '..');
const stamp = Date.now();
const letters = [...String(stamp).slice(-6)].map(d => 'abcdefghij'[Number(d)]).join('');
const USERNAMES = ['PgRetWork' + letters, 'PgRetWorkPeer' + letters];
const GUILD_NAME = 'PgRetWorkGuild' + letters;
let BASE = '';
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
    env: {
      ...process.env, PORT: String(port),
      RETAINER_VENTURE_MS: '3000', SUBMERSIBLE_TRIP_MS: '4000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${out.slice(-800)}`);
    try {
      if ((await fetch(`${BASE}/api/site`)).ok) return child;
    } catch { /* server still starting */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`Server did not start in 20s: ${out.slice(-800)}`);
}

async function stopServer(child) {
  if (!child) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function cleanupFixtures() {
  const names = USERNAMES.map((n) => n.toLowerCase());
  const ids = (await PDB.all('SELECT id FROM users WHERE username_lc = ANY($1::text[])', [names])).map(r => Number(r.id));
  const guildIds = (await PDB.all('SELECT id FROM guilds WHERE name = $1', [GUILD_NAME])).map(r => Number(r.id));
  try {
    if (ids.length) {
      // Votes on fixture entries must go before entries.
      await PDB.run(`DELETE FROM liveevent_votes
        WHERE voter_id = ANY($1::bigint[])
           OR entry_id IN (SELECT id FROM liveevent_entries WHERE user_id = ANY($1::bigint[]))`, [ids]);
      // Mail attachments before mail.
      await PDB.run(`DELETE FROM mail_attachments
        WHERE mail_id IN (SELECT id FROM mail WHERE sender_id = ANY($1::bigint[]) OR recipient_id = ANY($1::bigint[]))`, [ids]);
    }
    if (guildIds.length) {
      for (const table of ['workshop_projects', 'workshop_contributions', 'workshop_submersibles', 'workshop_trips',
        'guild_donations', 'guild_boss_participants', 'guild_boss_fights', 'guild_expeditions', 'guild_halls']) {
        try { await PDB.run(`DELETE FROM "${table}" WHERE guild_id = ANY($1::bigint[])`, [guildIds]); } catch { /* absent */ }
      }
      try { await PDB.run('DELETE FROM guilds WHERE id = ANY($1::bigint[])', [guildIds]); } catch { /* ignore */ }
    }
    if (ids.length) {
      const ownerCols = ['user_id', 'owner', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
        'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'seller', 'leader', 'voter_id', 'created_by',
        'built_by', 'target'];
      const cols = await PDB.all(`SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type IN ('bigint', 'integer') AND column_name = ANY($1::text[])`, [ownerCols]);
      for (const { table_name: table, column_name: col } of cols) {
        if (table === 'users' || table === 'schema_migrations') continue;
        try { await PDB.run(`DELETE FROM "${table}" WHERE "${col}" = ANY($1::bigint[])`, [ids]); } catch { /* ignore */ }
      }
      await PDB.run('DELETE FROM sessions WHERE user_id = ANY($1::bigint[])', [ids]);
      await PDB.run('DELETE FROM chars WHERE user_id = ANY($1::bigint[])', [ids]);
      await PDB.run('DELETE FROM users WHERE id = ANY($1::bigint[])', [ids]);
    }
  } catch (err) {
    console.error('Fixture cleanup warning:', err.message);
  }
}

async function setupUser(name) {
  const t = Date.now();
  const lc = name.toLowerCase();
  const info = await PDB.run(`INSERT INTO users (username, username_lc, email, pass, gender, role, created, last_seen, verified)
    VALUES ($1,$2,$3,$4,'Female','player',$5,$5,1) RETURNING id`,
  [name, lc, `${lc}@example.test`, 'test:invalid', t]);
  const uid = Number(info.lastInsertRowid);
  await PDB.createChar(uid, null, 'Gladiator');
  const token = crypto.randomBytes(24).toString('hex');
  await PDB.run('INSERT INTO sessions (token, user_id, created) VALUES ($1,$2,$3)', [token, uid, t]);
  await PDB.run(`UPDATE chars SET level = 20, area_id = 1, gold = 100000, base_health = 10000,
    health_now = 10000, hp_at = 0 WHERE user_id = $1`, [uid]);
  return { id: uid, username: name, token };
}

async function setupFixtures() {
  await cleanupFixtures();
  const a = await setupUser(USERNAMES[0]);
  const b = await setupUser(USERNAMES[1]);
  await PDB.addItem(a.id, 'ore_0', 20);
  const gearInfo = await PDB.run(`INSERT INTO items (owner, item_id, upgrade, rarity, equipped, qty, augment)
    VALUES ($1,$2,2,1,0,1,2) RETURNING id`, [a.id, gearId('weapon', 1, 'Gladiator')]);
  const t = Date.now();
  const guildInfo = await PDB.run(`INSERT INTO guilds (name, tag, leader, level, exp, dp, created, credits)
    VALUES ($1,'PGW',$2,5,0,0,$3,50000) RETURNING id`, [GUILD_NAME, a.id, t]);
  const guildId = Number(guildInfo.lastInsertRowid);
  await PDB.run("UPDATE chars SET guild_id = $1, guild_rank = 'Leader' WHERE user_id = $2", [guildId, a.id]);
  return { a, b, guildId, gearInvId: Number(gearInfo.lastInsertRowid) };
}

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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

(async () => {
  let child = null;
  try {
    await PDB.init();
    child = await bootServer();
    const { a, b, guildId, gearInvId } = await setupFixtures();

    // Retainers: store, withdraw, sell, hire and venture claim.
    const first = await read(a.token, '/api/retainers');
    assert.equal(first.retainers.length, 2);
    const retId = first.retainers[0].id;
    const oreInv = first.bag.find(i => i.itemId === 'ore_0').invId;
    assert.ok(oreInv);
    assert.ok(first.bag.some(i => i.invId === gearInvId));

    const stored = await ok(a.token, 'POST', '/api/retainers/store', { invId: oreInv, retainerId: retId, qty: 2 });
    assert.match(stored.text, /Stored 2 x/);
    assert.equal(await PDB.countItem(a.id, 'ore_0'), 18);
    await ok(a.token, 'POST', '/api/retainers/store', { invId: gearInvId, retainerId: retId });
    const afterStore = await read(a.token, '/api/retainers');
    const storage = afterStore.retainers.find(r => r.id === retId).storage;
    const oreRow = storage.find(s => s.itemId === 'ore_0');
    const gearRow = storage.find(s => s.itemId.startsWith('weapon_'));
    assert.ok(oreRow && gearRow);
    assert.equal(gearRow.upgrade, 2);
    assert.equal(gearRow.rarity, 1);
    assert.equal(gearRow.augment, 2);

    // Another player cannot withdraw this player's storage.
    const other = await read(b.token, '/api/retainers');
    assert.equal(other.retainers.length, 2);
    const steal = await call(b.token, 'POST', '/api/retainers/withdraw', { storageId: gearRow.id });
    assert.equal(steal.status, 400);

    const back = await ok(a.token, 'POST', '/api/retainers/withdraw', { storageId: gearRow.id });
    assert.match(back.text, /Took back 1 x/);
    const invGear = await PDB.get('SELECT * FROM items WHERE owner = $1 AND item_id = $2 AND upgrade = 2', [a.id, gearRow.itemId]);
    assert.ok(invGear);
    assert.equal(invGear.rarity, 1);
    assert.equal(invGear.augment, 2);

    const goldBeforeSell = (await PDB.getChar(a.id)).gold;
    const sold = await ok(a.token, 'POST', '/api/retainers/sell', { storageId: oreRow.id, qty: 1 });
    assert.match(sold.text, /Sold 1 x/);
    assert.ok((await PDB.getChar(a.id)).gold > goldBeforeSell);

    const goldBeforeVenture = (await PDB.getChar(a.id)).gold;
    const started = await ok(a.token, 'POST', '/api/retainers/venture/start', { retainerId: retId, routeId: 'errand' });
    assert.equal((await PDB.getChar(a.id)).gold, goldBeforeVenture - 100);
    const early = await call(a.token, 'POST', '/api/retainers/venture/claim', { ventureId: started.ventureId });
    assert.equal(early.status, 400);
    assert.match(early.data.error, /still away/);
    const busy = await call(a.token, 'POST', '/api/retainers/venture/start', { retainerId: retId, routeId: 'errand' });
    assert.equal(busy.status, 400);
    assert.match(busy.data.error, /already away/);
    await sleep(3300);
    const ready = await read(a.token, '/api/retainers');
    assert.equal(ready.completed.length, 1);
    assert.equal(ready.completed[0].status, 'done');
    const claimed = await ok(a.token, 'POST', '/api/retainers/venture/claim', { ventureId: started.ventureId });
    assert.ok(claimed.reward.gold > 0);
    assert.equal(claimed.reward.items.length, 1);
    assert.equal(claimed.reward.level >= 1, true);
    const again = await call(a.token, 'POST', '/api/retainers/venture/claim', { ventureId: started.ventureId });
    assert.equal(again.status, 400);
    assert.equal((await PDB.get('SELECT status FROM retainer_ventures WHERE id = $1', [started.ventureId])).status, 'claimed');

    const goldBeforeHire = (await PDB.getChar(a.id)).gold;
    const hired = await ok(a.token, 'POST', '/api/retainers/hire', {});
    assert.match(hired.text, /joins your roster/);
    assert.equal((await PDB.getChar(a.id)).gold, goldBeforeHire - 5000);
    assert.equal((await read(a.token, '/api/retainers')).retainers.length, 3);

    // Workshop: no-guild view, contribute, claim, build, upgrade, send, claim.
    const noGuild = await read(b.token, '/api/workshop');
    assert.equal(noGuild.guild, null);
    assert.equal(noGuild.projects.length, 0);
    const blocked = await call(b.token, 'POST', '/api/workshop/contribute', { projectKey: 'hull', qty: 1 });
    assert.equal(blocked.status, 400);

    const w0 = await read(a.token, '/api/workshop');
    assert.equal(w0.guild.id, guildId);
    assert.equal(w0.guild.credits, 50000);
    assert.equal(w0.canManage, true);
    assert.ok(w0.projects.some(p => p.key === 'hull' && p.status === 'open'));

    // Add more ore so the project and later checks have enough materials.
    await PDB.addItem(a.id, 'ore_0', 10);
    const c1 = await ok(a.token, 'POST', '/api/workshop/contribute', { projectKey: 'hull', qty: 2 });
    assert.equal(c1.progress, 2);
    assert.equal(c1.complete, false);
    const c2 = await ok(a.token, 'POST', '/api/workshop/contribute', { projectKey: 'hull', qty: 4 });
    assert.equal(c2.complete, true);
    assert.equal(c2.qty, 3, 'extra material beyond the goal is not taken');
    assert.equal((await PDB.get('SELECT credits FROM guilds WHERE id = $1', [guildId])).credits, 50300);

    const goldBeforeProjectClaim = (await PDB.getChar(a.id)).gold;
    const projectClaim = await ok(a.token, 'POST', '/api/workshop/project/claim', { projectKey: 'hull' });
    assert.match(projectClaim.text, /You claim/);
    assert.equal((await PDB.getChar(a.id)).gold, goldBeforeProjectClaim + 900);
    const projectAgain = await call(a.token, 'POST', '/api/workshop/project/claim', { projectKey: 'hull' });
    assert.equal(projectAgain.status, 400);

    const built = await ok(a.token, 'POST', '/api/workshop/submersible/build', {});
    assert.match(built.name, /^Deep Runner/);
    assert.equal((await PDB.get('SELECT credits FROM guilds WHERE id = $1', [guildId])).credits, 42300);
    const upgraded = await ok(a.token, 'POST', '/api/workshop/submersible/upgrade', { subId: built.subId });
    assert.equal(upgraded.tier, 2);
    assert.equal((await PDB.get('SELECT credits FROM guilds WHERE id = $1', [guildId])).credits, 32300);

    const w1 = await read(a.token, '/api/workshop');
    const sub = w1.submersibles.find(s => s.id === built.subId);
    assert.equal(sub.tier, 2);
    const lockedRoute = await call(a.token, 'POST', '/api/workshop/submersible/send', { subId: sub.id, routeId: 'abyss' });
    assert.equal(lockedRoute.status, 400);
    const sent = await ok(a.token, 'POST', '/api/workshop/submersible/send', { subId: sub.id, routeId: 'shallows' });
    const earlyTrip = await call(a.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
    assert.equal(earlyTrip.status, 400);
    await sleep(4300);
    const w2 = await read(a.token, '/api/workshop');
    assert.ok(w2.completedTrips.some(t => t.id === sent.tripId && t.status === 'done'));
    const goldBeforeTrip = (await PDB.getChar(a.id)).gold;
    const tripClaim = await ok(a.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
    assert.ok(tripClaim.reward.gold > 0);
    assert.equal(tripClaim.reward.credits, 60);
    assert.equal((await PDB.getChar(a.id)).gold, goldBeforeTrip + tripClaim.reward.gold);
    assert.equal((await PDB.get('SELECT credits FROM guilds WHERE id = $1', [guildId])).credits, 32360);
    const tripAgain = await call(a.token, 'POST', '/api/workshop/submersible/claim', { tripId: sent.tripId });
    assert.equal(tripAgain.status, 400);

    // Events: daily tasks, festival reward, fashion entry/vote/claim.
    const ev0 = await read(a.token, '/api/events');
    assert.ok(ev0.event && ev0.event.name.length > 0);
    assert.equal(ev0.event.tokens, 0);
    assert.equal(ev0.event.tasks.length, 2);
    const [task1, task2] = ev0.event.tasks.map(t => t.key);
    const firstTask = await ok(a.token, 'POST', '/api/events/task', { taskId: task1 });
    assert.equal(firstTask.view.event.tokens, 1);
    const repeatTask = await call(a.token, 'POST', '/api/events/task', { taskId: task1 });
    assert.equal(repeatTask.status, 400);
    const secondTask = await ok(a.token, 'POST', '/api/events/task', { taskId: task2 });
    assert.equal(secondTask.view.event.tokens, 2);
    const festivalItem = secondTask.view.event.rewards.festival.itemId;
    const festivalClaim = await ok(a.token, 'POST', '/api/events/reward/claim', {});
    assert.equal(festivalClaim.item.id, festivalItem);
    assert.equal(await PDB.countItem(a.id, festivalItem), 1);
    const festivalAgain = await call(a.token, 'POST', '/api/events/reward/claim', {});
    assert.equal(festivalAgain.status, 400);

    const enteredA = await ok(a.token, 'POST', '/api/events/fashion/enter', { title: 'Postgres Garb', note: 'Golden light' });
    const aEntry = enteredA.view.contest.myEntry;
    assert.ok(aEntry && aEntry.id > 0);
    const enteredB = await ok(b.token, 'POST', '/api/events/fashion/enter', { title: 'Postgres Cloak', note: 'Blue light' });
    const bEntry = enteredB.view.contest.myEntry;
    assert.ok(bEntry && bEntry.id > 0);
    const selfVote = await call(a.token, 'POST', '/api/events/fashion/vote', { entryId: aEntry.id });
    assert.equal(selfVote.status, 400);
    const voted = await ok(b.token, 'POST', '/api/events/fashion/vote', { entryId: aEntry.id });
    assert.equal(voted.view.contest.entries.find(e => e.id === aEntry.id).votes, 1);
    const repeatVote = await call(b.token, 'POST', '/api/events/fashion/vote', { entryId: aEntry.id });
    assert.equal(repeatVote.status, 400);
    await ok(a.token, 'POST', '/api/events/fashion/vote', { entryId: bEntry.id });
    const fashionItem = (await read(a.token, '/api/events')).event.rewards.fashion.itemId;
    const fashionClaim = await ok(a.token, 'POST', '/api/events/fashion/claim', { entryId: aEntry.id });
    assert.equal(fashionClaim.item.id, fashionItem);
    assert.equal(await PDB.countItem(a.id, fashionItem), 1);
    const fashionAgain = await call(a.token, 'POST', '/api/events/fashion/claim', { entryId: aEntry.id });
    assert.equal(fashionAgain.status, 400);

    assert.ok((await PDB.get('SELECT COUNT(*)::int AS c FROM retainer_ventures WHERE user_id = $1', [a.id])).c >= 1);
    assert.ok((await PDB.get('SELECT COUNT(*)::int AS c FROM workshop_trips WHERE guild_id = $1', [guildId])).c >= 1);
    assert.ok((await PDB.get('SELECT COUNT(*)::int AS c FROM liveevent_entries WHERE user_id = ANY($1::bigint[])', [[a.id, b.id]])).c >= 2);
    console.log('pg-flow-retainers-workshop-events: all checks passed');
  } finally {
    await cleanupFixtures();
    await stopServer(child);
    try { await PDB.close(); } catch { /* already closed */ }
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
