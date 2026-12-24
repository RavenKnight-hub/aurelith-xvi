import { h, clear, fmtMoney, fmtNum, toast, ask } from './ui.js';

// Courier Station mailbox: Inbox, Sent, and a compose form.
let tab = 'inbox';
let selectedId = null;
let data = null;
let pageRoot = null;
let pageCtx = null;

function when(ts) {
  const d = new Date(ts);
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function tabButton(key, label, count) {
  return h('button', {
    type: 'button', class: tab === key ? 'on' : '',
    onclick: () => { tab = key; selectedId = null; paint(); },
  }, label + (count ? ` (${fmtNum(count)})` : ''));
}

function attachmentSummary(m) {
  const parts = [];
  if (m.crowns > 0) parts.push(`${fmtMoney(m.crowns)} Crowns`);
  for (const a of m.attachments || []) parts.push(`${a.name}${a.qty > 1 ? ` × ${fmtNum(a.qty)}` : ''}`);
  return parts.join(', ');
}

function messageList(folder, messages) {
  if (!messages.length) {
    return h('div', { class: 'mail-list' }, h('div', { class: 'empty' },
      folder === 'inbox' ? 'Your inbox is empty.' : 'You have not sent any letters.'));
  }
  return h('div', { class: 'mail-list' }, ...messages.map(m => {
    const unread = folder === 'inbox' && !m.isRead;
    const selected = m.id === selectedId;
    return h('button', {
      type: 'button', class: `mail-item${selected ? ' sel' : ''}${unread ? ' unread' : ''}`,
      onclick: () => openMessage(m.id, folder),
    },
      h('div', { class: 'mail-item-top' },
        h('span', { class: 'mail-who' }, folder === 'inbox' ? m.senderName : `To: ${m.recipientName}`),
        h('span', { class: 'mail-when' }, when(m.created)),
      ),
      h('div', { class: 'mail-subj' }, m.subject),
      m.hasAttachments || unread
        ? h('div', { class: 'mail-item-tags' },
          unread ? h('span', { class: 'tag gold' }, 'New') : null,
          m.hasAttachments && !m.isClaimed ? h('span', { class: 'tag' }, 'Attachments') : null,
          m.hasAttachments && m.isClaimed ? h('span', { class: 'tag' }, 'Claimed') : null)
        : null,
    );
  }));
}

function attachmentsBox(msg, folder) {
  if (!msg.hasAttachments) return null;
  return h('div', { class: 'mail-attach' },
    h('div', { class: 'mail-attach-title' }, msg.isClaimed ? 'Attachments (claimed)' : 'Attachments'),
    msg.crowns > 0 ? h('div', { class: 'mail-attach-row' },
      h('span', {}, 'Crowns'), h('b', {}, fmtMoney(msg.crowns))) : null,
    ...(msg.attachments || []).map(a => h('div', { class: 'mail-attach-row' },
      h('span', {}, a.name, a.rarity ? h('span', { class: 'tag', style: { marginLeft: '5px' } }, 'Rare') : null),
      h('b', {}, `× ${fmtNum(a.qty)}`))),
    folder === 'sent' && !msg.isClaimed
      ? h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, 'Not claimed yet.')
      : null,
  );
}

async function openMessage(id, folder) {
  const list = folder === 'inbox' ? data.inbox : data.sent;
  const msg = list.find(m => m.id === id);
  selectedId = id;
  if (folder === 'inbox' && msg && !msg.isRead) {
    try {
      await pageCtx.api('/api/mail/read', { id });
      await pageCtx.refresh();
      return;
    } catch (e) { toast(e.message, 'error'); }
  }
  paint();
}

async function claimAttachments(msg) {
  try {
    const r = await pageCtx.api('/api/mail/claim', { id: msg.id });
    const parts = [];
    if (r.claimed?.crowns > 0) parts.push(`${fmtMoney(r.claimed.crowns)} Crowns`);
    for (const a of r.claimed?.items || []) parts.push(`${a.name}${a.qty > 1 ? ` × ${a.qty}` : ''}`);
    toast(`Claimed: ${parts.join(', ') || 'attachments'}.`, 'good');
    await pageCtx.refresh();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteLetter(msg) {
  const ok = await ask('Delete letter', 'Delete this letter? Any unclaimed attachments will be lost.', 'Delete');
  if (!ok) return;
  try {
    await pageCtx.api('/api/mail/delete', { id: msg.id });
    toast('Letter deleted.', 'good');
    selectedId = null;
    await pageCtx.refresh();
  } catch (e) { toast(e.message, 'error'); }
}

function reader(folder) {
  const list = folder === 'inbox' ? data.inbox : data.sent;
  const msg = list.find(m => m.id === selectedId);
  if (!msg) return h('div', { class: 'mail-reader card' }, h('div', { class: 'empty' }, 'Select a letter to read it.'));
  return h('div', { class: 'mail-reader card' },
    h('div', { class: 'mail-reader-head' },
      h('div', {},
        h('div', { class: 'mail-subject' }, msg.subject),
        h('div', { class: 'mail-meta' }, folder === 'inbox'
          ? `From: ${msg.senderName} · To: ${msg.recipientName}`
          : `From: ${msg.senderName} · To: ${msg.recipientName}`)),
      h('div', { class: 'btn-row' },
        msg.canClaim ? h('button', { class: 'btn gold sm', onclick: () => claimAttachments(msg) }, 'Claim Attachments') : null,
        h('button', { class: 'btn danger sm', onclick: () => deleteLetter(msg) }, 'Delete'))),
    h('div', { class: 'mail-date' }, when(msg.created)),
    h('div', { class: 'mail-text' }, msg.body),
    attachmentsBox(msg, folder),
  );
}

function composeForm() {
  const inv = (pageCtx.state.inventory || []).filter(i => !i.equipped && i.qty > 0 && i.kind);
  let submitting = false;
  const to = h('input', { type: 'text', name: 'to', maxlength: '25', placeholder: 'Player name', autocomplete: 'off' });
  const subject = h('input', { type: 'text', name: 'subject', maxlength: '80', placeholder: 'Subject' });
  const body = h('textarea', { name: 'body', rows: '7', maxlength: '1500', placeholder: 'Write your letter.' });
  const crowns = h('input', { type: 'number', name: 'crowns', min: '0', step: '1', value: '0', placeholder: '0' });
  const item = h('select', { name: 'item' },
    h('option', { value: '' }, 'No item'),
    ...inv.map(i => h('option', { value: String(i.id) }, `${i.name}${i.qty > 1 ? ` (${i.qty})` : ''}`)));
  const qty = h('input', { type: 'number', name: 'qty', min: '1', step: '1', value: '1' });
  const sendBtn = h('button', { class: 'btn gold', type: 'submit' }, 'Send Letter');
  const form = h('form', {
    class: 'mail-compose card',
    onsubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      submitting = true;
      sendBtn.disabled = true;
      try {
        const r = await pageCtx.api('/api/mail/send', {
          to: to.value.trim(), subject: subject.value.trim(), body: body.value.trim(),
          crowns: Number(crowns.value) || 0,
          invId: item.value ? Number(item.value) : null,
          qty: Number(qty.value) || 1,
        });
        toast('Letter sent.', 'good');
        tab = 'sent';
        selectedId = r.id || null;
        await pageCtx.refresh();
      } catch (err) {
        toast(err.message, 'error');
        submitting = false;
        sendBtn.disabled = false;
      }
    },
  },
    h('div', { class: 'compose-grid' },
      h('label', { class: 'field' }, h('span', {}, 'To'), to),
      h('label', { class: 'field' }, h('span', {}, 'Subject'), subject)),
    h('label', { class: 'field' }, h('span', {}, 'Message'), body),
    h('div', { class: 'compose-attach' },
      h('label', { class: 'field' }, h('span', {}, 'Crowns attachment'),
        crowns),
      h('label', { class: 'field' }, h('span', {}, 'Item attachment'), item),
      h('label', { class: 'field' }, h('span', {}, 'Item quantity'), qty)),
    h('p', { class: 'progress-note' },
      `Available: ${fmtMoney(pageCtx.state.user.gold)} Crowns. One item stack or piece of gear can go in each letter. Unequip gear before you send it.`),
    h('div', { class: 'btn-row', style: { marginTop: '10px' } }, sendBtn),
  );
  return form;
}

function paint() {
  if (!pageRoot || !pageCtx) return;
  clear(pageRoot);
  const tabs = h('div', { class: 'tabs mail-tabs' },
    tabButton('inbox', 'Inbox', data ? data.unread : 0),
    tabButton('sent', 'Sent', 0),
    tabButton('compose', 'New Letter', 0));
  let content;
  if (tab === 'compose') {
    content = composeForm();
  } else {
    const folder = tab === 'inbox' ? 'inbox' : 'sent';
    const messages = folder === 'inbox' ? data.inbox : data.sent;
    content = h('div', { class: 'mail-layout' },
      messageList(folder, messages),
      reader(folder));
  }
  pageRoot.append(h('div', { class: 'mail-page' },
    h('h2', {}, 'Courier Station Mail'),
    tabs,
    content));
}

async function load() {
  paintLoading();
  try {
    data = await pageCtx.api('/api/mail');
    paint();
  } catch (e) {
    clear(pageRoot);
    pageRoot.append(h('div', { class: 'mail-page' }, h('h2', {}, 'Courier Station Mail'),
      h('p', { class: 'red' }, e.message || 'Could not load mail.')));
  }
}

function paintLoading() {
  if (!pageRoot) return;
  clear(pageRoot);
  pageRoot.append(h('div', { class: 'mail-page' },
    h('h2', {}, 'Courier Station Mail'),
    h('div', { class: 'empty' }, 'Loading…')));
}

export function renderMail(root, registry) {
  pageRoot = root;
  pageCtx = registry;
  load();
}
