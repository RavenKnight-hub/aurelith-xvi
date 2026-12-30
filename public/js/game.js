import { api } from './api.js';
import { h, clear, fmtMoney, fmtNum, toast, ask, bar, nightNotice } from './ui.js'
import { openProfile, nameLink } from './profile.js'
import { renderPassive } from './passive.js';
import { renderMarket, renderShop, renderTemple, openGilShop } from './economy.js';
import { renderGuild, renderRankings, renderSettings } from './social.js';
import { renderTravel, renderDungeon, renderCasino, renderPets, renderMounts } from './adventure.js';
import { renderParty, renderRaids, renderTrials } from './raids.js';
import { renderCompany } from './company.js';
import { renderFates } from './fates.js';
import { renderRelic } from './relic.js';
import { renderProfessions } from './professions.js';
import { renderDutyFinder } from './dutyfinder.js';
import { renderStory } from './story.js';
import { renderTitles } from './titles.js';
import { renderMail } from './mail.js';
import { renderTickets } from './tickets.js';
import { renderWorld, renderTower, renderClassStory } from './world.js';
import { renderHunts } from './hunts.js';
import { renderStickers } from './stickers.js';
import { renderRetainers } from './retainers.js';
import { renderCards } from './cards.js';
import { renderRacing } from './racing.js';
import { renderDummy } from './dummy.js';
import { renderExtraction } from './extraction.js';
import { renderExploration } from './exploration.js';
import { renderLoadouts } from './loadouts.js';
import { renderPvp } from './pvp.js';
import { renderEvents } from './events.js';
import { renderCooking } from './cooking.js';
import { renderFishing } from './fishing.js';
import { renderGuildProjects } from './guildprojects.js';
import { renderPetBattles } from './petbattles.js';
import { renderHall } from './hall.js';

const SLOTS = [
  ['weapon', 'Main Hand'], ['shield', 'Off Hand'], ['helmet', 'Head'], ['body', 'Body'],
  ['gauntlets', 'Hands'], ['legs', 'Legs'], ['boots', 'Feet'], ['cape', 'Cloak'],
  ['earring', 'Ears'], ['amulet', 'Neck'], ['bracelet', 'Wrists'], ['ring', 'Ring'],
];

const PAGES = [
  ['world', 'World Map'], ['battle', 'Battle'], ['tower', 'Endless Tower'], ['classstory', 'Class Saga'], ['bosses', 'Bosses'], ['passive', 'Passive Tree'], ['party', 'Party'], ['dutyfinder', 'Duty Finder'], ['raids', 'Raids'], ['trials', 'Trials'],
  ['fates', 'FATEs'], ['hunts', 'Daily Hunts'], ['stickers', 'Sticker Book'], ['retainers', 'Retainers'],
  ['cards', 'Card Game'], ['racing', 'Mount Racing'], ['dummy', 'Training Dummy'], ['extraction', 'Extraction'],
  ['exploration', 'Exploration Zone'], ['pvp', 'PvP Battlefield'], ['loadouts', 'Loadouts'], ['events', 'Events'],
  ['relic', 'Relic Weapon'], ['professions', 'Professions'], ['cooking', 'Cooking'], ['fishing', 'Fishing'], ['travel', 'Travel'],
  ['inventory', 'Inventory'], ['market', 'Market'], ['shop', 'Shop'], ['quests', 'Quests'], ['story', 'Story'], ['mail', 'Mail'], ['tickets', 'Support Tickets'], ['titles', 'Titles'],
  ['guild', 'Guild'], ['guildprojects', 'Guild Upgrades'], ['hall', 'Home & Hall'], ['company', 'Grand Company'], ['temple', 'Spiritstone Temple'], ['dungeon', 'Dungeon'], ['pets', 'Pets'], ['petbattles', 'Pet Battles'], ['mounts', 'Mounts'],
  ['casino', 'Casino'], ['rankings', 'Rankings'], ['news', 'Updates'], ['stafflog', 'Staff History'], ['settings', 'Settings'],
  ['log', 'Log'], ['help', 'Help'],
];

const GEM_LABEL = [['diamond', 'Starstones'], ['sapphire', 'Skystones'], ['ruby', 'Emberstones'], ['emerald', 'Verdstones'], ['opal', 'Miststones']];

let state = null;
let page = 'battle';
let selectedMob = null;
let invTab = 'all';
let battleLines = [];
let lastResult = null;
let busy = false;
let auto = { on: false, left: 0, timer: null, nextAt: 0 };
let attackAt = 0;
const ATTACK_GAP = 2000;
const AUTO_GAP = 6000;
const AUTO_FIGHTS = 5;
function attackGap() {
  return state.user && state.user.qol && state.user.qol.perks && state.user.qol.perks.attack ? 1000 : ATTACK_GAP;
}
function autoGap() {
  return state.user && state.user.qol && state.user.qol.perks && state.user.qol.perks.auto ? 3000 : AUTO_GAP;
}
let chatChannel = 'shout';
const chatSystem = [];
let chatTab = 'chat';
let chatBuilt = false;
let chatChanSelect = null;
let chatCompanyState = null;
let chatMessages = [];
let clockTimer = null;
let bossTimer = null;
let chatTimer = null;
let noticeTimer = null;
let noticesReady = false;
let lastMailNoticeId = 0;
let lastSupportNoticeId = 0;
let bossBusy = false;
let bossLines = [];
const LIVE_NIGHT_PAGES = new Set(['battle', 'bosses', 'fates', 'dungeon', 'raids', 'trials', 'dutyfinder']);

const $ = (sel) => document.querySelector(sel);
const ctx = {
  get state() { return state; },
  get user() { return state.user; },
  api, go, refresh: fetchState, setState, toast, ask, h, bar, money: fmtMoney, num: fmtNum,
};

function currentLayout() {
  const settings = state?.user?.settings || {};
  if (['default', 'wide', 'crystal', 'shadow'].includes(settings.layout)) return settings.layout;
  return settings.wide ? 'wide' : 'default';
}

function applyTheme() {
  const theme = state?.user?.settings?.theme || 'ember';
  const layout = currentLayout();
  document.body.dataset.theme = theme;
  document.body.dataset.layout = layout;
  document.body.dataset.wide = layout !== 'default' ? '1' : '0';
}

function go(next) {
  page = PAGES.some(p => p[0] === next) ? next : 'battle';
  history.replaceState(null, '', `#${page}`);
  renderPage();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function noteNotices(s) {
  if (!s) return;
  const mail = s.mailNotice || null;
  const support = s.supportNotice || null;
  const mailId = Number(mail && mail.id) || 0;
  const supportId = Number(support && support.id) || 0;
  if (noticesReady) {
    if (mail && mailId > lastMailNoticeId) {
      toast(`New mail from ${mail.senderName}: ${mail.subject}`, 'good');
    }
    if (support && supportId > lastSupportNoticeId) {
      toast(`Support replied to ticket #${support.ticketId}: ${support.subject}`, 'info');
    }
    if (mailId > lastMailNoticeId) lastMailNoticeId = mailId;
    if (supportId > lastSupportNoticeId) lastSupportNoticeId = supportId;
  } else {
    noticesReady = true;
    lastMailNoticeId = mailId;
    lastSupportNoticeId = supportId;
  }
}

async function pollNotices() {
  try {
    const n = await api('/api/notices');
    if (!state) return;
    const countChanged = state.mailUnread !== n.mailUnread || state.supportTickets !== n.supportTickets;
    state.mailUnread = n.mailUnread;
    state.supportTickets = n.supportTickets;
    state.mailNotice = n.mailNotice;
    state.supportNotice = n.supportNotice;
    noteNotices(n);
    if (countChanged) renderSidebar();
  } catch { /* ignore */ }
}

function setState(next) {
  if (!next) return;
  state = next;
  noteNotices(next);
  applyTheme();
  renderStatbar();
  renderSidebar();
  renderEquip();
  renderPage();
  if (chatBuilt) syncChatChannels();
  if (chatBuilt && chatTab === 'loot') paintChat();
}

async function fetchState() {
  state = await api('/api/state');
  noteNotices(state);
  applyTheme();
  renderStatbar();
  renderSidebar();
  renderEquip();
  renderPage();
  if (chatBuilt) syncChatChannels();
  if (chatBuilt && chatTab === 'loot') paintChat();
}

// ---------- top stat strip -------------------------------------------------
const isRavenKnight = () => !!(state && state.user && String(state.user.username || '').toLowerCase() === 'ravenknight');

function line(label, value, cls = '') {
  return h('div', { class: `statline ${cls}` },
    h('span', { class: 'l' }, `${label}: `), h('b', {}, value));
}

function renderStatbar() {
  const u = state.user;
  const box = clear($('#statbar'));
  const expPct = u.expNeeded ? Math.floor((u.exp / u.expNeeded) * 100) : 0;
  const guildPct = u.guild ? Math.floor((u.guild.exp / (u.guild.level * 1000)) * 100) : 0;
  const gemsBy = u.gemsBy || {};

  box.append(
    h('div', { class: 'statcol' },
      line('Name', u.username),
      line('Class', u.className || 'Gladiator'),
      u.title ? h('div', { class: 'statline' }, h('span', { class: 'l' }, 'Title: '),
        u.titleInfo ? titleSpan(u.titleInfo) : h('b', {}, u.title)) : null,
      line('Level', fmtNum(u.level)),
      line('Exp', `${expPct}%`),
      line('Guild Rank', u.guild ? `${u.guild.level} (${guildPct}%)` : 'None'),
      line('Company Rank', u.company ? `${u.company.rankName} (${fmtNum(u.company.seals)})` : 'None'),
      line('Familiar Rank', u.pet ? `${u.pet.name} · level ${u.pet.level}` : 'None'),
      h('div', { class: 'statline' }, h('span', { class: 'l' }, 'Mount: '),
        u.mount ? h('b', { class: u.mount.celestial ? 'mount-celestial' : '' }, u.mount.celestial ? `✦ ${u.mount.name} ✦` : u.mount.name) : h('b', {}, 'None')),
    ),
    h('div', { class: 'statcol' },
      line('Crowns', fmtMoney(u.gold)),
      line('Delve Marks', fmtNum(u.dp)),
      line('Spiritstone', fmtNum(u.jade)),
      line('Gil', fmtNum(u.tokens)),
      line('Gem Splinters', fmtNum(u.frags || 0)),
      line('Raid Tokens', fmtNum(u.rtokens || 0)),
    ),
    h('div', { class: 'statcol' },
      ...GEM_LABEL.map(([k, label]) => line(label, fmtNum(gemsBy[k] || 0))),
    ),
    h('div', { class: 'statcol' },
      line('Vigor', fmtNum(u.stats.healthMax)),
      line('Might', fmtNum(u.stats.attack)),
      line('Ward', fmtNum(u.stats.defence)),
      line('Precision', fmtNum(u.stats.accuracy)),
      line('Fleetness', fmtNum(u.stats.evasion)),
    ),
    h('div', { class: 'statcol links' },
      h('div', {}, link(`Online: ${fmtNum(state.online)}`, openOnline), ' ', h('span', { class: 'sep' }, '|'), ' ',
        link('Problem?!', () => go('help'))),
      h('div', {}, link('Rankings', () => go('rankings')), h('span', { class: 'sep' }, '|'),
        ' ', link('Updates', () => go('news')), h('span', { class: 'sep' }, '|'), ' ', link('FAQ', () => go('help'))),
      h('div', {}, link('Chat Commands', () => go('help')), h('span', { class: 'sep' }, '|'),
        ' ', link('Rules', () => { location.href = '/terms.html'; })),
      h('div', {}, link('Wiki', () => { location.href = '/wiki.html'; }), h('span', { class: 'sep' }, '|'),
        ' ', link('Discord', () => window.open('https://discord.gg/VJAWwmK', '_blank', 'noopener'))),
      h('div', {}, link('Gil Shop', () => openGilShop(ctx)), h('span', { class: 'sep' }, '|'),
        ' ', link('Security', openSecurity), h('span', { class: 'sep' }, '|'), ' ', link('Logout', doLogout)),
      h('div', { class: 'layout-picker', title: 'Layouts' },
        h('span', { class: 'layout-title' }, 'Layouts: '),
        layoutSelect()),
      isRavenKnight() ? h('div', { class: 'layout-picker' }, link('The Everwatch Inquisition', openEverwatch)) : null,
    ),
  );
}

function layoutSelect() {
  const layout = currentLayout();
  const names = { default: 'Default layout on.', wide: 'Wide layout on.', crystal: 'Crystal layout on.', shadow: 'Shadow layout on.' };
  return h('select', {
    id: 'layoutSel', 'aria-label': 'Layouts', title: 'Layouts',
    onchange: async (e) => {
      const next = e.target.value;
      try {
        const r = await api('/api/settings', { layout: next });
        setState(r.state);
        toast(names[next] || 'Layout saved.', 'good');
      } catch (err) {
        e.target.value = layout;
        toast(err.message, 'error');
      }
    },
  },
    h('option', { value: 'default', selected: layout === 'default' }, 'Default'),
    h('option', { value: 'wide', selected: layout === 'wide' }, 'Wide'),
    h('option', { value: 'crystal', selected: layout === 'crystal' }, 'Crystal'),
    h('option', { value: 'shadow', selected: layout === 'shadow' }, 'Shadow'),
  );
}

function link(text, onclick) {
  return h('a', { onclick: (e) => { e.preventDefault(); onclick(); } }, text);
}

// ---------- titles & online players popup ---------------------------------
function titleStyle(info) {
  return info ? `--tc:${info.color};--tc2:${info.color2};color:${info.color}` : null;
}

function titleSpan(info, extra = '') {
  if (!info) return null;
  return h('span', {
    class: `${extra ? `${extra} ` : ''}title-name title-r-${info.rarity}${info.effect ? ' title-mythic' : ''}`.trim(),
    style: titleStyle(info),
    title: `${info.name} · ${info.rarityLabel || 'Title'}`,
  }, info.name);
}

function onlineColumn(name, items, emptyText) {
  return h('div', { class: 'online-col' },
    h('h4', {}, `${name} (${fmtNum(items.length)})`),
    h('div', { class: 'online-list' }, items.length ? items : h('div', { class: 'online-empty' }, emptyText)),
  );
}
function vipMark(p) {
  return p.vip ? h('span', { class: 'vip-badge', title: 'Astral ViP' }, h('span', { class: 'vip-crown' }, '\u265b'), ' ViP') : null;
}
async function openOnline() {
  const wrap = h('div', { class: 'online-wrap' });
  const listBox = h('div', { class: 'online-cols' }, h('div', { class: 'online-empty' }, 'Loading…'));
  const countEl = h('span', { class: 'online-count' });
  const close = () => {
    document.removeEventListener('keydown', onKey);
    wrap.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.append(
    h('div', { class: 'online-panel', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'online-head' },
        h('div', { class: 'online-title' }, 'Players Online ', countEl),
        h('button', { class: 'online-close', onclick: close }, '[Close]'),
      ),
      listBox,
    ),
  );
  document.body.append(wrap);
  try {
    const res = await api('/api/online');
    const players = res.players || [];
    const staff = players.filter(p => p.role);
    const guilded = players.filter(p => p.guild);
    countEl.textContent = `(${fmtNum(players.length)})`;

    const staffCol = onlineColumn('Staff', staff.map(p => h('div', { class: 'online-item' },
            h('span', { class: `or-role or-${p.role}` }, p.roleName), ' ', nameLink(p.username), ' ', vipMark(p),
    )), 'No staff online.');

    const guildCol = onlineColumn('Guild', guilded.map(p => h('div', { class: 'online-item' },
           h('span', { class: 'or-guild', title: p.guild.name }, `[${p.guild.tag || p.guild.name}]`), ' ', nameLink(p.username), ' ', vipMark(p),
    )), 'No guild members online.');

    // Staff appear in the Staff column only, so leave them out of the Players list.
    const playerCol = onlineColumn('Players', players.filter(p => !p.role).map(p => {
      const info = p.titleInfo;
      return h('div', { class: 'online-item', title: `Level ${p.level} ${p.className}` },
       nameLink(p.username), ' ', vipMark(p), ' ',
        info ? titleSpan(info, 'or-title') : h('span', { class: 'or-title or-default' }, 'Adventurer'),
      );
    }), 'No players online.');

    clear(listBox);
    listBox.append(staffCol, guildCol, playerCol);
  } catch (err) {
    clear(listBox);
    listBox.append(h('div', { class: 'online-empty' }, err.message || 'Could not load the online list.'));
  }
}

async function openEverwatch() {
  if (!isRavenKnight()) return;
  const wrap = h('div', { class: 'online-wrap' });
  const body = h('div', { class: 'everwatch-body' }, h('div', { class: 'online-empty' }, 'Type an exact player name to monitor their account and game activity.'));
  const input = h('input', { class: 'everwatch-input', type: 'text', maxlength: '30', placeholder: 'Player name', 'aria-label': 'Player name to monitor' });
  const close = () => {
    document.removeEventListener('keydown', onKey);
    wrap.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });

  const fmtWhen = (ms) => (ms ? new Date(Number(ms)).toLocaleString('en-GB', { hour12: false }) : '—');
  const val = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
  const pairGrid = (pairs) => h('div', { class: 'everwatch-kv' }, ...pairs.flatMap(([k, v]) => [h('span', {}, k), h('span', {}, val(v))]));
  const card = (title, pairs) => h('div', { class: 'everwatch-card' }, h('h4', {}, title), pairGrid(pairs));
  const section = (title, content) => h('div', { class: 'everwatch-section' }, h('h4', {}, title), content);
  const cell = (c) => (c && typeof c === 'object' && c.nodeType ? c : val(c));
  const table = (cols, rows, empty = 'No records.') => (rows.length
    ? h('div', { class: 'everwatch-table-wrap' }, h('table', { class: 'everwatch-table' },
      h('thead', {}, h('tr', {}, ...cols.map((c) => h('th', {}, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, cell(c))))))))
    : h('div', { class: 'everwatch-empty' }, empty));
  const humanize = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  const watchBar = h('div', { class: 'everwatch-pills' });
  const watchBody = h('div', { class: 'everwatch-watch-body' }, h('div', { class: 'online-empty' }, 'Loading watch list…'));
  function paintWatch(data) {
    clear(watchBar); clear(watchBody);
    const sum = data.summary || {};
    watchBar.append(
      h('span', { class: 'everwatch-pill' }, `Players on watch list: ${fmtNum(sum.players || 0)}`),
      h('span', { class: 'everwatch-pill' }, `Alerts: ${fmtNum(sum.alerts || 0)}`),
      h('span', { class: 'everwatch-pill' }, `High severity: ${fmtNum(sum.high || 0)}`),
      h('button', { class: 'btn sm', onclick: reloadWatch }, 'Refresh watch list'),
    );
    const rows = (data.entries || []).map((e) => [
      h('button', { class: 'everwatch-link', title: 'Monitor this player', onclick: () => { input.value = e.username; load(); } }, e.username),
      (e.alerts || []).map((a) => a.reason).join('; '),
      (e.alerts || []).map((a) => a.detail).filter(Boolean).join('; '),
      String(e.severity || 'low').toUpperCase(),
      fmtWhen(e.latest), fmtWhen(e.lastSeen),
      e.banned ? 'BANNED' : (e.role || 'player'),
    ]);
    watchBody.append(table(['Player', 'Reason', 'Details', 'Severity', 'Latest', 'Last seen', 'Status'], rows, 'No automatic alerts right now.'));
  }
  async function reloadWatch() {
    clear(watchBar); clear(watchBody);
    watchBar.append(h('span', { class: 'everwatch-pill' }, 'Loading watch list…'));
    try { paintWatch(await api('/api/everwatch/watchlist')); }
    catch (err) {
      clear(watchBar); clear(watchBody);
      watchBar.append(h('button', { class: 'btn sm', onclick: reloadWatch }, 'Retry watch list'));
      watchBody.append(h('div', { class: 'online-empty' }, err.message || 'Could not load the watch list.'));
    }
  }
  const watchSection = h('details', { class: 'everwatch-section everwatch-watch', open: true },
    h('summary', {}, 'Watch list'),
    watchBar,
    watchBody,
  );

  function paint(data) {
    const u = data.user || {};
    const snap = data.snapshot || {};
    const st = data.stats || {};
    const ch = data.char || {};
    const areaName = ((state.areas || []).find((a) => a.id === snap.areaId) || {}).name || `Area ${val(snap.areaId)}`;
    const areaPairs = [
      ['Username', u.username], ['User ID', u.id], ['Email', u.email], ['Staff role', u.role || 'player'],
      ['Verified', u.verified ? 'Yes' : 'No'], ['Banned', u.banned ? `Yes${u.ban_reason ? ` — ${u.ban_reason}` : ''}` : 'No'],
      ['Muted until', u.muted_until > Date.now() ? fmtWhen(u.muted_until) : 'No'], ['Created', fmtWhen(u.created)],
      ['Last seen', fmtWhen(u.last_seen)], ['IP address', u.ip || '—'], ['Referral code', u.ref_code || '—'],
      ['NPC account', u.npc ? 'Yes' : 'No'], ['Sessions', data.sessions ? `${fmtNum(data.sessions.count)} total · latest ${fmtWhen(data.sessions.latest)}` : '—'],
    ];
    const vitalPairs = [
      ['Class', snap.className || ch.class], ['Level', fmtNum(snap.level)], ['EXP', `${fmtNum(snap.exp)} / ${fmtNum(snap.expNeeded)}`],
      ['Area', areaName], ['Item level', fmtNum(snap.itemLevel)], ['Health', `${fmtNum(snap.healthNow)} / ${fmtNum(st.health || st.healthMax || 0)}`],
      ['Attack', fmtNum(st.attack)], ['Defence', fmtNum(st.defence)], ['Accuracy', fmtNum(st.accuracy)], ['Evasion', fmtNum(st.evasion)],
      ['Critical hit', fmtNum(st.criticalHit)], ['Determination', fmtNum(st.determination)], ['Skill speed', fmtNum(st.skillSpeed)],
      ['Title', snap.title || 'None'], ['Mount', snap.mount ? snap.mount.name : 'None'], ['Pet', snap.pet ? `${snap.pet.name} · lv ${fmtNum(snap.pet.level)}` : 'None'],
    ];
    const moneyPairs = [
      ['Crowns', fmtNum(snap.gold)], ['Spiritstone', fmtNum(snap.jade)], ['Gil', fmtNum(snap.tokens)], ['Raid Tokens', fmtNum(snap.rtokens)],
      ['Credits', fmtNum(snap.credits)], ['Delve Marks', fmtNum(snap.dp)], ['Gem Splinters', fmtNum(snap.frags)],
      ['Gems', Object.entries(snap.gemsBy || {}).map(([k, v]) => `${k}: ${fmtNum(v)}`).join(', ') || '—'],
      ['Grand Company', data.company ? `${data.company.name} · ${data.company.rankName} · ${fmtNum(data.company.seals)} seals` : 'None'],
      ['Company history', (data.gcRows || []).map((g) => `${g.company} (rank ${g.rank + 1}, ${fmtNum(g.seals)} seals)`).join('; ') || '—'],
    ];
    const progressPairs = [
      ['Kills', fmtNum(snap.kills)], ['Quests done', `${fmtNum(snap.questsDone)} / ${fmtNum(snap.questTotal)}`],
      ['Story done', `${fmtNum(snap.story ? snap.story.done : 0)} / ${fmtNum(snap.story ? snap.story.total : 0)}`],
      ['Guild', data.guild ? `[${data.guild.tag || ''}] ${data.guild.name}` : 'None'], ['Titles earned', fmtNum(data.titlesEarned)],
      ['Friends', data.socialProfile ? fmtNum(data.socialProfile.friendsCount) : '—'],
      ['Achievements', data.worldProfile ? `${fmtNum(data.worldProfile.achievementsClaimed)} claimed · ${fmtNum(data.worldProfile.achievementsPoints)} pts` : '—'],
      ['World metrics', Object.entries(data.worldMetrics || {}).map(([k, v]) => `${k}: ${fmtNum(v)}`).join(', ') || '—'],
      ['Chat messages', fmtNum(data.counts ? data.counts.chatMessages : 0)], ['Log lines', fmtNum(data.counts ? data.counts.logLines : 0)],
      ['Inventory rows', fmtNum(data.counts ? data.counts.inventoryRows : 0)], ['Mail', fmtNum(data.counts ? data.counts.mail : 0)],
      ['Reports', fmtNum(data.counts ? data.counts.reports : 0)],
    ];
    const boosts = Object.entries(snap.boosts || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(', ');

    const inventoryRows = (data.inventory || []).map((i) => [i.name, i.kind, i.qty, i.rarityName || i.rarity, i.upgrade, i.augment || 0, i.iLvl || '—', i.equipped ? 'Yes' : '', i.itemId]);
    const chatRows = (data.chat || []).map((c) => [fmtWhen(c.created), c.channel, c.message, c.target_name || (c.target ? `#${c.target}` : '—')]);
    const logRows = data.logs || [];
    const marketRows = (data.market || []).map((m) => [m.id, m.side, m.item_id, m.qty, fmtNum(m.price), fmtWhen(m.created), fmtWhen(m.expires)]);
    const orderRows = (data.buyOrders || []).map((b) => [b.item_id, b.qty, fmtNum(b.price), fmtWhen(b.created), fmtWhen(b.expires)]);
    const saleRows = (data.shopSales || []).map((s) => [s.seller === u.id ? 'Sold' : 'Bought', s.item_id, s.qty, fmtNum(s.price), fmtNum(s.total), fmtWhen(s.created)]);
    const commissionRows = (data.commissions || []).map((c) => [c.id, c.kind, c.label, c.qty, fmtNum(c.reward), c.status, fmtWhen(c.created)]);
    const mailRows = (data.mail || []).map((m) => [m.sender_name, m.recipient_name, m.subject, m.body, fmtNum(m.crowns), m.is_claimed ? 'Yes' : 'No', fmtWhen(m.created)]);
    const staffRows = (data.staffLog || []).map((s) => [fmtWhen(s.created), s.actor_name, s.action, s.target_name, s.detail]);
    const reportRows = (data.reports || []).map((r) => [fmtWhen(r.created), r.reporter_name || r.reporter, r.target_name, r.reason, r.message, r.done ? 'Done' : 'Open']);
    const recordRows = (data.recordCounts || []).map((r) => [humanize(r.table), fmtNum(r.count)]);
    const linked = data.linkedAccounts || { accounts: [], summary: {}, windowDays: 7, oftenThreshold: 3 };
    const linkedRows = (linked.accounts || []).map((a) => [
      a.username, (a.reasons || []).join(', '), a.sharedIp || '—',
      a.tradeCount ? `${fmtNum(a.tradeCount)} (${fmtNum(a.shopSales)} sales, ${fmtNum(a.commissions)} jobs)` : '0',
      fmtNum(a.tradeVolume), a.mailCount ? `${fmtNum(a.mailCount)} (${fmtNum(a.mailItems)} items)` : '0', fmtNum(a.mailCrowns),
      a.daysApart === null || a.daysApart === undefined ? '—' : `${fmtWhen(a.created)} (${a.daysApart} days)`,
      a.banned ? 'BANNED' : 'No', a.role || 'player', fmtWhen(a.lastSeen),
    ]);
    const ls = linked.summary || {};
    const linkedContent = h('div', {},
      h('div', { class: 'everwatch-pills' },
        h('span', { class: 'everwatch-pill' }, `Shared IP: ${fmtNum(ls.sharedIp || 0)}`),
        h('span', { class: 'everwatch-pill' }, `Trades often: ${fmtNum(ls.tradesOften || 0)}`),
        h('span', { class: 'everwatch-pill' }, `Mails often: ${fmtNum(ls.mailsOften || 0)}`),
        h('span', { class: 'everwatch-pill' }, `Created close: ${fmtNum(ls.createdClose || 0)}`),
        h('span', { class: 'everwatch-pill' }, `Total linked: ${fmtNum(ls.total || 0)}`),
      ),
      h('div', { class: 'everwatch-note' }, `Created close means within ${fmtNum(linked.windowDays || 7)} days. Often means ${fmtNum(linked.oftenThreshold || 3)} or more. Trade counts use player shop sales and commissions.`),
      table(['Account', 'Reasons', 'Shared IP', 'Trades', 'Trade Crowns', 'Mail', 'Mail Crowns', 'Created', 'Banned', 'Role', 'Last seen'], linkedRows, 'No linked accounts found.'),
      linked.truncated ? h('div', { class: 'everwatch-empty' }, 'Showing the first 200 linked accounts.') : null,
    );

    const hist = data.history || { changes: [], highValue: [], threshold: 10000, total: 0 };
    const alertRows = (hist.highValue || []).map((a) => [fmtWhen(a.time), a.type, a.source, a.target, fmtNum(a.value), a.reason, a.note || '']);
    const changeRows = (hist.changes || []).map((c) => [
      fmtWhen(c.time), c.action, c.type, c.label, c.source, c.target,
      `${c.delta > 0 ? '+' : ''}${fmtNum(c.delta)}`, fmtNum(c.before), fmtNum(c.after), c.flag || '', c.note || '',
    ]);
    const historyContent = h('div', {},
      h('div', { class: 'everwatch-pills' },
        h('span', { class: 'everwatch-pill' }, `History rows: ${fmtNum(hist.total || 0)}`),
        h('span', { class: 'everwatch-pill' }, `High-value flags: ${fmtNum((hist.highValue || []).length)}`),
        h('span', { class: 'everwatch-pill' }, `Flag level: ${fmtNum(hist.threshold || 10000)} Crowns`),
      ),
      h('div', { class: 'everwatch-note' }, 'History records every currency and item change from the moment this update is installed. High-value means 10,000 Crowns or more, or items worth 10,000 Crowns or more.'),
      h('h4', {}, 'High-value mail and trades'),
      table(['Time', 'Type', 'Source', 'Target', 'Value (Crowns)', 'Reason', 'Details'], alertRows, 'No high-value mail or trades found.'),
      h('h4', {}, 'Currency and item change history'),
      table(['Time', 'Action', 'Type', 'Currency/Item', 'Source', 'Target', 'Change', 'Before', 'After', 'Flag', 'Note'], changeRows, 'No currency or item changes recorded yet.'),
      hist.truncated ? h('div', { class: 'everwatch-empty' }, 'Showing the latest 1,000 changes.') : null,
    );

    const pAlerts = data.alerts || [];
    const alertContent = h('div', {},
      h('div', { class: 'everwatch-pills' },
        h('span', { class: 'everwatch-pill' }, `Alerts for this player: ${fmtNum(pAlerts.length)}`),
        h('span', { class: 'everwatch-pill' }, `High severity: ${fmtNum(pAlerts.filter((a) => a.severity === 'high').length)}`),
        h('button', { class: 'btn sm', onclick: reloadWatch }, 'Refresh watch list'),
      ),
      table(['Time', 'Category', 'Reason', 'Detail', 'Severity'], pAlerts.map((a) => [
        fmtWhen(a.time), a.category, a.reason, a.detail || '', String(a.severity || '').toUpperCase(),
      ]), 'No automatic alerts for this player.'),
    );

    clear(body);
    body.append(
      section('Automatic alerts', alertContent),
      h('div', { class: 'everwatch-grid' },
        card('Account', areaPairs), card('Character & vitals', vitalPairs), card('Currency & company', moneyPairs), card('Progress & activity', progressPairs),
      ),
      section('Linked accounts', linkedContent),
      section('Currency & item history', historyContent),
      section('Inventory', table(['Name', 'Kind', 'Qty', 'Rarity', 'Upgrade', 'Augment', 'iLvl', 'Equipped', 'Item ID'], inventoryRows, 'Inventory is empty.')),
      section('Recent chat', table(['Time', 'Channel', 'Message', 'Target'], chatRows, 'No chat messages.')),
      section('Recent activity log', logRows.length
        ? h('div', { class: 'everwatch-log' }, ...logRows.map((l) => h('div', {}, h('time', {}, fmtWhen(l.created)), h('span', {}, l.line))))
        : h('div', { class: 'everwatch-empty' }, 'No log lines.')),
      section('Market listings', table(['ID', 'Side', 'Item', 'Qty', 'Price', 'Created', 'Expires'], marketRows, 'No market listings.')),
      section('Buy orders', table(['Item', 'Qty', 'Price', 'Created', 'Expires'], orderRows, 'No buy orders.')),
      section('Player shop sales', table(['Side', 'Item', 'Qty', 'Price', 'Total', 'When'], saleRows, 'No shop sales.')),
      section('Commissions', table(['ID', 'Kind', 'Item', 'Qty', 'Reward', 'Status', 'When'], commissionRows, 'No commissions.')),
      section('Mail', table(['From', 'To', 'Subject', 'Body', 'Crowns', 'Claimed', 'When'], mailRows, 'No mail.')),
      section('Staff actions', table(['When', 'Actor', 'Action', 'Target', 'Detail'], staffRows, 'No staff actions.')),
      section('Reports', table(['When', 'Reporter', 'Target', 'Reason', 'Message', 'Done'], reportRows, 'No reports.')),
      section('All account records', table(['Table', 'Rows'], recordRows, 'No linked records.')),
      h('details', { class: 'everwatch-section' }, h('summary', {}, 'Raw character record'), h('pre', { class: 'everwatch-pre' }, JSON.stringify(ch, null, 2))),
      boosts ? h('div', { class: 'everwatch-empty' }, `Active boosts: ${boosts}`) : null,
    );
  }

  const load = async () => {
    const name = input.value.trim();
    if (!name) { toast('Type a player name.', 'error'); return; }
    clear(body);
    body.append(h('div', { class: 'online-empty' }, 'Watching…'));
    try { paint(await api(`/api/everwatch/player?name=${encodeURIComponent(name)}`)); }
    catch (err) {
      clear(body);
      body.append(h('div', { class: 'online-empty' }, err.message || 'Could not load that player.'));
    }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });

  wrap.append(
    h('div', { class: 'online-panel everwatch-panel', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'online-head' },
        h('div', {}, h('div', { class: 'online-title' }, 'The Everwatch Inquisition'), h('div', { class: 'small muted' }, 'Private player monitor · RavenKnight only')),
        h('button', { class: 'online-close', onclick: close }, '[Close]'),
      ),
      h('div', { class: 'everwatch-search' }, input, h('button', { class: 'btn sm gold', onclick: load }, 'Monitor')),
      watchSection,
      body,
    ),
  );
  document.body.append(wrap);
  input.focus();
  reloadWatch();
}

async function openSecurity() {
  const wrap = h('div', { class: 'online-wrap' });
  const body = h('div', { class: 'everwatch-body security-body' }, h('div', { class: 'online-empty' }, 'Loading security settings…'));
  const close = () => {
    document.removeEventListener('keydown', onKey);
    wrap.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });

  const copyText = (text, label) => {
    if (!navigator.clipboard) { toast('Select the text and copy it by hand.', 'error'); return; }
    navigator.clipboard.writeText(text).then(() => toast(`${label} copied.`, 'good')).catch(() => toast('Could not copy. Select it by hand.', 'error'));
  };

  async function loadStatus() {
    clear(body);
    body.append(h('div', { class: 'online-empty' }, 'Loading security settings…'));
    try { paintStatus(await api('/api/security/authenticator')); }
    catch (err) { clear(body); body.append(h('div', { class: 'online-empty' }, err.message || 'Could not load security settings.')); }
  }

  async function startSetup() {
    clear(body);
    body.append(h('div', { class: 'online-empty' }, 'Creating setup key…'));
    try {
      const r = await api('/api/security/authenticator/setup', {});
      const codeInput = h('input', { class: 'everwatch-input', maxlength: '20', inputmode: 'text', autocomplete: 'one-time-code', placeholder: '6-digit code' });
      const msg = h('div', { class: 'everwatch-empty' });
      const enable = async () => {
        msg.textContent = '';
        try {
          const done = await api('/api/security/authenticator/enable', { code: codeInput.value });
          toast('Authenticator app turned on.', 'good');
          paintRecovery(done.recoveryCodes || []);
        } catch (err) { msg.textContent = err.message; }
      };
      codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') enable(); });
      clear(body);
      body.append(
        h('div', { class: 'everwatch-section' },
          h('h4', {}, 'Step 1: Add the setup key to your app'),
          h('p', { class: 'small muted' }, 'Open a free authenticator app on your phone, such as Google Authenticator, Aegis or Microsoft Authenticator. Choose Add account, then Enter a setup key.'),
          h('div', { class: 'everwatch-kv' },
            h('span', {}, 'Account'), h('span', {}, r.account),
            h('span', {}, 'Setup key'), h('span', {}, h('code', { class: 'security-secret' }, r.secret)),
          ),
          h('div', { class: 'modal-actions', style: { justifyContent: 'flex-start', marginTop: '8px' } },
            h('button', { class: 'btn sm', onclick: () => copyText(r.secret, 'Setup key') }, 'Copy setup key'),
            h('a', { class: 'btn sm ghost', href: r.otpauthUrl }, 'Open in authenticator app'),
          ),
          h('p', { class: 'small muted' }, 'If the app asks, choose a time-based account, 6 digits, 30 seconds.'),
        ),
        h('div', { class: 'everwatch-section' },
          h('h4', {}, 'Step 2: Enter the code from your app'),
          h('div', { class: 'everwatch-search', style: { padding: '0', border: '0', background: 'transparent' } }, codeInput, h('button', { class: 'btn sm gold', onclick: enable }, 'Turn on authenticator')),
          msg,
        ),
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', onclick: loadStatus }, 'Cancel')),
      );
      codeInput.focus();
    } catch (err) {
      clear(body);
      body.append(h('div', { class: 'online-empty' }, err.message || 'Could not start setup.'));
      body.append(h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', onclick: loadStatus }, 'Back')));
    }
  }

  function paintRecovery(codes) {
    clear(body);
    body.append(
      h('div', { class: 'everwatch-section' },
        h('h4', {}, 'Authenticator app is on'),
        h('p', { class: 'small' }, 'Save these recovery codes now. Each code works once if you lose your phone. They are shown only this time.'),
        h('pre', { class: 'everwatch-pre security-codes' }, codes.join('\n')),
        h('div', { class: 'modal-actions', style: { justifyContent: 'flex-start', marginTop: '8px' } },
          h('button', { class: 'btn sm', onclick: () => copyText(codes.join('\n'), 'Recovery codes') }, 'Copy recovery codes'),
        ),
      ),
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn gold', onclick: loadStatus }, 'Done')),
    );
  }

  function paintStatus(st) {
    clear(body);
    if (!st.enabled) {
      body.append(
        h('div', { class: 'everwatch-section' },
          h('h4', {}, 'Free authenticator app login approval'),
          h('p', { class: 'small' }, 'Use a free authenticator app on your phone to protect your account. When it is on, your password alone cannot log in. You must also enter the current 6-digit code from your app.'),
          h('p', { class: 'small muted' }, 'The app works without internet and sends no text messages. No fee is needed.'),
        ),
        h('div', { class: 'modal-actions', style: { justifyContent: 'space-between' } },
          h('button', { class: 'btn ghost', onclick: close }, 'Close'),
          h('button', { class: 'btn gold', onclick: startSetup }, 'Set up authenticator app'),
        ),
      );
      return;
    }
    const codeInput = h('input', { class: 'everwatch-input', maxlength: '20', inputmode: 'text', autocomplete: 'one-time-code', placeholder: '6-digit code or recovery code' });
    const msg = h('div', { class: 'everwatch-empty' });
    const disable = async () => {
      msg.textContent = '';
      try {
        await api('/api/security/authenticator/disable', { code: codeInput.value });
        toast('Authenticator app turned off.', 'good');
        loadStatus();
      } catch (err) { msg.textContent = err.message; }
    };
    codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') disable(); });
    body.append(
      h('div', { class: 'everwatch-section' },
        h('h4', {}, 'Authenticator app is ON'),
        h('p', { class: 'small' }, 'Login needs your password and a current code from your authenticator app.'),
        h('p', { class: 'small muted' }, `Recovery codes left: ${fmtNum(st.recoveryCodesLeft)}. Each code works once.`),
      ),
      h('div', { class: 'everwatch-section' },
        h('h4', {}, 'Turn off authenticator'),
        h('p', { class: 'small muted' }, 'Enter a current 6-digit code or a recovery code to turn it off.'),
        h('div', { class: 'everwatch-search', style: { padding: '0', border: '0', background: 'transparent' } }, codeInput, h('button', { class: 'btn sm', onclick: disable }, 'Turn off authenticator')),
        msg,
      ),
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn ghost', onclick: close }, 'Close')),
    );
  }

  wrap.append(
    h('div', { class: 'online-panel security-panel', onclick: (e) => e.stopPropagation() },
      h('div', { class: 'online-head' },
        h('div', {}, h('div', { class: 'online-title' }, 'Account Security'), h('div', { class: 'small muted' }, 'Authenticator app login approval')),
        h('button', { class: 'online-close', onclick: close }, '[Close]'),
      ),
      body,
    ),
  );
  document.body.append(wrap);
  loadStatus();
}

async function doLogout() {
  if (!(await ask('Log out', 'Leave the game and go back to the front page?'))) return;
  try { await api('/api/logout', {}); } catch { /* ignore */ }
  location.href = '/';
}

// ---------- left panel -----------------------------------------------------
function storyLeft(ms) {
  if (!(ms > 0)) return 'now';
  const mins = Math.ceil(ms / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  return `${Math.max(1, hours)}h`;
}

function renderSidebar() {
  const u = state.user;
  const side = clear($('#sidebar'));
  const q = u.quest;
  const shown = q || u.nextQuest;
  const st = u.story || {};
  const c = st.current;
  const storyBox = h('div', { class: 'quest-box story-box' });
  if (!st.started) {
    storyBox.append(
      h('div', { class: 'qname' }, 'The Sundered Oath'),
      h('div', { class: 'qprog' }, 'A star falls. A year-long story begins.'),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('story') }, 'Begin story'),
    );
  } else if (st.complete) {
    storyBox.append(
      h('div', { class: 'qname' }, 'The Sundered Oath'),
      h('div', { class: 'qprog' }, 'Story complete.'),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('story') }, 'View story'),
    );
  } else if (c) {
    storyBox.append(
      h('div', { class: 'qname' }, `Chapter ${fmtNum(c.number)}: ${c.title}`),
      h('div', { class: 'qprog' }, c.arc),
      h('div', { class: 'qprog' }, c.unlocked ? c.step.objective : `Unlocks in ${storyLeft(c.lockRemainingMs)}.`),
      ...(c.unlocked ? [h('div', { class: 'qprog' }, `Progress: ${fmtNum(c.progress)}/${fmtNum(c.count)}${c.ready ? ' (ready)' : ''}`)] : []),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('story') }, c.ready ? 'Claim reward' : 'Open story'),
    );
  }

  const cs = state.classStory || {};
  const classBox = h('div', { class: 'quest-box class-saga-box' });
  if (cs.complete) {
    classBox.append(
      h('div', { class: 'qname' }, `${cs.className || u.className} Saga`),
      h('div', { class: 'qprog' }, 'All chapters complete.'),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('classstory') }, 'View Class Saga'),
    );
  } else if (cs.chapter) {
    const ch = cs.chapter;
    classBox.append(
      h('div', { class: 'qname' }, `${ch.n}. ${ch.title}`),
      h('div', { class: 'qprog' }, ch.unlocked ? (ch.ready ? 'Ready to claim.' : 'Chapter in progress.') : `Needs level ${fmtNum(ch.levelReq)}.`),
      ...ch.objectives.slice(0, 3).map(o => h('div', { class: 'qprog' }, `${o.label}: ${fmtNum(o.have)}/${fmtNum(o.need)}`)),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('classstory') }, ch.ready ? 'Claim chapter' : 'Open Class Saga'),
    );
  } else {
    classBox.append(
      h('div', { class: 'qname' }, `${cs.className || u.className} Saga`),
      h('div', { class: 'qprog' }, 'A 24-chapter path for your class.'),
      h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('classstory') }, 'Open Class Saga'),
    );
  }

  side.append(
    h('div', { class: 'side-block' },
      h('div', { class: 'equip-title' }, 'Quest'),
      h('div', { class: 'quest-box' },
        h('div', {}, 'Quest Number: ', h('span', { class: 'qname' }, shown ? fmtNum(shown.id) : '—')),
        shown ? h('div', {}, shown.text) : h('div', {}, 'All quests complete.'),
        q ? h('div', { class: 'qprog' }, `Progress: ${fmtNum(q.progress)}/${fmtNum(q.count)}`,
          q.progress >= q.count ? ' (ready to hand in)' : ` (${fmtNum(q.count - q.progress)} to go)`)
          : h('div', { class: 'qprog' }, shown ? 'Not accepted yet.' : ''),
        q || shown ? h('button', { class: 'btn sm', style: { marginTop: '8px' }, onclick: () => go('quests') }, q ? 'Open quests' : 'Accept quest') : null,
      ),
      h('div', { class: 'equip-title', style: { marginTop: '16px' } }, 'Story'),
      storyBox,
      h('div', { class: 'equip-title', style: { marginTop: '16px' } }, 'Class Saga'),
      classBox,
      h('div', { class: 'station-block' },
        h('div', { class: 'station-title' }, 'Courier Station'),
        h('div', { class: 'station-links' },
          h('button', { class: 'side-link', title: 'Open Courier Station mail', onclick: () => go('mail') }, `Unread Mail: ${fmtNum(state.mailUnread || 0)}`),
          h('button', { class: 'side-link', title: 'Open support tickets', onclick: () => go('tickets') }, `Support Tickets: ${fmtNum(state.supportTickets || 0)}`),
        ),
      ),
    ),
  );
}

function row(label, value, cls = '') {
  return h('div', { class: 'side-line' }, h('span', {}, label), h('span', { class: `v ${cls}` }, value));
}

// ---------- equipment ------------------------------------------------------
function renderEquip() {
  const box = clear($('#equipPanel'));
  const equipped = state.inventory.filter(i => i.equipped);
  box.append(h('div', { class: 'equip-title' }, 'Armoury'));
  const list = h('div', { class: 'equip-list' });
  for (const [slot, label] of SLOTS) {
    const item = equipped.find(i => i.slot === slot);
    list.append(h('div', {
      class: `equip-row ${item ? '' : 'empty'}`,
      title: item ? `${item.name}${item.look ? ` · look: ${item.look.name}` : ''} — item level ${item.iLvl}${item.cls ? ` · ${item.cls} only` : ''}` : `${label}: empty`,
      onclick: () => { invTab = slot; go('inventory'); },
    },
      h('span', { class: `nm ${item ? `rar-${item.rarity}` : ''}` }, item ? (item.look?.name || item.name) : label),
      h('span', { class: 'pw' }, `iLvl ${item ? item.iLvl : '—'}`),
    ));
  }
  box.append(list);
  box.append(h('div', { class: 'quest-box' },
    h('div', { class: 'qprog' }, 'Select a slot to open the inventory.'),
  ));
}

// ---------- page frame ----------------------------------------------------
function pageHeader() {
  const potions = state.inventory.filter(i => i.kind === 'potion' && i.qty > 0);
  const potionSel = h('select', {
    id: 'potionSel', title: 'Use potions',
    onchange: async (e) => {
      const id = e.target.value;
      e.target.value = '';
      if (!id) return;
      try {
        const r = await api('/api/heal', { invId: Number(id) });
        toast(`Drank a potion: +${r.healed} health.`, 'good');
        ctx.setState(r.state);
      } catch (err) { toast(err.message, 'error'); }
    },
  },
    h('option', { value: '' }, 'Use Potions'),
    ...potions.map(p => h('option', { value: String(p.id) }, `${p.name} (${p.qty})`)),
  );

  const isOwner = !!(state && state.user && state.user.staff === 'owner');
  const pages = PAGES.filter(([key]) => key !== 'stafflog' || isOwner);
  const pageSel = h('select', {
    id: 'pageSel', title: 'Go to', onchange: (e) => go(e.target.value),
  }, ...pages.map(([key, label]) => h('option', { value: key, selected: key === page }, label)));

  return h('div', {},
    h('div', { class: 'action-row' },
      potionSel,
      h('div', { class: 'timer' }, 'Action Timer: ', h('b', { id: 'actionTimer' }, String(timerLeft()))),
    ),
    h('div', { class: 'main-top' }, pageSel),
  );
}

function renderPage() {
  const el = panelEl();
  clear(el);
  if (page !== 'battle' && auto.on) stopAuto();
  el.append(pageHeader());
  const body = h('div', { style: { flex: '1', minWidth: '0' } });
  el.append(body);
  const fn = {
    battle: renderBattle, bosses: renderBosses, passive: renderPassive, party: renderParty, dutyfinder: renderDutyFinder, raids: renderRaids, trials: renderTrials,
    fates: renderFates, relic: renderRelic, professions: renderProfessions, travel: renderTravel, inventory: renderInventory,
    market: renderMarket, shop: renderShop, quests: renderQuests, story: renderStory, titles: renderTitles, guild: renderGuild, company: renderCompany,
    temple: renderTemple, dungeon: renderDungeon, pets: renderPets, mounts: renderMounts, casino: renderCasino,
    rankings: renderRankings, news: renderNews, settings: renderSettings, log: renderLog, help: renderHelp, stafflog: renderStaffLog,
    mail: renderMail, tickets: renderTickets, world: renderWorld, tower: renderTower, classstory: renderClassStory,
    hunts: renderHunts, stickers: renderStickers, retainers: renderRetainers,
    cards: renderCards, racing: renderRacing, dummy: renderDummy, extraction: renderExtraction,
    exploration: renderExploration, loadouts: renderLoadouts, pvp: renderPvp, events: renderEvents,
    cooking: renderCooking, fishing: renderFishing, guildprojects: renderGuildProjects, petbattles: renderPetBattles, hall: renderHall,
  }[page] || renderBattle;
  try {
    fn(body, ctx);
  } catch (err) {
    console.error(err);
    body.append(h('p', { class: 'red' }, String(err.message || err)));
  }
}

const panelEl = () => $('#panel');

function browserTimezone() {
  const offsetMinutes = Math.round(-new Date().getTimezoneOffset());
  let tzName = '';
  try { tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* ignore */ }
  return { offsetMinutes, tzName };
}

let tzReportedKey = '';
async function reportTimezone() {
  const tz = browserTimezone();
  const key = `${tz.offsetMinutes}|${tz.tzName}`;
  if (key === tzReportedKey) return;
  try {
    await api('/api/timezone', tz);
    tzReportedKey = key;
  } catch { /* ignore */ }
}

function untilText(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return hh > 0 ? `${hh}h ${mm}m` : `${mm}m`;
}

function isLocalNightNow() {
  const h = new Date().getHours();
  return h >= 20 || h < 6;
}

// Milliseconds until the next 20:00 or 06:00 in the browser's local time.
function msToNextNightChange() {
  const d = new Date();
  const elapsed = ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
  const six = 6 * 60 * 60 * 1000;
  const twenty = 20 * 60 * 60 * 1000;
  const night = elapsed >= twenty || elapsed < six;
  const target = night ? (elapsed < six ? six : six + 24 * 60 * 60 * 1000) : twenty;
  return Math.max(0, target - elapsed);
}

let nightTimer = null;
let nightRefreshing = false;

function scheduleNightTick() {
  if (nightTimer) clearTimeout(nightTimer);
  const wait = msToNextNightChange() + 1500;
  nightTimer = setTimeout(async () => {
    await refreshNightBoundary();
    scheduleNightTick();
  }, wait);
}

async function refreshNightBoundary() {
  if (nightRefreshing) return;
  nightRefreshing = true;
  try {
    await reportTimezone();
    state = await api('/api/state');
    noteNotices(state);
    applyTheme();
    renderStatbar();
    renderSidebar();
    renderEquip();
    if (LIVE_NIGHT_PAGES.has(page)) renderPage();
  } catch { /* ignore */ } finally {
    nightRefreshing = false;
  }
}

// ---------- area bosses ----------------------------------------------------
function renderBosses(root) {
  const s = state;
  const boss = s.boss;
  const night = s.night || null;
  const m = night ? (night.active ? night.mult : night.nightMult) : 2.5;
  const note = nightNotice(night, {
    dayTitle: 'Day: area bosses are normal',
    nightTitle: `Night: area bosses are ${m}× stronger`,
    dayText: `Area bosses are normal. At night (${night ? night.nightStart : '20:00'} to ${night ? night.nightEnd : '06:00'} your local time), area bosses have ${night ? night.nightMult : 2.5}× more health, defence and evasion. Kills give ${night ? night.nightMult : 2.5}× experience and Crowns and ${night ? night.nightMult : 2.5}× better drop chances.`,
    nightText: `Area bosses have ${m}× more health, defence and evasion. Kills give ${m}× experience and Crowns and ${m}× better drop chances.`,
  });
  const head = h('div', {},
    h('h2', {}, 'Area boss'),
    h('p', { class: 'small muted' }, `Each area has its own area boss. Your boss is in ${s.area.name}. Strike it every 1.5 seconds. Every player who damages it gets a damage share of the rewards when it falls.`),
  );
  const nodes = [head];
  if (note) nodes.push(note);
  if (!boss) {
    nodes.push(h('div', { class: 'empty' }, 'No area boss is here right now.'));
    root.append(...nodes);
    return;
  }
  const endsIn = untilText(Math.max(0, Math.ceil((boss.ends - Date.now()) / 60000)));
  nodes.push(h('div', { class: 'card' },
    h('div', { class: 'kv' },
      h('b', { style: { fontSize: '16px' } }, boss.name, night && night.active ? h('span', { class: 'night-mob-tag' }, `Night ×${night.mult}`) : null),
      h('span', { class: 'small muted' }, `Level ${fmtNum(boss.level)} · ends in ${endsIn}`),
    ),
    h('div', { class: 'bar-label' }, h('span', {}, 'Boss health'), h('span', {}, `${fmtNum(boss.hp)} / ${fmtNum(boss.maxHp)}`)),
    bar(boss.hp, boss.maxHp, 'exp'),
    h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Rewards: a share of Crowns, experience, Spiritstone, gems, dungeon points and Limit Break points. At night, Crowns, experience and drop chances are boosted.'),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } },
      h('button', { class: 'btn gold', disabled: bossBusy || s.user.healthNow <= 1, onclick: () => attackBoss() }, bossBusy ? 'Striking…' : 'Attack boss!'),
      h('span', { class: 'small muted' }, 'One attack every 1.5 seconds.'),
    ),
    boss.contributors.length
      ? h('div', { style: { marginTop: '8px' } },
        h('div', { class: 'small muted' }, 'Top contributors'),
        ...boss.contributors.map(c => h('div', { class: 'kv' }, h('span', {}, c.username), h('span', {}, fmtNum(c.damage)))))
      : h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Nobody has struck this boss yet.'),
  ));
  if (bossLines.length) nodes.push(h('div', { class: 'fight-log', style: { marginTop: '10px', maxHeight: '180px' } }, ...bossLines.map(l => h('p', {}, l))));
  root.append(...nodes);
  const log = root.querySelector('.fight-log');
  if (log) log.scrollTop = log.scrollHeight;
}

async function attackBoss() {
  if (bossBusy) return;
  bossBusy = true;
  renderPage();
  try {
    const r = await api('/api/boss/attack', {});
    const line = r.reward
      ? `Boss defeated! Your share: ${fmtNum(r.reward.gold)} Crowns, ${fmtNum(r.reward.exp)} exp${r.reward.mult > 1 ? ` (Night ×${r.reward.mult})` : ''}.`
      : `You strike the boss for ${fmtNum(r.damage)} damage.`;
    bossLines = [line, ...bossLines].slice(0, 12);
    bossBusy = false;
    if (r.state) setState(r.state);
    else renderPage();
  } catch (e) {
    bossBusy = false;
    toast(e.message, 'error');
    renderPage();
  }
}

// ---------- battle ---------------------------------------------------------
function renderBattle(root) {
  const s = state;
  const { area, mobs, user } = s;
  if (!mobs.length) { root.append(h('p', {}, 'No monsters in this area.')); return; }
  if (!selectedMob || !mobs.some(m => m.id === selectedMob)) selectedMob = mobs[0].id;
  const mob = mobs.find(m => m.id === selectedMob);
  const night = s.night || null;
  const nightBox = night ? h('div', { class: `night-box ${night.active ? 'is-night' : 'is-day'}` },
    h('div', { class: 'night-head' },
      h('span', { class: 'night-pill' }, night.active ? 'Night' : 'Day'),
      h('span', { class: 'night-title' }, night.active ? `Night: mobs are ${night.mult}× stronger` : 'Day: mobs are normal'),
      h('span', { class: 'muted small' }, `Your local time ${night.localTime} · ${night.active ? `night ends in ${untilText(night.nextChangeInMinutes)} (${night.nightEnd})` : `night starts in ${untilText(night.nextChangeInMinutes)} (${night.nightStart})`}`),
    ),
    h('div', { class: 'small muted' }, night.active
      ? `All field mobs have ${night.mult}× more health, attack, defence, accuracy and evasion. Area bosses, FATEs, dungeon monsters and raids are also ${night.mult}× stronger. Wins give ${night.mult}× experience and Crowns and ${night.mult}× better drop chances.`
      : `All enemies are normal. At night (${night.nightStart} to ${night.nightEnd} your local time), field mobs, area bosses, FATEs, dungeon monsters and raids are ${night.nightMult}× stronger and give ${night.nightMult}× better rewards.`),
  ) : null;

  const fight = h('div', { class: 'fight' });
  fight.append(
    h('div', { class: 'fighters' },
      h('div', { class: 'fighter' },
        h('div', { class: 'fname' }, nameLink(user.username)),
        h('div', { class: 'fhp' }, `HP: ${fmtNum(user.healthNow)} / ${fmtNum(user.stats.healthMax)}`),
      ),
      h('div', { class: 'fighter' },
        h('div', { class: 'fname' }, mob.name, night && night.active ? h('span', { class: 'night-mob-tag' }, `Night ×${night.mult}`) : null),
        h('div', { class: 'fhp' }, `${mob.element ? mob.element[0].toUpperCase() + mob.element.slice(1) : 'Earth'} · HP: ${fmtNum(mob.health)}${night && night.active ? ' · Night' : ''}`),
      ),
    ),
  );

  if (lastResult) {
    const r = lastResult;
    const st = r.stats || {};
    const avg = (total, n) => (n ? Math.round(total / n) : 0);
    fight.append(
      h('div', { class: 'dealt' },
        h('div', {}, h('span', { class: 'k' }, 'Dealt: '), h('b', {}, fmtNum(st.pDealt || 0)),
          h('span', { class: 'k' }, ' (Avg '), h('b', {}, fmtNum(avg(st.pDealt, st.pHits))), h('span', { class: 'k' }, ')')),
        h('div', {}, h('span', { class: 'k' }, 'Taken: '), h('b', {}, fmtNum(st.pTaken || 0)),
          h('span', { class: 'k' }, ' (Avg '), h('b', {}, fmtNum(avg(st.pTaken, st.mHits))), h('span', { class: 'k' }, ')')),
      ),
      h('div', { class: 'hitline' },
        h('div', { class: 'you' }, 'You: ', h('b', {}, `Hit ${fmtNum(st.pHits || 0)}`),
          ' / ', h('b', {}, `Miss ${fmtNum(st.pMiss || 0)}`), ' / ', h('b', {}, `Crit ${fmtNum(st.pCrit || 0)}`)),
        h('div', { class: 'mob' }, 'Mob: ', h('b', {}, `Hit ${fmtNum(st.mHits || 0)}`),
          ' / ', h('b', {}, `Miss ${fmtNum(st.mMiss || 0)}`), ' / ', h('b', {}, `Crit ${fmtNum(st.mCrit || 0)}`)),
      ),
      h('div', { class: 'fight-sep' }),
      h('div', { class: 'fight-result' },
        h('div', { class: r.won ? 'win' : 'lose' },
          r.won ? `You defeated the ${r.mob?.name || mob.name} after ${fmtNum(r.rounds)} rounds` : `The ${r.mob?.name || mob.name} defeated you after ${fmtNum(r.rounds)} rounds`),
        h('div', { class: 'money' }, 'Crowns: ', h('b', {}, fmtMoney(r.goldGain)), '   ',
          h('span', { class: 'exp' }, 'Exp: '), h('b', {}, fmtNum(r.expGain))),
        r.leveled ? h('div', { class: 'lvl' }, `You gained a level! Now level ${fmtNum(user.level)}.`) : null,
        r.drops?.length ? h('div', { class: 'loot' }, `Loot: ${r.drops.join(', ')}`) : null,
      ),
      h('div', { class: 'fight-sep' }),
    );
  } else {
    fight.append(h('div', { class: 'fight-result' },
      h('div', {}, `You are in ${area.name}.`),
      h('div', { class: 'muted' }, area.desc),
    ));
  }

  const g = user.gauge || null;
  const meterBox = g ? h('div', { class: 'meter-box' },
    h('div', { class: 'ba-title' }, `${g.gaugeName} Meter`),
    h('div', { class: 'bar-label' },
      h('span', {}, `Charge: ${fmtNum(g.value)} / ${fmtNum(g.max)}`),
      h('span', {}, g.active ? `${g.active.release} active · ${g.active.fights} fight${g.active.fights === 1 ? '' : 's'} left` : g.release)),
    bar(g.value, g.max, 'exp'),
    g.active
      ? h('div', { class: 'small', style: { marginTop: '4px', color: '#ffb066' } }, `${g.active.release}: ${g.active.desc}`)
      : g.value >= g.max
        ? h('div', { class: 'btn-row', style: { marginTop: '6px' } },
          h('button', { class: 'btn gold sm', onclick: () => releaseMeter() }, `Release ${g.release}`),
          h('span', { class: 'small muted' }, g.desc))
        : h('div', { class: 'small muted', style: { marginTop: '4px' } }, `At 100 charge, release ${g.release}: ${g.desc}`),
  ) : null;
  const ancients = user.ancients || [];
  fight.append(
    meterBox,
    h('div', { class: 'battle-ancients' },
      h('div', { class: 'ba-title' }, 'Ancient Effects'),
      ancients.length
        ? h('div', { class: 'ba-list' }, ...ancients.map(a => h('span', { class: 'ba-item' }, h('b', {}, a.name), ` — ${a.text}`)))
        : h('span', { class: 'ba-none' }, 'No ancient effects active yet. Take an ancient node far out on the Passive Tree.'),
    ),
    h('div', { class: 'fight-btns' },
      h('button', {
        class: 'btn', onclick: () => startAuto(),
      }, 'Restart Autos'),
      h('button', {
        class: 'btn', disabled: !auto.on, onclick: () => { stopAuto(); toast('Autos stopped.'); },
      }, 'Stop'),
    ),
    auto.on
      ? h('div', { class: 'auto-line' }, `Autoing. You have ${fmtNum(auto.left)} fights left.`)
      : h('div', { class: 'auto-line', style: { color: '#8a8a8a' } }, 'Autos are stopped.'),
    h('div', { class: 'mob-picker' },
      h('span', { class: 'muted' }, 'Target'),
      h('select', {
        id: 'mobSel', onchange: (e) => { selectedMob = e.target.value; renderPage(); },
      }, ...mobs.map(m => h('option', { value: m.id, selected: m.id === selectedMob }, `${m.name} — lvl ${m.level} · ${m.element ? m.element[0].toUpperCase() + m.element.slice(1) : 'Earth'}${night && night.active ? ` · Night ×${night.mult}` : ''}`))),
      h('button', {
        class: 'btn gold', id: 'attackBtn',
        disabled: busy || Date.now() < attackAt, onclick: () => doFight(),
      }, 'Attack!'),
      h('button', { class: 'btn', onclick: () => startAuto() }, 'Auto!'),
    ),
    h('div', { class: 'fight-log', id: 'battleLog' },
      ...(battleLines.length ? battleLines.map(logLine) : [h('p', {}, 'Press Attack! to start your first fight.')])),
  );

  root.append(...(nightBox ? [nightBox, fight] : [fight]));
  const el = document.getElementById('battleLog');
  if (el) el.scrollTop = el.scrollHeight;
}

function logLine(text) {
  let cls = '';
  if (/^Critical|^Direct hit/.test(text)) cls = 'crit';
  else if (/^You hit|^Your speed/.test(text)) cls = 'hit';
  else if (/hits you|lands a heavy|casts an? .* spell/.test(text)) cls = 'hurt';
  else if (/slain/.test(text)) cls = 'win';
  else if (/defeated/.test(text)) cls = 'lose';
  else if (/Quest|coin|gem|jade|spiritstone|Orb|Map|chest|Loot/i.test(text)) cls = 'drop';
  return h('p', { class: cls }, text);
}

// Seconds left on the action timer: 2 for a normal attack, 6 between autos.
function timerLeft() {
  const until = auto.on ? auto.nextAt : attackAt;
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

async function releaseMeter() {
  try {
    const r = await api('/api/gauge/release', {});
    toast(r.text, 'good');
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

async function doFight() {
  if (busy || Date.now() < attackAt) return false;
  busy = true;
  let ok = false;
  const before = state.user.level;
  await reportTimezone();
  try {
    const r = await api('/api/fight', { mobId: selectedMob, tzOffset: browserTimezone().offsetMinutes });
    const leveled = r.state.user.level > before;
    battleLines = r.lines.slice(-30);
    lastResult = { ...r, leveled };
    setState(r.state);
    if (r.drops?.length) toast(`Loot: ${r.drops.join(', ')}`, 'good');
    ok = true;
  } catch (e) {
    toast(e.message, 'error');
    if (auto.on) stopAuto();
  }
  busy = false;
    attackAt = Date.now() + attackGap();
  const btn = document.getElementById('attackBtn');
  if (btn) btn.disabled = true;
  return ok;
}

function startAuto() {
  if (!state.mobs.length) return;
  stopAuto();
  auto.on = true;
  auto.left = Math.max(1, Number(state.user.autos) || AUTO_FIGHTS);
  const gap = autoGap();
  auto.nextAt = Date.now() + gap;
  renderPage();
  auto.timer = setTimeout(autoStep, gap);
}

async function autoStep() {
  if (!auto.on) return;
  const ok = await doFight();
  if (!auto.on) return;
  if (!ok) { stopAuto(); renderPage(); return; }
  auto.left -= 1;
  if (auto.left <= 0) {
    stopAuto();
    toast('Autos finished.', 'good');
    renderPage();
    return;
  }
  if (state.user.healthNow < state.user.stats.healthMax * 0.2) {
    stopAuto();
    toast('Autos stopped: your health is low.', 'error');
    renderPage();
    return;
  }
  const gap = autoGap();
  auto.nextAt = Date.now() + gap;
  renderPage();
  auto.timer = setTimeout(autoStep, gap);
}

function stopAuto() {
  auto.on = false;
  clearTimeout(auto.timer);
  auto.timer = null;
}

// ---------- inventory ------------------------------------------------------
const ORB_FOR_NEXT_RARITY = [null, "Craftsman's Orb", "Great Craftsman's Orb", "Master Craftsman's Orb", "Grand Craftsman's Orb"];
const RARITY_LABELS = ['Common', 'Fine', 'Superior', 'Radiant', 'Legendary'];

function renderInventory(root, registry) {
  const s = registry.state;
  const cats = [['all', 'All'], ['weapon', 'Weapons'], ['armour', 'Armour'], ['consumable', 'Consumables'], ['misc', 'Misc'], ['pet', 'Pet items'], ['orb', 'Orbs'], ['material', 'Materials'], ['map', 'Maps'], ['mount', 'Mounts']];
  const tabs = h('div', { class: 'tabs' }, ...cats.map(([k, label]) =>
    h('button', { class: k === invTab ? 'on' : '', onclick: () => { invTab = k; renderPage(); } }, label)));

  let items = s.inventory;
  if (invTab === 'armour') items = items.filter(i => i.kind === 'gear' && i.slot !== 'weapon');
  else if (invTab === 'consumable') items = items.filter(i => i.kind === 'potion' || i.kind === 'food');
  else if (invTab === 'misc') items = items.filter(i => i.kind !== 'gear' && i.kind !== 'potion' && i.kind !== 'mount');
  else if (invTab !== 'all') items = items.filter(i => i.kind === invTab || i.slot === invTab);

  const rows = items.map(i => {
    const wrongClass = i.kind === 'gear' && i.cls && i.cls !== s.user.className;
    const nameCls = i.kind === 'gear' ? `rar-${i.rarity}` : (i.kind === 'mount' && i.mount && i.mount.celestial ? 'mount-celestial' : '');
    const current = i.kind === 'gear' && !i.equipped
      ? s.inventory.find(x => x.equipped && x.slot === i.slot)
      : null;
    const diff = current ? i.power - current.power : i.power;
    const compare = i.kind !== 'gear' || i.equipped ? null
      : !current
        ? h('div', { class: 'tiny green' }, `No item equipped · +${fmtNum(diff)} item level`)
        : diff > 0
          ? h('div', { class: 'tiny green' }, `Upgrade: +${fmtNum(diff)} item level vs ${current.name}`)
          : diff < 0
            ? h('div', { class: 'tiny red' }, `Downgrade: ${fmtNum(diff)} item level vs ${current.name}`)
            : h('div', { class: 'tiny muted' }, `Same item level as ${current.name}`);
    return h('tr', {},
    h('td', {},
      h('div', { class: nameCls }, i.kind === 'mount' && i.mount && i.mount.celestial ? `✦ ${i.name} ✦` : i.name),
      h('div', { class: 'tiny muted' }, i.kind === 'gear'
        ? `Item level ${i.iLvl} · Needs level ${i.reqLevel}${i.cls ? ` · ${i.cls} only` : ''}`
        : (i.desc || i.kind)),
      compare,
    ),
    h('td', { class: 'num' }, fmtNum(i.qty)),
    h('td', { class: 'right' },
      h('div', { class: 'btn-row', style: { justifyContent: 'flex-end' } },
        i.kind === 'gear'
          ? (i.equipped
            ? h('button', { class: 'btn sm ghost', onclick: () => act('/api/unequip', { invId: i.id }) }, 'Unequip')
            : h('button', {
              class: 'btn sm gold', disabled: wrongClass,
              title: wrongClass ? `Only ${i.cls} can equip this.` : '',
              onclick: () => act('/api/equip', { invId: i.id }),
            }, 'Equip'))
          : null,
        i.kind === 'potion' ? h('button', { class: 'btn sm', onclick: () => drink(i.id) }, 'Drink') : null,
        i.kind === 'pet' ? h('button', { class: 'btn sm gold', onclick: () => useItem(i.id) }, 'Use') : null,
        i.kind === 'mount' ? h('button', {
          class: s.user.mount && s.user.mount.itemId === i.itemId ? 'btn sm ghost' : 'btn sm gold',
          onclick: () => act('/api/mount', { itemId: s.user.mount && s.user.mount.itemId === i.itemId ? '' : i.itemId }),
        }, s.user.mount && s.user.mount.itemId === i.itemId ? 'Dismiss' : 'Summon') : null,
        i.kind === 'gear' ? h('button', { class: 'btn sm', onclick: () => upgrade(i.id) }, 'Upgrade') : null,
        i.kind === 'gear' && i.rarity < 4 ? h('button', {
          class: 'btn sm',
          title: `Needs ${ORB_FOR_NEXT_RARITY[(Number(i.rarity) || 0) + 1]}`,
          onclick: () => orb(i),
        }, 'Orb') : null,
        !i.equipped && i.kind !== 'mount' ? h('button', { class: 'btn sm ghost', onclick: () => sell(i.id) }, 'Sell') : null,
      ),
    ),
  ); });

  root.append(h('div', {},
    h('h2', {}, `Inventory — ${fmtNum(s.inventory.length)} stacks`),
    tabs,
    items.length
      ? h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'right' }, 'Actions'))),
        h('tbody', {}, ...rows))
      : h('div', { class: 'empty' }, 'Nothing in this section.'),
    h('div', { class: 'progress-note' }, 'Upgrades cost Crowns and add item level. Orbs raise gear by one rarity. Each orb only works on the matching gear rarity. Higher-quality orbs drop rarely from monsters.'),
  ));
}

async function act(path, body) {
  try {
    const r = await api(path, body);
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

async function upgrade(invId) {
  try {
    const r = await api('/api/upgrade', { invId, times: 1 });
    toast(`Upgraded ${r.levels} step${r.levels > 1 ? 's' : ''} for ${fmtMoney(r.paid)}.`, 'good');
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

async function orb(item) {
  const rarity = Number(item.rarity) || 0;
  const target = rarity + 1;
  const owned = state.inventory.filter(i => i.kind === 'orb' && i.qty > 0 && Number(i.orbRarity) === target);
  if (!owned.length) {
    toast(`You need a ${ORB_FOR_NEXT_RARITY[target]} to upgrade ${RARITY_LABELS[rarity]} gear to ${RARITY_LABELS[target]}.`, 'error');
    return;
  }
  const use = owned[0];
  if (!(await ask('Use an orb?', `Use 1 x ${use.name} on ${item.name}? This raises it from ${RARITY_LABELS[rarity]} to ${RARITY_LABELS[target]}.`))) return;
  try {
    const r = await api('/api/orb', { invId: item.id, orb: use.itemId });
    toast(`Rarity is now ${r.rarity}.`, 'good');
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

async function sell(invId) {
  try {
    const r = await api('/api/shop/sell', { invId, qty: 1 });
    toast(`Sold for ${fmtMoney(r.value)}.`, 'good');
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

async function drink(invId) {
  try {
    const r = await api('/api/heal', { invId });
    toast(`You feel better. +${r.healed} health.`, 'good');
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

async function useItem(invId) {
  try {
    const r = await api('/api/item/use', { invId });
    toast((r.lines && r.lines.length ? r.lines.join(' ') : 'Item used.'), 'good');
    setState(r.state);
  } catch (e) { toast(e.message, 'error'); }
}

// ---------- quests ---------------------------------------------------------
function questProgressText(q) {
  const left = Math.max(0, q.count - q.progress);
  if (q.progress >= q.count) {
    return q.type === 'collect'
      ? `You have collected ${fmtNum(q.count)}. Ready to hand in.`
      : `You have won ${fmtNum(q.count)} battles. Ready to hand in.`;
  }
  return q.type === 'collect'
    ? `You have collected ${fmtNum(q.progress)} and have ${fmtNum(left)} to go.`
    : `You have won ${fmtNum(q.progress)} and have ${fmtNum(left)} to go.`;
}

function rewardText(r) {
  if (!r) return '';
  const parts = [];
  if (r.exp) parts.push(`${fmtNum(r.exp)} exp`);
  if (r.gold) parts.push(`${fmtMoney(r.gold)} Crowns`);
  if (r.jade) parts.push(`${fmtNum(r.jade)} Spiritstone`);
  if (r.gems) parts.push(`${fmtNum(r.gems)} gem${r.gems > 1 ? 's' : ''}`);
  return parts.join(', ');
}

function renderQuests(root, registry) {
  const u = registry.state.user;
  const q = u.quest;
  const shown = q || u.nextQuest;

  const run = async (path, okText) => {
    try {
      const r = await api(path, {});
      setState(r.state);
      toast(okText, 'good');
    } catch (e) { toast(e.message, 'error'); }
  };

  const buttons = q
    ? h('div', { class: 'btn-row', style: { marginTop: '10px' } },
        q.progress >= q.count
          ? h('button', { class: 'btn gold', onclick: async () => {
            try {
              const r = await api('/api/quest/handin', {});
              setState(r.state);
              toast(`Quest complete. You receive ${rewardText(r.reward)}.`, 'good');
            } catch (e) { toast(e.message, 'error'); }
          } }, 'Hand In')
          : null,
        h('button', { class: 'btn', onclick: () => run('/api/quest/drop', 'Quest dropped.') }, 'Drop'))
    : h('div', { class: 'btn-row', style: { marginTop: '10px' } },
        h('button', { class: 'btn gold', onclick: () => run('/api/quest/accept', 'Quest accepted.') }, 'Accept'));

  root.append(h('div', {},
    h('h2', {}, 'Quests'),
    shown ? h('div', { class: 'card', style: { maxWidth: '640px' } },
      h('h3', {}, `Quest ${fmtNum(shown.id)}:`),
      h('div', { style: { marginTop: '6px' } }, shown.text),
      h('div', { class: 'small', style: { marginTop: '6px' } },
        h('span', { class: 'muted' }, 'Reward: '), h('b', { style: { color: '#c8a44a' } }, rewardText(shown.reward) || 'none')),
      h('div', { class: 'small muted', style: { marginTop: '4px' } },
        q ? questProgressText(q) : 'You have not accepted this quest yet.'),
      q ? h('div', { class: 'bar-label', style: { marginTop: '10px' } },
        h('span', {}, 'Progress'), h('span', {}, `${fmtNum(q.progress)} / ${fmtNum(q.count)}`)) : null,
      q ? bar(q.progress, q.count, 'exp') : null,
      buttons,
    ) : h('p', { class: 'muted' }, 'You have finished every quest.'),
    h('p', { class: 'tiny muted', style: { marginTop: '12px' } },
      `Quests completed: ${fmtNum(u.questsDone)} of ${fmtNum(u.questTotal)}.`),
  ));
}

// ---------- news, log, help ------------------------------------------------
function renderNews(root, registry) {
  const news = registry.state.news || [];
  root.append(h('div', {},
    h('h2', {}, 'Updates'),
    ...news.map(n => h('div', { class: 'card', style: { marginBottom: '8px' } },
      h('h4', {}, n.title, h('span', { class: 'tag', style: { marginLeft: '8px' } }, n.date)),
      h('div', { class: 'small', style: { whiteSpace: 'pre-line', marginTop: '4px' } }, n.body),
      h('div', { class: 'tiny muted', style: { marginTop: '6px' } }, `Posted by: ${n.author}`),
    )),
  ));
}

async function renderLog(root) {
  const box = h('div', {}, h('h2', {}, 'Adventure log'), h('div', { class: 'empty' }, 'Loading…'));
  root.append(box);
  try {
    const r = await api('/api/log');
    clear(box);
    box.append(h('h2', {}, 'Adventure log'),
      h('div', { class: 'log', style: { height: '420px' } },
        ...(r.lines.length ? r.lines.map(logLine) : [h('p', {}, 'Your log is empty.')])));
  } catch (e) {
    box.append(h('p', { class: 'red' }, e.message));
  }
}

async function renderStaffLog(root) {
  const box = h('div', {}, h('h2', {}, 'Staff history'), h('div', { class: 'empty' }, 'Loading…'));
  root.append(box);
  try {
    const r = await api('/api/stafflog');
    clear(box);
    const label = {
      welcome: 'Welcome', warn: 'Warning', notice: 'Notice', announce: 'Announcement', mute: 'Mute',
      unmute: 'Unmute', kick: 'Kick', ban: 'Ban', unban: 'Unban', promote: 'Promote', demote: 'Demote', title: 'Title',
    };
    box.append(
      h('h2', {}, 'Staff history'),
      h('p', { class: 'muted small' }, 'The last 200 staff actions, newest first.'),
      r.rows.length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Staff'), h('th', {}, 'Action'), h('th', {}, 'Player'), h('th', {}, 'Detail'))),
          h('tbody', {}, r.rows.map(row => h('tr', {},
            h('td', { class: 'nowrap' }, new Date(row.created).toLocaleString('en-GB')),
            h('td', {}, row.actor_name),
            h('td', {}, h('span', { class: 'tag' }, label[row.action] || row.action)),
            h('td', {}, row.target_name || '—'),
            h('td', { class: 'muted small' }, row.detail || ''),
          ))))
        : h('div', { class: 'empty' }, 'No staff actions yet.'),
    );
  } catch (e) {
    clear(box);
    box.append(h('h2', {}, 'Staff history'), h('p', { class: 'red' }, e.message));
  }
}

function renderHelp(root, registry) {
  const cmdBox = h('div', { class: 'commands-box' }, h('div', { class: 'empty' }, 'Loading…'));
  root.append(h('div', {},
    h('h2', {}, 'Help and FAQ'),
    h('p', { class: 'muted' }, 'Fight monsters to gain levels and Crowns. Buy better gear, upgrade it, and take on the area boss when you are strong enough.'),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h4', {}, 'Crowns'), h('p', { class: 'small muted' }, '100c is 1 silver. 10,000c is 1 gold. 1,000,000c is 1 platinum.')),
      h('div', { class: 'card' }, h('h4', {}, 'Spiritstone and gemstones'), h('p', { class: 'small muted' }, 'Spiritstone trains permanent skills. Gemstones are Starstones, Skystones, Emberstones, Verdstones and Miststones. Socket pouch gemstones, or socketable Gem and Spiritstone items, into gear in the Trade Hub. Ten Gems or Spiritstones make a Greater one safely. Ten Greater ones make a Grand one with a 50% chance; a failed Grand upgrade destroys all ten used.')),
      h('div', { class: 'card' }, h('h4', {}, 'Tokens'), h('p', { class: 'small muted' }, 'Tokens are rare monster drops. You collect them during the month. At the start of the next month (00:00 UTC), your Tokens become one treasure chest that opens automatically. More Tokens give a better chest, from Common (1-2 Tokens) to Mystic (25 or more). Chests give Crowns, Temple Spiritstone, pouch gemstones, Gem and Spiritstone items, orbs and rare materials.')),
      h('div', { class: 'card' }, h('h4', {}, 'Dungeon points'), h('p', { class: 'small muted' }, 'Earn DP in dungeons and from area bosses. Maps and orbs drop from monsters.')),
      h('div', { class: 'card' }, h('h4', {}, 'Guilds'), h('p', { class: 'small muted' }, 'Guild members share experience. Join one for help and company.')),
    ),
    h('h3', { style: { marginTop: '14px' } }, 'New features'),
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h4', {}, 'Cooking'), h('p', { class: 'small muted' }, 'Cook fish and herbs into food. Food gives a short battle bonus, such as more attack, health, experience or Crowns. Only one food bonus is active at a time. Ingredients come from gathering, fishing and other players.')),
      h('div', { class: 'card' }, h('h4', {}, 'Fishing'), h('p', { class: 'small muted' }, 'Cast a line at one of four fishing spots. Strike when the float dips and the Strike button turns on. Catches include High-Quality and rare fish. Fish are used by Cooking and Alchemy.')),
      h('div', { class: 'card' }, h('h4', {}, 'Guild Upgrades'), h('p', { class: 'small muted' }, 'Guild Upgrades are shared projects: Guild Kitchen, Guild Library, Guild Shrine and Guild Ward. Give Crowns or materials to fill a project. When it is full, any member can finish it. Each level adds +2% to a bonus for every member. Each project has five levels.')),
      h('div', { class: 'card' }, h('h4', {}, 'Pet Battles'), h('p', { class: 'small muted' }, 'Pet Battles are solo duels against wild pets controlled by the game. You never fight other players here. Pick a pet and press Start duel. Use Attack, Guard and Special. A win pays Crowns and trains your active pet. The first 10 rewarded wins each day pay Crowns.')),
      h('div', { class: 'card' }, h('h4', {}, 'Home & Hall'), h('p', { class: 'small muted' }, 'Home & Hall shows your home card with your title, mount, pet, trophy and a short message. You need a home to open My Home. You can visit other player homes and sign their guestbooks. Guilds with a guild hall get a shared hall page and guestbook.')),
      h('div', { class: 'card' }, h('h4', {}, 'Treasure bonus chamber'), h('p', { class: 'small muted' }, 'Some dug treasure maps wake a guardian. The guardian protects a bonus chamber on that map. Fight the guardian from the map card. Its health stays lower when you come back after a loss. A win pays bonus Crowns, experience, Spiritstone and an item.')),
    ),
    h('h3', { style: { marginTop: '14px' } }, 'Chat commands'),
    h('p', { class: 'small muted' }, 'Chat is public. Keep it kind. Moderators are volunteers. Never share your password.'),
    cmdBox,
    h('div', { class: 'btn-row' },
      h('a', { class: 'btn sm', href: '/new-player-guide.html' }, 'New player guide'),
      h('a', { class: 'btn sm', href: '/terms.html' }, 'Terms of Service'),
      h('a', { class: 'btn sm', href: '/privacy.html' }, 'Privacy Policy'),
    ),
  ));

  api('/api/commands').then(r => {
    clear(cmdBox);
    let active = r.tabs[0].key;
    const body = h('div', {});
    const bar = h('div', { class: 'btn-row', style: { marginBottom: '8px' } });
    const draw = () => {
      bar.replaceChildren(...r.tabs.map(t => h('button', {
        class: `btn sm${t.key === active ? ' gold' : ''}`,
        onclick: () => { active = t.key; draw(); },
      }, t.label)));
      clear(body);
      const tab = r.tabs.find(t => t.key === active) || r.tabs[0];
      body.append(tab.commands.length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Command'), h('th', {}, 'What it does'))),
          h('tbody', {}, tab.commands.map(c => h('tr', {}, h('td', {}, h('code', {}, c.cmd)), h('td', { class: 'muted small' }, c.desc)))))
        : h('p', { class: 'muted small' }, 'This position has no commands of its own. It uses the commands below it.'));
    };
    draw();
    cmdBox.append(bar, body,
      h('p', { class: 'progress-note' }, 'Type a command in the chat box and press Enter. You see only your own position and the positions below it.'));
  }).catch(e => {
    clear(cmdBox);
    cmdBox.append(h('p', { class: 'red' }, e.message));
  });
}

// ---------- chat ----------------------------------------------------------
const CHANNELS = [
  ['say', 'Say', '#c9d7ff'],
  ['staff', 'Staff', '#ff9f9f'],
  ['shout', 'Shout', '#8fd48f'],
  ['tell', 'Tell', '#ff9fd0'],
  ['party', 'Party', '#7fd1ff'],
  ['alliance', 'Alliance', '#c9a6ff'],
  ['guild', 'Guild', '#ffb37f'],
  ['novice', 'Novice', '#9fe3b0'],
];
const COMPANY_COLOR = '#f0b36a';
const ANNOUNCE_CHAN = ['announce', 'Announcement', '#ffb37f'];
const NOTICE_CHAN = ['notice', 'Notice', '#7fe3d4'];
const chatCompany = () => (state && state.user && state.user.company) || null;
const isStaffUser = () => !!(state && state.user && state.user.staff && state.user.staff !== 'player');
const currentChatKey = () => `${chatCompany() ? chatCompany().key : ''}|${isStaffUser() ? 'staff' : ''}`;
function chatChannels() {
  const list = CHANNELS.filter(([key]) => key !== 'staff' || isStaffUser());
  const company = chatCompany();
  if (company) {
    const at = Math.max(0, list.findIndex(c => c[0] === 'novice'));
    list.splice(at, 0, ['company', company.name || 'Company', COMPANY_COLOR]);
  }
  return list;
}
const chanInfo = (key) => (key === 'announce' ? ANNOUNCE_CHAN
  : key === 'notice' ? NOTICE_CHAN
    : key === 'company' ? ['company', (chatCompany() && chatCompany().name) || 'Company', COMPANY_COLOR]
      : CHANNELS.find(c => c[0] === key) || CHANNELS[2]);

// Staff titles, from the top down. Each one has its own badge colour.
const STAFF = {
  owner: { label: 'Lead Game Master', icon: '♛', cls: 'gm-owner', who: 'staff-owner' },
  admin: { label: 'Administrator', icon: '✦', cls: 'gm-admin', who: 'staff-admin' },
  community: { label: 'Community Manager', icon: '❖', cls: 'gm-community', who: 'staff-community' },
  moderator: { label: 'Moderator', icon: '⚖', cls: 'gm-mod', who: 'staff-moderator' },
  support: { label: 'Player Support', icon: '✚', cls: 'gm-support', who: 'staff-support' },
};
const CHAT_TABS = [['chat', 'Chat'], ['pvp', 'PvP'], ['loot', 'Loot Log'], ['recon', 'Reconciliation']];

function renderChat() {
  if (chatBuilt) return;
  chatBuilt = true;
  const box = clear($('#chatBox'));

  const tellRow = h('div', { class: 'chat-tell', id: 'chatTellRow', style: { display: chatChannel === 'tell' ? '' : 'none' } },
    h('span', { class: 'small muted' }, 'Send to: '),
    h('input', { class: 'tellto', id: 'chatTarget', maxlength: '25', placeholder: 'Player name' }),
    h('span', { class: 'tiny muted' }, 'A tell goes to that player only.'));

  chatChanSelect = h('select', {
    class: 'chan',
    onchange: (e) => {
      chatChannel = e.target.value;
      tellRow.style.display = chatChannel === 'tell' ? '' : 'none';
      loadChat();
    },
  }, ...chatChannels().map(([k, label]) => h('option', { value: k, selected: k === chatChannel }, label)));
  chatCompanyState = currentChatKey();
  const chanSel = chatChanSelect;

  const input = h('input', {
    class: 'grow', id: 'chatInput', maxlength: '240', placeholder: 'Type here and press Enter',
    onkeydown: (e) => { if (e.key === 'Enter') sendChat(); },
  });

  const dashes = ['#c9d7ff', '#ffd479', '#8fd48f', '#ff8f8f', '#c9a6ff'].map(c =>
    h('i', { style: { background: c }, title: 'Channel colour' }));

  const logBox = h('div', { class: 'chat-log', id: 'chatLog' });
  const tabs = h('div', { class: 'chat-tabs' },
    ...CHAT_TABS.map(([k, label]) => h('button', {
      class: k === chatTab ? 'on' : '',
      onclick: () => { chatTab = k; renderChatTabs(); paintChat(); },
    }, label)));

  box.append(
    h('div', { class: 'chat-head' },
      chanSel,
      input,
      h('button', { class: 'btn sm', onclick: sendChat }, 'Chat'),
      h('div', { class: 'dots' }, ...dashes),
    ),
    tellRow,
    logBox,
    tabs,
  );
  void chanSel;
  paintChat();
}

function syncChatChannels() {
  if (!chatChanSelect) return;
  const company = chatCompany();
  const key = currentChatKey();
  if (key === chatCompanyState) return;
  chatCompanyState = key;
  const prevChannel = chatChannel;
  if (chatChannel === 'company' && !company) chatChannel = 'shout';
  if (chatChannel === 'staff' && !isStaffUser()) chatChannel = 'shout';
  clear(chatChanSelect);
  chatChanSelect.append(...chatChannels().map(([k, label]) => h('option', { value: k, selected: k === chatChannel }, label)));
  chatChanSelect.value = chatChannel;
  if (prevChannel === 'company' || prevChannel === 'staff' || chatChannel === 'company' || chatChannel === 'staff') loadChat();
}

function renderChatTabs() {
  document.querySelectorAll('.chat-tabs button').forEach((b, i) => {
    b.classList.toggle('on', CHAT_TABS[i][0] === chatTab);
  });
}

function paintChat() {
  const box = document.getElementById('chatLog');
  if (!box) return;
  clear(box);
  if (chatTab === 'pvp') {
    box.append(h('div', { class: 'chat-line' }, h('span', { class: 'sys' }, 'No PvP challenges yet.')));
    return;
  }
  if (chatTab === 'recon') {
    box.append(h('div', { class: 'chat-line' }, h('span', { class: 'sys' }, 'Nothing to reconcile.')));
    return;
  }
  if (chatTab === 'loot') {
        const loot = (state.logs || []).filter(l => /gem|jade|spiritstone|orb|map|frag|chest|loot/i.test(l)).slice(-30).reverse();
    if (!loot.length) box.append(h('div', { class: 'chat-line' }, h('span', { class: 'sys' }, 'No loot yet.')));
    for (const l of loot) {
      box.append(h('div', { class: 'chat-line' }, h('span', { class: 'ch' }, '[Loot] '), h('span', { class: 'loot' }, l)));
    }
    return;
  }
  if (!chatMessages.length) {
    const hint = {
      say: 'Nobody has spoken here yet. Say hello.',
      staff: 'No staff messages yet.',
      shout: 'Nobody has spoken on the world yet. Say hello.',
      tell: 'No tells yet. Type a player name above.',
      party: 'No party messages yet. Join a party to use this channel.',
      alliance: 'Alliance chat needs a party of nine or more players.',
      guild: 'No guild messages yet. Join a guild to use this channel.',
      company: chatCompany() ? `No ${chatCompany().name} messages yet. Say hello to your company.` : 'Join a Grand Company to use Company chat.',
      novice: 'No novice messages yet.',
    }[chatChannel] || 'Nobody has spoken yet.';
    box.append(h('div', { class: 'chat-line' }, h('span', { class: 'sys' }, hint)));
  }
  // Newest messages sit at the top. Pinned announcements and notices stay above the chat.
  const order = [
    ...chatMessages.filter(m => m.channel === 'announce' || m.channel === 'notice').reverse(),
    ...chatMessages.filter(m => m.channel !== 'announce' && m.channel !== 'notice').reverse(),
  ];
  for (const m of order) {
    const t = new Date(m.created);
    const ts = t.toLocaleTimeString('en-GB', { hour12: false });
    if (m.system) {
      const milestone = !!m.milestone;
      box.append(h('div', { class: `chat-line${milestone ? ' milestone-line' : ''}` },
        h('span', { class: 'ts' }, `[${ts}] `),
        h('span', { class: milestone ? 'milestone-text' : 'shrine-call' }, `✦ ${m.message} ✦`),
      ));
      continue;
    }
    const staff = STAFF[m.role] || null;
    const ownTell = m.channel === 'tell' && m.user_id === state.user.id;
    box.append(h('div', { class: 'chat-line' },
      h('span', { class: 'ts' }, `[${ts}] `),
      h('span', { class: 'ch', style: { color: chanInfo(m.channel === 'new' ? 'novice' : m.channel)[2] } },
        ownTell ? `You tell ${m.target_name || 'them'}: ` : `${chanInfo(m.channel === 'new' ? 'novice' : m.channel)[1]}: `),
           ownTell ? null : titleSpan(m.titleInfo, 'chat-title'),
      m.vip ? h('span', { class: 'vip-badge', title: 'Astral ViP' }, h('span', { class: 'vip-crown' }, '\u265b'), ' ViP') : null,
      staff ? h('span', { class: `gm-badge ${staff.cls}`, title: staff.label },
        h('span', { class: 'gm-crown' }, staff.icon),
        h('span', { class: 'gm-text' }, staff.label)) : null,
      ownTell ? null : h('span', { class: `${staff ? `who staff-name ${staff.who}` : 'who'}${m.vip ? ' vip-name' : ''} clickname`, title: 'View character', onclick: () => openProfile(m.username) }, m.username),
      m.mount ? (m.mount === 'Bahamut'
        ? h('span', { class: 'chat-mount mount-celestial' }, ' [✦ Bahamut ✦]')
        : h('span', { style: { color: '#c9a227', fontSize: '11px' } }, ` [${m.mount}]`)) : null,
      ownTell ? null : h('span', { class: 'who' }, ': '),
      h('span', { class: staff ? 'msg staff-say' : '' }, m.message),
      m.user_id && m.user_id !== state.user.id && m.channel !== 'notice' && m.channel !== 'announce'
        ? h('button', { class: 'chat-report', onclick: () => reportChat(m) }, 'Report') : null,
    ));
  }
  const sysLines = chatSystem.map(s => h('div', { class: 'chat-line' },
    h('span', { class: 'sys', style: { color: s.error ? '#ff5f5f' : '#9fe3b0', whiteSpace: 'pre-line' } }, s.text)));
  if (sysLines.length) box.prepend(...sysLines);
  box.scrollTop = 0;
}

async function loadChat() {
  try {
    const r = await api(`/api/chat?channel=${chatChannel}`);
    chatMessages = r.messages;
    state.online = r.online;
    if (chatTab === 'chat') paintChat();
    else paintChat();
  } catch { /* ignore */ }
}

async function reportChat(m) {
  if (!(await ask('Report message', `Report ${m.username} for this message?`))) return;
  try {
    await api('/api/report', { messageId: m.id, reason: 'Chat message' });
    toast('Report sent to the owner.', 'good');
  } catch (e) { toast(e.message, 'error'); }
}

async function sendChat() {
  const input = document.getElementById('chatInput');
  if (!input) return;
  const message = input.value.trim();
  if (!message) return;
  if (message.startsWith('/')) {
    try {
            const r = await api('/api/command', { text: message });
      const entry = { text: r.text || 'Done.', error: false };
      chatSystem.push(entry);
      // The /welcome reply fades out of the chat after 10 seconds.
      if (/^\/welcome\b/i.test(message)) {
        setTimeout(() => {
          const i = chatSystem.indexOf(entry);
          if (i !== -1) { chatSystem.splice(i, 1); paintChat(); }
        }, 10000);
      }
      input.value = '';
      chatTab = 'chat';
      renderChatTabs();
      paintChat();
      await loadChat();
    } catch (e) {
      chatSystem.push({ text: e.message, error: true });
      paintChat();
    }
    return;
  }
  const target = chatChannel === 'tell' ? (document.getElementById('chatTarget')?.value || '').trim() : '';
  if (chatChannel === 'tell' && !target) return toast('Type the name of the player first.', 'error');
  try {
    await api('/api/chat', { message, channel: chatChannel, target });
    input.value = '';
    chatTab = 'chat';
    renderChatTabs();
    await loadChat();
  } catch (e) { toast(e.message, 'error'); }
}

// ---------- boot -----------------------------------------------------------
async function boot() {
  await reportTimezone();
  try {
    state = await api('/api/state');
  } catch (e) {
    if (e.status === 401) location.href = '/';
    else toast(e.message, 'error');
    return;
  }
  noteNotices(state);
  applyTheme();
  renderStatbar();
  renderSidebar();
  renderEquip();
  renderPage();
  renderChat();
  loadChat();
  if (!state.user.verified) toast('Confirm your email in Settings to use chat.', 'error');

  chatTimer = setInterval(loadChat, 7000);
  noticeTimer = setInterval(pollNotices, 10000);
  window.addEventListener('aurelith:chat', () => loadChat());
  scheduleNightTick();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    pollNotices();
    if (state && state.night && isLocalNightNow() !== state.night.active) {
      refreshNightBoundary().then(scheduleNightTick);
    } else {
      scheduleNightTick();
    }
  });
  bossTimer = setInterval(async () => {
    try {
      await reportTimezone();
      state = await api('/api/state');
      noteNotices(state);
      renderStatbar();
      renderSidebar();
      if (LIVE_NIGHT_PAGES.has(page)) renderPage();
    } catch { /* ignore */ }
  }, 30000);
  clockTimer = setInterval(() => {
    const el = document.getElementById('actionTimer');
    if (el) el.textContent = String(timerLeft());
    const btn = document.getElementById('attackBtn');
    if (btn) btn.disabled = busy || Date.now() < attackAt;
  }, 200);
}

const hash = location.hash.replace('#', '');
if (PAGES.some(p => p[0] === hash)) page = hash;

boot();
