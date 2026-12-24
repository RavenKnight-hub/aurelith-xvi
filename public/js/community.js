// Community Hub: friends, mentors, player events, guild halls, airships,
// guild wars, guild projects and expanded rankings.
import { api } from './api.js';
import { h, clear, fmtMoney, fmtNum, toast, ask, bar } from './ui.js';
import { nameLink } from './profile.js';

export const COMMUNITY_TABS = [
  ['friends', 'Friends'],
  ['mentor', 'Mentor'],
  ['events', 'Community Events'],
  ['guildhall', 'Guild Hall'],
  ['airship', 'Airship'],
  ['guildwar', 'Guild Wars'],
  ['projects', 'Guild Projects'],
  ['rankings', 'Rankings'],
];

const CONTINENTS = [
  { id: 'valenmark', name: 'Valenmark' },
  { id: 'isenreach', name: 'Isenreach' },
  { id: 'qadresh', name: 'Qadresh' },
];
const FALLBACK_STYLES = ['Timber Hall', 'Stone Keep', 'Marble Court', 'Obsidian Spire'];

let activeTab = 'friends';
let rankView = 'class';
let rankPick = '';

const pick = (obj, keys, fallback = undefined) => {
  if (!obj) return fallback;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  return fallback;
};
const asArray = (v) => (Array.isArray(v) ? v : []);
const badge = (text, cls = '') => h('span', { class: `wp-badge ${cls}`.trim() }, text);
const card = (...kids) => h('div', { class: 'wp-card' }, ...kids);
const emptyBox = (text) => h('div', { class: 'social-empty muted' }, text);
const sub = (text) => h('div', { class: 'small muted' }, text);

function field(label, control, hint) {
  return h('label', { class: 'field social-field' },
    h('span', {}, label),
    control,
    hint ? h('small', { class: 'muted' }, hint) : null,
  );
}

function textInput(attrs = {}) {
  return h('input', { type: 'text', ...attrs });
}

function numberInput(attrs = {}) {
  return h('input', { type: 'number', ...attrs });
}

function timeText(ms) {
  const n = Number(ms);
  if (!n) return '—';
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function durationText(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  if (n >= 3600) return `${Math.floor(n / 3600)}h ${Math.floor((n % 3600) / 60)}m`;
  if (n >= 60) return `${Math.floor(n / 60)}m ${n % 60}s`;
  return `${n}s`;
}

function secondsLeft(ms) {
  const s = Math.max(0, Math.ceil((Number(ms) - Date.now()) / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

function localDateTimeValue(offsetMs = 5 * 60000) {
  const d = new Date(Date.now() + offsetMs);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function runAction(ctx, btn, path, body, okText = 'Saved.') {
  if (btn) btn.disabled = true;
  try {
    const res = await api(path, body);
    toast(res.text || okText, 'good');
    if (res.state) ctx.setState(res.state);
    else if (ctx.refresh) await ctx.refresh();
    return res;
  } catch (err) {
    toast(err.message || 'Something went wrong.', 'error');
    if (btn) btn.disabled = false;
    return null;
  }
}

function normalizeRegions(input) {
  const out = [];
  const add = (r, parentContinent) => {
    if (!r) return;
    if (Array.isArray(r.regions)) {
      for (const child of r.regions) add(child, r.id ?? r.continentId ?? r.key ?? parentContinent);
      return;
    }
    const id = r.id ?? r.regionId ?? r.key ?? r.slug;
    if (!id) return;
    out.push({
      ...r,
      id,
      continentId: r.continentId ?? r.continent_id ?? parentContinent ?? '',
    });
  };
  if (Array.isArray(input)) {
    for (const r of input) add(r, '');
  } else if (input && typeof input === 'object') {
    for (const [cid, list] of Object.entries(input)) {
      if (Array.isArray(list)) for (const r of list) add(r, cid);
      else add(list, cid);
    }
  }
  return out;
}

function continentsFor(regions) {
  const flat = normalizeRegions(regions);
  const names = new Map(CONTINENTS.map((c) => [c.id, c.name]));
  for (const r of flat) {
    if (r.continentId && r.continentName && !names.has(r.continentId)) names.set(r.continentId, r.continentName);
    if (r.continentId && !names.has(r.continentId)) names.set(r.continentId, r.continentId);
  }
  return [...names.entries()].map(([id, name]) => ({ id, name }));
}

function regionsFor(regions, continentId) {
  return normalizeRegions(regions).filter((r) => !continentId || !r.continentId || r.continentId === continentId);
}

function styleOptions(styles) {
  const list = asArray(styles);
  if (!list.length) return FALLBACK_STYLES.map((name) => ({ id: name, name }));
  return list.map((s) => {
    if (typeof s === 'string') return { id: s, name: s };
    const id = pick(s, ['id', 'key', 'value', 'name'], '');
    return { id, name: pick(s, ['name', 'label', 'title'], id) };
  }).filter((s) => s.id);
}

async function ensureRegions(raw) {
  let flat = normalizeRegions(raw);
  if (flat.length) return flat;
  try {
    const w = await api('/api/world');
    flat = [];
    for (const c of asArray(w.continents)) {
      for (const r of asArray(c.regions)) {
        flat.push({ id: r.id, name: r.name, continentId: c.id, continentName: c.name });
      }
    }
  } catch { /* keep the form usable with manual input */ }
  return flat;
}

// A form that keeps its region list in sync with the chosen continent.
function continentRegionPickers(regions, continentId, regionId) {
  const cSel = h('select', { 'aria-label': 'Continent' },
    ...continentsFor(regions).map((c) => h('option', { value: c.id, selected: c.id === continentId }, c.name)),
  );
  const rSel = h('select', { 'aria-label': 'Region' });
  const fill = () => {
    clear(rSel);
    const list = regionsFor(regions, cSel.value);
    if (!list.length) {
      rSel.append(h('option', { value: '' }, 'No regions listed'));
      return;
    }
    for (const r of list) {
      rSel.append(h('option', { value: r.id, selected: r.id === regionId }, r.name || r.id));
    }
  };
  cSel.addEventListener('change', fill);
  fill();
  return { continentSel: cSel, regionSel: rSel };
}

export async function renderCommunityHub(root, ctx, initialTab) {
  if (initialTab && COMMUNITY_TABS.some(([key]) => key === initialTab)) activeTab = initialTab;
  clear(root);
  const wrap = h('div', { class: 'wp-community' });
  const tabs = h('div', { class: 'wp-tabs' });
  for (const [key, label] of COMMUNITY_TABS) {
    tabs.append(h('button', {
      class: `wp-tab${key === activeTab ? ' on' : ''}`,
      type: 'button',
      onclick: () => {
        if (activeTab === key) return;
        activeTab = key;
        rankPick = '';
        renderCommunityHub(root, ctx);
      },
    }, label));
  }
  const slot = h('div', { class: 'wp-community-tab' }, h('p', { class: 'muted' }, 'Loading…'));
  wrap.append(
    h('div', { class: 'wp-section-head' },
      h('h2', {}, 'Community Hub'),
      h('p', { class: 'small muted' }, 'Meet friends, find a mentor, plan events and build guild life across the three continents.'),
    ),
    tabs,
    slot,
  );
  root.append(wrap);
  await loadTab(slot, ctx);
}

async function loadTab(slot, ctx) {
  clear(slot);
  slot.append(h('p', { class: 'muted' }, 'Loading…'));
  try {
    if (activeTab === 'friends') {
      const data = await api('/api/world/friends');
      if (!slot.isConnected) return;
      clear(slot);
      drawFriends(slot, data || {}, ctx);
    } else if (activeTab === 'mentor') {
      const data = await api('/api/world/mentor');
      if (!slot.isConnected) return;
      clear(slot);
      drawMentor(slot, data || {}, ctx);
    } else if (activeTab === 'events') {
      const data = await api('/api/world/events');
      if (!slot.isConnected) return;
      const regions = await ensureRegions(data && data.regions);
      if (!slot.isConnected) return;
      clear(slot);
      drawEvents(slot, data || {}, regions, ctx);
    } else if (activeTab === 'guildhall') {
      const data = await api('/api/world/guildhall');
      if (!slot.isConnected) return;
      let regions = normalizeRegions(data && data.regions);
      if (!regions.length) regions = await ensureRegions([]);
      if (!slot.isConnected) return;
      clear(slot);
      drawGuildHall(slot, data || {}, regions, ctx);
    } else if (activeTab === 'airship') {
      const data = await api('/api/world/expeditions');
      if (!slot.isConnected) return;
      clear(slot);
      drawAirship(slot, data || {}, ctx);
    } else if (activeTab === 'guildwar') {
      const data = await api('/api/world/guildwar');
      if (!slot.isConnected) return;
      clear(slot);
      drawGuildWar(slot, data || {}, ctx);
    } else if (activeTab === 'projects') {
      const data = await api('/api/world/projects');
      if (!slot.isConnected) return;
      clear(slot);
      drawProjects(slot, data || {}, ctx);
    } else {
      const data = await api('/api/world/rankings');
      if (!slot.isConnected) return;
      clear(slot);
      drawRankings(slot, data || {}, ctx);
    }
  } catch (err) {
    if (!slot.isConnected) return;
    clear(slot);
    slot.append(h('div', { class: 'wp-card' }, h('p', { class: 'red' }, err.message || 'Could not load this page.')));
  }
}

/* --------------------------------------------------------------- Friends */
function drawFriends(slot, data, ctx) {
  const friends = asArray(data.friends);
  const incoming = asArray(data.incoming);
  const outgoing = asArray(data.outgoing);

  const addName = textInput({ placeholder: 'Player name', maxlength: '25' });
  const addBtn = h('button', {
    class: 'btn gold sm', type: 'button',
    onclick: (e) => {
      const username = addName.value.trim();
      if (!username) return toast('Enter a player name first.', 'error');
      runAction(ctx, e.currentTarget, '/api/world/friends/request', { username }, 'Friend request sent.');
    },
  }, 'Send request');

  slot.append(
    card(
      h('h3', {}, 'Friends'),
      sub(`Online friends show a green badge. You have ${fmtNum(friends.length)} friend${friends.length === 1 ? '' : 's'}.`),
      h('div', { class: 'social-form-row' }, field('Add a friend', addName), addBtn),
    ),
    card(
      h('h3', {}, `Friend requests (${fmtNum(incoming.length)})`),
      incoming.length ? h('div', { class: 'social-list' }, ...incoming.map((f) => {
        const id = pick(f, ['id', 'friendshipId', 'requestId', 'userId']);
        const name = pick(f, ['username', 'name', 'fromName'], 'Player');
        return h('div', { class: 'social-item' },
          h('div', { class: 'social-head' }, nameLink(name), badge('Wants to be friends', 'gold')),
          h('div', { class: 'social-actions' },
            h('button', {
              class: 'btn sm gold', type: 'button',
              onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/friends/respond', { id, accept: true }, 'Friend request accepted.'),
            }, 'Accept'),
            h('button', {
              class: 'btn sm ghost', type: 'button',
              onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/friends/respond', { id, accept: false }, 'Friend request declined.'),
            }, 'Decline'),
          ),
        );
      })) : emptyBox('No incoming friend requests.'),
    ),
    card(
      h('h3', {}, `Your friends (${fmtNum(friends.length)})`),
      friends.length ? h('div', { class: 'social-list' }, ...friends.map((f) => {
        const name = pick(f, ['username', 'name'], 'Player');
        const userId = pick(f, ['userId', 'id', 'friendId']);
        const online = f.online === true || f.online === 1;
        return h('div', { class: 'social-item' },
          h('div', { class: 'social-head' },
            nameLink(name),
            badge(online ? 'Online' : 'Offline', online ? 'green' : ''),
            f.className ? badge(f.className) : null,
            f.level ? badge(`Level ${fmtNum(f.level)}`) : null,
            f.continent ? badge(pick(f, ['continentName', 'continent'], '')) : null,
            f.title ? badge(f.title) : null,
          ),
          h('div', { class: 'social-actions' },
            h('button', {
              class: 'btn sm ghost', type: 'button',
              onclick: async (e) => {
                const ok = await ask('Remove friend?', `Remove ${name} from your friends list?`);
                if (!ok) return;
                runAction(ctx, e.currentTarget, '/api/world/friends/remove', { userId }, 'Friend removed.');
              },
            }, 'Remove'),
          ),
        );
      })) : emptyBox('No friends yet. Send a request by player name.'),
    ),
    outgoing.length ? card(
      h('h3', {}, `Sent requests (${fmtNum(outgoing.length)})`),
      h('div', { class: 'social-list' }, ...outgoing.map((f) => {
        const name = pick(f, ['username', 'name', 'toName'], 'Player');
        return h('div', { class: 'social-item' },
          h('div', { class: 'social-head' }, nameLink(name), badge('Pending', 'gold')),
          h('div', { class: 'social-actions' },
            h('button', {
              class: 'btn sm ghost', type: 'button',
              onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/friends/remove', { userId: pick(f, ['userId', 'id', 'recipientId']) }, 'Request cancelled.'),
            }, 'Cancel request'),
          ),
        );
      })),
    ) : null,
  );
}

/* ---------------------------------------------------------------- Mentor */
function collectMentorLinks(data, me) {
  const links = [];
  const seen = new Set();
  const add = (l, extra = {}) => {
    if (!l) return;
    const id = pick(l, ['id', 'linkId', 'link_id'], extra.id);
    if (id !== undefined && id !== null) {
      if (seen.has(String(id))) return;
      seen.add(String(id));
    }
    links.push({ ...l, ...extra });
  };
  for (const l of asArray(data.links)) add(l);
  for (const l of asArray(data.incoming)) add(l, { status: pick(l, ['status'], 'pending'), incoming: true, isMentor: true });
  for (const l of asArray(data.outgoing)) add(l, { status: pick(l, ['status'], 'pending'), outgoing: true, isMentor: false });
  for (const l of asArray(data.myMentees)) add(l, { status: pick(l, ['status'], 'accepted'), isMentor: true });
  for (const l of links) {
    const mentor = pick(l, ['mentor', 'mentorId', 'mentor_id', 'mentorName']);
    const mentee = pick(l, ['mentee', 'menteeId', 'mentee_id', 'menteeName']);
    if (l.isMentor === undefined) {
      const mentorId = pick(l, ['mentor', 'mentorId', 'mentor_id']);
      const menteeId = pick(l, ['mentee', 'menteeId', 'mentee_id']);
      if (mentorId === me.id || l.mentorName === me.username || l.myRole === 'mentor') l.isMentor = true;
      else if (menteeId === me.id || l.menteeName === me.username || l.myRole === 'mentee') l.isMentor = false;
    }
    if (l.isMentor) {
      l.otherName = pick(l, ['menteeName', 'mentee_name', 'menteeUsername', 'mentee_username', 'otherName', 'username', 'name'], typeof mentee === 'number' || typeof mentee === 'string' ? String(mentee) : 'Mentee');
    } else {
      l.otherName = pick(l, ['mentorName', 'mentor_name', 'mentorUsername', 'mentor_username', 'otherName', 'username', 'name'], typeof mentor === 'number' || typeof mentor === 'string' ? String(mentor) : 'Mentor');
    }
    l.linkId = pick(l, ['id', 'linkId', 'link_id']);
    l.linkStatus = pick(l, ['status', 'linkStatus'], 'pending');
  }
  return links;
}

function drawMentor(slot, data, ctx) {
  const me = ctx.user || {};
  const profile = data.profile || null;
  const isMentor = data.isMentor === true || !!profile;
  const links = collectMentorLinks(data, me);
  const mentors = asArray(data.mentors);
  const canRegister = data.canRegister !== false;

  const top = card(
    h('h3', {}, 'Mentors'),
    sub('Mentors guide newer players. A mentor and mentee can claim a daily session reward together.'),
  );

  if (isMentor && profile) {
    top.append(
      h('div', { class: 'social-item' },
        h('div', { class: 'social-head' }, badge('You are a mentor', 'gold'), badge(profile.specialties || 'General guidance')),
        h('p', { class: 'small', style: { margin: '6px 0' } }, profile.bio || 'No bio yet.'),
        h('div', { class: 'social-actions' },
          h('button', {
            class: 'btn sm ghost', type: 'button',
            onclick: async (e) => {
              const yes = await ask('Leave mentor list?', 'New players will no longer see you as a mentor.');
              if (yes) runAction(ctx, e.currentTarget, '/api/world/mentor/leave', {}, 'You left the mentor list.');
            },
          }, 'Leave mentor list'),
        ),
      ),
    );
  } else {
    const bio = h('textarea', { rows: '2', maxlength: '240', placeholder: 'Tell new players how you can help.' });
    const spec = textInput({ maxlength: '80', placeholder: 'Example: dungeons, crafting, gear' });
    top.append(
      canRegister
        ? h('div', { class: 'social-form' },
          h('div', { class: 'social-form-row' },
            field('Short bio', bio),
            field('Specialties', spec),
          ),
          h('button', {
            class: 'btn gold sm', type: 'button',
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/mentor/register', {
              bio: bio.value.trim(), specialties: spec.value.trim(),
            }, 'You are now listed as a mentor.'),
          }, 'Become a mentor'),
        )
        : emptyBox('You need to be level 10 or higher to register as a mentor.'),
    );
  }
  slot.append(top);

  const pending = links.filter((l) => l.linkStatus === 'pending');
  const accepted = links.filter((l) => l.linkStatus === 'accepted');
  slot.append(card(
    h('h3', {}, `Your mentor links (${fmtNum(links.length)})`),
    pending.length || accepted.length ? h('div', { class: 'social-list' }, ...links.map((l) => {
      const incomingAsMentor = !!l.isMentor && l.linkStatus === 'pending';
      const id = l.linkId;
      const actions = [];
      if (l.linkStatus === 'pending' && incomingAsMentor) {
        actions.push(
          h('button', {
            class: 'btn sm gold', type: 'button',
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/mentor/respond', { id, accept: true }, 'Mentee request accepted.'),
          }, 'Accept'),
          h('button', {
            class: 'btn sm ghost', type: 'button',
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/mentor/respond', { id, accept: false }, 'Mentee request declined.'),
          }, 'Decline'),
        );
      } else if (l.linkStatus === 'accepted') {
        actions.push(
          h('button', {
            class: 'btn sm gold', type: 'button',
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/mentor/session', { id }, 'Daily mentor session claimed.'),
          }, 'Daily session'),
          h('button', {
            class: 'btn sm ghost', type: 'button',
            onclick: async (e) => {
              const yes = await ask('End mentor link?', `Remove your link with ${l.otherName}?`);
              if (yes) runAction(ctx, e.currentTarget, '/api/world/mentor/remove', { id }, 'Mentor link removed.');
            },
          }, 'Remove'),
        );
      }
      return h('div', { class: 'social-item' },
        h('div', { class: 'social-head' },
          nameLink(l.otherName),
          badge(l.isMentor ? 'Your mentee' : 'Your mentor'),
          badge(l.linkStatus === 'accepted' ? 'Linked' : (incomingAsMentor ? 'Needs your answer' : 'Pending'), l.linkStatus === 'accepted' ? 'green' : 'gold'),
        ),
        actions.length ? h('div', { class: 'social-actions' }, ...actions) : sub('Waiting for the other player.'),
      );
    })) : emptyBox('No mentor links yet. Ask a mentor below.'),
  ));

  const existingNames = new Set(accepted.concat(pending).map((l) => String(l.otherName).toLowerCase()));
  slot.append(card(
    h('h3', {}, `Find a mentor (${fmtNum(mentors.length)})`),
    mentors.length ? h('div', { class: 'wp-grid' }, ...mentors.map((m) => {
      const name = pick(m, ['username', 'name'], 'Mentor');
      const self = name.toLowerCase() === String(me.username || '').toLowerCase();
      const already = existingNames.has(name.toLowerCase());
      const online = m.online === true || m.online === 1;
      return h('div', { class: 'social-item' },
        h('div', { class: 'social-head' },
          nameLink(name),
          badge(online ? 'Online' : 'Offline', online ? 'green' : ''),
          m.level ? badge(`Level ${fmtNum(m.level)}`) : null,
          m.className ? badge(m.className) : null,
        ),
        m.specialties ? h('div', { class: 'small' }, `Specialties: ${m.specialties}`) : null,
        m.bio ? h('p', { class: 'small muted', style: { margin: '4px 0' } }, m.bio) : null,
        h('div', { class: 'social-actions' },
          self ? badge('This is you')
            : already ? badge('Already linked or pending')
              : h('button', {
                class: 'btn sm gold', type: 'button',
                onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/mentor/request', { mentorName: name }, 'Mentor request sent.'),
              }, 'Ask to mentor'),
        ),
      );
    })) : emptyBox('No mentors are listed yet. Be the first to register.'),
  ));
}

/* ------------------------------------------------------- Community Events */
function drawEvents(slot, data, regions, ctx) {
  const me = ctx.user || {};
  const events = asArray(data.events);

  const title = textInput({ maxlength: '60', placeholder: 'Example: Friday dungeon run' });
  const desc = h('textarea', { rows: '2', maxlength: '400', placeholder: 'What will the group do? Where should players meet?' });
  const pickers = continentRegionPickers(regions, CONTINENTS[0].id);
  const when = h('input', { type: 'datetime-local', value: localDateTimeValue(5 * 60000) });
  const duration = numberInput({ min: '15', max: '720', step: '15', value: '60' });
  const cap = numberInput({ min: '2', max: '200', step: '1', value: '20' });

  const createCard = card(
    h('h3', {}, 'Create a community event'),
    sub('Plan a group activity. The host can complete the event after its start time. Signed-up players get a reward when the host completes it.'),
    h('div', { class: 'social-form' },
      h('div', { class: 'social-form-row' },
        field('Title', title),
        field('Region', pickers.regionSel),
      ),
      h('div', { class: 'social-form-row' },
        field('Continent', pickers.continentSel),
        field('Starts (your local time)', when),
      ),
      h('div', { class: 'social-form-row' },
        field('Duration (minutes)', duration),
        field('Player limit', cap),
      ),
      field('Description', desc),
      h('div', { class: 'social-actions' },
        h('button', {
          class: 'btn gold sm', type: 'button',
          onclick: (e) => {
            const name = title.value.trim();
            if (name.length < 4) return toast('Enter a title with at least 4 characters.', 'error');
            const regionId = pickers.regionSel.value;
            if (!regionId) return toast('Pick a region for the event.', 'error');
            const starts = new Date(when.value).getTime();
            if (!Number.isFinite(starts)) return toast('Pick a start date and time.', 'error');
            const d = Math.max(15, parseInt(duration.value, 10) || 60);
            const c = Math.max(2, parseInt(cap.value, 10) || 20);
            runAction(ctx, e.currentTarget, '/api/world/events/create', {
              title: name, description: desc.value.trim(), continentId: pickers.continentSel.value,
              regionId, starts, durationMin: d, capacity: c,
            }, 'Community event created.');
          },
        }, 'Create event'),
      ),
    ),
  );
  slot.append(createCard);

  const list = events.slice().sort((a, b) => Number(a.starts || 0) - Number(b.starts || 0));
  slot.append(card(
    h('h3', {}, `Events (${fmtNum(list.length)})`),
    list.length ? h('div', { class: 'social-list' }, ...list.map((ev) => {
      const id = pick(ev, ['id', 'eventId']);
      const host = pick(ev, ['hostName', 'host_name', 'hostname', 'hostUsername'], 'Host');
      const status = pick(ev, ['status'], 'open');
      const mySignup = ev.signed === true || ev.isSigned === true || ev.signedUp === true;
      const isHost = ev.host === me.id || ev.isHost === true || host.toLowerCase() === String(me.username || '').toLowerCase();
      const signups = pick(ev, ['signups', 'signupCount', 'signedCount'], 0);
      const actions = [];
      if (status === 'open' && !isHost) {
        if (mySignup) {
          actions.push(h('button', {
            class: 'btn sm ghost', type: 'button',
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/events/leave', { id }, 'You left the event.'),
          }, 'Leave event'));
        } else {
          actions.push(h('button', {
            class: 'btn sm gold', type: 'button',
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/events/signup', { id }, 'You signed up for the event.'),
          }, 'Sign up'));
        }
      }
      if (ev.canComplete === true || (isHost && status === 'open' && Date.now() >= Number(ev.starts || 0))) {
        actions.push(h('button', {
          class: 'btn sm gold', type: 'button',
          onclick: async (e) => {
            const yes = await ask('Complete event?', 'Mark this event as finished and pay rewards to signed-up players?');
            if (yes) runAction(ctx, e.currentTarget, '/api/world/events/complete', { id }, 'Event completed.');
          },
        }, 'Complete event'));
      }
      if (ev.canCancel === true || (isHost && status === 'open')) {
        actions.push(h('button', {
          class: 'btn sm ghost', type: 'button',
          onclick: async (e) => {
            const yes = await ask('Cancel event?', 'Signed-up players will see that the event was cancelled.');
            if (yes) runAction(ctx, e.currentTarget, '/api/world/events/cancel', { id }, 'Event cancelled.');
          },
        }, 'Cancel event'));
      }
      if (ev.canClaim === true) {
        actions.push(h('button', {
          class: 'btn sm gold', type: 'button',
          onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/events/claim', { id }, 'Event reward claimed.'),
        }, 'Claim reward'));
      }
      const badgeCls = status === 'completed' ? 'green' : status === 'cancelled' ? 'red' : 'gold';
      return h('div', { class: 'social-item' },
        h('div', { class: 'social-head' },
          h('b', {}, pick(ev, ['title'], 'Event')),
          badge(status, badgeCls),
          isHost ? badge('Hosted by you') : null,
        ),
        h('div', { class: 'small muted' },
          `${pick(ev, ['continentName', 'continent'], '')}${ev.regionName || ev.region ? ` · ${pick(ev, ['regionName', 'region'], '')}` : ''} · ${timeText(ev.starts)} · ${fmtNum(ev.durationMin || 0)} min`,
        ),
        h('div', { class: 'small muted' }, `Host: ${host} · Signed up: ${fmtNum(signups)} / ${fmtNum(ev.capacity || 0)}`),
        ev.description ? h('p', { class: 'small', style: { margin: '6px 0' } }, ev.description) : null,
        actions.length ? h('div', { class: 'social-actions' }, ...actions) : null,
      );
    })) : emptyBox('No community events planned yet. Create the first one.'),
  ));
}

/* ------------------------------------------------------------- Guild Hall */
function drawGuildHall(slot, data, regions, ctx) {
  const guild = data.guild || null;
  if (!guild) {
    slot.append(card(
      h('h3', {}, 'Guild Hall'),
      emptyBox('You are not in a guild. Join or found a guild first.'),
      h('div', { class: 'social-actions' },
        h('button', { class: 'btn gold sm', type: 'button', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild page'),
      ),
    ));
    return;
  }

  const me = ctx.user || {};
  const rank = String(pick(guild, ['rank', 'myRank', 'role', 'guildRank'], '') || '');
  const canManage = guild.canManage === true || guild.isLeader === true || guild.leader === me.id ||
    ['leader', 'officer'].includes(rank.toLowerCase()) || me.guild?.rank === 'Leader' || me.guild?.rank === 'Officer';
  const hall = data.hall || null;
  const styles = styleOptions(data.styles);
  const regionsFlat = regions.length ? regions : normalizeRegions(data.regions);

  slot.append(card(
    h('div', { class: 'social-head' },
      h('h3', { style: { margin: 0 } }, `${guild.name || 'Guild'}${guild.tag ? ` [${guild.tag}]` : ''}`),
      badge(`Guild credits: ${fmtNum(guild.credits || 0)}`, 'gold'),
      canManage ? badge('You can manage the hall', 'green') : badge('Member view'),
    ),
    sub('Guild halls are a shared home for your guild. Only the guild leader or an officer can found or upgrade the hall.'),
  ));

  if (!hall) {
    const nameIn = textInput({ maxlength: '50', placeholder: 'Example: The Gilded Hearth', value: `${guild.name || 'Guild'} Hall` });
    const pickers = continentRegionPickers(regionsFlat, CONTINENTS[0].id);
    const styleSel = h('select', { 'aria-label': 'Hall style' }, ...styles.map((s) => h('option', { value: s.id }, s.name)));
    slot.append(card(
      h('h3', {}, 'Found your guild hall'),
      sub('Costs 15,000 Crowns from the founder. Pick a continent, a region and a style.'),
      regionsFlat.length ? null : sub('Region list is not available. Check the World map for region names.'),
      h('div', { class: 'social-form' },
        field('Hall name', nameIn),
        h('div', { class: 'social-form-row' },
          field('Continent', pickers.continentSel),
          field('Region', pickers.regionSel),
        ),
        field('Style', styleSel),
        h('div', { class: 'social-actions' },
          h('button', {
            class: 'btn gold sm', type: 'button', disabled: !canManage,
            onclick: (e) => {
              const name = nameIn.value.trim();
              const regionId = pickers.regionSel.value;
              if (name.length < 3) return toast('Enter a hall name with at least 3 characters.', 'error');
              if (!regionId) return toast('Pick a region for the guild hall.', 'error');
              runAction(ctx, e.currentTarget, '/api/world/guildhall/found', {
                name, continentId: pickers.continentSel.value, regionId, style: styleSel.value,
              }, 'Guild hall founded.');
            },
          }, canManage ? 'Found guild hall · 15,000 Crowns' : 'Leader or officer needed'),
        ),
      ),
    ));
    return;
  }

  const continentName = pick(hall, ['continentName', 'continent_name'], '');
  const regionName = pick(hall, ['regionName', 'region_name'], '');
  const level = Number(pick(hall, ['level'], 1)) || 1;
  const upgradeCost = pick(hall, ['upgradeCost', 'nextCost'], pick(data, ['upgradeCost'], 10000 * level));
  const foundAt = pick(hall, ['founded', 'created', 'foundedAt']);
  const levels = asArray(data.levels);
  slot.append(card(
    h('h3', {}, hall.name || `${guild.name} Hall`),
    h('div', { class: 'social-head' },
      badge(`Level ${fmtNum(level)}`),
      badge(pick(hall, ['styleName', 'style'], '')),
      badge(`${continentName || 'Unknown continent'}${regionName ? ` · ${regionName}` : ''}`),
      hall.visitors !== undefined ? badge(`${fmtNum(hall.visitors)} visitors`) : null,
    ),
    foundAt ? sub(`Founded ${timeText(foundAt)}`) : null,
    h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Members can gather here, show trophies, plan airship trips and work on guild projects.'),
    canManage ? h('div', { class: 'social-actions' },
      h('button', {
        class: 'btn gold sm', type: 'button',
        onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/guildhall/upgrade', {}, 'Guild hall upgraded.'),
      }, `Upgrade hall${upgradeCost !== undefined ? ` · ${fmtNum(upgradeCost)} Crowns` : ''}`),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild page'),
    ) : h('div', { class: 'social-actions' },
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild page'),
    ),
  ));

  if (levels.length) {
    slot.append(card(
      h('h3', {}, 'Hall levels'),
      h('div', { class: 'social-list' }, ...levels.map((l) => {
        const lvl = Number(pick(l, ['level', 'lvl'], 0)) || 0;
        const cost = pick(l, ['cost', 'price']);
        return h('div', { class: 'social-item' },
          h('div', { class: 'social-head' },
            badge(`Level ${fmtNum(lvl)}`, lvl <= level ? 'green' : ''),
            pick(l, ['name', 'title'], '') ? h('span', {}, pick(l, ['name', 'title'])) : null,
            cost !== undefined ? badge(`${fmtNum(cost)} Crowns`) : null,
            pick(l, ['bonus', 'desc'], '') ? sub(pick(l, ['bonus', 'desc'])) : null,
          ),
        );
      })),
    ));
  }
}

/* ---------------------------------------------------------------- Airship */
function normalizeRoutes(routes) {
  const out = [];
  const add = (r) => {
    if (!r) return;
    if (Array.isArray(r.routes)) {
      for (const child of r.routes) add({ continentId: r.continentId ?? r.id, continentName: r.continentName ?? r.name, ...child });
      return;
    }
    out.push({
      ...r,
      _id: pick(r, ['id', 'key', 'routeId', 'route_id']),
      _duration: Number(pick(r, ['duration', 'durationSec', 'seconds', 'time', 'minutes'], 60)) || 60,
      _cost: Number(pick(r, ['cost', 'price', 'gold'], 0)) || 0,
    });
  };
  if (Array.isArray(routes)) for (const r of routes) add(r);
  else if (routes && typeof routes === 'object') {
    for (const [cid, list] of Object.entries(routes)) {
      if (Array.isArray(list)) for (const r of list) add({ continentId: cid, ...r });
      else add(list);
    }
  }
  return out;
}

function drawAirship(slot, data, ctx) {
  const guild = data.guild || null;
  if (data.guild === null || guild === null) {
    slot.append(card(
      h('h3', {}, 'Airship Expeditions'),
      emptyBox('You are not in a guild. Join a guild to send the airship on expeditions.'),
      h('div', { class: 'social-actions' },
        h('button', { class: 'btn gold sm', type: 'button', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild page'),
      ),
    ));
    return;
  }

  const routes = normalizeRoutes(data.routes);
  const active = (Array.isArray(data.active) ? data.active : (data.active && typeof data.active === 'object' ? [data.active] : [])).filter(Boolean);
  const history = asArray(data.history);

  slot.append(card(
    h('h3', {}, 'Airship Expeditions'),
    sub('Send the guild airship across Valenmark, Isenreach and Qadresh. Longer routes take longer and bring better loot. Any guild member can claim a finished expedition.'),
    guild ? sub(`Guild: ${guild.name || ''}${guild.tag ? ` [${guild.tag}]` : ''} · Credits: ${fmtNum(guild.credits || 0)}`) : null,
  ));

  if (active.length) {
    slot.append(card(
      h('h3', {}, `In the air (${fmtNum(active.length)})`),
      h('div', { class: 'social-list' }, ...active.map((a) => {
        const id = pick(a, ['id', 'expeditionId', 'expedition_id']);
        const ends = Number(pick(a, ['ends', 'endsAt', 'returnAt', 'finishAt', 'endAt'], 0)) || 0;
        const ready = ends <= Date.now();
        const claimBtn = h('button', {
          class: 'btn gold sm', type: 'button', disabled: !ready,
          onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/expeditions/claim', { id }, 'Airship expedition claimed.'),
        }, ready ? 'Claim expedition' : 'Sailing…');
        const countdown = h('span', { class: 'small muted' });
        if (!ready) {
          countdown.textContent = `Returns in ${secondsLeft(ends)}`;
          const timer = setInterval(() => {
            if (!countdown.isConnected) return clearInterval(timer);
            if (Date.now() >= ends) {
              clearInterval(timer);
              countdown.textContent = 'Back in port.';
              claimBtn.disabled = false;
              claimBtn.textContent = 'Claim expedition';
            } else {
              countdown.textContent = `Returns in ${secondsLeft(ends)}`;
            }
          }, 1000);
        }
        return h('div', { class: 'social-item' },
          h('div', { class: 'social-head' },
            h('b', {}, pick(a, ['name', 'routeName', 'label'], 'Airship route')),
            badge(pick(a, ['continentName', 'continent'], ''), 'gold'),
            countdown,
          ),
          h('div', { class: 'social-actions' }, claimBtn),
        );
      })),
    ));
  }

  slot.append(card(
    h('h3', {}, `Routes (${fmtNum(routes.length)})`),
    routes.length ? h('div', { class: 'wp-grid' }, ...routes.map((r) => {
      const duration = r._duration;
      const cost = r._cost;
      const continentName = pick(r, ['continentName', 'continent'], r.continentId || '');
      return h('div', { class: 'social-item' },
        h('div', { class: 'social-head' },
          h('b', {}, pick(r, ['name', 'label', 'routeName'], 'Airship route')),
          badge(continentName, 'gold'),
          badge(durationText(duration)),
          cost ? badge(`${fmtNum(cost)} Crowns`) : badge('No fee'),
        ),
        r.desc || r.rewardText || r.rewards ? h('p', { class: 'small muted', style: { margin: '4px 0' } }, pick(r, ['desc', 'rewardText', 'rewards'], '')) : null,
        r.regionName ? sub(`Region: ${r.regionName}`) : null,
        h('div', { class: 'social-actions' },
          h('button', {
            class: 'btn gold sm', type: 'button', disabled: r.canLaunch === false,
            onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/expeditions/launch', { routeId: r._id, id: r._id }, 'Airship launched.'),
          }, r.canLaunch === false ? 'Not available' : 'Launch airship'),
        ),
      );
    })) : emptyBox('No airship routes are open right now.'),
  ));

  if (history.length) {
    slot.append(card(
      h('h3', {}, 'Recent expeditions'),
      h('div', { class: 'social-list' }, ...history.slice(0, 10).map((ex) => h('div', { class: 'social-item' },
        h('div', { class: 'social-head' },
          h('b', {}, pick(ex, ['name', 'routeName', 'label'], 'Expedition')),
          badge(pick(ex, ['status'], 'done'), pick(ex, ['status'], '') === 'claimed' ? 'green' : 'gold'),
          ex.ends ? badge(timeText(ex.ends)) : null,
        ),
        ex.loot || ex.rewardText || ex.lootText ? sub(pick(ex, ['loot', 'rewardText', 'lootText'], '')) : null,
      ))),
    ));
  }
}

/* -------------------------------------------------------------- Guild Wars */
function fightsForContinent(c, data, cid) {
  let v = pick(c, ['fightsToday', 'fights_today', 'fightsLeft', 'fights_left', 'usedToday']);
  if (v && typeof v === 'object') v = pick(v, ['used', 'count', 'fights', 'left']);
  if (v === undefined || v === null) {
    const top = data.fightsToday;
    if (typeof top === 'number') return top;
    if (top && typeof top === 'object') {
      v = top[cid] ?? top[c.id];
      if (v && typeof v === 'object') v = pick(v, ['used', 'count', 'fights', 'left']);
    }
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function drawGuildWar(slot, data, ctx) {
  const myGuild = data.myGuild || null;
  const continents = asArray(data.continents);
  slot.append(card(
    h('div', { class: 'social-head' },
      h('h3', { style: { margin: 0 } }, 'Guild Wars'),
      data.week ? badge(`Week ${data.week}`, 'gold') : null,
      myGuild ? badge(`${myGuild.name || 'Your guild'}${myGuild.tag ? ` [${myGuild.tag}]` : ''}`, 'green') : badge('No guild'),
    ),
    sub('Guilds fight for influence in each continent. Each member can fight up to 3 times per day for a continent. The guild on top holds control for the week.'),
  ));

  if (!myGuild) {
    slot.append(card(
      emptyBox('Join a guild to fight in Guild Wars.'),
      h('div', { class: 'social-actions' },
        h('button', { class: 'btn gold sm', type: 'button', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild page'),
      ),
    ));
  }

  if (!continents.length) {
    slot.append(card(emptyBox('No guild war fronts are open right now.')));
    return;
  }

  slot.append(h('div', { class: 'wp-grid' }, ...continents.map((c) => {
    const cid = pick(c, ['id', 'continentId', 'key'], '');
    const board = asArray(c.board || c.leaderboard || c.guilds);
    const controller = c.controller;
    const controllerName = controller && typeof controller === 'object'
      ? pick(controller, ['name', 'guildName', 'label'], pick(controller, ['tag'], 'Unclaimed'))
      : (controller || 'Unclaimed');
    const fights = fightsForContinent(c, data, cid);
    const canFight = !!myGuild && c.canFight !== false;
    return card(
      h('div', { class: 'social-head' },
        h('b', { style: { fontSize: '15px' } }, pick(c, ['name', 'continentName'], cid)),
        badge(`Held by: ${controllerName}`, 'gold'),
        fights !== null ? badge(`Fights today: ${fmtNum(fights)}`) : null,
      ),
      board.length ? h('div', { class: 'social-board' },
        h('div', { class: 'social-board-head' }, h('span', {}, '#'), h('span', {}, 'Guild'), h('span', {}, 'Points')),
        ...board.map((row, i) => h('div', { class: `social-board-row${row.mine ? ' mine' : ''}` },
          h('span', {}, fmtNum(pick(row, ['rank'], i + 1))),
          h('span', {}, `${pick(row, ['name', 'guildName', 'guild'], 'Guild')}${row.tag ? ` [${row.tag}]` : ''}`, row.mine ? badge('You', 'gold') : null),
          h('span', {}, fmtNum(pick(row, ['points', 'score'], 0))),
        )),
      ) : emptyBox('No guild has scored here yet.'),
      h('div', { class: 'social-actions' },
        h('button', {
          class: 'btn gold sm', type: 'button', disabled: !canFight,
          onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/guildwar/fight', { continentId: cid }, `Battle fought for ${pick(c, ['name', 'continentName'], cid)}.`),
        }, !myGuild ? 'Join a guild to fight' : `Fight for ${pick(c, ['name', 'continentName'], cid)}`),
      ),
    );
  })));
}

/* ---------------------------------------------------------- Guild Projects */
function drawProjects(slot, data, ctx) {
  const guild = data.guild || null;
  if (data.guild === null || guild === null) {
    slot.append(card(
      h('h3', {}, 'Guild Projects'),
      emptyBox('You are not in a guild. Join a guild to work on shared projects.'),
      h('div', { class: 'social-actions' },
        h('button', { class: 'btn gold sm', type: 'button', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild page'),
      ),
    ));
    return;
  }
  const projects = asArray(data.projects);

  slot.append(card(
    h('div', { class: 'social-head' },
      h('h3', { style: { margin: 0 } }, 'Guild Projects'),
      guild ? badge(`${guild.name || 'Guild'} · ${fmtNum(guild.credits || 0)} credits`, 'gold') : null,
    ),
    sub('Work with your guild to build grand projects. Work adds 25 progress once a minute. Crowns add 1 progress for every 4 Crowns, with a minimum gift of 100 Crowns. Each completed stage has a reward for every member who claims it.'),
  ));

  if (!projects.length) {
    slot.append(card(emptyBox('No guild projects are available yet.')));
    return;
  }

  slot.append(h('div', { class: 'wp-grid' }, ...projects.map((p) => {
    const key = pick(p, ['key', 'id', 'projectKey']);
    const name = pick(p, ['name', 'title'], key);
    const progress = Number(p.progress || 0) || 0;
    const goal = Number(pick(p, ['nextGoal', 'goal', 'target'], 1)) || 1;
    const stage = Number(pick(p, ['stage'], 0)) || 0;
    const stageDoneRaw = pick(p, ['stageDone', 'completedStages', 'stage'], 0);
    const stageDone = typeof stageDoneRaw === 'boolean' ? stage : (Number(stageDoneRaw) || 0);
    const claimedStage = Number(pick(p, ['claimedStage', 'claimed_stage'], 0)) || 0;
    const maxStage = Number(pick(p, ['maxStage', 'totalStages', 'stagesCount', 'stages'], 5)) || 5;
    const workReadyMs = Number(pick(p, ['workReadyMs', 'workReady', 'cooldownMs'], 0)) || 0;
    const canWork = p.canWork !== false && workReadyMs <= 0;
    const canClaim = p.canClaim === true || stageDone > claimedStage;

    const workBtn = h('button', {
      class: 'btn gold sm', type: 'button', disabled: !canWork,
      onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/projects/contribute', { key, kind: 'work' }, 'You added 25 progress to the project.'),
    }, canWork ? 'Work (+25)' : 'Crew resting');
    if (!canWork && workReadyMs > 0) {
      const ends = Date.now() + workReadyMs;
      workBtn.textContent = `Ready in ${secondsLeft(ends)}`;
      const timer = setInterval(() => {
        if (!workBtn.isConnected) return clearInterval(timer);
        if (Date.now() >= ends) {
          clearInterval(timer);
          workBtn.disabled = false;
          workBtn.textContent = 'Work (+25)';
        } else {
          workBtn.textContent = `Ready in ${secondsLeft(ends)}`;
        }
      }, 1000);
    }

    const crowns = numberInput({ min: '100', step: '100', value: '100', 'aria-label': 'Crowns to donate' });

    return card(
      h('div', { class: 'social-head' },
        h('b', { style: { fontSize: '15px' } }, name),
        badge(`Stage ${fmtNum(Math.min(stage + 1, maxStage))} / ${fmtNum(maxStage)}`, 'gold'),
        canClaim ? badge('Reward ready', 'green') : null,
      ),
      p.desc || p.description ? h('p', { class: 'small muted' }, pick(p, ['desc', 'description'], '')) : null,
      h('div', { class: 'bar-label' }, h('span', {}, 'Progress'), h('span', {}, `${fmtNum(progress)} / ${fmtNum(goal)}`)),
      bar(progress, goal, 'exp'),
      h('div', { class: 'small muted', style: { margin: '6px 0' } },
        `Completed stages: ${fmtNum(stageDone)}${claimedStage ? ` · Rewards claimed through stage ${fmtNum(claimedStage)}` : ''}`,
      ),
      p.reward ? sub(`Stage reward: ${typeof p.reward === 'string' ? p.reward : JSON.stringify(p.reward)}`) : null,
      h('div', { class: 'social-actions' }, workBtn, canClaim ? h('button', {
        class: 'btn gold sm', type: 'button',
        onclick: (e) => runAction(ctx, e.currentTarget, '/api/world/projects/claim', { key }, 'Project stage reward claimed.'),
      }, `Claim stage ${fmtNum(stageDone)} reward`) : null),
      h('div', { class: 'social-form-row' },
        field('Donate Crowns', crowns),
        h('button', {
          class: 'btn sm', type: 'button',
          onclick: (e) => {
            const amount = Math.max(100, parseInt(crowns.value, 10) || 100);
            runAction(ctx, e.currentTarget, '/api/world/projects/contribute', { key, kind: 'crowns', amount }, `Donated ${fmtNum(amount)} Crowns.`);
          },
        }, 'Donate Crowns'),
      ),
    );
  })));
}

/* --------------------------------------------------------------- Rankings */
function normalizeBoard(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  return asArray(value.entries || value.leaderboard || value.board || value.rows);
}

function drawRankings(slot, data, ctx) {
  const classGroups = Array.isArray(data.byClass)
    ? data.byClass
    : Object.entries(data.byClass || {}).map(([className, entries]) => ({ className, entries: asArray(entries) }));
  const areaGroups = Array.isArray(data.byArea)
    ? data.byArea
    : Object.entries(data.byArea || {}).map(([areaId, entries]) => ({ areaId, name: areaId, entries: asArray(entries) }));
  const tower = normalizeBoard(data.tower);
  const explore = normalizeBoard(data.explore);
  const me = ctx.user?.username;
  const views = [['class', 'By Class'], ['area', 'By Area'], ['tower', 'Endless Tower'], ['explore', 'Exploration']];

  const body = h('div', { class: 'social-rank-body' });
  const draw = () => {
    clear(body);
    if (rankView === 'class') {
      const classes = classGroups.slice().sort((a, b) => String(a.className).localeCompare(String(b.className)));
      if (!classes.length) { body.append(emptyBox('No class rankings yet.')); return; }
      if (!rankPick || !classes.some((c) => c.className === rankPick)) rankPick = classes[0].className;
      const current = classes.find((c) => c.className === rankPick);
      const sel = h('select', { 'aria-label': 'Class', onchange: (e) => { rankPick = e.target.value; draw(); } },
        ...classes.map((c) => h('option', { value: c.className, selected: c.className === rankPick }, c.className)),
      );
      body.append(
        h('div', { class: 'social-form-row' }, field('Class', sel)),
        table(['#', 'Player', 'Level', 'Kills', 'Experience'],
          asArray(current?.entries).map((r, i) => [
            fmtNum(i + 1), nameLink(pick(r, ['username', 'name'], 'Player')),
            fmtNum(pick(r, ['level'], 0)), fmtNum(pick(r, ['kills'], 0)), fmtNum(pick(r, ['exp'], 0)),
          ]), pick(current, ['className'], 'Class'), me),
      );
    } else if (rankView === 'area') {
      const areas = areaGroups.slice();
      if (!areas.length) { body.append(emptyBox('No area rankings yet.')); return; }
      if (!rankPick || !areas.some((a) => String(pick(a, ['areaId', 'id', 'name'])) === rankPick)) {
        rankPick = String(pick(areas[0], ['areaId', 'id', 'name']));
      }
      const current = areas.find((a) => String(pick(a, ['areaId', 'id', 'name'])) === rankPick) || areas[0];
      const sel = h('select', { 'aria-label': 'Area', onchange: (e) => { rankPick = e.target.value; draw(); } },
        ...areas.map((a) => {
          const id = String(pick(a, ['areaId', 'id', 'name']));
          return h('option', { value: id, selected: id === rankPick }, pick(a, ['name', 'areaName'], `Area ${id}`));
        }),
      );
      body.append(
        h('div', { class: 'social-form-row' }, field('Area', sel)),
        table(['#', 'Player', 'Kills'],
          asArray(current?.entries).map((r, i) => [
            fmtNum(i + 1), nameLink(pick(r, ['username', 'name'], 'Player')), fmtNum(pick(r, ['kills'], 0)),
          ]), pick(current, ['name', 'areaName'], 'Area'), me),
      );
    } else if (rankView === 'tower') {
      body.append(table(['#', 'Player', 'Level', 'Best Floor'],
        tower.map((r, i) => [
          fmtNum(pick(r, ['rank'], i + 1)), nameLink(pick(r, ['username', 'name'], 'Player')),
          fmtNum(pick(r, ['level'], 0)), fmtNum(pick(r, ['best', 'bestFloor', 'floor', 'best_floor'], 0)),
        ]), 'Endless Tower', me));
    } else {
      body.append(table(['#', 'Player', 'Exploration'],
        explore.map((r, i) => [
          fmtNum(pick(r, ['rank'], i + 1)), nameLink(pick(r, ['username', 'name'], 'Player')),
          `${fmtNum(pick(r, ['explorePct', 'pct', 'explore_pct', 'percent', 'score'], 0))}%`,
        ]), 'Exploration', me));
    }
  };

  const subTabs = h('div', { class: 'wp-tabs social-subtabs' }, ...views.map(([key, label]) => h('button', {
    class: `wp-tab${rankView === key ? ' on' : ''}`, type: 'button',
    onclick: () => { rankView = key; rankPick = ''; paintTabs(); draw(); },
  }, label)));

  const paintTabs = () => {
    [...subTabs.children].forEach((b, i) => b.classList.toggle('on', views[i][0] === rankView));
  };

  slot.append(card(
    h('h3', {}, 'Rankings'),
    sub('Top players by class, area, Endless Tower depth and exploration.'),
    subTabs,
    body,
  ));
  draw();
}

function table(headers, rows, caption, me) {
  return h('div', { class: 'social-table-wrap' },
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ...headers.map((label) => h('th', {}, label)))),
      h('tbody', {}, rows.length ? rows.map((cells) => {
        const isMe = cells.some((c) => c && c.textContent && c.textContent.trim() === me);
        return h('tr', { style: isMe ? { background: 'rgba(216, 180, 90, 0.08)' } : undefined },
          ...cells.map((c) => h('td', {}, c)));
      }) : h('tr', {}, h('td', { colspan: String(headers.length), class: 'muted' }, 'No one on this ranking yet.'))),
    ),
  );
}
