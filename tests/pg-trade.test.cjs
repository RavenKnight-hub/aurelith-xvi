'use strict';
// Checks for the async Postgres professions, world helper layer and trade
// routes. Runs on migration-test inside one transaction and rolls back.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const PROF = require('../server/pg/professions');
const WORLD = require('../server/pg/world');
const TRADE = require('../server/pg/trade');
const { seed } = require('../server/pg/db');

const ROLLBACK = new Error('ROLLBACK_TRADE_TEST');

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-trade: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();
  const maxRef = await db.get(`SELECT GREATEST(
    (SELECT COALESCE(MAX(id), 0) FROM users),
    (SELECT COALESCE(MAX(user_id), 0) FROM chars),
    (SELECT COALESCE(MAX(owner), 0) FROM items),
    (SELECT COALESCE(MAX(id), 0) FROM commissions),
    (SELECT COALESCE(MAX(id), 0) FROM casino_entries)
  )::bigint AS m`);
  let nextUserId = Math.max(4000000, Number(maxRef.m) + 1000);
  const stamp = Date.now();
  const tag = String(stamp).slice(-7);

  const routes = new Map();
  const app = {
    get: (path, ...handlers) => routes.set(`GET ${path}`, handlers),
    post: (path, ...handlers) => routes.set(`POST ${path}`, handlers),
  };
  const stateFor = async (userId) => db.getChar(userId);
  TRADE.register(app, { auth: (req, res, next) => next(), bad: (res, error, code = 400) => res.status(code).json({ error }), stateFor });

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
  const setGold = (id, gold) => db.run('UPDATE chars SET gold = $1 WHERE user_id = $2', [gold, id]);

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'TradeTest' });
      const buyer = await makeUser('Buyer');
      const seller = await makeUser('Seller');

      // ---- professions ----------------------------------------------------
      await PROF.ensureRows(seller.id);
      const pv = await PROF.view(seller.id);
      assert.ok(pv.gatherers.some(g => g.key === 'miner') && pv.crafters.some(c => c.key === 'blacksmith'));
      await db.run("UPDATE professions SET level = 10 WHERE user_id = $1 AND prof = 'miner'", [seller.id]);
      const gathered = await PROF.gather(seller.id, 'miner');
      assert.equal(gathered.ok, true);
      const oreId = `ore_${PROF.tierForChar(await db.getChar(seller.id))}`;
      await db.addItem(seller.id, oreId, 5);
      await db.addItem(seller.id, `herb_${PROF.tierForChar(await db.getChar(seller.id))}`, 3);
      const crafted = await PROF.craft(seller.id, { prof: 'blacksmith', slot: 'weapon', tier: 0 });
      assert.equal(crafted.ok, true);

      // ---- world helpers --------------------------------------------------
      const wp = await WORLD.ensureProfile(seller.id);
      assert.equal(wp.stamina, WORLD.STAMINA_MAX);
      await WORLD.bump(seller.id, 'crafts', 3);
      const metrics = await WORLD.metricsFor(seller.id);
      assert.equal(metrics.crafts, 4);
      const map = await WORLD.grantDroppedMap(seller.id);
      assert.ok(map.id > 0 && map.tier >= 1);
      const view = await WORLD.worldView(seller.id);
      assert.equal(view.mapsCount, 1);
      assert.equal(view.stamina.max, WORLD.STAMINA_MAX);
      const ms = await WORLD.checkMilestones(seller.id, { announce: false });
      assert.ok(Array.isArray(ms));

      // ---- commissions ----------------------------------------------------
      await setGold(buyer.id, 5000);
      const sellerGoldBefore = (await db.getChar(seller.id)).gold;
      let r = await call('POST', '/api/world/commissions/create', buyer.id, { kind: 'gear', slot: 'weapon', tier: 0, reward: 1000, note: 'test' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      const cid = r.payload.id;
      r = await call('GET', '/api/world/commissions', seller.id);
      assert.ok(r.payload.open.some(c => c.id === cid));
      r = await call('POST', '/api/world/commissions/accept', seller.id, { id: cid });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/commissions/deliver', seller.id, { id: cid });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.ok((await db.getChar(seller.id)).gold >= sellerGoldBefore + 1000);
      const buyerBeforeCancel = (await db.getChar(buyer.id)).gold;
      r = await call('POST', '/api/world/commissions/create', buyer.id, { kind: 'potion', potion: 'small', qty: 1, reward: 200 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      const cid2 = r.payload.id;
      r = await call('POST', '/api/world/commissions/cancel', buyer.id, { id: cid2 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal((await db.getChar(buyer.id)).gold, buyerBeforeCancel);

      // ---- socketing ------------------------------------------------------
      const weaponId = seed.gearId('weapon', 0, 'Gladiator');
      const gearId = await db.addItem(seller.id, weaponId, 1);
      await db.addItem(seller.id, 'gem', 12);
      await db.addItem(seller.id, 'gem', 12); // ensure enough for upgrade after use
      r = await call('POST', '/api/world/socketing/add', seller.id, { invId: gearId, gem: 'gem' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('GET', '/api/world/socketing', seller.id);
      assert.ok(r.payload.gear.some(g => g.invId === gearId && g.sockets.length === 1));
      r = await call('POST', '/api/world/socketing/remove', seller.id, { invId: gearId, index: 0 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/socketing/upgrade', seller.id, { from: 'gem' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal(r.payload.success, true);

      // ---- shops ----------------------------------------------------------
      await setGold(buyer.id, 10000);
      r = await call('POST', '/api/world/shops/open', seller.id, { name: 'Test Shop', motto: 'Hello' });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      await db.addItem(seller.id, 'ore_0', 4);
      const inv = await db.get('SELECT * FROM items WHERE owner = $1 AND item_id = $2', [seller.id, 'ore_0']);
      r = await call('POST', '/api/world/shops/list', seller.id, { invId: inv.id, qty: Math.min(2, inv.qty), price: 50 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('GET', '/api/world/shops/view', buyer.id, {}, { user: seller.username.toLowerCase() });
      assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
      const listing = r.payload.items.find(i => i.itemId === 'ore_0');
      assert.ok(listing, JSON.stringify(r.payload));
      const buyerBeforeShop = (await db.getChar(buyer.id)).gold;
      r = await call('POST', '/api/world/shops/buy', buyer.id, { id: listing.id, qty: 1 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      const buyerAfterShop = (await db.getChar(buyer.id)).gold;
      assert.ok(buyerAfterShop <= buyerBeforeShop - 50 + 200 && buyerAfterShop >= buyerBeforeShop - 50);
      const left = (await db.get('SELECT * FROM player_shop_items WHERE id = $1', [listing.id]));
      r = await call('POST', '/api/world/shops/unlist', seller.id, { id: left.id });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));

      // ---- market desk ----------------------------------------------------
      r = await call('POST', '/api/world/marketdesk/buyorder', buyer.id, { itemId: 'herb_0', qty: 2, price: 100 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      await db.addItem(seller.id, 'herb_0', 2);
      r = await call('GET', '/api/world/marketdesk', seller.id);
      const order = r.payload.buyOrders.find(o => o.itemId === 'herb_0' && !o.mine);
      assert.ok(order, JSON.stringify(r.payload.buyOrders));
      r = await call('POST', '/api/world/marketdesk/fill', seller.id, { id: order.id, qty: 1 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/marketdesk/cancel', buyer.id, { id: order.id });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/marketdesk/watch', seller.id, { itemId: 'herb_0', maxPrice: 200 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));

      // ---- rare gather ----------------------------------------------------
      await WORLD.ensureProfile(seller.id);
      await db.run("UPDATE world_profiles SET continent_id = 'valenmark' WHERE user_id = $1", [seller.id]);
      await db.run('UPDATE chars SET gp = 200 WHERE user_id = $1', [seller.id]);
      r = await call('GET', '/api/world/raregather', seller.id);
      const rareNode = r.payload.nodes.find(n => n.continentId === 'valenmark');
      assert.ok(rareNode, JSON.stringify(r.payload));
      r = await call('POST', '/api/world/raregather/gather', seller.id, { key: rareNode.key });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));

      // ---- mastery --------------------------------------------------------
      await db.run("UPDATE professions SET level = 10 WHERE user_id = $1 AND prof = 'blacksmith'", [seller.id]);
      r = await call('POST', '/api/world/mastery/claim', seller.id, { prof: 'blacksmith', tier: 1 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      r = await call('GET', '/api/world/mastery', seller.id);
      assert.ok(r.payload.recipes.length > 0);
      await db.addItem(seller.id, 'ore_0', 4);
      await db.addItem(seller.id, 'herb_0', 2);
      await db.addItem(seller.id, 'rare_star_sand', 1);
      r = await call('POST', '/api/world/mastery/craft', seller.id, { slot: 'weapon', tier: 0 });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));

      // ---- wardrobe -------------------------------------------------------
      r = await call('GET', '/api/world/wardrobe', seller.id);
      assert.ok(r.payload.owned.some(o => o.itemId === weaponId));
      r = await call('POST', '/api/world/wardrobe/equip', seller.id, { slot: 'weapon', itemId: weaponId });
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.equal((await TRADE.lookFor(seller.id, 'weapon')).itemId, weaponId);

      // ---- casino ---------------------------------------------------------
      await setGold(seller.id, 10000);
      r = await call('GET', '/api/world/casino', seller.id);
      assert.equal(r.statusCode, 200, JSON.stringify(r.payload));
      assert.ok(r.payload.entries.length >= 8);
      r = await call('POST', '/api/world/casino/enter', seller.id, {});
      assert.equal(r.payload.ok, true, JSON.stringify(r.payload));
      assert.ok(r.payload.rank >= 1 && r.payload.tournament.myEntry);
      r = await call('POST', '/api/world/casino/enter', seller.id, {});
      assert.equal(r.statusCode, 400);

      // ledger sanity
      const led = await db.get("SELECT COUNT(*)::int AS c FROM everwatch_changes WHERE source IN ('Commission','Player shop purchase','Market trade')");
      assert.ok(led.c >= 3, `ledger rows ${led.c}`);
      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
  assert.equal(await db.get('SELECT 1 FROM users WHERE id = $1', [nextUserId - 1]), undefined);
  console.log('ok: rolled back');
  console.log('pg-trade: all checks passed');
})().catch(e => { console.error(e); process.exit(1); });
