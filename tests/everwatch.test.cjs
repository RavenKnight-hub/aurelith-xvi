'use strict';
// Integration test for RavenKnight's private Everwatch player monitor.
// Uses a temporary database so real player data is never changed.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TEST_DB = path.join(ROOT, 'data', `test-everwatch-${process.pid}.db`);
process.env.DB_FILE = TEST_DB;
const { db, createChar, addItem, log } = require('../server/db');

const DAY = 86400000;
const NAMES = {
  R: 'RavenKnight', P: 'EverwatchPlayer', O: 'EverwatchOwner',
  C: 'EverwatchClose', TR: 'EverwatchTrader', MA: 'EverwatchMailer',
};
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
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${out.slice(-800)}`);
    try { if ((await fetch(`${BASE}/api/site`)).ok) return child; } catch { /* starting */ }
    await sleep(120);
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

async function call(token, method, pathname, body) {
  const headers = { cookie: `aurelith_session=${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function ok(token, method, pathname, body) {
  const r = await call(token, method, pathname, body);
  assert.equal(r.status, 200, `${method} ${pathname} returned ${r.status}: ${r.data.error || JSON.stringify(r.data).slice(0, 200)}`);
  assert.notEqual(r.data.ok, false, `${method} ${pathname} returned ok=false`);
  return r.data;
}

async function read(token, pathname) {
  return ok(token, 'GET', pathname);
}

function setupFixtures() {
  const t = Date.now();
  const out = {};
  const profiles = {
    R: { role: 'owner', ip: '10.0.0.1', created: t - 30 * DAY },
    P: { role: 'player', ip: '10.0.0.2', created: t },
    O: { role: 'owner', ip: '10.0.0.2', created: t - 2 * DAY },
    C: { role: 'player', ip: '10.0.0.3', created: t - 5 * DAY },
    TR: { role: 'player', ip: '10.0.0.4', created: t - 40 * DAY },
    MA: { role: 'player', ip: '10.0.0.5', created: t - 40 * DAY },
  };
  for (const [key, username] of Object.entries(NAMES)) {
    const p = profiles[key];
    const info = db.prepare('INSERT INTO users (username, username_lc, email, pass, gender, ip, created, last_seen, verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)')
      .run(username, username.toLowerCase(), `${username.toLowerCase()}@test.local`, 'test:invalid', 'Male', p.ip, p.created, t);
    const uid = Number(info.lastInsertRowid);
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(p.role, uid);
    createChar(uid, null, 'Gladiator');
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)').run(token, uid, t);
    out[key] = { id: uid, username, token };
  }
  addItem(out.P.id, 'orb_basic', 1);
  log(out.P.id, 'Everwatch test log line');
  return out;
}

function seedLinkEvidence(fx) {
  const t = Date.now();
  const insSale = db.prepare('INSERT INTO shop_sales (seller, buyer, item_id, qty, price, total, created) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 3; i++) insSale.run(fx.TR.id, fx.P.id, 'small_heal', 1, 100, 100, t - i * 60000);
  // One high-value player shop sale to test the trade flag.
  insSale.run(fx.MA.id, fx.P.id, 'orb_greater', 1, 15000, 15000, t - 4000);
  db.prepare(`INSERT INTO commissions (requester, requester_name, crafter, crafter_name, kind, item_id, label, qty, reward, status, created, expires)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    fx.P.id, fx.P.username, fx.TR.id, fx.TR.username, 'craft', 'small_heal', 'Everwatch test job', 1, 500, 'done', t, t + DAY,
  );
  const insMail = db.prepare(`INSERT INTO mail (sender_id, sender_name, recipient_id, recipient_name, subject, body, crowns, is_read, is_claimed, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`);
  const insAtt = db.prepare('INSERT INTO mail_attachments (mail_id, item_id, item_name, qty) VALUES (?, ?, ?, ?)');
  const m1 = Number(insMail.run(fx.P.id, fx.P.username, fx.MA.id, fx.MA.username, 'Test letter 1', 'Body 1', 100, 0, t).lastInsertRowid);
  insAtt.run(m1, 'small_heal', 'Potion', 2);
  insMail.run(fx.P.id, fx.P.username, fx.MA.id, fx.MA.username, 'Test letter 2', 'Body 2', 200, 1, t + 1000);
  const m3 = Number(insMail.run(fx.MA.id, fx.MA.username, fx.P.id, fx.P.username, 'Test letter 3', 'Body 3', 300, 0, t + 2000).lastInsertRowid);
  insAtt.run(m3, 'orb_basic', 'Orb', 1);
}

(async () => {
  let child = null;
  let failed = 0;
  let passed = 0;
  const check = async (name, fn) => {
    try { await fn(); passed++; console.log(`PASS ${name}`); }
    catch (e) { failed++; console.error(`FAIL ${name}: ${e.message}`); }
  };
  try {
    const fx = setupFixtures();
    child = await bootServer();
    seedLinkEvidence(fx);

    await check('everwatch: only the RavenKnight username can access the monitor', async () => {
      const playerTry = await call(fx.P.token, 'GET', `/api/everwatch/player?name=${NAMES.P}`);
      assert.equal(playerTry.status, 403);
      const otherOwnerTry = await call(fx.O.token, 'GET', `/api/everwatch/player?name=${NAMES.P}`);
      assert.equal(otherOwnerTry.status, 403, 'another owner role must not access the Everwatch');
      const playerWatchTry = await call(fx.P.token, 'GET', '/api/everwatch/watchlist');
      assert.equal(playerWatchTry.status, 403);
      const otherOwnerWatchTry = await call(fx.O.token, 'GET', '/api/everwatch/watchlist');
      assert.equal(otherOwnerWatchTry.status, 403);
      const missing = await call(fx.R.token, 'GET', '/api/everwatch/player?name=');
      assert.equal(missing.status, 400);
      const unknown = await call(fx.R.token, 'GET', '/api/everwatch/player?name=NoSuchPlayerHere');
      assert.equal(unknown.status, 400);
    });

    await check('everwatch: RavenKnight gets account, character, inventory, chat, logs and record counts', async () => {
      await ok(fx.P.token, 'POST', '/api/chat', { channel: 'shout', message: 'Everwatch test chat' });
      const data = await read(fx.R.token, `/api/everwatch/player?name=${encodeURIComponent(NAMES.P)}`);
      assert.equal(data.user.username, 'EverwatchPlayer');
      assert.equal('pass' in data.user, false, 'password hash must never be returned');
      assert.equal(JSON.stringify(data).includes('test:invalid'), false, 'password value must never leak');
      assert.equal(data.char.level, 1);
      assert.ok(data.inventory.some((i) => i.itemId === 'orb_basic'), 'inventory is included');
      assert.ok(data.chat.some((m) => m.message === 'Everwatch test chat'), 'chat is included');
      assert.ok(data.logs.some((l) => l.line === 'Everwatch test log line'), 'logs are included');
      assert.ok(Array.isArray(data.recordCounts) && data.recordCounts.length > 0, 'account record counts are included');
      assert.ok(data.counts.inventoryRows >= 1);
      assert.equal(data.counts.chatMessages >= 1, true);
      assert.ok(data.worldMetrics && typeof data.worldMetrics === 'object');
      assert.ok(Array.isArray(data.staffLog) && Array.isArray(data.reports) && Array.isArray(data.mail));
      assert.equal(data.sessions.count, 1);
      assert.ok(data.inspectedAt > 0);
    });

    await check('everwatch: linked accounts show shared IP, frequent trade/mail and close creation', async () => {
      const data = await read(fx.R.token, `/api/everwatch/player?name=${encodeURIComponent(NAMES.P)}`);
      const linked = data.linkedAccounts;
      assert.ok(linked && Array.isArray(linked.accounts), 'linkedAccounts is returned');
      assert.equal(linked.windowDays, 7);
      assert.equal(linked.oftenThreshold, 3);
      const byName = Object.fromEntries(linked.accounts.map((a) => [a.username, a]));
      assert.equal(byName.RavenKnight, undefined, 'an unrelated account is not linked');
      assert.equal(byName.EverwatchOwner.sharedIp, '10.0.0.2');
      assert.deepEqual([...byName.EverwatchOwner.reasons].sort(), ['Created close together', 'Shared IP']);
      assert.equal(byName.EverwatchOwner.daysApart, 2);
      assert.deepEqual(byName.EverwatchClose.reasons, ['Created close together']);
      assert.equal(byName.EverwatchClose.sharedIp, '');
      assert.equal(byName.EverwatchClose.daysApart, 5);
      assert.ok(byName.EverwatchTrader.reasons.includes('Trades often'));
      assert.equal(byName.EverwatchTrader.tradeCount, 4);
      assert.equal(byName.EverwatchTrader.shopSales, 3);
      assert.equal(byName.EverwatchTrader.commissions, 1);
      assert.equal(byName.EverwatchTrader.tradeVolume, 800);
      assert.ok(byName.EverwatchMailer.reasons.includes('Mails often'));
      assert.equal(byName.EverwatchMailer.mailCount, 3);
      assert.equal(byName.EverwatchMailer.mailItems, 2);
      assert.equal(byName.EverwatchMailer.mailCrowns, 600);
      assert.equal(linked.summary.total, 4);
      assert.equal(linked.summary.sharedIp, 1);
      assert.equal(linked.summary.tradesOften, 1);
      assert.equal(linked.summary.mailsOften, 1);
      assert.equal(linked.summary.createdClose, 2);
      assert.equal(linked.accounts[0].username, 'EverwatchOwner', 'accounts with more reasons come first');
    });

    await check('everwatch: currency and item history shows source, target, balances and high-value flags', async () => {
      db.prepare('UPDATE chars SET gold = ? WHERE user_id = ?').run(100000, fx.P.id);
      await ok(fx.P.token, 'POST', '/api/shop/buy', { itemId: 'small_heal', qty: 2 });
      const orbId = Number(addItem(fx.P.id, 'orb_greater', 1));
      const sent = await ok(fx.P.token, 'POST', '/api/mail/send', {
        to: NAMES.MA, subject: 'High value letter', body: 'High value test body', crowns: 20000, invId: orbId, qty: 1,
      });
      await ok(fx.MA.token, 'POST', '/api/mail/claim', { id: sent.id });

      const pData = await read(fx.R.token, `/api/everwatch/player?name=${encodeURIComponent(NAMES.P)}`);
      const h = pData.history;
      assert.equal(h.threshold, 10000);
      assert.ok(h.total >= 5);
      assert.equal(typeof h.truncated, 'boolean');
      const purchaseGold = h.changes.find((c) => c.action === 'Shop purchase' && c.currency === 'Crowns');
      assert.ok(purchaseGold, 'shop purchase currency row exists');
      assert.equal(purchaseGold.delta, -80);
      assert.equal(purchaseGold.before, 100000);
      assert.equal(purchaseGold.after, 99920);
      assert.equal(purchaseGold.source, 'EverwatchPlayer');
      assert.equal(purchaseGold.target, 'NPC Shop');
      assert.ok(purchaseGold.time > 0);
      const purchaseItem = h.changes.find((c) => c.action === 'Shop purchase' && c.itemName === 'Minor Healing Draught');
      assert.ok(purchaseItem, 'shop purchase item row exists');
      assert.equal(purchaseItem.delta, 2);
      assert.equal(purchaseItem.before, 5);
      assert.equal(purchaseItem.after, 7);
      const mailGold = h.changes.find((c) => c.action === 'Mail sent' && c.currency === 'Crowns' && c.delta === -20000);
      assert.ok(mailGold, 'sent mail currency row exists');
      assert.equal(mailGold.source, 'EverwatchPlayer');
      assert.equal(mailGold.target, 'EverwatchMailer');
      assert.equal(mailGold.before, 99920);
      assert.equal(mailGold.after, 79920);
      assert.equal(mailGold.flag, 'High-value mail');
      assert.equal(mailGold.note, 'High value letter');
      const mailItem = h.changes.find((c) => c.action === 'Mail sent' && c.itemId === 'orb_greater');
      assert.ok(mailItem, 'sent mail item row exists');
      assert.equal(mailItem.delta, -1);
      assert.equal(mailItem.flag, 'High-value mail');
      assert.equal(mailItem.source, 'EverwatchPlayer');
      assert.equal(mailItem.target, 'EverwatchMailer');
      const hp = h.highValue.find((a) => a.type === 'Mail' && a.source === 'EverwatchPlayer' && a.target === 'EverwatchMailer');
      assert.ok(hp, 'high-value mail alert exists');
      assert.equal(hp.value, 32000, 'mail alert includes Crowns and item value');
      assert.ok(hp.reason.includes('High-value mail'));
      const trade = h.highValue.find((a) => a.type === 'Player shop' && a.value === 15000);
      assert.ok(trade, 'high-value trade alert exists');
      assert.ok(trade.reason.includes('High-value trade'));

      const mData = await read(fx.R.token, `/api/everwatch/player?name=${encodeURIComponent(NAMES.MA)}`);
      const claimGold = mData.history.changes.find((c) => c.action === 'Mail claim' && c.currency === 'Crowns');
      assert.ok(claimGold, 'mail claim currency row exists for recipient');
      assert.equal(claimGold.delta, 20000);
      assert.equal(claimGold.before, 1500);
      assert.equal(claimGold.after, 21500);
      assert.equal(claimGold.source, 'EverwatchPlayer');
      assert.equal(claimGold.target, 'EverwatchMailer');
      assert.equal(claimGold.flag, 'High-value mail');
      const claimItem = mData.history.changes.find((c) => c.action === 'Mail claim' && c.itemId === 'orb_greater');
      assert.ok(claimItem, 'mail claim item row exists for recipient');
      assert.equal(claimItem.delta, 1);
      assert.equal(claimItem.flag, 'High-value mail');
      assert.ok(mData.history.highValue.some((a) => a.type === 'Mail' && a.value === 32000 && a.target === 'EverwatchMailer'));
    });

    await check('everwatch: automatic alerts build a watch list for jumps, fast progress, long sessions and odd activity', async () => {
      const t = Date.now();
      // Sudden currency jump and fast level progress for the target.
      db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(200000, fx.P.id);
      db.prepare('UPDATE chars SET level = level + 20 WHERE user_id = ?').run(fx.P.id);
      // Long active session.
      db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(t, fx.P.id);
      db.prepare('UPDATE sessions SET created = ? WHERE user_id = ?').run(t - 10 * 3600000, fx.P.id);
      // Odd trade activity: two more recent high-value shop sales (six sales in one hour).
      const insSale = db.prepare('INSERT INTO shop_sales (seller, buyer, item_id, qty, price, total, created) VALUES (?, ?, ?, ?, ?, ?, ?)');
      insSale.run(fx.MA.id, fx.P.id, 'orb_greater', 1, 15000, 15000, t - 60000);
      insSale.run(fx.MA.id, fx.P.id, 'orb_greater', 1, 15000, 15000, t - 120000);
      // Odd market listing: 25,000 times the normal item price.
      db.prepare(`INSERT INTO market (seller, item_id, qty, price, side, created, expires, rarity, upgrade)
        VALUES (?, ?, ?, ?, 'sell', ?, ?, 0, 0)`).run(fx.P.id, 'small_heal', 1, 1000000, t, t + 86400000);

      const wl = await read(fx.R.token, '/api/everwatch/watchlist');
      assert.ok(wl.summary.players >= 1);
      assert.ok(wl.summary.alerts >= 5);
      assert.ok(wl.entries.every((e) => e.username && e.alerts.length > 0 && e.alerts.every((a) => a.reason)));
      const entry = wl.entries.find((e) => e.userId === fx.P.id);
      assert.ok(entry, 'target player is on the watch list');
      assert.equal(entry.username, NAMES.P);
      const reasons = entry.alerts.map((a) => a.reason).join(' | ');
      assert.ok(reasons.includes('Sudden currency jump: +200,000 Crowns'), 'currency jump alert');
      assert.ok(reasons.includes('Fast progress'), 'fast progress alert');
      assert.ok(reasons.includes('Long session'), 'long session alert');
      assert.ok(reasons.includes('Odd trade activity'), 'odd trade activity alert');
      assert.ok(reasons.includes('Odd market activity'), 'odd market activity alert');
      assert.ok(entry.alerts.some((a) => a.category === 'Sudden jump'));
      assert.ok(entry.alerts.some((a) => a.category === 'Fast progress'));
      assert.ok(entry.alerts.some((a) => a.category === 'Long session'));
      assert.ok(entry.alerts.some((a) => a.category === 'Odd market/trade'));

      const pData = await read(fx.R.token, `/api/everwatch/player?name=${encodeURIComponent(NAMES.P)}`);
      assert.ok(pData.alerts.length >= 5, 'player monitor includes the same automatic alerts');
      assert.ok(pData.alerts.some((a) => a.reason.includes('Sudden currency jump')));
      assert.ok(pData.alerts.some((a) => a.reason.includes('Odd market activity')));
    });
  } catch (e) {
    failed++;
    console.error('TEST SETUP FAILED:', e.message);
  } finally {
    await stopServer(child);
    try { db.close(); } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(TEST_DB + suffix, { force: true }); } catch { /* ignore */ }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
