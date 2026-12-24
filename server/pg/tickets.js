'use strict';
// Support desk tickets, async port of server/tickets.js for the Postgres layer.
// Each ticket has a short thread between the player and support staff.
const { get, all, run, transaction, now } = require('./db');

const CATEGORIES = ['Account', 'Billing', 'Bug Report', 'Gameplay', 'Player Report', 'Other'];
const STATUSES = ['open', 'in_progress', 'answered', 'closed'];

function statusOpen(row) { return !row.closed && row.status !== 'closed'; }

async function activeCount(userId) {
  const row = await get(
    "SELECT COUNT(*)::int AS c FROM support_tickets WHERE user_id = $1 AND closed = 0 AND status != 'closed'",
    [userId],
  );
  return row.c;
}

async function queueCount() {
  const row = await get(
    "SELECT COUNT(*)::int AS c FROM support_tickets WHERE closed = 0 AND status != 'closed'",
  );
  return row.c;
}

async function latestSupportReply(userId) {
  const row = await get(
    `SELECT m.id, m.ticket_id, t.subject, m.author_name, m.created
       FROM support_ticket_messages m
       JOIN support_tickets t ON t.id = m.ticket_id
      WHERE t.user_id = $1 AND m.is_staff = 1 AND (m.author_id IS NULL OR m.author_id != $2)
      ORDER BY m.id DESC LIMIT 1`,
    [userId, userId],
  );
  return row
    ? { id: row.id, ticketId: row.ticket_id, subject: row.subject, authorName: row.author_name, created: row.created }
    : null;
}

function summary(row) {
  return {
    id: row.id, userId: row.user_id, username: row.username, category: row.category,
    subject: row.subject, status: row.closed ? 'closed' : row.status,
    created: row.created, updated: row.updated,
    messageCount: row.message_count || 0,
    lastAuthor: row.last_author || '',
    lastIsStaff: !!row.last_is_staff,
  };
}

async function listMine(userId) {
  const rows = await all(
    `SELECT t.*,
        (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
        (SELECT author_name FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_author,
        (SELECT is_staff FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_is_staff
       FROM support_tickets t
      WHERE t.user_id = $1
      ORDER BY t.updated DESC, t.id DESC LIMIT 100`,
    [userId],
  );
  return rows.map(summary);
}

async function listQueue() {
  const rows = await all(
    `SELECT t.*,
        (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
        (SELECT author_name FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_author,
        (SELECT is_staff FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_is_staff
       FROM support_tickets t
      ORDER BY CASE WHEN t.closed = 1 OR t.status = 'closed' THEN 1 ELSE 0 END, t.updated DESC, t.id DESC LIMIT 200`,
  );
  return rows.map(summary);
}

async function messagesFor(ticketId) {
  const rows = await all(
    `SELECT id, author_id, author_name, is_staff, body, created
       FROM support_ticket_messages WHERE ticket_id = $1 ORDER BY id`,
    [ticketId],
  );
  return rows.map((m) => ({
    id: m.id, authorId: m.author_id, authorName: m.author_name, isStaff: !!m.is_staff,
    body: m.body, created: m.created,
  }));
}

async function getTicket(userId, ticketId, isStaff) {
  const id = parseInt(ticketId, 10) || 0;
  const row = await get('SELECT * FROM support_tickets WHERE id = $1', [id]);
  if (!row) return { error: 'That ticket was not found.' };
  if (row.user_id !== userId && !isStaff) return { error: 'That ticket was not found.' };
  const view = summary(row);
  return { ticket: { ...view, messages: await messagesFor(id), canReply: isStaff || statusOpen(row) } };
}

async function createTicket(userId, input) {
  const category = CATEGORIES.includes(String(input.category || '')) ? String(input.category) : 'Other';
  const subject = String(input.subject || '').trim().slice(0, 100);
  const body = String(input.body || '').trim().slice(0, 2000);
  if (subject.length < 3) return { error: 'Write a subject with at least 3 characters.' };
  if (body.length < 5) return { error: 'Write a message with at least 5 characters.' };
  const user = await get('SELECT username FROM users WHERE id = $1', [userId]);
  if (!user) return { error: 'No character.' };
  const t = now();
  try {
    const id = await transaction(async () => {
      const info = await run(
        `INSERT INTO support_tickets (user_id, username, category, subject, status, created, updated, closed)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0) RETURNING id`,
        [userId, user.username, category, subject, 'open', t, t],
      );
      const ticketId = Number(info.lastInsertRowid);
      await run(
        'INSERT INTO support_ticket_messages (ticket_id, author_id, author_name, is_staff, body, created) VALUES ($1, $2, $3, 0, $4, $5)',
        [ticketId, userId, user.username, body, t],
      );
      return ticketId;
    });
    return { ok: true, id };
  } catch {
    return { error: 'Could not create the ticket.' };
  }
}

async function replyTicket(userId, ticketId, bodyInput, isStaff) {
  const id = parseInt(ticketId, 10) || 0;
  const body = String(bodyInput || '').trim().slice(0, 2000);
  if (body.length < 1) return { error: 'Write a reply first.' };
  return transaction(async () => {
    const row = await get('SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE', [id]);
    if (!row) return { error: 'That ticket was not found.' };
    if (row.user_id !== userId && !isStaff) return { error: 'That ticket was not found.' };
    if (!isStaff && !statusOpen(row)) return { error: 'This ticket is closed. Open a new ticket.' };
    const user = await get("SELECT username, COALESCE(role, 'player') AS role FROM users WHERE id = $1", [userId]);
    if (!user) return { error: 'No character.' };
    const t = now();
    await run(
      'INSERT INTO support_ticket_messages (ticket_id, author_id, author_name, is_staff, body, created) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, userId, user.username, isStaff ? 1 : 0, body, t],
    );
    if (isStaff) {
      const nextStatus = row.closed ? 'closed' : 'answered';
      await run('UPDATE support_tickets SET status = $1, updated = $2 WHERE id = $3', [nextStatus, t, id]);
      await run(
        `INSERT INTO staff_log (actor, actor_name, action, target, target_name, detail, created)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [userId, user.username, 'ticket', row.user_id, row.username, `Ticket #${id} reply`, t],
      );
    } else {
      await run("UPDATE support_tickets SET status = 'open', updated = $1 WHERE id = $2", [t, id]);
    }
    return { ok: true };
  });
}

async function setStatus(userId, ticketId, statusInput, isStaff) {
  const id = parseInt(ticketId, 10) || 0;
  const status = String(statusInput || '');
  if (!STATUSES.includes(status)) return { error: 'Pick a valid ticket status.' };
  return transaction(async () => {
    const row = await get('SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE', [id]);
    if (!row) return { error: 'That ticket was not found.' };
    if (row.user_id !== userId && !isStaff) return { error: 'That ticket was not found.' };
    if (!isStaff && status !== 'closed') return { error: 'Players can only close their own tickets.' };
    const t = now();
    const closed = status === 'closed' ? 1 : 0;
    await run('UPDATE support_tickets SET status = $1, closed = $2, updated = $3 WHERE id = $4', [status, closed, t, id]);
    if (isStaff) {
      const user = await get('SELECT username FROM users WHERE id = $1', [userId]);
      await run(
        `INSERT INTO staff_log (actor, actor_name, action, target, target_name, detail, created)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [userId, user?.username || 'Staff', 'ticket', row.user_id, row.username, `Ticket #${id} set to ${status}`, t],
      );
    }
    return { ok: true };
  });
}

module.exports = {
  CATEGORIES, STATUSES, activeCount, queueCount, latestSupportReply, listMine, listQueue, getTicket,
  createTicket, replyTicket, setStatus,
};
