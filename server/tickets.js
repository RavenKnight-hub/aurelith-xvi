'use strict';
// Support desk tickets. Each ticket has a short thread between the player and
// support staff. Players can open tickets, reply, and close their own tickets.
const { db, now } = require('./db');

const CATEGORIES = ['Account', 'Billing', 'Bug Report', 'Gameplay', 'Player Report', 'Other'];
const STATUSES = ['open', 'in_progress', 'answered', 'closed'];

function statusOpen(row) { return !row.closed && row.status !== 'closed'; }

function activeCount(userId) {
  return db.prepare("SELECT COUNT(*) c FROM support_tickets WHERE user_id = ? AND closed = 0 AND status != 'closed'").get(userId).c;
}

function queueCount() {
  return db.prepare("SELECT COUNT(*) c FROM support_tickets WHERE closed = 0 AND status != 'closed'").get().c;
}

function latestSupportReply(userId) {
  const row = db.prepare(`SELECT m.id, m.ticket_id, t.subject, m.author_name, m.created
    FROM support_ticket_messages m JOIN support_tickets t ON t.id = m.ticket_id
    WHERE t.user_id = ? AND m.is_staff = 1 AND (m.author_id IS NULL OR m.author_id != ?)
    ORDER BY m.id DESC LIMIT 1`).get(userId, userId);
  return row ? { id: row.id, ticketId: row.ticket_id, subject: row.subject, authorName: row.author_name, created: row.created } : null;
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

function listMine(userId) {
  const rows = db.prepare(`SELECT t.*, 
      (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
      (SELECT author_name FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_author,
      (SELECT is_staff FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_is_staff
    FROM support_tickets t WHERE t.user_id = ? ORDER BY t.updated DESC, t.id DESC LIMIT 100`).all(userId);
  return rows.map(summary);
}

function listQueue() {
  const rows = db.prepare(`SELECT t.*,
      (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
      (SELECT author_name FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_author,
      (SELECT is_staff FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_is_staff
    FROM support_tickets t
    ORDER BY CASE WHEN t.closed = 1 OR t.status = 'closed' THEN 1 ELSE 0 END, t.updated DESC, t.id DESC LIMIT 200`).all();
  return rows.map(summary);
}

function messagesFor(ticketId) {
  return db.prepare(`SELECT id, author_id, author_name, is_staff, body, created
    FROM support_ticket_messages WHERE ticket_id = ? ORDER BY id`).all(ticketId)
    .map(m => ({
      id: m.id, authorId: m.author_id, authorName: m.author_name, isStaff: !!m.is_staff,
      body: m.body, created: m.created,
    }));
}

function getTicket(userId, ticketId, isStaff) {
  const id = parseInt(ticketId, 10) || 0;
  const row = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id);
  if (!row) return { error: 'That ticket was not found.' };
  if (row.user_id !== userId && !isStaff) return { error: 'That ticket was not found.' };
  const view = summary(row);
  return { ticket: { ...view, messages: messagesFor(id), canReply: isStaff || statusOpen(row) } };
}

function createTicket(userId, input) {
  const category = CATEGORIES.includes(String(input.category || '')) ? String(input.category) : 'Other';
  const subject = String(input.subject || '').trim().slice(0, 100);
  const body = String(input.body || '').trim().slice(0, 2000);
  if (subject.length < 3) return { error: 'Write a subject with at least 3 characters.' };
  if (body.length < 5) return { error: 'Write a message with at least 5 characters.' };
  const user = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  if (!user) return { error: 'No character.' };
  const t = now();
  const make = db.transaction(() => {
    const info = db.prepare(`INSERT INTO support_tickets (user_id,username,category,subject,status,created,updated,closed)
      VALUES (?,?,?,?,?,?,?,0)`).run(userId, user.username, category, subject, 'open', t, t);
    db.prepare('INSERT INTO support_ticket_messages (ticket_id,author_id,author_name,is_staff,body,created) VALUES (?,?,?,0,?,?)')
      .run(info.lastInsertRowid, userId, user.username, body, t);
    return Number(info.lastInsertRowid);
  });
  try {
    return { ok: true, id: make() };
  } catch {
    return { error: 'Could not create the ticket.' };
  }
}

function replyTicket(userId, ticketId, bodyInput, isStaff) {
  const id = parseInt(ticketId, 10) || 0;
  const body = String(bodyInput || '').trim().slice(0, 2000);
  if (body.length < 1) return { error: 'Write a reply first.' };
  const row = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id);
  if (!row) return { error: 'That ticket was not found.' };
  if (row.user_id !== userId && !isStaff) return { error: 'That ticket was not found.' };
  if (!isStaff && !statusOpen(row)) return { error: 'This ticket is closed. Open a new ticket.' };
  const user = db.prepare('SELECT username, COALESCE(role, \'player\') role FROM users WHERE id = ?').get(userId);
  if (!user) return { error: 'No character.' };
  const t = now();
  const post = db.transaction(() => {
    db.prepare('INSERT INTO support_ticket_messages (ticket_id,author_id,author_name,is_staff,body,created) VALUES (?,?,?,?,?,?)')
      .run(id, userId, user.username, isStaff ? 1 : 0, body, t);
    if (isStaff) {
      const nextStatus = row.closed ? 'closed' : 'answered';
      db.prepare('UPDATE support_tickets SET status = ?, updated = ? WHERE id = ?').run(nextStatus, t, id);
      db.prepare(`INSERT INTO staff_log (actor,actor_name,action,target,target_name,detail,created)
        VALUES (?,?,?,?,?,?,?)`).run(userId, user.username, 'ticket', row.user_id, row.username, `Ticket #${id} reply`, t);
    } else {
      db.prepare("UPDATE support_tickets SET status = 'open', updated = ? WHERE id = ?").run(t, id);
    }
  });
  post();
  return { ok: true };
}

function setStatus(userId, ticketId, statusInput, isStaff) {
  const id = parseInt(ticketId, 10) || 0;
  const status = String(statusInput || '');
  if (!STATUSES.includes(status)) return { error: 'Pick a valid ticket status.' };
  const row = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id);
  if (!row) return { error: 'That ticket was not found.' };
  if (row.user_id !== userId && !isStaff) return { error: 'That ticket was not found.' };
  if (!isStaff && status !== 'closed') return { error: 'Players can only close their own tickets.' };
  const t = now();
  const closed = status === 'closed' ? 1 : 0;
  db.prepare('UPDATE support_tickets SET status = ?, closed = ?, updated = ? WHERE id = ?').run(status, closed, t, id);
  if (isStaff) {
    const user = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
    db.prepare(`INSERT INTO staff_log (actor,actor_name,action,target,target_name,detail,created)
      VALUES (?,?,?,?,?,?,?)`).run(userId, user?.username || 'Staff', 'ticket', row.user_id, row.username, `Ticket #${id} set to ${status}`, t);
  }
  return { ok: true };
}

module.exports = {
  CATEGORIES, STATUSES, activeCount, queueCount, latestSupportReply, listMine, listQueue, getTicket,
  createTicket, replyTicket, setStatus,
};
