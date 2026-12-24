'use strict';
// Checks for the async Postgres ports of server/pg/tickets.js and
// server/pg/guildprojects.js. Runs inside one transaction and rolls it back.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const seed = require('../server/seed');
const TICKETS = require('../server/pg/tickets');
const GP = require('../server/pg/guildprojects');

const ROLLBACK = new Error('ROLLBACK_MODULE_TEST');
const TABLES = [
  'users', 'chars', 'items', 'mail', 'logs', 'everwatch_changes', 'everwatch_progress',
  'support_tickets', 'support_ticket_messages', 'staff_log',
  'guilds', 'guild_upgrades', 'guild_upgrade_log',
];

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-modules: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();

  const baseline = {};
  for (const table of TABLES) baseline[table] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;

  const stamp = Date.now();
  const createdUsers = [];
  let createdGuildId = 0;
  let ticket1Id = 0;
  let ticket2Id = 0;

  const makePlainUser = async (label, role = 'player') => {
    const username = `Mod${label}${stamp}`;
    const row = await db.run(
      'INSERT INTO users (username, username_lc, email, pass, role, created, last_seen) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', role, stamp, stamp],
    );
    createdUsers.push(row.lastInsertRowid);
    return { id: row.lastInsertRowid, username };
  };

  const makeCharUser = async (label, className = 'Gladiator') => {
    const user = await makePlainUser(label);
    await db.createChar(user.id, null, className);
    return { ...user, char: await db.getChar(user.id) };
  };

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'ModuleTest' });

      // ---- tickets.js -----------------------------------------------------
      const player = await makePlainUser('TicketPlayer');
      const staff = await makePlainUser('TicketStaff', 'staff');
      const other = await makePlainUser('TicketOther');

      assert.equal(await TICKETS.activeCount(player.id), 0);
      assert.equal(await TICKETS.latestSupportReply(player.id), null);
      const queueBefore = await TICKETS.queueCount();

      assert.deepEqual(
        await TICKETS.createTicket(player.id, { subject: 'ab', body: 'hello there' }),
        { error: 'Write a subject with at least 3 characters.' },
      );
      assert.deepEqual(
        await TICKETS.createTicket(player.id, { subject: 'Valid subject', body: 'abcd' }),
        { error: 'Write a message with at least 5 characters.' },
      );
      assert.deepEqual(
        await TICKETS.createTicket(-1, { subject: 'Valid subject', body: 'hello there' }),
        { error: 'No character.' },
      );

      const t1 = await TICKETS.createTicket(player.id, {
        category: 'Bug Report', subject: '  Test ticket one  ', body: '  Something broke here  ',
      });
      assert.equal(t1.ok, true);
      assert.equal(typeof t1.id, 'number');
      ticket1Id = t1.id;
      const t2 = await TICKETS.createTicket(player.id, {
        category: 'Not A Category', subject: 'Second ticket', body: 'Another message body',
      });
      assert.equal(t2.ok, true);
      ticket2Id = t2.id;

      let ticketRow = await db.get('SELECT * FROM support_tickets WHERE id = $1', [ticket1Id]);
      assert.equal(ticketRow.user_id, player.id);
      assert.equal(ticketRow.username, player.username);
      assert.equal(ticketRow.category, 'Bug Report');
      assert.equal(ticketRow.subject, 'Test ticket one');
      assert.equal(ticketRow.status, 'open');
      assert.equal(ticketRow.closed, 0);
      assert.equal(typeof ticketRow.created, 'number');
      assert.equal(ticketRow.created, ticketRow.updated);
      let msgs = await db.all('SELECT * FROM support_ticket_messages WHERE ticket_id = $1 ORDER BY id', [ticket1Id]);
      assert.equal(msgs.length, 1);
      assert.equal(msgs[0].author_id, player.id);
      assert.equal(msgs[0].author_name, player.username);
      assert.equal(msgs[0].is_staff, 0);
      assert.equal(msgs[0].body, 'Something broke here');
      assert.equal(typeof msgs[0].created, 'number');
      const ticket2Row = await db.get('SELECT category FROM support_tickets WHERE id = $1', [ticket2Id]);
      assert.equal(ticket2Row.category, 'Other');
      assert.equal(await TICKETS.activeCount(player.id), 2);
      assert.equal(await TICKETS.queueCount(), queueBefore + 2);
      console.log('ok: tickets createTicket() validates input, trims text and writes ticket plus first message');

      const mine = await TICKETS.listMine(player.id);
      assert.equal(mine.length, 2);
      const mineT1 = mine.find((r) => r.id === ticket1Id);
      assert.deepEqual(
        { userId: mineT1.userId, username: mineT1.username, category: mineT1.category, subject: mineT1.subject,
          status: mineT1.status, messageCount: mineT1.messageCount, lastAuthor: mineT1.lastAuthor, lastIsStaff: mineT1.lastIsStaff },
        { userId: player.id, username: player.username, category: 'Bug Report', subject: 'Test ticket one',
          status: 'open', messageCount: 1, lastAuthor: player.username, lastIsStaff: false },
      );
      const queue = await TICKETS.listQueue();
      const queueT1 = queue.find((r) => r.id === ticket1Id);
      assert.ok(queueT1, 'new ticket in queue');
      assert.equal(queueT1.messageCount, 1);
      assert.equal(queueT1.lastAuthor, player.username);
      const got = await TICKETS.getTicket(player.id, String(ticket1Id), false);
      assert.equal(got.ticket.id, ticket1Id);
      assert.equal(got.ticket.messages.length, 1);
      assert.equal(got.ticket.messages[0].isStaff, false);
      assert.equal(got.ticket.canReply, true);
      assert.deepEqual(await TICKETS.getTicket(other.id, ticket1Id, false), { error: 'That ticket was not found.' });
      assert.ok((await TICKETS.getTicket(other.id, ticket1Id, true)).ticket);
      assert.deepEqual(await TICKETS.getTicket(player.id, 99999999, false), { error: 'That ticket was not found.' });
      console.log('ok: tickets listMine(), listQueue() and getTicket() return summaries and messages');

      assert.deepEqual(await TICKETS.replyTicket(player.id, ticket1Id, '   ', false), { error: 'Write a reply first.' });
      assert.deepEqual(await TICKETS.replyTicket(other.id, ticket1Id, 'hi', false), { error: 'That ticket was not found.' });
      assert.deepEqual(await TICKETS.replyTicket(player.id, 99999999, 'hi', false), { error: 'That ticket was not found.' });
      assert.deepEqual(await TICKETS.replyTicket(-1, ticket2Id, 'hi', true), { error: 'No character.' });

      assert.deepEqual(await TICKETS.replyTicket(staff.id, ticket1Id, 'Staff answer', true), { ok: true });
      ticketRow = await db.get('SELECT status, closed FROM support_tickets WHERE id = $1', [ticket1Id]);
      assert.equal(ticketRow.status, 'answered');
      assert.equal(ticketRow.closed, 0);
      const staffMsg = await db.get('SELECT * FROM support_ticket_messages WHERE ticket_id = $1 ORDER BY id DESC LIMIT 1', [ticket1Id]);
      assert.equal(staffMsg.author_id, staff.id);
      assert.equal(staffMsg.author_name, staff.username);
      assert.equal(staffMsg.is_staff, 1);
      assert.equal(staffMsg.body, 'Staff answer');
      const staffLog = await db.get(
        "SELECT * FROM staff_log WHERE action = 'ticket' AND target = $1 ORDER BY id DESC LIMIT 1",
        [player.id],
      );
      assert.equal(staffLog.actor, staff.id);
      assert.equal(staffLog.actor_name, staff.username);
      assert.equal(staffLog.target_name, player.username);
      assert.equal(staffLog.detail, `Ticket #${ticket1Id} reply`);
      const notice = await TICKETS.latestSupportReply(player.id);
      assert.deepEqual(
        { id: notice.id, ticketId: notice.ticketId, subject: notice.subject, authorName: notice.authorName },
        { id: staffMsg.id, ticketId: ticket1Id, subject: 'Test ticket one', authorName: staff.username },
      );
      assert.equal(typeof notice.created, 'number');
      console.log('ok: tickets replyTicket() posts player/staff replies, updates status and writes staff_log');

      assert.deepEqual(await TICKETS.replyTicket(player.id, ticket1Id, 'Thanks for the help', false), { ok: true });
      ticketRow = await db.get('SELECT status FROM support_tickets WHERE id = $1', [ticket1Id]);
      assert.equal(ticketRow.status, 'open');
      const lastMsg = await db.get('SELECT author_id, author_name, is_staff, body FROM support_ticket_messages WHERE ticket_id = $1 ORDER BY id DESC LIMIT 1', [ticket1Id]);
      assert.equal(lastMsg.author_id, player.id);
      assert.equal(lastMsg.author_name, player.username);
      assert.equal(lastMsg.is_staff, 0);
      assert.equal(lastMsg.body, 'Thanks for the help');

      assert.deepEqual(await TICKETS.setStatus(player.id, ticket1Id, 'nonsense', false), { error: 'Pick a valid ticket status.' });
      assert.deepEqual(await TICKETS.setStatus(player.id, ticket1Id, 'answered', false), { error: 'Players can only close their own tickets.' });
      assert.deepEqual(await TICKETS.setStatus(other.id, ticket1Id, 'closed', false), { error: 'That ticket was not found.' });
      assert.deepEqual(await TICKETS.setStatus(staff.id, ticket1Id, 'in_progress', true), { ok: true });
      ticketRow = await db.get('SELECT status, closed FROM support_tickets WHERE id = $1', [ticket1Id]);
      assert.equal(ticketRow.status, 'in_progress');
      assert.equal(ticketRow.closed, 0);
      const statusLog = await db.get(
        "SELECT detail FROM staff_log WHERE action = 'ticket' AND target = $1 ORDER BY id DESC LIMIT 1",
        [player.id],
      );
      assert.equal(statusLog.detail, `Ticket #${ticket1Id} set to in_progress`);

      assert.deepEqual(await TICKETS.setStatus(player.id, ticket1Id, 'closed', false), { ok: true });
      ticketRow = await db.get('SELECT status, closed FROM support_tickets WHERE id = $1', [ticket1Id]);
      assert.equal(ticketRow.status, 'closed');
      assert.equal(ticketRow.closed, 1);
      assert.equal(await TICKETS.activeCount(player.id), 1);
      assert.equal(await TICKETS.queueCount(), queueBefore + 1);
      assert.deepEqual(
        await TICKETS.replyTicket(player.id, ticket1Id, 'One more thing', false),
        { error: 'This ticket is closed. Open a new ticket.' },
      );
      const closedView = await TICKETS.getTicket(player.id, ticket1Id, false);
      assert.equal(closedView.ticket.canReply, false);
      assert.equal(closedView.ticket.status, 'closed');
      assert.equal((await TICKETS.listMine(player.id)).find((r) => r.id === ticket1Id).status, 'closed');

      // Staff can still reply to a closed ticket; status stays closed.
      assert.deepEqual(await TICKETS.replyTicket(staff.id, ticket1Id, 'Closing note', true), { ok: true });
      ticketRow = await db.get('SELECT status, closed FROM support_tickets WHERE id = $1', [ticket1Id]);
      assert.equal(ticketRow.status, 'closed');
      assert.equal(ticketRow.closed, 1);

      assert.deepEqual(await TICKETS.setStatus(staff.id, ticket2Id, 'closed', true), { ok: true });
      assert.equal(await TICKETS.activeCount(player.id), 0);
      assert.deepEqual(await TICKETS.setStatus(staff.id, ticket2Id, 'in_progress', true), { ok: true });
      ticketRow = await db.get('SELECT status, closed FROM support_tickets WHERE id = $1', [ticket2Id]);
      assert.equal(ticketRow.status, 'in_progress');
      assert.equal(ticketRow.closed, 0);
      console.log('ok: tickets setStatus() closes/reopens tickets and enforces permissions; counts match');

      // ---- guildprojects.js ----------------------------------------------
      const playerG = await makeCharUser('ProjPlayer');
      const memberG = await makeCharUser('ProjMember');
      const lonerG = await makeCharUser('ProjLoner');

      const guildName = `ModGuild${stamp}`;
      const guildRow = await db.run(
        'INSERT INTO guilds (name, tag, leader, created) VALUES ($1, $2, $3, $4) RETURNING id',
        [guildName, 'MGX', playerG.id, stamp],
      );
      createdGuildId = guildRow.lastInsertRowid;
      await db.run("UPDATE chars SET guild_id = $1, guild_rank = 'Leader' WHERE user_id = $2", [createdGuildId, playerG.id]);
      await db.run("UPDATE chars SET guild_id = $1, guild_rank = 'Member' WHERE user_id = $2", [createdGuildId, memberG.id]);

      const materials = Object.entries(seed.ITEMS)
        .filter(([, d]) => d.kind === 'material' && Number(d.price) > 0)
        .sort((a, b) => Number(a[1].price) - Number(b[1].price));
      const [matId, matDef] = materials[0];
      const matUnit = Math.max(1, Math.round(Number(matDef.price) || 0));
      await db.addItem(playerG.id, matId, 3);

      assert.equal(await GP.bonus(playerG.id, 'gold'), 0);
      assert.equal(await GP.bonus(playerG.id, 'bogus'), 0);
      assert.equal(await GP.bonus(lonerG.id, 'gold'), 0);

      const v0 = await GP.view(playerG.id);
      assert.deepEqual(v0.guild, { id: createdGuildId, name: guildName, tag: 'MGX', level: 1, leader: playerG.id });
      assert.equal(v0.projects.length, 4);
      const kitchen0 = v0.projects.find((p) => p.key === 'kitchen');
      assert.deepEqual(
        { level: kitchen0.level, maxLevel: kitchen0.maxLevel, points: kitchen0.points, need: kitchen0.need,
          remaining: kitchen0.remaining, ready: kitchen0.ready, maxed: kitchen0.maxed, nextCost: kitchen0.nextCost,
          bonusNow: kitchen0.bonusNow, bonusNext: kitchen0.bonusNext, bonusText: kitchen0.bonusText, nextBonusText: kitchen0.nextBonusText },
        { level: 0, maxLevel: 5, points: 0, need: 5000, remaining: 5000, ready: false, maxed: false, nextCost: 5000,
          bonusNow: 0, bonusNext: 2, bonusText: 'No bonus yet (+0% Crowns from kills)', nextBonusText: '+2% Crowns from kills' },
      );
      assert.equal(v0.crowns, 1500);
      assert.equal(v0.maxLevel, 5);
      assert.equal(v0.perLevel, 2);
      assert.equal(v0.log.length, 0);
      assert.deepEqual(v0.ownedMaterials[0], {
        itemId: matId, name: matDef.name, qty: 3, value: matUnit, points: matUnit,
      });
      const upgradeRows = await db.all('SELECT project_key, points, level FROM guild_upgrades WHERE guild_id = $1 ORDER BY project_key', [createdGuildId]);
      assert.equal(upgradeRows.length, 4);
      assert.ok(upgradeRows.every((r) => r.points === 0 && r.level === 0));
      assert.deepEqual(await GP.view(lonerG.id), {
        guild: null, projects: [], ownedMaterials: [], log: [],
        message: 'Join a guild to help with guild projects.',
      });
      assert.equal(await GP.view(-1), null);
      console.log('ok: guildprojects view() creates project rows and returns projects, materials, guild and bonuses');

      assert.deepEqual(await GP.contribute(lonerG.id, { key: 'kitchen', gold: 100 }), { error: 'You must be in a guild to work on guild projects.' });
      assert.deepEqual(await GP.contribute(playerG.id, { key: 'nope', gold: 100 }), { error: 'Pick a guild project.' });
      assert.deepEqual(await GP.contribute(playerG.id, { key: 'kitchen', gold: -5 }), { error: 'Crowns must be a positive number.' });
      assert.deepEqual(await GP.contribute(playerG.id, { key: 'kitchen' }), { error: 'Give Crowns or materials to the project.' });
      assert.deepEqual(
        await GP.contribute(playerG.id, { key: 'kitchen', itemId: 'small_heal', qty: 1 }),
        { error: 'Only materials can be given to a guild project.' },
      );
      assert.deepEqual(await GP.contribute(playerG.id, { key: 'kitchen', gold: 5000 }), { error: 'You do not have 5,000 Crowns.' });
      assert.deepEqual(
        await GP.contribute(playerG.id, { key: 'kitchen', itemId: matId, qty: 5 }),
        { error: `You need 5 x ${matDef.name}. You have 3.` },
      );
      await db.run('UPDATE chars SET gold = 100000 WHERE user_id = $1', [playerG.id]);
      assert.deepEqual(
        await GP.contribute(playerG.id, { key: 'kitchen', gold: 5001 }),
        { error: 'That is more than Guild Kitchen needs for this level. It needs 5000 more points.' },
      );
      await db.run("UPDATE guild_upgrades SET level = 5, points = 0 WHERE guild_id = $1 AND project_key = 'ward'", [createdGuildId]);
      assert.deepEqual(
        await GP.contribute(playerG.id, { key: 'ward', gold: 10 }),
        { error: 'Guild Ward is already at its highest level.' },
      );
      await db.run("UPDATE guild_upgrades SET points = 5000 WHERE guild_id = $1 AND project_key = 'shrine'", [createdGuildId]);
      assert.deepEqual(
        await GP.contribute(playerG.id, { key: 'shrine', gold: 10 }),
        { error: 'Guild Shrine has all the points it needs. Press Finish project to raise its level.' },
      );
      console.log('ok: guildprojects contribute() rejects bad input, short funds/materials and full/maxed projects');

      const goldBefore = (await db.getChar(playerG.id)).gold;
      const c1 = await GP.contribute(playerG.id, { key: 'kitchen', gold: 1200 });
      assert.deepEqual(c1, {
        ok: true, text: 'You give 1,200 Crowns to Guild Kitchen. Progress: 1,200/5,000.', points: 1200, need: 5000, ready: false,
      });
      assert.equal((await db.getChar(playerG.id)).gold, goldBefore - 1200);
      let logRow = await db.get(
        "SELECT * FROM guild_upgrade_log WHERE guild_id = $1 AND project_key = 'kitchen' ORDER BY id DESC LIMIT 1",
        [createdGuildId],
      );
      assert.deepEqual(
        { user_id: logRow.user_id, username: logRow.username, kind: logRow.kind, amount: logRow.amount, detail: logRow.detail },
        { user_id: playerG.id, username: playerG.username, kind: 'crowns', amount: 1200, detail: '1,200 Crowns' },
      );
      let ledger = await db.get('SELECT kind, currency, delta, source, actor_id FROM everwatch_changes ORDER BY id DESC LIMIT 1');
      assert.deepEqual(
        [ledger.kind, ledger.currency, Number(ledger.delta), ledger.source, ledger.actor_id],
        ['currency', 'gold', -1200, 'ModuleTest', null],
      );

      const itemPoints = matUnit * 2;
      const c2 = await GP.contribute(playerG.id, { key: 'kitchen', itemId: matId, qty: 2 });
      assert.equal(c2.ok, true);
      assert.equal(c2.points, 1200 + itemPoints);
      assert.equal(c2.need, 5000);
      assert.equal(c2.ready, c2.points >= 5000);
      assert.equal(c2.text, `You give 2 x ${matDef.name} to Guild Kitchen. Progress: ${c2.points.toLocaleString('en-GB')}/5,000.`);
      assert.equal(await db.countItem(playerG.id, matId), 1);
      logRow = await db.get(
        "SELECT kind, amount, detail FROM guild_upgrade_log WHERE guild_id = $1 AND project_key = 'kitchen' ORDER BY id DESC LIMIT 1",
        [createdGuildId],
      );
      assert.deepEqual(logRow, { kind: 'item', amount: itemPoints, detail: `2 x ${matDef.name}` });
      console.log('ok: guildprojects contribute() accepts Crowns and materials and records points, log rows and the ledger');

      const remaining = 5000 - c2.points;
      assert.deepEqual(
        await GP.complete(playerG.id, { key: 'kitchen' }),
        { error: `Guild Kitchen still needs ${Math.round(remaining).toLocaleString('en-GB')} more points.` },
      );
      const c3 = await GP.contribute(playerG.id, { key: 'kitchen', gold: remaining });
      assert.equal(c3.ok, true);
      assert.equal(c3.ready, true);
      assert.equal(c3.points, 5000);
      assert.match(c3.text, /The project is ready to finish\.$/);
      const done = await GP.complete(playerG.id, { key: 'kitchen' });
      assert.deepEqual(done, {
        ok: true, text: 'Guild Kitchen is now level 1. All members gain +2% Crowns from kills.', level: 1,
      });
      const kitchenRow = await db.get(
        "SELECT level, points FROM guild_upgrades WHERE guild_id = $1 AND project_key = 'kitchen'",
        [createdGuildId],
      );
      assert.deepEqual(kitchenRow, { level: 1, points: 0 });
      logRow = await db.get(
        "SELECT username, kind, amount, detail FROM guild_upgrade_log WHERE guild_id = $1 AND project_key = 'kitchen' ORDER BY id DESC LIMIT 1",
        [createdGuildId],
      );
      assert.deepEqual(logRow, { username: playerG.username, kind: 'finish', amount: 1, detail: 'Level 1 built' });
      assert.ok((await db.recentLogs(playerG.id, 10)).includes('Guild project finished: Guild Kitchen is now level 1.'));
      console.log('ok: guildprojects complete() raises the level, logs the finish and posts the player log');

      assert.equal(await GP.bonus(playerG.id, 'gold'), 2);
      assert.equal(await GP.bonus(memberG.id, 'gold'), 2);
      assert.equal(await GP.bonus(playerG.id, 'attack'), 0);
      const v1 = await GP.view(playerG.id);
      const kitchen1 = v1.projects.find((p) => p.key === 'kitchen');
      assert.deepEqual(
        { level: kitchen1.level, points: kitchen1.points, need: kitchen1.need, remaining: kitchen1.remaining,
          nextCost: kitchen1.nextCost, bonusNow: kitchen1.bonusNow, bonusNext: kitchen1.bonusNext,
          bonusText: kitchen1.bonusText, nextBonusText: kitchen1.nextBonusText },
        { level: 1, points: 0, need: 12000, remaining: 12000, nextCost: 12000, bonusNow: 2, bonusNext: 4,
          bonusText: '+2% Crowns from kills', nextBonusText: '+4% Crowns from kills' },
      );
      assert.equal(v1.log[0].kind, 'finish');
      assert.equal(v1.log[0].projectName, 'Guild Kitchen');

      await db.run("UPDATE guild_upgrades SET level = 5, points = 0 WHERE guild_id = $1 AND project_key = 'library'", [createdGuildId]);
      assert.deepEqual(
        await GP.complete(playerG.id, { key: 'library' }),
        { error: 'Guild Library is already at its highest level.' },
      );
      assert.deepEqual(await GP.complete(playerG.id, { key: 'nope' }), { error: 'Pick a guild project.' });
      assert.deepEqual(
        await GP.complete(lonerG.id, { key: 'kitchen' }),
        { error: 'You must be in a guild to finish guild projects.' },
      );
      console.log('ok: guildprojects bonus() and view() show the new level and complete() rejects invalid cases');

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
  if (createdGuildId) assert.equal(await db.get('SELECT 1 FROM guilds WHERE id = $1', [createdGuildId]), undefined);
  console.log('ok: rolled back; all table counts are unchanged');
  console.log('pg-modules: all checks passed');
  await db.close();
})().catch(async (error) => {
  console.error('pg-modules: FAILED');
  console.error(error);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
