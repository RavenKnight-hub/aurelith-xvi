'use strict';
// Checks for the async Postgres world routes and the remaining professions
// flows. Runs on migration-test inside one transaction and rolls back.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const WD = require('../server/worlddata');
const PROF = require('../server/pg/professions');
const WORLD = require('../server/pg/world');

const ROLLBACK = new Error('ROLLBACK_WORLD_TEST');

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-world: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();
  const maxRef = await db.get(`SELECT GREATEST(
    (SELECT COALESCE(MAX(id), 0) FROM users),
    (SELECT COALESCE(MAX(user_id), 0) FROM chars),
    (SELECT COALESCE(MAX(owner), 0) FROM items),
    (SELECT COALESCE(MAX(id), 0) FROM treasure_maps),
    (SELECT COALESCE(MAX(id), 0) FROM treasure_guardians)
  )::bigint AS m`);
  let nextUserId = Math.max(5000000, Number(maxRef.m) + 1000);
  const stamp = Date.now();
  const tag = String(stamp).slice(-7);

  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers),
  };
  const stateFor = async (userId) => db.getChar(userId);
  WORLD.register(app, {
    auth: (req, res, next) => next(),
    bad: (res, error, code = 400) => res.status(code).json({ error }),
    stateFor,
    clean: (s, max = 80) => String(s ?? '').trim().slice(0, max),
  });

  async function call(method, path, userId, body = {}, query = {}) {
    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `missing route ${method} ${path}`);
    const req = { userId, body, query };
    const res = {
      statusCode: 200, payload: null, headersSent: false,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; },
    };
    await handlers[handlers.length - 1](req, res);
    return res;
  }

  const makeUser = async (label, className = 'Gladiator') => {
    const id = nextUserId++;
    const username = `${label}${tag}`;
    await db.run('INSERT INTO users (id, username, username_lc, email, pass, role, created, last_seen) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', 'player', stamp, stamp]);
    await db.createChar(id, null, className);
    return { id, username };
  };

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'WorldTest' });
      const u1 = await makeUser('WorldOne');
      const u2 = await makeUser('WorldTwo');
      await db.run('UPDATE chars SET gold = 200000, level = 25, kills = 100 WHERE user_id = $1', [u1.id]);
      await db.run('UPDATE chars SET gold = 200000 WHERE user_id = $1', [u2.id]);

      // ---- world view, continent, explore, lore ---------------------------
      let r = await call('GET', '/api/world', u1.id);
      assert.equal(r.statusCode, 200);
      assert.equal(r.payload.stamina.max, WORLD.STAMINA_MAX);
      r = await call('POST', '/api/world/continent', u1.id, { continentId: 'valenmark' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal(r.payload.world.selected, 'valenmark');

      const region = WD.CONTINENTS[0].regions[0];
      const site0 = region.sites[0];
      const site1 = region.sites[1];
      r = await call('POST', '/api/world/explore', u1.id, { siteId: site0.id });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.ok(r.payload.world.stamina.value < WORLD.STAMINA_MAX);
      r = await call('POST', '/api/world/explore', u1.id, { siteId: site0.id });
      assert.equal(r.statusCode, 400);
      r = await call('POST', '/api/world/explore', u2.id, { siteId: site1.id });
      assert.equal(r.statusCode, 400, 'second site needs the first site');
      r = await call('POST', '/api/world/explore', u1.id, { siteId: site1.id });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.ok(r.payload.lore && r.payload.lore.title, 'second discovery gives lore');
      r = await call('GET', '/api/world/lore', u1.id);
      assert.equal(r.payload.found, 1);

      // ---- treasure maps and bonus chamber --------------------------------
      r = await call('GET', '/api/world/treasure', u1.id);
      assert.equal(r.statusCode, 200);
      r = await call('POST', '/api/world/treasure/buy', u1.id, {});
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      const mapId = r.payload.map.id;
      r = await call('POST', '/api/world/treasure/dig', u1.id, { id: mapId });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/treasure/dig', u1.id, { id: mapId });
      assert.equal(r.statusCode, 400);
      const mapRow = await db.get('SELECT * FROM treasure_maps WHERE id = $1', [mapId]);
      // Digging can wake a guardian at random. Reuse it when it exists; one map has one guardian.
      const existingGuardian = await db.get('SELECT * FROM treasure_guardians WHERE map_id = $1', [mapId]);
      const guardian = existingGuardian || await WORLD.spawnGuardian(u1.id, mapRow);
      assert.ok(guardian.id > 0);
      r = await call('POST', '/api/world/treasure/guardian/fight', u1.id, { id: guardian.id });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.ok(typeof r.payload.won === 'boolean');
      assert.ok(Array.isArray(r.payload.lines));

      // ---- dynamic event --------------------------------------------------
      r = await call('POST', '/api/world/event/join', u1.id, { continentId: 'valenmark' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/event/join', u1.id, { continentId: 'valenmark' });
      assert.equal(r.statusCode, 400);

      // ---- housing --------------------------------------------------------
      r = await call('GET', '/api/world/housing', u1.id);
      assert.equal(r.statusCode, 200);
      assert.ok(r.payload.regions.length > 0);
      r = await call('POST', '/api/world/housing/buy', u1.id, { continentId: 'valenmark', regionId: region.id, name: 'Oak House', style: 'Timber Cottage' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/housing/buy', u1.id, { continentId: 'valenmark', regionId: region.id, name: 'Second House' });
      assert.equal(r.statusCode, 400);
      r = await call('POST', '/api/world/housing/update', u1.id, { name: 'Oak Manor', style: 'Stone Manor' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal(r.payload.home.name, 'Oak Manor');
      r = await call('POST', '/api/world/housing/plant', u1.id, { index: 0, crop: 'herb' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/housing/plant', u1.id, { index: 0, crop: 'herb' });
      assert.equal(r.statusCode, 400);
      await db.run("UPDATE world_housing SET garden_json = $1 WHERE user_id = $2",
        [JSON.stringify([{ crop: 'herb', plantedAt: 1, readyAt: 1 }]), u1.id]);
      r = await call('POST', '/api/world/housing/harvest', u1.id, { index: 0 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/housing/visit', u2.id, { username: u1.username });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal(r.payload.owner.username, u1.username);
      r = await call('POST', '/api/world/housing/visit', u1.id, { username: u1.username });
      assert.equal(r.statusCode, 400);

      // ---- endless tower --------------------------------------------------
      r = await call('GET', '/api/world/tower', u1.id);
      assert.equal(r.statusCode, 200);
      r = await call('POST', '/api/world/tower/climb', u1.id, {});
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.ok(r.payload.tower.floor >= 1);

      // ---- class saga -----------------------------------------------------
      await db.run("INSERT INTO world_stats (user_id, stat, value) VALUES ($1, 'wins', 10) ON CONFLICT (user_id, stat) DO UPDATE SET value = 10", [u1.id]);
      r = await call('GET', '/api/world/classstory', u1.id);
      assert.equal(r.statusCode, 200);
      assert.ok(r.payload.chapters.length > 0);
      r = await call('POST', '/api/world/classstory/claim', u1.id, {});
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal(r.payload.chapter, 1);

      // ---- achievements ---------------------------------------------------
      r = await call('GET', '/api/world/achievements', u1.id);
      assert.equal(r.statusCode, 200);
      const done = r.payload.list.find(d => d.done && !d.claimed);
      assert.ok(done, 'expected a completed achievement');
      r = await call('POST', '/api/world/achievements/claim', u1.id, { key: done.key });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/achievements/claim', u1.id, { key: done.key });
      assert.equal(r.statusCode, 400);

      // ---- profile card ---------------------------------------------------
      r = await call('POST', '/api/world/profile', u1.id, { bio: 'Traveler', favorite: 'valenmark', showcase: [] });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal(r.payload.card.bio, 'Traveler');

      // ---- professions: timed gather and potion craft ---------------------
      await db.run('UPDATE chars SET gp = 200, gp_at = $1 WHERE user_id = $2', [Date.now(), u2.id]);
      await PROF.ensureRows(u2.id);
      r = await PROF.timedGather(u2.id, 'miner');
      if (r.error) assert.match(r.error, /not open|opens in|not active|window/i);
      else assert.equal(r.ok, true);
      await db.addItem(u2.id, 'herb_0', 2);
      const potion = await PROF.craft(u2.id, { prof: 'alchemist', potion: 'small', hq: false });
      assert.equal(potion.ok, true, JSON.stringify(potion));
      const pview = await PROF.view(u2.id);
      assert.equal(pview.gatherers.length, 3);
      assert.equal(pview.crafters.length, 4);

      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
  assert.equal(await db.get('SELECT 1 FROM users WHERE id = $1', [nextUserId - 1]), undefined);
  console.log('ok: rolled back');
  console.log('pg-world-routes: all checks passed');
})().catch(e => { console.error(e); process.exit(1); });
