'use strict';
// Checks for the async Postgres ports of mounts, pets, passive, gauges, trade
// helpers and gc. Runs on migration-test inside one transaction and rolls back.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const MD = require('../server/mountdata');
const MOUNTS = require('../server/pg/mounts');
const PETS = require('../server/pg/pets');
const PASSIVE = require('../server/pg/passive');
const GAUGES = require('../server/pg/gauges');
const TRADE = require('../server/pg/trade');
const GC = require('../server/pg/gc');

const ROLLBACK = new Error('ROLLBACK_MODULES2_TEST');
const TABLES = [
  'users', 'chars', 'items', 'logs', 'user_titles', 'title_counters', 'story_titles',
  'user_pets', 'passive_alloc', 'passive_loadouts', 'item_sockets', 'wardrobe_looks',
  'market_history', 'gc_members', 'guilds',
];

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-modules2: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();
  const baseline = {};
  for (const table of TABLES) baseline[table] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;

  const maxRef = await db.get(`SELECT GREATEST(
    (SELECT COALESCE(MAX(id), 0) FROM users),
    (SELECT COALESCE(MAX(user_id), 0) FROM chars),
    (SELECT COALESCE(MAX(owner), 0) FROM items),
    (SELECT COALESCE(MAX(user_id), 0) FROM logs),
    (SELECT COALESCE(MAX(user_id), 0) FROM user_titles),
    (SELECT COALESCE(MAX(user_id), 0) FROM user_pets),
    (SELECT COALESCE(MAX(user_id), 0) FROM passive_alloc),
    (SELECT COALESCE(MAX(user_id), 0) FROM passive_loadouts),
    (SELECT COALESCE(MAX(user_id), 0) FROM item_sockets),
    (SELECT COALESCE(MAX(user_id), 0) FROM wardrobe_looks),
    (SELECT COALESCE(MAX(user_id), 0) FROM gc_members),
    (SELECT COALESCE(MAX(leader), 0) FROM guilds)
  )::bigint AS m`);
  let nextUserId = Math.max(2000000, Number(maxRef.m) + 1000);
  const stamp = Date.now();
  const tag = String(stamp).slice(-8);
  const created = [];

  const makeUser = async (label, role = 'player', className = 'Gladiator') => {
    const id = nextUserId++;
    const username = `${label}${tag}`;
    await db.run(
      'INSERT INTO users (id, username, username_lc, email, pass, role, created, last_seen) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', role, stamp, stamp],
    );
    await db.createChar(id, null, className);
    created.push(id);
    return { id, username, char: await db.getChar(id) };
  };

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'ModuleTest2' });

      // ---- mounts ----------------------------------------------------------
      const u1 = await makeUser('MountUser');
      assert.equal(await MOUNTS.isKeeper(u1.id), false);
      const normal = MD.MOUNTS.find(m => !m.exclusive && m.sourceType !== 'guildStable');
      assert.ok(normal, 'expected a normal mount');
      const g1 = await MOUNTS.grant(u1.id, normal.key, 'Test');
      assert.equal(g1.key, normal.key);
      assert.equal(await MOUNTS.owns(u1.id, normal.key), true);
      assert.equal(await MOUNTS.grant(u1.id, normal.key, 'Test'), null);
      assert.ok((await MOUNTS.ownedKeys(u1.id)).includes(normal.key));
      const list = await MOUNTS.listFor(u1.id);
      assert.equal(list.find(m => m.key === normal.key).owned, true);
      const secret = MD.MOUNTS.find(m => m.hiddenSource);
      if (secret) assert.equal(list.find(m => m.key === secret.key).source, 'Source hidden. Only RavenKnight can see how to get it.');
      const keeper = await makeUser('KeeperUser', 'owner');
      assert.equal(await MOUNTS.isKeeper(keeper.id), true);
      const exclusive = MD.MOUNTS.find(m => m.exclusive);
      if (exclusive) {
        assert.equal(await MOUNTS.grant(u1.id, exclusive.key, 'Test'), null);
        assert.ok(await MOUNTS.grant(keeper.id, exclusive.key, 'Test'));
      }
      const stable = MD.MOUNTS.find(m => m.sourceType === 'guildStable');
      assert.ok(stable, 'expected a guild stable mount');
      assert.ok((await MOUNTS.stableFor(u1.id)).some(m => m.key === stable.key));
      assert.equal((await MOUNTS.buyStable(u1.id, stable.key)).error, 'You are not in a guild.');
      const guildId = Number((await db.run(
        'INSERT INTO guilds (name, tag, leader, level, credits, created) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [`Guild${tag}`, `G${tag.slice(-4)}`, u1.id, stable.guildRank, stable.cost, stamp],
      )).lastInsertRowid);
      await db.run('UPDATE chars SET guild_id = $1 WHERE user_id = $2', [guildId, u1.id]);
      const bought = await MOUNTS.buyStable(u1.id, stable.key);
      assert.equal(bought.ok, true);
      assert.equal((await db.get('SELECT credits FROM guilds WHERE id = $1', [guildId])).credits, 0);

      // ---- pets ------------------------------------------------------------
      const u2 = await makeUser('PetUser');
      await db.run('UPDATE chars SET tokens = 100 WHERE user_id = $1', [u2.id]);
      const boughtPet = await PETS.buy(u2.id, 'wolf');
      assert.equal(boughtPet.ok, true);
      assert.equal(boughtPet.equipped, true);
      assert.equal(await PETS.owns(u2.id, 'wolf'), true);
      const active = await PETS.active(u2.id);
      assert.equal(active.key, 'wolf');
      assert.equal(active.source, 'Buy for 10 Gil in the Gil Shop or on the Pets page.');
      const petList = await PETS.listFor(u2.id);
      assert.equal(petList.find(p => p.key === 'wolf').owned, true);
      assert.equal(petList.find(p => p.key === 'wolf').sourceType, 'gil');
      assert.equal(petList.find(p => p.key === 'mossback').sourceType, 'drop');
      await db.run('UPDATE user_pets SET level = 10 WHERE user_id = $1 AND pet_key = $2', [u2.id, 'wolf']);
      const fresh2 = await db.getChar(u2.id);
      assert.equal(await PETS.bonus(fresh2, 'attack'), 5);
      assert.equal(await PETS.bonus(fresh2, 'gold'), 0);
      await PETS.addPetExp(u2.id, 3000);
      assert.ok((await db.get('SELECT level FROM user_pets WHERE user_id = $1 AND pet_key = $2', [u2.id, 'wolf'])).level > 10);
      const g2 = await PETS.grant(u2.id, 'lamb', 'Test');
      assert.equal(g2.ok, true);
      assert.equal(g2.equipped, false);
      assert.equal((await PETS.equip(u2.id, 'lamb')).ok, true);
      assert.equal((await PETS.release(u2.id)).ok, true);
      assert.equal(await PETS.owns(u2.id, 'lamb'), false);
      const row = await db.run('INSERT INTO items (owner, item_id, qty) VALUES ($1,$2,1) RETURNING id', [u2.id, PETS.GIFT_ITEM]);
      const used = await PETS.useItem(u2.id, { id: row.lastInsertRowid }, db.seed.ITEMS[PETS.GIFT_ITEM]);
      assert.equal(used.charm, true);
      assert.equal(await PETS.owns(u2.id, 'starlight'), false);
      assert.ok((await db.countItem(u2.id, 'pet_starlight')) >= 1);
      assert.equal(PETS.def('mossback').sourceType, 'drop');

      // ---- passive ---------------------------------------------------------
      const cls = 'Gladiator';
      const tree = PASSIVE.treeView(cls);
      assert.equal(tree.error, undefined);
      assert.equal(tree.edges.length % 2, 0);
      const adj = new Map();
      for (let i = 0; i < tree.edges.length; i += 2) {
        const a = tree.edges[i], b = tree.edges[i + 1];
        if (!adj.has(a)) adj.set(a, []);
        if (!adj.has(b)) adj.set(b, []);
        adj.get(a).push(b);
        adj.get(b).push(a);
      }
      const first = adj.get(0)[0];
      const u3 = await makeUser('PassiveUser');
      assert.equal((await PASSIVE.alloc(u3.id, cls, 5, 0)).error, 'Your start node is always active.');
      const far = tree.nodes.length - 1;
      assert.equal((await PASSIVE.alloc(u3.id, cls, 5, far)).error, 'Take a node next to one you already have.');
      assert.equal((await PASSIVE.alloc(u3.id, cls, 5, first)).ok, true);
      assert.equal((await PASSIVE.alloc(u3.id, cls, 1, first)).error, 'You already have that node.');
      const view = await PASSIVE.view(u3.id, cls, 5);
      assert.deepEqual(view.allocated, [first]);
      assert.equal(view.left, 4);
      const dec = PASSIVE.decodeBuild(view.shareCode);
      assert.equal(dec.clsName, cls);
      assert.deepEqual(dec.nodes, [first]);
      const preview = await PASSIVE.importBuild(u3.id, cls, 5, view.shareCode, false);
      assert.equal(preview.preview.canLoad, true);
      assert.equal(preview.preview.count, 1);
      assert.equal((await PASSIVE.saveLoadout(u3.id, cls, 5, 1)).ok, true);
      assert.equal((await PASSIVE.respec(u3.id)).ok, true);
      assert.deepEqual((await PASSIVE.view(u3.id, cls, 5)).allocated, []);
      assert.equal((await PASSIVE.loadLoadout(u3.id, cls, 5, 1)).ok, true);
      const bonus = await PASSIVE.bonusFor(u3.id, cls);
      assert.ok(Object.values(bonus).some(v => typeof v === 'number' && v > 0));
      assert.ok(Array.isArray(await PASSIVE.ancientEffects(u3.id, cls)));

      // ---- gauges ----------------------------------------------------------
      const u4 = await makeUser('GaugeUser');
      assert.equal(GAUGES.forClass('Gladiator').gaugeName, 'Oath');
      assert.equal((await GAUGES.gain(u4.id, 40)), 40);
      assert.equal((await GAUGES.release(u4.id)).error, 'Your Oath meter is not full yet.');
      assert.equal((await GAUGES.gain(u4.id, 90)), 100);
      const c4 = await db.getChar(u4.id);
      assert.equal(GAUGES.info('Gladiator', c4).ready, true);
      const rel = await GAUGES.release(u4.id);
      assert.equal(rel.ok, true);
      assert.equal(rel.release, 'Bulwark');
      assert.equal(rel.healed, 0);
      let c4b = await db.getChar(u4.id);
      assert.equal(c4b.gauge, 0);
      assert.equal(GAUGES.buffOf(c4b).fights, 5);
      assert.equal(await GAUGES.consumeFight(u4.id), false);
      assert.equal(GAUGES.buffOf(await db.getChar(u4.id)).fights, 4);
      const u4h = await makeUser('GaugeHealer', 'player', 'Conjurer');
      await db.run('UPDATE chars SET gauge = 100 WHERE user_id = $1', [u4h.id]);
      const relH = await GAUGES.release(u4h.id);
      assert.equal(relH.ok, true);
      assert.equal(relH.release, 'Benediction');
      assert.ok(relH.healed > 0);

      // ---- trade helpers ---------------------------------------------------
      assert.equal(TRADE.maxSockets(0), 1);
      assert.equal(TRADE.maxSockets(4), 3);
      assert.ok(Array.isArray(TRADE.RARE_ITEMS));
      assert.ok(db.seed.ITEMS[TRADE.RARE_ITEMS[0][0]]);
      assert.ok(TRADE.GEM_INFO.diamond);
      const gearRow = await db.get('SELECT * FROM items WHERE owner = $1 AND equipped = 1 ORDER BY id LIMIT 1', [u1.id]);
      assert.ok(gearRow);
      await db.run('INSERT INTO item_sockets (inv_id, user_id, gems, updated) VALUES ($1,$2,$3,$4)',
        [gearRow.id, u1.id, JSON.stringify(['diamond', 'gem_t2']), stamp]);
      const sb = await TRADE.socketBonuses(u1.id);
      assert.equal(sb.strength, 4);
      assert.equal(sb.precision, 2);
      assert.equal(sb.attack, 24);
      assert.equal(sb.defence, 18);
      assert.equal(sb.health, 45);
      const gearDef = db.seed.ITEMS[gearRow.item_id];
      await db.run('INSERT INTO wardrobe_looks (user_id, slot, item_id, updated) VALUES ($1,$2,$3,$4)',
        [u1.id, gearDef.slot, gearRow.item_id, stamp]);
      const look = await TRADE.lookFor(u1.id, gearDef.slot);
      assert.deepEqual(look, { itemId: gearRow.item_id, name: gearDef.name });
      await TRADE.recordMarketTrade('heal', 120, 3, 'sell');
      const hist = await db.get("SELECT * FROM market_history WHERE item_id = 'heal' ORDER BY id DESC LIMIT 1");
      assert.equal(hist.price, 120);
      assert.equal(hist.qty, 3);
      assert.equal(hist.kind, 'sell');

      // ---- gc --------------------------------------------------------------
      const u5 = await makeUser('GcUser');
      assert.equal((await GC.join(u5.id, 'nope')).error, 'No such order.');
      assert.equal((await GC.join(u5.id, 'tidewatch')).ok, true);
      assert.equal((await GC.join(u5.id, 'ashfall')).error, 'You already serve an order.');
      let my = await GC.mine(u5.id);
      assert.equal(my.company, 'tidewatch');
      assert.equal(await GC.bonus(u5.id, 'gold'), 1);
      assert.equal(await GC.bonus(u5.id, 'exp'), 0);
      await GC.addSeals(u5.id, 2000);
      my = await GC.mine(u5.id);
      assert.equal(my.rank, 1);
      assert.equal(my.seals, 2000);
      const gcView = await GC.view(u5.id);
      assert.equal(gcView.mine.key, 'tidewatch');
      assert.ok(gcView.companies.find(c => c.key === 'tidewatch').current);
      assert.equal(gcView.changeCost, 0);
      assert.equal((await GC.buy(u5.id, 'greater_heal')).error, 'Scout rank is needed for that.');
      const sealsBefore = my.seals;
      assert.equal((await GC.buy(u5.id, 'small_heal')).ok, true);
      assert.equal((await GC.mine(u5.id)).seals, sealsBefore - 50);
      assert.equal((await GC.deliver(u5.id, gearRow.id)).error, 'Gear delivery unlocks at Watch Sergeant.');
      await db.run('UPDATE gc_members SET rank = 6 WHERE user_id = $1 AND company = $2', [u5.id, 'tidewatch']);
      const weaponId = db.seed.gearId('weapon', 0, 'Gladiator');
      const invId = await db.addItem(u5.id, weaponId, 1);
      const beforeDeliver = (await GC.mine(u5.id)).seals;
      const del = await GC.deliver(u5.id, invId);
      assert.equal(del.ok, true);
      assert.ok(del.seals > 0);
      assert.equal((await GC.mine(u5.id)).seals, beforeDeliver + del.seals);
      const delView = await GC.view(u5.id);
      assert.equal(delView.mine.canDeliver, true);
      assert.equal(delView.mine.canChange, false);
      await db.run('UPDATE gc_members SET rank = 8 WHERE user_id = $1 AND company = $2', [u5.id, 'tidewatch']);
      assert.equal((await GC.change(u5.id, 'tidewatch')).error, 'You already serve that order.');
      const ch = await GC.change(u5.id, 'ashfall');
      assert.equal(ch.ok, true);
      assert.equal(ch.cost, 0);
      assert.equal((await GC.mine(u5.id)).company, 'ashfall');

      throw ROLLBACK;
    });
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }

  for (const table of TABLES) {
    const now = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;
    assert.equal(now, baseline[table], `${table} row count changed after rollback`);
  }
  console.log('pg-modules2: all checks passed');
  await db.close();
})().catch(async (err) => {
  console.error(err);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
