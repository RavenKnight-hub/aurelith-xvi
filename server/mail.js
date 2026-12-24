'use strict';
// In-game Courier Station letters. Each letter belongs to one sender and one
// recipient. Attachments stay on the letter until the recipient claims them.
const { db, getChar, addItem, removeInvId, log, now, setLedgerContext } = require('./db');
const G = require('./game');

const SYSTEM_SENDER = 'Courier Station';
const MAX_SUBJECT = 80;
const MAX_BODY = 1500;
const MAX_CROWNS = 1000000000000;

function attachmentsFor(mailId) {
  return db.prepare('SELECT id, item_id, item_name, qty, upgrade, rarity FROM mail_attachments WHERE mail_id = ? ORDER BY id').all(mailId)
    .map(a => ({ id: a.id, itemId: a.item_id, name: a.item_name, qty: a.qty, upgrade: a.upgrade, rarity: a.rarity }));
}

function viewMail(row, folder) {
  const attachments = attachmentsFor(row.id);
  const hasAttachments = row.crowns > 0 || attachments.length > 0;
  return {
    id: row.id,
    folder,
    senderId: row.sender_id,
    senderName: row.sender_name,
    recipientId: row.recipient_id,
    recipientName: row.recipient_name,
    subject: row.subject,
    body: row.body,
    crowns: row.crowns,
    attachments,
    hasAttachments,
    isRead: !!row.is_read,
    isClaimed: !!row.is_claimed,
    canClaim: folder === 'inbox' && hasAttachments && !row.is_claimed,
    created: row.created,
  };
}

function unreadCount(userId) {
  return db.prepare('SELECT COUNT(*) c FROM mail WHERE recipient_id = ? AND is_read = 0 AND deleted_recipient = 0').get(userId).c;
}

function latestNotice(userId) {
  const row = db.prepare(`SELECT id, sender_name, subject, created FROM mail
    WHERE recipient_id = ? AND deleted_recipient = 0 ORDER BY id DESC LIMIT 1`).get(userId);
  return row ? { id: row.id, senderName: row.sender_name, subject: row.subject, created: row.created } : null;
}

function listInbox(userId) {
  const rows = db.prepare(`SELECT * FROM mail WHERE recipient_id = ? AND deleted_recipient = 0
    ORDER BY created DESC, id DESC LIMIT 100`).all(userId);
  return rows.map(row => viewMail(row, 'inbox'));
}

function listSent(userId) {
  const rows = db.prepare(`SELECT * FROM mail WHERE sender_id = ? AND deleted_sender = 0
    ORDER BY created DESC, id DESC LIMIT 100`).all(userId);
  return rows.map(row => viewMail(row, 'sent'));
}

function sendMail(userId, input) {
  const toName = String(input.to || '').trim();
  const subject = String(input.subject || '').trim().slice(0, MAX_SUBJECT);
  const body = String(input.body || '').trim().slice(0, MAX_BODY);
  let crowns = Number(input.crowns || 0);
  if (!Number.isSafeInteger(crowns) || crowns < 0) return { error: 'Enter a valid Crowns amount.' };
  if (crowns > MAX_CROWNS) return { error: 'That Crowns amount is too large.' };
  if (!toName) return { error: 'Write the name of the player.' };
  const recipient = db.prepare(`SELECT u.id, u.username, u.npc FROM users u JOIN chars c ON c.user_id = u.id
    WHERE u.username_lc = ?`).get(toName.toLowerCase());
  if (!recipient || recipient.npc) return { error: 'No player has that name.' };
  if (recipient.id === userId) return { error: 'You cannot send mail to yourself.' };
  if (!subject) return { error: 'Write a subject.' };
  if (!body) return { error: 'Write a message.' };
  const senderUser = db.prepare('SELECT username, verified FROM users WHERE id = ?').get(userId);
  if (!senderUser) return { error: 'No character.' };
  if (!senderUser.verified) return { error: 'Confirm your email before you send mail.' };
  const senderChar = getChar(userId);
  if (!senderChar) return { error: 'No character.' };

  let itemRow = null;
  let qty = 1;
  const invId = parseInt(input.invId, 10) || 0;
  if (invId) {
    itemRow = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(invId, userId);
    if (!itemRow) return { error: 'That item is not in your inventory.' };
    if (itemRow.equipped) return { error: 'Unequip that item before you send it.' };
    qty = parseInt(input.qty, 10) || 1;
    if (qty < 1 || qty > itemRow.qty) return { error: 'You do not have that many.' };
    const def = G.ITEMS[itemRow.item_id];
    if (!def) return { error: 'That item cannot be sent.' };
    if (def.kind === 'gear' && qty !== 1) return { error: 'You can send one piece of gear at a time.' };
  }
  if (crowns > senderChar.gold) return { error: 'You do not have enough Crowns.' };

  const itemName = itemRow ? G.itemName(itemRow) : '';
  const hasAttachment = crowns > 0 || !!itemRow;
  setLedgerContext({ source: 'Mail sent', actorId: userId, actorName: senderUser.username, targetId: recipient.id, targetName: recipient.username, note: subject });
  const send = db.transaction(() => {
    if (crowns > 0) {
      const paid = db.prepare('UPDATE chars SET gold = gold - ? WHERE user_id = ? AND gold >= ?').run(crowns, userId, crowns);
      if (!paid.changes) throw new Error('You do not have enough Crowns.');
    }
    if (itemRow) {
      const taken = removeInvId(userId, itemRow.id, qty);
      if (!taken) throw new Error('That item is no longer in your inventory.');
    }
    const info = db.prepare(`INSERT INTO mail
      (sender_id,sender_name,recipient_id,recipient_name,subject,body,crowns,is_read,is_claimed,created)
      VALUES (?,?,?,?,?,?,?,0,?,?)`)
      .run(userId, senderUser.username, recipient.id, recipient.username, subject, body, crowns, hasAttachment ? 0 : 1, now());
    if (itemRow) {
      db.prepare('INSERT INTO mail_attachments (mail_id,item_id,item_name,qty,upgrade,rarity) VALUES (?,?,?,?,?,?)')
        .run(info.lastInsertRowid, itemRow.item_id, itemName, qty, itemRow.upgrade || 0, itemRow.rarity || 0);
    }
    return Number(info.lastInsertRowid);
  });
  try {
    const id = send();
    log(userId, `You sent a letter to ${recipient.username}.`);
    return { ok: true, id };
  } catch (e) {
    return { error: e.message || 'Could not send the letter.' };
  }
}

function markRead(userId, mailId) {
  const id = parseInt(mailId, 10) || 0;
  const row = db.prepare('SELECT * FROM mail WHERE id = ? AND recipient_id = ? AND deleted_recipient = 0').get(id, userId);
  if (!row) return { error: 'That letter is gone.' };
  if (!row.is_read) db.prepare('UPDATE mail SET is_read = 1 WHERE id = ?').run(id);
  return { ok: true };
}

function claimMail(userId, mailId) {
  const id = parseInt(mailId, 10) || 0;
  const row = db.prepare('SELECT * FROM mail WHERE id = ? AND recipient_id = ? AND deleted_recipient = 0').get(id, userId);
  if (!row) return { error: 'That letter is gone.' };
  if (row.is_claimed) return { error: 'You already claimed the attachments.' };
  const attachments = attachmentsFor(id);
  if (!row.crowns && !attachments.length) return { error: 'This letter has no attachments.' };
  const me = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  setLedgerContext({ source: 'Mail claim', actorId: row.sender_id, actorName: row.sender_name, targetId: userId, targetName: row.recipient_name || (me ? me.username : ''), note: row.subject });
  const take = db.transaction(() => {
    if (row.crowns > 0) db.prepare('UPDATE chars SET gold = gold + ? WHERE user_id = ?').run(row.crowns, userId);
    for (const a of attachments) {
      const def = G.ITEMS[a.itemId];
      if (!def) continue;
      if (def.kind === 'gear') addItem(userId, a.itemId, 1, { upgrade: a.upgrade || 0, rarity: a.rarity || 0 });
      else addItem(userId, a.itemId, a.qty);
    }
    db.prepare('UPDATE mail SET is_read = 1, is_claimed = 1 WHERE id = ?').run(id);
  });
  take();
  const parts = [];
  if (row.crowns > 0) parts.push(`${G.fmt(row.crowns)}c Crowns`);
  for (const a of attachments) parts.push(`${a.name}${a.qty > 1 ? ` x${a.qty}` : ''}`);
  log(userId, `You claimed attachments from ${row.sender_name}'s letter: ${parts.join(', ')}.`);
  return { ok: true, claimed: { crowns: row.crowns, items: attachments.map(a => ({ name: a.name, qty: a.qty })) } };
}

function deleteMail(userId, mailId) {
  const id = parseInt(mailId, 10) || 0;
  const row = db.prepare('SELECT * FROM mail WHERE id = ?').get(id);
  if (!row) return { error: 'That letter is gone.' };
  const isRecipient = row.recipient_id === userId && !row.deleted_recipient;
  const isSender = row.sender_id === userId && !row.deleted_sender;
  if (!isRecipient && !isSender) return { error: 'That letter is gone.' };
  const remove = db.transaction(() => {
    if (isRecipient) db.prepare('UPDATE mail SET deleted_recipient = 1 WHERE id = ?').run(id);
    if (isSender) db.prepare('UPDATE mail SET deleted_sender = 1 WHERE id = ?').run(id);
    const after = db.prepare('SELECT deleted_recipient, deleted_sender FROM mail WHERE id = ?').get(id);
    if (after && after.deleted_recipient && after.deleted_sender) db.prepare('DELETE FROM mail WHERE id = ?').run(id);
  });
  remove();
  return { ok: true };
}

module.exports = {
  SYSTEM_SENDER, unreadCount, latestNotice, listInbox, listSent, sendMail, markRead, claimMail, deleteMail,
};
