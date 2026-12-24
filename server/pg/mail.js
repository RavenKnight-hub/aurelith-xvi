'use strict';
// Async Postgres port of server/mail.js (Courier Station letters).
const { get, all, run, transaction, getChar, addItem, removeInvId, log, now, setLedgerContext } = require('./db');
const G = require('./game');

const SYSTEM_SENDER = 'Courier Station';
const MAX_SUBJECT = 80;
const MAX_BODY = 1500;
const MAX_CROWNS = 1000000000000;

async function attachmentsFor(mailId) {
  const rows = await all('SELECT id, item_id, item_name, qty, upgrade, rarity FROM mail_attachments WHERE mail_id = $1 ORDER BY id', [mailId]);
  return rows.map(a => ({ id: a.id, itemId: a.item_id, name: a.item_name, qty: a.qty, upgrade: a.upgrade, rarity: a.rarity }));
}

async function viewMail(row, folder) {
  const attachments = await attachmentsFor(row.id);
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

async function unreadCount(userId) {
  const row = await get('SELECT COUNT(*)::int AS c FROM mail WHERE recipient_id = $1 AND is_read = 0 AND deleted_recipient = 0', [userId]);
  return row ? row.c : 0;
}

async function latestNotice(userId) {
  const row = await get(`SELECT id, sender_name, subject, created FROM mail
    WHERE recipient_id = $1 AND deleted_recipient = 0 ORDER BY id DESC LIMIT 1`, [userId]);
  return row ? { id: row.id, senderName: row.sender_name, subject: row.subject, created: row.created } : null;
}

async function listInbox(userId) {
  const rows = await all(`SELECT * FROM mail WHERE recipient_id = $1 AND deleted_recipient = 0
    ORDER BY created DESC, id DESC LIMIT 100`, [userId]);
  return Promise.all(rows.map(row => viewMail(row, 'inbox')));
}

async function listSent(userId) {
  const rows = await all(`SELECT * FROM mail WHERE sender_id = $1 AND deleted_sender = 0
    ORDER BY created DESC, id DESC LIMIT 100`, [userId]);
  return Promise.all(rows.map(row => viewMail(row, 'sent')));
}

async function sendMail(userId, input) {
  const toName = String(input.to || '').trim();
  const subject = String(input.subject || '').trim().slice(0, MAX_SUBJECT);
  const body = String(input.body || '').trim().slice(0, MAX_BODY);
  let crowns = Number(input.crowns || 0);
  if (!Number.isSafeInteger(crowns) || crowns < 0) return { error: 'Enter a valid Crowns amount.' };
  if (crowns > MAX_CROWNS) return { error: 'That Crowns amount is too large.' };
  if (!toName) return { error: 'Write the name of the player.' };
  const recipient = await get(`SELECT u.id, u.username, u.npc FROM users u JOIN chars c ON c.user_id = u.id
    WHERE u.username_lc = $1`, [toName.toLowerCase()]);
  if (!recipient || recipient.npc) return { error: 'No player has that name.' };
  if (recipient.id === userId) return { error: 'You cannot send mail to yourself.' };
  if (!subject) return { error: 'Write a subject.' };
  if (!body) return { error: 'Write a message.' };
  const senderUser = await get('SELECT username, verified FROM users WHERE id = $1', [userId]);
  if (!senderUser) return { error: 'No character.' };
  if (!senderUser.verified) return { error: 'Confirm your email before you send mail.' };
  const senderChar = await getChar(userId);
  if (!senderChar) return { error: 'No character.' };

  let itemRow = null;
  let qty = 1;
  const invId = parseInt(input.invId, 10) || 0;
  if (invId) {
    itemRow = await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [invId, userId]);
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
  try {
    const id = await transaction(async () => {
      await setLedgerContext({
        source: 'Mail sent', actorId: userId, actorName: senderUser.username,
        targetId: recipient.id, targetName: recipient.username, note: subject,
      });
      if (crowns > 0) {
        const paid = await run('UPDATE chars SET gold = gold - $1 WHERE user_id = $2 AND gold >= $1', [crowns, userId]);
        if (!paid.changes) throw new Error('You do not have enough Crowns.');
      }
      if (itemRow) {
        const taken = await removeInvId(userId, itemRow.id, qty);
        if (!taken) throw new Error('That item is no longer in your inventory.');
      }
      const info = await run(`INSERT INTO mail
        (sender_id,sender_name,recipient_id,recipient_name,subject,body,crowns,is_read,is_claimed,created)
        VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9) RETURNING id`,
      [userId, senderUser.username, recipient.id, recipient.username, subject, body, crowns, hasAttachment ? 0 : 1, now()]);
      if (itemRow) {
        await run('INSERT INTO mail_attachments (mail_id,item_id,item_name,qty,upgrade,rarity) VALUES ($1,$2,$3,$4,$5,$6)',
          [info.lastInsertRowid, itemRow.item_id, itemName, qty, itemRow.upgrade || 0, itemRow.rarity || 0]);
      }
      return Number(info.lastInsertRowid);
    });
    await log(userId, `You sent a letter to ${recipient.username}.`);
    return { ok: true, id };
  } catch (e) {
    return { error: e.message || 'Could not send the letter.' };
  }
}

async function markRead(userId, mailId) {
  const id = parseInt(mailId, 10) || 0;
  const row = await get('SELECT * FROM mail WHERE id = $1 AND recipient_id = $2 AND deleted_recipient = 0', [id, userId]);
  if (!row) return { error: 'That letter is gone.' };
  if (!row.is_read) await run('UPDATE mail SET is_read = 1 WHERE id = $1', [id]);
  return { ok: true };
}

async function claimMail(userId, mailId) {
  const id = parseInt(mailId, 10) || 0;
  const row = await get('SELECT * FROM mail WHERE id = $1 AND recipient_id = $2 AND deleted_recipient = 0', [id, userId]);
  if (!row) return { error: 'That letter is gone.' };
  if (row.is_claimed) return { error: 'You already claimed the attachments.' };
  const attachments = await attachmentsFor(id);
  if (!row.crowns && !attachments.length) return { error: 'This letter has no attachments.' };
  const me = await get('SELECT username FROM users WHERE id = $1', [userId]);
  await transaction(async () => {
    await setLedgerContext({
      source: 'Mail claim', actorId: row.sender_id, actorName: row.sender_name,
      targetId: userId, targetName: row.recipient_name || (me ? me.username : ''), note: row.subject,
    });
    if (row.crowns > 0) await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [row.crowns, userId]);
    for (const a of attachments) {
      const def = G.ITEMS[a.itemId];
      if (!def) continue;
      if (def.kind === 'gear') await addItem(userId, a.itemId, 1, { upgrade: a.upgrade || 0, rarity: a.rarity || 0 });
      else await addItem(userId, a.itemId, a.qty);
    }
    await run('UPDATE mail SET is_read = 1, is_claimed = 1 WHERE id = $1', [id]);
  });
  const parts = [];
  if (row.crowns > 0) parts.push(`${G.fmt(row.crowns)}c Crowns`);
  for (const a of attachments) parts.push(`${a.name}${a.qty > 1 ? ` x${a.qty}` : ''}`);
  await log(userId, `You claimed attachments from ${row.sender_name}'s letter: ${parts.join(', ')}.`);
  return { ok: true, claimed: { crowns: row.crowns, items: attachments.map(a => ({ name: a.name, qty: a.qty })) } };
}

async function deleteMail(userId, mailId) {
  const id = parseInt(mailId, 10) || 0;
  const row = await get('SELECT * FROM mail WHERE id = $1', [id]);
  if (!row) return { error: 'That letter is gone.' };
  const isRecipient = row.recipient_id === userId && !row.deleted_recipient;
  const isSender = row.sender_id === userId && !row.deleted_sender;
  if (!isRecipient && !isSender) return { error: 'That letter is gone.' };
  await transaction(async () => {
    if (isRecipient) await run('UPDATE mail SET deleted_recipient = 1 WHERE id = $1', [id]);
    if (isSender) await run('UPDATE mail SET deleted_sender = 1 WHERE id = $1', [id]);
    const after = await get('SELECT deleted_recipient, deleted_sender FROM mail WHERE id = $1', [id]);
    if (after && after.deleted_recipient && after.deleted_sender) await run('DELETE FROM mail WHERE id = $1', [id]);
  });
  return { ok: true };
}

module.exports = {
  SYSTEM_SENDER, unreadCount, latestNotice, listInbox, listSent, sendMail, markRead, claimMail, deleteMail,
};
