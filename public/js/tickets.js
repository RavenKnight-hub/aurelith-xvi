import { h, clear, toast, ask } from './ui.js';

// Support Tickets: player tickets, staff replies, and a staff queue.
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', answered: 'Answered', closed: 'Closed' };
let tab = 'mine';
let selectedId = null;
let data = null;
let detail = null;
let pageRoot = null;
let pageCtx = null;

function when(ts) {
  const d = new Date(ts);
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function statusTag(status) {
  const cls = status === 'closed' ? '' : status === 'answered' ? 'green' : status === 'open' ? 'gold' : '';
  return h('span', { class: `tag ${cls}`.trim() }, STATUS_LABEL[status] || status);
}

function tabButton(key, label, count) {
  return h('button', {
    type: 'button', class: tab === key ? 'on' : '',
    onclick: () => { tab = key; selectedId = null; detail = null; paint(); },
  }, label + (count ? ` (${count})` : ''));
}

async function loadDetail(id) {
  try {
    const r = await pageCtx.api('/api/tickets/ticket?id=' + encodeURIComponent(id));
    detail = r.ticket;
    paint();
  } catch (e) { toast(e.message, 'error'); }
}

function openTicket(id) {
  selectedId = id;
  detail = null;
  paint();
  loadDetail(id);
}

function ticketList(rows, showUser) {
  if (!rows.length) {
    return h('div', { class: 'ticket-list card' },
      h('div', { class: 'empty' }, showUser ? 'No tickets in the queue.' : 'You have no support tickets yet.'));
  }
  return h('div', { class: 'ticket-list card' }, ...rows.map(t => h('button', {
    type: 'button', class: `ticket-item${t.id === selectedId ? ' sel' : ''}`,
    onclick: () => openTicket(t.id),
  },
    h('div', { class: 'ticket-item-top' },
      h('span', { class: 'ticket-id' }, `#${t.id}`),
      statusTag(t.status),
      h('span', { class: 'ticket-when' }, when(t.updated))),
    h('div', { class: 'ticket-subj' }, t.subject),
    h('div', { class: 'ticket-meta' },
      `${showUser ? t.username + ' · ' : ''}${t.category} · ${t.messageCount} message${t.messageCount === 1 ? '' : 's'}`),
  )));
}

async function sendReply(ticket) {
  const box = document.querySelector('#ticketReply');
  if (!box) return;
  const body = box.value.trim();
  if (!body) return toast('Write a reply first.', 'error');
  try {
    await pageCtx.api('/api/tickets/reply', { id: ticket.id, body });
    toast('Reply sent.', 'good');
    await pageCtx.refresh();
  } catch (e) { toast(e.message, 'error'); }
}

async function setStatus(ticket, status) {
  if (status === 'closed') {
    const ok = await ask('Close ticket', `Close ticket #${ticket.id}? You cannot reply after it is closed.`, 'Close ticket');
    if (!ok) return;
  }
  try {
    await pageCtx.api('/api/tickets/status', { id: ticket.id, status });
    toast(status === 'closed' ? 'Ticket closed.' : 'Ticket status updated.', 'good');
    await pageCtx.refresh();
  } catch (e) { toast(e.message, 'error'); }
}

function ticketDetail() {
  if (!selectedId) return h('div', { class: 'ticket-detail card' }, h('div', { class: 'empty' }, 'Select a ticket to open it.'));
  if (!detail) return h('div', { class: 'ticket-detail card' }, h('div', { class: 'empty' }, 'Loading ticket…'));
  const t = detail;
  const isStaff = !!pageCtx.state.user.staff && pageCtx.state.user.staff !== 'player';
  const controls = [];
  if (t.canReply) {
    controls.push(h('label', { class: 'field', style: { marginTop: '10px' } }, h('span', {}, 'Reply'),
      h('textarea', { id: 'ticketReply', rows: '4', maxlength: '2000', placeholder: 'Write a reply.' })));
    controls.push(h('div', { class: 'btn-row' },
      h('button', { class: 'btn gold sm', onclick: () => sendReply(t) }, 'Send Reply')));
  } else {
    controls.push(h('p', { class: 'muted small' }, 'This ticket is closed. Open a new ticket if you need more help.'));
  }
  if (isStaff) {
    const statusSel = h('select', { id: 'ticketStatusSel' },
      h('option', { value: 'open', selected: t.status === 'open' }, 'Open'),
      h('option', { value: 'in_progress', selected: t.status === 'in_progress' }, 'In progress'),
      h('option', { value: 'answered', selected: t.status === 'answered' }, 'Answered'),
      h('option', { value: 'closed', selected: t.status === 'closed' }, 'Closed'));
    controls.push(h('div', { class: 'btn-row', style: { marginTop: '8px', alignItems: 'end' } },
      h('label', { class: 'field', style: { marginBottom: '0' } }, h('span', {}, 'Staff status'), statusSel),
      h('button', { class: 'btn sm', onclick: () => setStatus(t, statusSel.value) }, 'Update Status')));
  } else if (t.canReply) {
    controls.push(h('div', { class: 'btn-row', style: { marginTop: '8px' } },
      h('button', { class: 'btn danger sm', onclick: () => setStatus(t, 'closed') }, 'Close Ticket')));
  }
  return h('div', { class: 'ticket-detail card' },
    h('div', { class: 'ticket-detail-head' },
      h('div', {},
        h('div', { class: 'ticket-subject' }, `#${t.id} · ${t.subject}`),
        h('div', { class: 'ticket-meta' }, `${t.category} · Opened by ${t.username} · ${when(t.created)}`)),
      statusTag(t.status)),
    h('div', { class: 'ticket-thread' },
      ...t.messages.map(m => h('div', { class: `ticket-msg${m.isStaff ? ' staff' : ''}` },
        h('div', { class: 'ticket-msg-head' },
          h('b', {}, m.isStaff ? `${m.authorName} (Support)` : (m.authorName === pageCtx.state.user.username ? 'You' : m.authorName)),
          h('span', { class: 'ticket-when' }, when(m.created))),
        h('div', { class: 'ticket-msg-body' }, m.body)))),
    controls);
}

function newTicketForm() {
  let submitting = false;
  const category = h('select', { name: 'category' },
    ...data.categories.map(c => h('option', { value: c }, c)));
  const subject = h('input', { type: 'text', name: 'subject', maxlength: '100', placeholder: 'Short summary' });
  const body = h('textarea', { name: 'body', rows: '7', maxlength: '2000', placeholder: 'Tell support what happened.' });
  const submit = h('button', { class: 'btn gold', type: 'submit' }, 'Submit Ticket');
  return h('form', {
    class: 'card ticket-new',
    onsubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      submitting = true;
      submit.disabled = true;
      try {
        const r = await pageCtx.api('/api/tickets/create', {
          category: category.value, subject: subject.value.trim(), body: body.value.trim(),
        });
        toast(`Support ticket #${r.id} created.`, 'good');
        tab = 'mine';
        selectedId = r.id;
        detail = null;
        await pageCtx.refresh();
      } catch (err) {
        toast(err.message, 'error');
        submitting = false;
        submit.disabled = false;
      }
    },
  },
    h('label', { class: 'field' }, h('span', {}, 'Category'), category),
    h('label', { class: 'field' }, h('span', {}, 'Subject'), subject),
    h('label', { class: 'field' }, h('span', {}, 'Message'), body),
    h('p', { class: 'progress-note' }, 'Support reads every ticket. Replies appear in My Tickets.'),
    h('div', { class: 'btn-row', style: { marginTop: '10px' } }, submit),
  );
}

function paint() {
  if (!pageRoot || !pageCtx) return;
  clear(pageRoot);
  const isStaff = data && data.isStaff;
  const tabs = h('div', { class: 'tabs' },
    tabButton('mine', 'My Tickets', data ? data.mine.filter(t => t.status !== 'closed').length : 0),
    tabButton('new', 'New Ticket', 0),
    isStaff ? tabButton('queue', 'Staff Queue', data ? data.queueCount : 0) : null);
  let content;
  if (tab === 'new') {
    content = newTicketForm();
  } else {
    const showUser = tab === 'queue';
    const rows = showUser ? data.queue : data.mine;
    content = h('div', { class: 'ticket-layout' },
      ticketList(rows, showUser),
      ticketDetail());
  }
  pageRoot.append(h('div', { class: 'ticket-page' },
    h('h2', {}, 'Support Tickets'),
    tabs,
    content));
}

async function load() {
  paintLoading();
  try {
    data = await pageCtx.api('/api/tickets');
    if (tab === 'queue' && !data.isStaff) tab = 'mine';
    paint();
    if (selectedId) await loadDetail(selectedId);
  } catch (e) {
    clear(pageRoot);
    pageRoot.append(h('div', { class: 'ticket-page' }, h('h2', {}, 'Support Tickets'),
      h('p', { class: 'red' }, e.message || 'Could not load tickets.')));
  }
}

function paintLoading() {
  if (!pageRoot) return;
  clear(pageRoot);
  pageRoot.append(h('div', { class: 'ticket-page' },
    h('h2', {}, 'Support Tickets'),
    h('div', { class: 'empty' }, 'Loading…')));
}

export function renderTickets(root, registry) {
  pageRoot = root;
  pageCtx = registry;
  load();
}
