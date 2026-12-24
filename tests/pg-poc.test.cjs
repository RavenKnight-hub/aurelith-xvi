'use strict';
// Proof-of-concept checks for the async Postgres data layer (server/pg).
// Needs DATABASE_URL for a test branch. It adds one temporary user and removes
// its rows at the end, so it does not touch other data.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const B = require('../server/pg/boosts');

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-poc: SKIP - DATABASE_URL is not set');
    return;
  }

  // Migrations run once and are safe to call twice.
  await db.init();
  await db.init();
  const mig = await db.get('SELECT COUNT(*)::int AS c FROM schema_migrations');
  assert.ok(mig.c >= 1);
  console.log('ok: init() is idempotent');

  const stamp = Date.now();
  const username = `PocPlayer${stamp}`;
  const u = await db.run(
    'INSERT INTO users (username, username_lc, email, pass, created, last_seen) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', stamp, stamp],
  );
  assert.equal(typeof u.lastInsertRowid, 'number');
  assert.equal(u.changes, 1);
  const userId = u.lastInsertRowid;
  await db.run('INSERT INTO chars (user_id, tokens, last_seen, created) VALUES ($1, $2, $3, $4)', [userId, 100, stamp, stamp]);
  const chars = await db.all('SELECT user_id, tokens, created FROM chars WHERE user_id = $1', [userId]);
  assert.equal(chars.length, 1);
  assert.equal(typeof chars[0].tokens, 'number');
  assert.equal(typeof chars[0].created, 'number');
  assert.equal(chars[0].created, stamp);
  console.log('ok: RETURNING id, run() shape and BIGINT numbers work');

  // SQLite "?" placeholders are not valid in Postgres.
  await assert.rejects(() => db.get('SELECT * FROM chars WHERE user_id = ?', [userId]));
  console.log('ok: "?" placeholders fail loudly (must use $1)');

  // Buy one Gold Boost step: 5% for 20 tokens.
  const one = await B.buyBoost({ user_id: userId }, 'gold', 0);
  assert.deepEqual(one, { ok: true, key: 'gold', value: 5, cost: 20, spent: 20 });
  let ch = await db.get('SELECT tokens, boosts, boost_meta FROM chars WHERE user_id = $1', [userId]);
  assert.equal(ch.tokens, 80);
  assert.equal(JSON.parse(ch.boosts).gold, 5);
  assert.equal(JSON.parse(ch.boost_meta).spent, 20);
  console.log('ok: buyBoost() updated tokens, boosts and boost_meta');

  // Ten concurrent buys with 100 tokens: only five can be paid for. Each call
  // gets the same stale snapshot, so the row lock and re-read must prevent a
  // lost update.
  await db.run('UPDATE chars SET tokens = 100 WHERE user_id = $1', [userId]);
  const stale = { user_id: userId, tokens: 100 };
  const results = await Promise.all(Array.from({ length: 10 }, () => B.buyBoost(stale, 'gold', 0)));
  const okCount = results.filter((r) => r.ok).length;
  const errCount = results.filter((r) => r.error).length;
  assert.equal(okCount, 5);
  assert.equal(errCount, 5);
  ch = await db.get('SELECT tokens, boosts, boost_meta FROM chars WHERE user_id = $1', [userId]);
  assert.equal(ch.tokens, 0);
  assert.equal(JSON.parse(ch.boosts).gold, 30);
  assert.equal(JSON.parse(ch.boost_meta).spent, 120);
  console.log('ok: 10 parallel buys with stale snapshots: 5 paid, 5 rejected, no lost update');

  // Autos: 5 -> 7 costs 10 + 31 = 41.
  await db.run('UPDATE chars SET tokens = 1000 WHERE user_id = $1', [userId]);
  const autos = await B.buyAutos(userId, 2);
  assert.equal(autos.ok, true);
  assert.equal(autos.cost, 41);
  assert.equal(autos.autos, 7);
  assert.equal(autos.spent, 161);
  ch = await db.get('SELECT tokens, boost_meta FROM chars WHERE user_id = $1', [userId]);
  assert.equal(ch.tokens, 959);
  console.log('ok: buyAutos() computed cost and updated both JSON columns');

  // Reset refunds spent minus fee: 161 - ceil(16.1) = 161 - 17 = 144.
  const reset = await B.reset(stale);
  assert.deepEqual(reset, { ok: true, refund: 161, fee: 17, net: 144, resets: 1 });
  ch = await db.get('SELECT tokens, boosts, boost_meta FROM chars WHERE user_id = $1', [userId]);
  assert.equal(ch.tokens, 1103);
  assert.deepEqual(JSON.parse(ch.boosts), {});
  assert.equal(JSON.parse(ch.boost_meta).resets, 1);
  const logRow = await db.get("SELECT line, created FROM logs WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [userId]);
  assert.match(logRow.line, /^Boosts reset\./);
  assert.equal(typeof logRow.created, 'number');
  console.log('ok: reset() saved, logged and returned the expected values');

  // Ledger context lives on the transaction client.
  await assert.rejects(() => db.setLedgerContext({ source: 'x' }), /inside transaction/);
  const ctx = await db.transaction(async () => {
    await db.setLedgerContext({ source: 'Boost purchase', actorId: userId, note: 'ctx-test' });
    assert.equal(db.currentLedgerContext().note, 'ctx-test');
    return db.get("SELECT current_setting('app.source', true) AS source, current_setting('app.actor_id', true) AS actor_id, current_setting('app.actor_name', true) AS actor_name, current_setting('app.note', true) AS note");
  });
  assert.equal(ctx.source, 'Boost purchase');
  assert.equal(ctx.actor_id, String(userId));
  assert.equal(ctx.actor_name, username);
  assert.equal(ctx.note, 'ctx-test');
  // After commit, set_config(..., true) is gone. Postgres returns '' for a
  // missing custom setting, not NULL, so triggers must use NULLIF/COALESCE.
  const afterCtx = await db.get("SELECT current_setting('app.source', true) AS source");
  assert.equal(afterCtx.source, '');
  console.log('ok: setLedgerContext() sets app.* for the transaction only and fills actor_name');

  // Rollback on error.
  await assert.rejects(() => db.transaction(async () => {
    await db.run('UPDATE chars SET tokens = 9999 WHERE user_id = $1', [userId]);
    throw new Error('rollback-me');
  }), /rollback-me/);
  ch = await db.get('SELECT tokens FROM chars WHERE user_id = $1', [userId]);
  assert.equal(ch.tokens, 1103);
  console.log('ok: failed transaction rolls back');

  // Nested transaction uses a savepoint: outer row stays, inner row is undone.
  await db.transaction(async () => {
    await db.run("INSERT INTO logs (user_id, line, created) VALUES ($1, 'poc-outer', 0)", [userId]);
    await assert.rejects(() => db.transaction(async () => {
      await db.run("INSERT INTO logs (user_id, line, created) VALUES ($1, 'poc-inner', 0)", [userId]);
      throw new Error('nested-fail');
    }), /nested-fail/);
  });
  assert.ok(await db.get("SELECT 1 FROM logs WHERE line = 'poc-outer'"));
  assert.equal(await db.get("SELECT 1 FROM logs WHERE line = 'poc-inner'"), undefined);
  console.log('ok: nested transaction savepoint works');

  // Remove only the rows this check created.
  await db.transaction(async () => {
    await db.run('DELETE FROM everwatch_changes WHERE user_id = $1', [userId]);
    await db.run('DELETE FROM everwatch_progress WHERE user_id = $1', [userId]);
    await db.run('DELETE FROM logs WHERE user_id = $1', [userId]);
    await db.run('DELETE FROM users WHERE id = $1', [userId]);
  });

  await db.close();
  console.log('pg-poc: all checks passed');
})().catch(async (error) => {
  console.error('pg-poc: FAILED');
  console.error(error);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
