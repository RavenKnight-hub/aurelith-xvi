'use strict';
// Checks for the shared helpers in server/pg/db.js against a Neon test branch.
// Everything runs inside one transaction that is rolled back at the end, so
// existing rows are not changed.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const seed = require('../server/seed');

const ROLLBACK = new Error('ROLLBACK_HELPER_TEST');
const TABLES = ['users', 'chars', 'items', 'logs', 'mail', 'everwatch_changes', 'everwatch_progress'];

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-helpers: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();
  assert.equal(db.seed, seed);

  const baseline = {};
  for (const table of TABLES) baseline[table] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;

  const stamp = Date.now();
  const createdUsers = [];
  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'HelperTest' });

      const makeUser = async (label) => {
        const username = `Helper${label}${stamp}`;
        const row = await db.run(
          'INSERT INTO users (username, username_lc, email, pass, created, last_seen) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', stamp, stamp],
        );
        assert.equal(typeof row.lastInsertRowid, 'number');
        createdUsers.push(row.lastInsertRowid);
        return { id: row.lastInsertRowid, username };
      };

      // createChar() with the default class.
      const refUser = await makeUser('Ref');
      await db.createChar(refUser.id, null, 'Gladiator');
      const refChar = await db.getChar(refUser.id);
      assert.equal(refChar.user_id, refUser.id);
      assert.equal(refChar.class, 'Gladiator');
      assert.equal(refChar.level, 1);
      assert.equal(refChar.gold, 1500);
      assert.equal(refChar.jade, 10);
      assert.equal(refChar.tokens, 0);
      console.log('ok: createChar() inserts a default Gladiator character');

      const equipped = await db.all('SELECT item_id FROM items WHERE owner = $1 AND equipped = 1', [refUser.id]);
      assert.equal(equipped.length, 12);
      for (const slot of ['weapon', 'shield', 'helmet', 'body', 'gauntlets', 'legs', 'boots', 'cape', 'earring', 'amulet', 'bracelet', 'ring']) {
        assert.ok(equipped.some((r) => r.item_id === seed.gearId(slot, 0, 'Gladiator')), `missing gear ${slot}`);
      }
      assert.equal(await db.countItem(refUser.id, 'small_heal'), 5);
      const welcome = await db.get(
        "SELECT subject, sender_name, crowns, is_read, is_claimed, recipient_name FROM mail WHERE recipient_id = $1 AND sender_name = 'Courier Station'",
        [refUser.id],
      );
      assert.equal(welcome.subject, 'Welcome to Courier Station');
      assert.equal(welcome.crowns, 0);
      assert.equal(welcome.is_read, 0);
      assert.equal(welcome.is_claimed, 1);
      assert.equal(welcome.recipient_name, refUser.username);
      console.log('ok: createChar() adds 12 class gear pieces, 5 potions and one welcome mail');

      const itemLedger = await db.get(
        "SELECT COUNT(*)::int AS c FROM everwatch_changes WHERE user_id = $1 AND kind = 'item' AND source = 'HelperTest'",
        [refUser.id],
      );
      assert.equal(itemLedger.c, 13);
      console.log('ok: createChar() item inserts wrote 13 ledger rows through triggers');

      // Referral bonuses and a non-default class.
      const newUser = await makeUser('New');
      await db.createChar(newUser.id, String(refUser.id), 'White Mage');
      const newChar = await db.getChar(newUser.id);
      assert.equal(newChar.class, 'White Mage');
      assert.equal(newChar.jade, 35);
      assert.equal(newChar.gold, 6500);
      assert.equal(newChar.tokens, 0);
      const refAfter = await db.getChar(refUser.id);
      assert.equal(refAfter.tokens, 5);
      assert.equal(refAfter.jade, 60);
      const wmGear = await db.all('SELECT item_id FROM items WHERE owner = $1 AND equipped = 1', [newUser.id]);
      assert.equal(wmGear.length, 12);
      assert.ok(wmGear.some((r) => r.item_id === seed.gearId('weapon', 0, 'White Mage')));
      const refTokens = await db.get(
        "SELECT delta, source FROM everwatch_changes WHERE user_id = $1 AND kind = 'currency' AND currency = 'tokens' ORDER BY id DESC LIMIT 1",
        [refUser.id],
      );
      assert.equal(Number(refTokens.delta), 5);
      assert.equal(refTokens.source, 'HelperTest');
      console.log('ok: createChar() with refCode applies referral bonuses and writes currency ledger rows');

      // Unknown referral code must not fail or grant a bonus.
      const plainUser = await makeUser('Plain');
      await db.createChar(plainUser.id, '999999999999', 'Gladiator');
      const plainChar = await db.getChar(plainUser.id);
      assert.equal(plainChar.jade, 10);
      assert.equal(plainChar.gold, 1500);
      assert.equal(await db.getChar(-1), undefined);
      console.log('ok: createChar() ignores an unknown refCode; getChar() returns undefined when missing');

      // addItem() gear and stackable.
      const ringId = seed.gearId('ring', 1, 'Gladiator');
      const gearInvId = await db.addItem(refUser.id, ringId, 1, { upgrade: 2, rarity: 1, equipped: true });
      assert.equal(typeof gearInvId, 'number');
      assert.deepEqual(
        await db.get('SELECT owner, item_id, upgrade, rarity, equipped, qty FROM items WHERE id = $1', [gearInvId]),
        { owner: refUser.id, item_id: ringId, upgrade: 2, rarity: 1, equipped: 1, qty: 1 },
      );
      const stack = await db.get(
        'SELECT id, qty FROM items WHERE owner = $1 AND item_id = $2 AND upgrade = 0 AND rarity = 0 AND equipped = 0 ORDER BY id LIMIT 1',
        [refUser.id, 'small_heal'],
      );
      const mergedId = await db.addItem(refUser.id, 'small_heal', 3);
      assert.equal(mergedId, stack.id);
      assert.equal(await db.countItem(refUser.id, 'small_heal'), 8);
      assert.equal(typeof (await db.countItem(refUser.id, 'small_heal')), 'number');
      const gemInvId = await db.addItem(refUser.id, 'gem', 4);
      assert.equal(typeof gemInvId, 'number');
      assert.notEqual(gemInvId, mergedId);
      assert.equal(await db.countItem(refUser.id, 'gem'), 4);
      assert.equal(await db.addItem(refUser.id, 'not_an_item', 1), null);
      console.log('ok: addItem() inserts gear, merges stackable items and returns null for unknown items');

      // removeItem() partial, shortfall and missing item.
      assert.equal(await db.removeItem(refUser.id, 'small_heal', 2), true);
      assert.equal(await db.countItem(refUser.id, 'small_heal'), 6);
      assert.equal(await db.removeItem(refUser.id, 'not_an_item', 1), false);
      assert.equal(await db.removeItem(refUser.id, 'small_heal', 999), false);
      assert.equal(await db.countItem(refUser.id, 'small_heal'), 0);
      console.log('ok: removeItem() handles partial removal, shortfall and missing items');

      // removeInvId() gear delete, missing row and stack updates.
      const removedGear = await db.removeInvId(refUser.id, gearInvId, 1);
      assert.equal(removedGear.id, gearInvId);
      assert.equal(removedGear.qty, 1);
      assert.equal(removedGear.item_id, ringId);
      assert.equal(await db.get('SELECT 1 FROM items WHERE id = $1', [gearInvId]), undefined);
      assert.equal(await db.removeInvId(refUser.id, gearInvId, 1), null);
      const partial = await db.removeInvId(refUser.id, gemInvId, 1);
      assert.equal(partial.id, gemInvId);
      assert.equal(partial.qty, 1);
      assert.equal((await db.get('SELECT qty FROM items WHERE id = $1', [gemInvId])).qty, 3);
      const rest = await db.removeInvId(refUser.id, gemInvId, 10);
      assert.equal(rest.qty, 3);
      assert.equal(await db.get('SELECT 1 FROM items WHERE id = $1', [gemInvId]), undefined);
      console.log('ok: removeInvId() handles partial stacks, full deletes and missing rows');

      // onlineCount().
      const nowMs = Date.now();
      const expectedOnline = (await db.get(
        'SELECT COUNT(*)::int AS c FROM users WHERE last_seen > $1 AND banned = 0',
        [nowMs - 5 * 60000],
      )).c;
      assert.equal(await db.onlineCount(), expectedOnline);
      await db.run('UPDATE users SET last_seen = $1 WHERE id = $2', [nowMs - 10 * 60000, newUser.id]);
      assert.equal(await db.onlineCount(), expectedOnline - 1);
      await db.run('UPDATE users SET last_seen = $1, banned = 1 WHERE id = $2', [nowMs, newUser.id]);
      assert.equal(await db.onlineCount(), expectedOnline - 1);
      console.log('ok: onlineCount() counts only active, non-banned users');

      // log() and recentLogs().
      await db.log(newUser.id, 'helper line 1');
      await db.log(newUser.id, 'helper line 2');
      assert.deepEqual(await db.recentLogs(newUser.id, 10), ['helper line 1', 'helper line 2']);
      assert.deepEqual(await db.recentLogs(newUser.id, 1), ['helper line 2']);
      const logRow = await db.get('SELECT created FROM logs WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [newUser.id]);
      assert.equal(typeof logRow.created, 'number');
      console.log('ok: log() and recentLogs() store and return recent lines');

      // Ledger context through addItem/removeItem, then resetLedgerContext().
      await db.setLedgerContext({ source: 'HelperTest', actorId: newUser.id, targetId: refUser.id, note: 'helper test' });
      assert.equal(db.currentLedgerContext().actorName, newUser.username);
      await db.addItem(newUser.id, 'small_heal', 2);
      let ledger = await db.get(
        'SELECT kind, item_id, delta, before_qty, after_qty, source, actor_id, actor_name, target_id, note FROM everwatch_changes ORDER BY id DESC LIMIT 1',
      );
      assert.equal(ledger.kind, 'item');
      assert.equal(ledger.item_id, 'small_heal');
      assert.equal(Number(ledger.delta), 2);
      assert.equal(Number(ledger.before_qty), 5);
      assert.equal(Number(ledger.after_qty), 7);
      assert.equal(ledger.source, 'HelperTest');
      assert.equal(Number(ledger.actor_id), newUser.id);
      assert.equal(ledger.actor_name, newUser.username);
      assert.equal(Number(ledger.target_id), refUser.id);
      assert.equal(ledger.note, 'helper test');
      await db.removeItem(newUser.id, 'small_heal', 1);
      ledger = await db.get('SELECT kind, delta, before_qty, after_qty FROM everwatch_changes ORDER BY id DESC LIMIT 1');
      assert.deepEqual(
        [ledger.kind, Number(ledger.delta), Number(ledger.before_qty), Number(ledger.after_qty)],
        ['item', -1, 7, 6],
      );
      await db.resetLedgerContext();
      assert.equal(db.currentLedgerContext().source, 'Game');
      await db.addItem(newUser.id, 'small_heal', 1);
      ledger = await db.get('SELECT source, actor_id, note FROM everwatch_changes ORDER BY id DESC LIMIT 1');
      assert.equal(ledger.source, 'Game');
      assert.equal(ledger.actor_id, null);
      assert.equal(ledger.note, '');
      console.log('ok: item helpers write ledger rows with setLedgerContext and resetLedgerContext');

      // ledgerSourceFor() is pure and keeps the SQLite labels.
      assert.equal(db.ledgerSourceFor('POST', '/api/mail/send'), 'Mail sent');
      assert.equal(db.ledgerSourceFor('POST', '/api/auto'), 'Combat');
      assert.equal(db.ledgerSourceFor('POST', '/api/foo-bar/baz'), 'Foo Bar Baz');
      assert.equal(db.ledgerSourceFor('GET', '/'), 'Game');
      console.log('ok: ledgerSourceFor() maps paths to source labels');

      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }

  for (const table of TABLES) {
    const after = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;
    assert.equal(after, baseline[table], `${table} count changed after rollback`);
  }
  for (const id of createdUsers) {
    assert.equal(await db.get('SELECT 1 FROM users WHERE id = $1', [id]), undefined);
  }
  console.log('ok: rolled back; all table counts are unchanged');
  console.log('pg-helpers: all checks passed');
  await db.close();
})().catch(async (error) => {
  console.error('pg-helpers: FAILED');
  console.error(error);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
