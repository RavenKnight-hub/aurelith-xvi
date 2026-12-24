// World atlas, exploration, housing, codex, Endless Tower, achievements and class sagas.
import { api } from './api.js';
import { h, clear, bar, fmtNum, fmtMoney, timeLeft, toast } from './ui.js';
import { renderTradeHub } from './trade.js';
import { renderCommunityHub } from './community.js';

const TOP_TABS = [
  ['map', 'World Map'],
  ['explore', 'Explore'],
  ['tower', 'Endless Tower'],
  ['trade', 'Trade Hub'],
  ['community', 'Community Hub'],
  ['achievements', 'Achievements'],
];

const EXPLORE_TABS = [
  ['sites', 'Discovery Sites'],
  ['treasure', 'Treasure Maps'],
  ['events', 'World Events'],
  ['housing', 'Housing'],
  ['lore', 'Lore Codex'],
];

const CROPS = [
  ['herb', 'Healing Herbs'],
  ['bloom', 'Moon Blooms'],
  ['gourd', 'Sun Gourd'],
  ['lotus', 'Mist Lotus'],
];

const DEFAULT_STYLES = [
  { key: 'cottage', name: 'Timber Cottage' },
  { key: 'manor', name: 'Stone Manor' },
  { key: 'lodge', name: 'Highland Lodge' },
  { key: 'villa', name: 'Coastal Villa' },
];

let tab = 'map';
let exploreSub = 'sites';
let viewMode = 'world';
let initialized = false;
let regionFocus = null;
let achFilter = 'All';
let tradeStart = null;
let communityStart = null;
let busy = false;
let renderSeq = 0;
let houseVisit = null;
let towerResult = null;

const pct = (a, b) => (b > 0 ? Math.round((Number(a || 0) / Number(b)) * 100) : 0);
const clampPct = (n, fallback = 50) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.max(4, Math.min(96, v)) : fallback;
};

function rewardText(r) {
  if (!r) return '';
  if (typeof r === 'string') return r;
  const parts = [];
  if (r.gold) parts.push(`${fmtNum(r.gold)} Crowns`);
  if (r.jade) parts.push(`${fmtNum(r.jade)} Spiritstone`);
  if (r.exp) parts.push(`${fmtNum(r.exp)} exp`);
  if (r.frags) parts.push(`${fmtNum(r.frags)} Gem Splinters`);
  if (r.item) {
    const it = r.item;
    if (typeof it === 'string') parts.push(`${it}${r.qty ? ` x${r.qty}` : ''}`);
    else parts.push(`${it.name || it.id || 'Item'}${it.qty ? ` x${it.qty}` : ''}`);
  }
  if (r.items && Array.isArray(r.items)) {
    for (const it of r.items) parts.push(typeof it === 'string' ? it : `${it.name || it.id}${it.qty ? ` x${it.qty}` : ''}`);
  }
  return parts.join(', ') || 'Rewards';
}

async function runAction(ctx, btn, fn, fallbackMessage = 'Done.') {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    const r = await fn();
    toast(r.text || fallbackMessage, 'good');
    busy = false;
    await ctx.refresh();
  } catch (e) {
    busy = false;
    if (btn) btn.disabled = false;
    toast(e.message || 'Something went wrong.', 'error');
  }
}

function jump(ctx, nextTab, sub) {
  tab = nextTab;
  if (sub) {
    if (nextTab === 'explore') exploreSub = sub;
    if (nextTab === 'trade') tradeStart = sub;
    if (nextTab === 'community') communityStart = sub;
  }
  ctx.refresh();
}

function topTabs(ctx) {
  return h('div', { class: 'wp-tabs wp-top-tabs', role: 'tablist' },
    ...TOP_TABS.map(([key, label]) => h('button', {
      class: `wp-tab${tab === key ? ' on' : ''}`, role: 'tab', 'aria-selected': tab === key ? 'true' : 'false',
      onclick: () => {
        if (tab === key) return;
        tab = key;
        ctx.refresh();
      },
    }, label)),
  );
}

function subTabs(ctx, items, active, onPick) {
  return h('div', { class: 'wp-tabs wp-subtabs' },
    ...items.map(([key, label]) => h('button', {
      class: `wp-tab${active === key ? ' on' : ''}`,
      onclick: () => onPick(key),
    }, label)),
  );
}

function staminaOf(d) {
  const s = d && d.stamina;
  if (s && typeof s === 'object') return { value: Number(s.value || 0), max: Number(s.max || 120), nextInSec: Number(s.nextInSec || 0) };
  return { value: Number(s || 0), max: 120, nextInSec: 0 };
}

function selectedContinent(d) {
  const selected = d && (d.selected || (d.profile && d.profile.continentId) || (d.profile && d.profile.continent_id));
  return (d.continents || []).find(c => c.id === selected) || null;
}

function regionPct(r) {
  if (Number.isFinite(Number(r.explorePct))) return Number(r.explorePct);
  if (Number.isFinite(Number(r.progressPct))) return Number(r.progressPct);
  const sites = r.sites || [];
  const found = sites.filter(s => s.found).length;
  const total = sites.length || 10;
  if (found > 0 || r.complete) return pct(found, total);
  return Number(r.percent) || 0;
}

function lorePct(c) {
  if (Number.isFinite(Number(c.explorePct))) return Number(c.explorePct);
  const found = Number(c.loreFound || 0);
  const total = Number(c.loreTotal || 0);
  return found + total > 0 ? pct(found, total) : 0;
}

/* ------------------------------------------------------------ World page */
export async function renderWorld(root, ctx) {
  const seq = ++renderSeq;
  clear(root);
  const wrap = h('div', { class: 'wp-root' },
    h('div', { class: 'wp-hero' },
      h('div', { class: 'wp-hero-copy' },
        h('h2', { class: 'wp-hero-title' }, 'The Three Great Continents'),
        h('p', { class: 'wp-hero-text' }, 'Choose a continent and open its full atlas. Each continent holds ten regions, one hundred discovery sites, fifty lore entries, treasure hunts, dynamic events, housing, trade and community life.'),
      ),
      h('div', { class: 'wp-hero-seal', title: 'Three continents, one atlas' }, 'III'),
    ),
    topTabs(ctx),
  );
  const body = h('div', { class: 'wp-body' }, h('div', { class: 'wp-empty' }, 'Loading the atlas…'));
  wrap.append(body);
  root.append(wrap);

  if (tab === 'trade') {
    clear(body);
    const start = tradeStart;
    tradeStart = null;
    await renderTradeHub(body, ctx, start);
    return;
  }
  if (tab === 'community') {
    clear(body);
    const start = communityStart;
    communityStart = null;
    await renderCommunityHub(body, ctx, start);
    return;
  }
  if (tab === 'tower') {
    await renderTower(body, ctx);
    return;
  }

  let d;
  try {
    d = await api('/api/world');
  } catch (e) {
    if (seq !== renderSeq || !root.isConnected) return;
    clear(body);
    body.append(h('div', { class: 'wp-card wp-error' }, h('b', {}, 'The atlas could not load. '), e.message || 'Try again.'));
    return;
  }
  if (seq !== renderSeq || !root.isConnected) return;

  if (!initialized) {
    initialized = true;
    viewMode = d.selected ? 'continent' : 'world';
  }

  if (tab === 'achievements') {
    await drawAchievements(body, ctx, seq, root);
  } else if (tab === 'explore') {
    await drawExplore(body, ctx, d, seq, root);
  } else {
    drawMap(body, ctx, d);
  }
}

/* --------------------------------------------------------------- World map */
function drawMap(root, ctx, d) {
  clear(root);
  const selected = selectedContinent(d);
  if (viewMode === 'world' || !selected) drawWorldView(root, ctx, d, selected);
  else drawContinentView(root, ctx, d, selected);
}

function mapSummary(d) {
  const st = staminaOf(d);
  const active = (d.activeEvents || []).length;
  return h('div', { class: 'wp-stats' },
    h('div', { class: 'wp-stat' }, h('span', {}, 'Travel stamina'), h('b', {}, `${fmtNum(st.value)} / ${fmtNum(st.max)}`)),
    h('div', { class: 'wp-stat' }, h('span', {}, 'Tower best floor'), h('b', {}, fmtNum((d.tower && (d.tower.best || d.tower.highest)) || 0))),
    h('div', { class: 'wp-stat' }, h('span', {}, 'Treasures waiting'), h('b', {}, fmtNum(d.mapsCount || 0))),
    h('div', { class: 'wp-stat' }, h('span', {}, 'Live world events'), h('b', {}, fmtNum(active))),
  );
}

function drawWorldView(root, ctx, d, selected) {
  const continents = d.continents || [];
  const positions = {
    valenmark: [21, 55], isenreach: [48, 22], qadresh: [80, 40],
  };
  const choose = async (continentId, btn) => {
    if (busy) return;
    busy = true;
    if (btn) btn.disabled = true;
    try {
      await api('/api/world/continent', { continentId });
      viewMode = 'continent';
      regionFocus = null;
      busy = false;
      await ctx.refresh();
    } catch (e) {
      busy = false;
      if (btn) btn.disabled = false;
      toast(e.message, 'error');
    }
  };

  const mapWrap = h('div', { class: 'wp-map-wrap wp-world-map' },
    h('img', { src: '/img/world-map.jpg', alt: 'Parchment map of the three great continents' }),
    h('div', { class: 'wp-map-cartouche' }, h('span', {}, 'The Three'), h('b', {}, 'Great Continents')),
    h('div', { class: 'wp-map-compass', title: 'Compass' }, '✦'),
    ...continents.map((c, i) => {
      const pos = positions[c.id] || [20 + i * 30, 42];
      const done = lorePct(c);
      return h('button', {
        class: `wp-world-label wp-world-label-${c.id}${selected && selected.id === c.id ? ' sel' : ''}`,
        style: { left: `${pos[0]}%`, top: `${pos[1]}%` },
        title: `Open ${c.name}`,
        onclick: (e) => choose(c.id, e.currentTarget),
      },
      h('span', {}, c.name),
      h('small', {}, `${done}% explored`));
    }),
  );

  root.append(
    mapSummary(d),
    h('div', { class: 'wp-section-head' },
      h('h3', {}, 'The known world'),
      h('span', { class: 'wp-note' }, selected ? 'Click a continent name on the map to open its full atlas.' : 'No continent is selected yet. Click one of the three names to begin.'),
    ),
    mapWrap,
    h('div', { class: 'wp-live-strip' },
      ...(d.activeEvents || []).slice(0, 3).map(ev => h('button', {
        class: 'wp-live-pill', title: ev.name, onclick: () => jump(ctx, 'explore', 'events'),
      }, h('span', { class: 'wp-dot' }), `${ev.name} · ${ev.continentName || (continents.find(c => c.id === ev.continentId) || {}).name || ''} · ${timeLeft((ev.ends || 0) - Date.now())}`)),
    ),
    h('div', { class: 'wp-section-head' }, h('h3', {}, 'Choose a continent'), h('span', { class: 'wp-note' }, 'Three massive continents. Each has its own regions, discoveries, lore, events and opportunities.')),
    h('div', { class: 'wp-grid wp-grid-3' },
      ...continents.map(c => h('div', { class: `wp-card wp-continent-card${selected && selected.id === c.id ? ' sel' : ''}` },
        h('div', { class: 'wp-card-top' },
          h('span', { class: `wp-flag wp-flag-${c.id}` }, c.name.slice(0, 1)),
          h('div', {},
            h('h4', {}, c.name),
            h('div', { class: 'wp-muted wp-small' }, c.epithet || ''),
          ),
        ),
        h('p', { class: 'wp-small' }, c.lore || ''),
        h('div', { class: 'wp-bar-label' }, h('span', {}, 'Exploration'), h('span', {}, `${lorePct(c)}%`)),
        bar(lorePct(c), 100, 'exp'),
        h('div', { class: 'wp-tiny wp-muted wp-mt' },
          `${fmtNum((c.regions || []).length)} regions · ${fmtNum((c.regions || []).reduce((n, r) => n + (r.sites || []).length, 0))} sites · Lore ${fmtNum(c.loreFound || 0)}/${fmtNum(c.loreTotal || 0)}`),
        h('div', { class: 'wp-actions wp-mt' },
          h('button', { class: 'wp-btn wp-btn-gold', disabled: busy, onclick: (e) => choose(c.id, e.currentTarget) }, selected && selected.id === c.id ? 'Open full map' : 'Explore continent'),
          selected && selected.id === c.id ? h('span', { class: 'wp-badge wp-badge-green' }, 'Current') : null,
        ),
      )),
    ),
  );
}

function hotspotButtons(ctx, d, c) {
  const ev = (d.activeEvents || []).find(e => e.continentId === c.id);
  const items = [
    ['⚑', 'Explore Sites', () => jump(ctx, 'explore', 'sites')],
    ['✦', 'Treasure Maps', () => jump(ctx, 'explore', 'treasure')],
    ['◈', ev ? 'World Event: Live' : 'World Events', () => jump(ctx, 'explore', 'events')],
    ['⌂', 'Housing', () => jump(ctx, 'explore', 'housing')],
    ['✎', 'Lore Codex', () => jump(ctx, 'explore', 'lore')],
    ['▲', 'Endless Tower', () => jump(ctx, 'tower')],
    ['⚖', 'Trade Hub', () => jump(ctx, 'trade', 'commissions')],
    ['☺', 'Community Hub', () => jump(ctx, 'community', 'friends')],
  ];
  return h('div', { class: 'wp-hotspot-dock' },
    ...items.map(([icon, label, fn]) => h('button', { class: `wp-hotspot${label.includes('Live') ? ' live' : ''}`, onclick: fn },
      h('span', { class: 'wp-hot-icon' }, icon), h('span', {}, label))),
  );
}

function drawContinentView(root, ctx, d, c) {
  const regions = c.regions || [];
  let focus = regions.find(r => r.id === regionFocus) || regions[0] || null;
  const st = staminaOf(d);
  const activeEvent = (d.activeEvents || []).find(e => e.continentId === c.id);
  const mapWrap = h('div', { class: `wp-map-wrap wp-continent-map wp-cont-${c.id}` },
    h('img', { src: `/img/map-${c.id}.jpg`, alt: `Parchment map of ${c.name}` }),
    h('div', { class: 'wp-map-cont-title' }, h('b', {}, c.name), h('small', {}, c.epithet || '')),
    ...regions.map(r => {
      const p = regionPct(r);
      return h('button', {
        class: `wp-region-node${r.complete || p >= 100 ? ' complete' : ''}${r.locked ? ' locked' : ''}${focus && focus.id === r.id ? ' sel' : ''}`,
        style: { left: `${clampPct(r.x)}%`, top: `${clampPct(r.y)}%` },
        title: `${r.name} · level ${fmtNum(r.level)} · ${p}% explored${r.complete ? ' · complete' : ''}${r.locked && r.lockedReason ? ` · ${r.lockedReason}` : ''}`,
        onclick: () => { regionFocus = r.id; ctx.refresh(); },
      },
      h('span', { class: 'wp-region-pin' }, r.locked && !r.complete && p < 100 ? '🔒' : (r.complete || p >= 100 ? '✓' : fmtNum(p))),
      h('span', { class: 'wp-region-name' }, r.name));
    }),
    activeEvent ? h('div', { class: 'wp-map-event' },
      h('span', { class: 'wp-dot' }), h('b', {}, activeEvent.name),
      h('span', {}, ` · ends ${timeLeft((activeEvent.ends || 0) - Date.now())}`),
      h('button', { class: 'wp-btn wp-btn-sm wp-btn-gold', onclick: () => jump(ctx, 'explore', 'events') }, 'Join'),
    ) : null,
    hotspotButtons(ctx, d, c),
  );

  const siteCount = (focus && focus.sites ? focus.sites.filter(s => s.found).length : 0);
  const focusedCard = focus ? h('div', { class: 'wp-card wp-region-detail' },
    h('div', { class: 'wp-card-top' },
      h('div', {},
        h('h4', {}, focus.name),
        h('div', { class: 'wp-muted wp-small' }, `Required level ${fmtNum(focus.level || 1)} · ${focus.desc || ''}`),
      ),
      focus.locked
        ? h('span', { class: 'wp-badge', title: focus.lockedReason || '' }, 'Locked')
        : h('span', { class: `wp-badge${focus.complete ? ' wp-badge-green' : ''}` }, focus.complete ? 'Complete' : `${regionPct(focus)}%`),
    ),
    focus.locked && focus.lockedReason ? h('div', { class: 'wp-muted wp-small wp-mt-sm' }, `🔒 ${focus.lockedReason}`) : null,
    h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, 'Region exploration'), h('span', {}, `${fmtNum(siteCount)} / ${fmtNum((focus.sites || []).length)} sites · Lore ${fmtNum(focus.loreFound || 0)}/${fmtNum(focus.loreTotal || 5)}`)),
    bar(regionPct(focus), 100, 'exp'),
    h('div', { class: 'wp-site-preview' },
      ...(focus.sites || []).map(s => h('div', { class: `wp-mini-site${s.found ? ' found' : ''}` },
        h('span', {}, s.found ? '✓' : '·'), h('span', {}, s.name), h('small', {}, s.kind || 'Site'))),
    ),
    h('div', { class: 'wp-actions wp-mt' },
      h('button', { class: 'wp-btn wp-btn-gold', disabled: !!focus.locked, title: focus.lockedReason || '', onclick: () => { exploreSub = 'sites'; jump(ctx, 'explore', 'sites'); } }, focus.locked ? 'Region locked' : 'Explore this region'),
      h('button', { class: 'wp-btn', onclick: () => { exploreSub = 'lore'; jump(ctx, 'explore', 'lore'); } }, 'Open lore codex'),
    ),
  ) : h('div', { class: 'wp-empty' }, 'No regions on this continent yet.');

  root.append(
    h('div', { class: 'wp-continent-bar' },
      h('button', { class: 'wp-btn', onclick: () => { viewMode = 'world'; ctx.refresh(); } }, '← World view'),
      h('div', { class: 'wp-continent-title' },
        h('h3', {}, c.name),
        h('span', { class: 'wp-muted wp-small' }, `${c.epithet || ''} · Exploration ${lorePct(c)}% · Lore ${fmtNum(c.loreFound || 0)}/${fmtNum(c.loreTotal || 0)}`),
      ),
      h('div', { class: 'wp-stamina' }, h('span', {}, 'Travel stamina'), h('b', {}, `${fmtNum(st.value)} / ${fmtNum(st.max)}`),
        st.nextInSec ? h('small', {}, `+1 in ${timeLeft(st.nextInSec * 1000)}`) : null),
    ),
    mapWrap,
    h('div', { class: 'wp-section-head' }, h('h3', {}, 'What you can do here'), h('span', { class: 'wp-note' }, 'Open any activity from the map pins above or from this panel.')),
    h('div', { class: 'wp-activity-grid' },
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'explore', 'sites') }, h('b', {}, '⚑ Discovery'), h('span', {}, 'Survey 100 sites across ten regions.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'explore', 'treasure') }, h('b', {}, '✦ Treasure Maps'), h('span', {}, 'Buy maps, read clues and dig for rare loot.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'explore', 'events') }, h('b', {}, '◈ World Events'), h('span', {}, activeEvent ? `${activeEvent.name} is live now.` : 'Take part in rotating continent events.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'explore', 'housing') }, h('b', {}, '⌂ Housing'), h('span', {}, 'Own a home, grow crops and visit friends.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'explore', 'lore') }, h('b', {}, '✎ Lore Codex'), h('span', {}, 'Recover the history of the continent.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'tower') }, h('b', {}, '▲ Endless Tower'), h('span', {}, 'Climb forever against stronger floor bosses.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'trade', 'commissions') }, h('b', {}, '⚖ Trade Hub'), h('span', {}, 'Commissions, shops, sockets, markets and mastery.')),
      h('button', { class: 'wp-activity', onclick: () => jump(ctx, 'community', 'friends') }, h('b', {}, '☺ Community Hub'), h('span', {}, 'Friends, mentors, events, guild halls and projects.')),
    ),
    h('div', { class: 'wp-grid wp-grid-2 wp-mt' },
      focusedCard,
      h('div', { class: 'wp-card' },
        h('h4', {}, 'Regions of ' + c.name),
        h('div', { class: 'wp-region-list' },
          ...regions.map(r => h('button', {
            class: `wp-region-row${focus && focus.id === r.id ? ' sel' : ''}${r.complete || regionPct(r) >= 100 ? ' complete' : ''}`,
            onclick: () => { regionFocus = r.id; ctx.refresh(); },
          },
          h('span', { class: 'wp-region-row-name' }, r.name),
          h('span', { class: 'wp-region-row-meta' }, `Lv ${fmtNum(r.level)} · ${regionPct(r)}%`),
          h('span', { class: 'wp-region-row-arrow' }, '›'))),
        ),
      ),
    ),
  );
}

/* ------------------------------------------------------------- Explore tab */
async function drawExplore(root, ctx, d, seq, topRoot) {
  clear(root);
  const c = selectedContinent(d) || (d.continents || [])[0];
  root.append(
    subTabs(ctx, EXPLORE_TABS, exploreSub, (key) => { exploreSub = key; ctx.refresh(); }),
  );
  const box = h('div', { class: 'wp-explore-box' }, h('div', { class: 'wp-empty' }, 'Loading…'));
  root.append(box);

  if (exploreSub === 'sites') drawSites(box, ctx, d, c);
  else if (exploreSub === 'treasure') await drawTreasure(box, ctx, d, seq, topRoot);
  else if (exploreSub === 'events') drawWorldEvents(box, ctx, d);
  else if (exploreSub === 'housing') await drawHousing(box, ctx, d, seq, topRoot);
  else await drawLore(box, ctx, d, seq, topRoot);
}

function drawSites(root, ctx, d, c) {
  clear(root);
  const st = staminaOf(d);
  const cost = 10;
  const totalSites = (c.regions || []).reduce((n, r) => n + (r.sites || []).length, 0);
  const foundSites = (c.regions || []).reduce((n, r) => n + (r.sites || []).filter(s => s.found).length, 0);
  root.append(
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, `${c.name} — Discovery Sites`),
          h('div', { class: 'wp-muted wp-small' }, `${fmtNum(foundSites)} of ${fmtNum(totalSites)} sites surveyed · ${fmtNum((c.loreFound || 0))} of ${fmtNum(c.loreTotal || 0)} lore entries found`),
        ),
        h('span', { class: 'wp-badge wp-badge-gold' }, `${lorePct(c)}% explored`),
      ),
      h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, `Travel stamina ${fmtNum(st.value)} / ${fmtNum(st.max)}`), h('span', {}, st.nextInSec ? `+1 in ${timeLeft(st.nextInSec * 1000)}` : 'Full')),
      bar(st.value, st.max, 'exp'),
      h('p', { class: 'wp-note' }, `Each survey costs ${cost} stamina and reveals a new site. Survey sites in order. Discover all sites in a region to unlock the next region. Each region has a character level requirement. A survey can recover a lore entry and find a treasure map.`),
    ),
    ...(c.regions || []).map((r, idx) => {
      const found = (r.sites || []).filter(s => s.found).length;
      const firstOpen = idx === 0 || (!r.locked && found < (r.sites || []).length && (c.regions || []).slice(0, idx).every(x => (x.sitesComplete ?? x.sitesFound >= x.sitesTotal)));
      return h('details', { class: `wp-region-accordion${r.locked ? ' locked' : ''}`, open: firstOpen ? true : undefined },
        h('summary', {},
          h('span', { class: 'wp-sum-name' }, r.name),
          h('span', { class: 'wp-sum-meta' }, `Lv ${fmtNum(r.level)} · ${fmtNum(found)}/${fmtNum((r.sites || []).length)} · ${regionPct(r)}%`),
          r.locked
            ? h('span', { class: 'wp-badge', title: r.lockedReason || '' }, 'Locked')
            : (r.complete || regionPct(r) >= 100 ? h('span', { class: 'wp-badge wp-badge-green' }, 'Complete') : null),
        ),
        h('p', { class: 'wp-muted wp-small wp-region-desc' }, r.locked && r.lockedReason ? `🔒 ${r.lockedReason}` : (r.desc || '')),
        h('div', { class: 'wp-site-list' },
          ...(r.sites || []).map(s => {
            const locked = !!s.locked;
            return h('div', { class: `wp-site-row${s.found ? ' found' : ''}${locked ? ' locked' : ''}` },
              h('div', { class: 'wp-site-info' },
                h('div', { class: 'wp-site-title' },
                  h('span', { class: 'wp-site-kind' }, s.kind || 'Unknown'),
                  h('b', {}, s.name || 'Undiscovered Site'),
                  s.found ? h('span', { class: 'wp-badge wp-badge-green' }, 'Found') : null,
                  locked ? h('span', { class: 'wp-badge' }, 'Locked') : null,
                ),
                h('div', { class: 'wp-muted wp-small' }, s.desc || ''),
              ),
              s.found
                ? h('span', { class: 'wp-site-done' }, '✓ Surveyed')
                : locked
                  ? h('span', { class: 'wp-site-locked', title: s.lockedReason || 'Locked' }, s.lockedReason || 'Locked')
                  : h('button', {
                    class: 'wp-btn wp-btn-gold wp-btn-sm',
                    disabled: busy || st.value < cost,
                    title: st.value < cost ? 'Not enough travel stamina.' : `Survey for ${cost} stamina`,
                    onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/explore', { siteId: s.id })),
                  }, busy ? '…' : `Survey · ${cost}`),
            );
          }),
        ),
      );
    }),
  );
}

async function loadTreasureMaps(d) {
  let maps = d.maps || d.treasureMaps || d.mapsList || d.ownedMaps ||
    (d.treasure && Array.isArray(d.treasure) ? d.treasure : (d.treasure && d.treasure.maps)) || null;
  if (Array.isArray(maps)) return maps;
  try {
    const r = await api('/api/world/treasure');
    maps = Array.isArray(r) ? r : (r.maps || r.treasureMaps || r.treasure || []);
    return Array.isArray(maps) ? maps : [];
  } catch { return []; }
}

async function drawTreasure(root, ctx, d, seq, topRoot) {
  const c = selectedContinent(d);
  const maps = await loadTreasureMaps(d);
  if (seq !== renderSeq || !topRoot.isConnected) return;
  clear(root);
  const nameFor = (mid) => {
    const cont = (d.continents || []).find(x => x.id === mid);
    return cont ? cont.name : 'Unknown lands';
  };
  root.append(
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, 'Treasure Maps'),
          h('div', { class: 'wp-muted wp-small' }, `${fmtNum(maps.length)} map${maps.length === 1 ? '' : 's'} in your pack · ${d.mapsCount || maps.length} ready to dig`),
        ),
        h('button', {
          class: 'wp-btn wp-btn-gold', disabled: busy,
          title: 'Buy a random treasure map for the selected continent.',
          onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/treasure/buy', {})),
        }, busy ? 'Buying…' : 'Buy map · 300 Crowns'),
      ),
      h('p', { class: 'wp-note' }, 'Monsters, discoveries and world events can find maps. A map holds a clue and a region. Dig a map to claim Crowns, experience, Spiritstone and rare items. Higher tier maps give better rewards. Some caches wake a guardian who holds a bonus chamber.'),
    ),
  );

  if (!maps.length) {
    root.append(h('div', { class: 'wp-card wp-empty-card' },
      h('b', {}, 'No treasure maps yet.'),
      h('p', { class: 'wp-muted wp-small' }, 'Buy a map above, or survey discovery sites. Every survey has a chance to find a map.'),
      h('button', { class: 'wp-btn', onclick: () => jump(ctx, 'explore', 'sites') }, 'Open discovery sites'),
    ));
    return;
  }

  const sorted = [...maps].sort((a, b) => Number(a.dug ? 1 : 0) - Number(b.dug ? 1 : 0) || (b.tier || 1) - (a.tier || 1));
  root.append(h('div', { class: 'wp-grid wp-grid-2' },
    ...sorted.map(m => {
      const contName = nameFor(m.continents_id || m.continentId);
      const tier = Number(m.tier || 1);
      const dug = !!m.dug;
      return h('div', { class: `wp-card wp-map-card${dug ? ' dug' : ''}` },
        h('div', { class: 'wp-card-top' },
          h('div', {},
            h('h4', {}, `Treasure Map · Tier ${fmtNum(tier)}`),
            h('div', { class: 'wp-muted wp-small' }, `${contName}${m.regionName ? ` · ${m.regionName}` : ''}`),
          ),
          h('span', { class: `wp-badge${dug ? '' : ' wp-badge-gold'}` }, dug ? 'Dug' : 'Clue ready'),
        ),
        h('p', { class: 'wp-clue' }, `“${m.clue || 'A mark in the atlas points to a hidden cache.'}”`),
        dug
          ? h('div', {},
            h('div', { class: 'wp-muted wp-small' }, 'You have already claimed this cache.'),
            m.guardian && m.guardian.waiting
              ? h('div', { class: 'wp-guardian', style: { marginTop: '6px' } },
                h('div', { class: 'wp-muted wp-small' }, `${m.guardian.name} guards a bonus chamber here.${m.guardian.hp != null ? ` (${fmtNum(m.guardian.hp)} / ${fmtNum(m.guardian.maxHp)} health)` : ''}`),
                h('button', {
                  class: 'wp-btn wp-btn-gold', disabled: busy,
                  onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/treasure/guardian/fight', { id: m.guardian.id })),
                }, busy ? 'Fighting…' : 'Enter bonus chamber'))
              : (m.guardian && m.guardian.defeated
                ? h('div', { class: 'wp-muted wp-small', style: { marginTop: '4px' } }, `Bonus chamber cleared (${m.guardian.name}).`)
                : null))
          : h('button', {
            class: 'wp-btn wp-btn-gold', disabled: busy,
            onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/treasure/dig', { id: m.id })),
          }, busy ? 'Digging…' : 'Dig for treasure'),
      );
    }),
  ));
}

function drawWorldEvents(root, ctx, d) {
  clear(root);
  const events = d.activeEvents || [];
  const continents = d.continents || [];
  root.append(
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, 'World Events'),
          h('div', { class: 'wp-muted wp-small' }, 'Each continent runs its own rotating event. Events change every 30 minutes.'),
        ),
        h('button', { class: 'wp-btn', onclick: () => { communityStart = 'events'; jump(ctx, 'community', 'events'); } }, 'Community events →'),
      ),
    ),
  );
  if (!events.length) {
    root.append(h('div', { class: 'wp-card wp-empty-card' }, h('b', {}, 'No world events are active right now.'), h('p', { class: 'wp-muted wp-small' }, 'Return in a few minutes or check the Community Hub for player events.')));
    return;
  }
  root.append(h('div', { class: 'wp-grid wp-grid-2' },
    ...events.map(ev => {
      const cont = continents.find(x => x.id === ev.continentId);
      return h('div', { class: 'wp-card wp-event-card' },
        h('div', { class: 'wp-card-top' },
          h('div', {},
            h('div', { class: 'wp-event-cont' }, cont ? cont.name : ev.continentName || 'The world'),
            h('h4', {}, ev.name),
          ),
          h('span', { class: 'wp-badge wp-badge-gold wp-live-badge' }, '● Live'),
        ),
        h('p', { class: 'wp-small' }, ev.desc || 'A world event is underway.'),
        h('div', { class: 'wp-kv' }, h('span', {}, 'Reward'), h('b', {}, ev.rewardText || 'Crowns, experience and a chance of a treasure map')),
        h('div', { class: 'wp-kv' }, h('span', {}, 'Ends in'), h('b', {}, timeLeft((ev.ends || 0) - Date.now()))),
        h('div', { class: 'wp-actions wp-mt' },
          h('button', {
            class: 'wp-btn wp-btn-gold', disabled: busy,
            onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/event/join', { continentId: ev.continentId })),
          }, busy ? 'Joining…' : 'Take part'),
          h('button', { class: 'wp-btn', onclick: () => { viewMode = 'continent'; regionFocus = null; tab = 'map'; ctx.refresh(); } }, 'Open continent map'),
        ),
      );
    }),
  ));
}

function styleList(styles) {
  if (!Array.isArray(styles) || !styles.length) return DEFAULT_STYLES;
  return styles.map(s => typeof s === 'string' ? { key: s, name: s } : { key: s.key || s.id || s.name, name: s.name || s.label || s.key });
}

function allRegionsOf(d, hdata) {
  if (hdata && Array.isArray(hdata.regions) && hdata.regions.length) {
    return hdata.regions.map(r => ({ id: r.id, name: r.name, continentId: r.continentId || r.continent_id || (hdata.continents || []).find(c => c.id === r.continentId)?.id || '', continentName: r.continentName || '' }));
  }
  const out = [];
  for (const c of d.continents || []) for (const r of c.regions || []) out.push({ id: r.id, name: r.name, continentId: c.id, continentName: c.name });
  return out;
}

function gardenOf(mine) {
  if (!mine) return [];
  if (Array.isArray(mine.garden)) return mine.garden;
  if (typeof mine.garden === 'string') {
    try { return JSON.parse(mine.garden || '[]'); } catch { return []; }
  }
  if (typeof mine.garden_json === 'string') {
    try { return JSON.parse(mine.garden_json || '[]'); } catch { return []; }
  }
  return [];
}

async function drawHousing(root, ctx, d, seq, topRoot) {
  let hdata;
  try { hdata = await api('/api/world/housing'); } catch (e) {
    if (seq !== renderSeq) return;
    clear(root);
    root.append(h('div', { class: 'wp-card wp-error' }, e.message));
    return;
  }
  if (seq !== renderSeq || !topRoot.isConnected) return;
  clear(root);
  const mine = hdata.mine || hdata.housing || null;
  const styles = styleList(hdata.styles);
  const regions = allRegionsOf(d, hdata);
  const styleSelect = (current) => h('select', { class: 'wp-input' },
    ...styles.map(s => h('option', { value: s.key, selected: s.key === current }, s.name)));

  root.append(
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, 'Housing'),
          h('div', { class: 'wp-muted wp-small' }, mine ? 'Your home is open. Grow crops, change your style and welcome visitors.' : 'Buy a private plot on any continent. Any player can own one home.'),
        ),
        mine ? h('span', { class: 'wp-badge wp-badge-green' }, `Visits: ${fmtNum(mine.visitors || 0)}`) : h('span', { class: 'wp-badge wp-badge-gold' }, '50,000 Crowns'),
      ),
    ),
  );

  if (mine) {
    const nameIn = h('input', { class: 'wp-input', type: 'text', maxlength: '40', value: mine.name || 'My Home', 'aria-label': 'Home name' });
    const styleSel = styleSelect(mine.style || styles[0].key);
    const visitBox = h('input', { type: 'checkbox', checked: !!mine.visitors, 'aria-label': 'Allow visitors' });
    const cont = (d.continents || []).find(c => c.id === mine.continentId || c.id === mine.continent_id);
    const region = (cont && (cont.regions || []).find(r => r.id === mine.regionId || r.id === mine.region_id));
    root.append(
      h('div', { class: 'wp-grid wp-grid-2' },
        h('div', { class: 'wp-card' },
          h('h4', {}, mine.name || 'My Home'),
          h('div', { class: 'wp-muted wp-small' }, `${cont ? cont.name : 'Unknown continent'}${region ? ` · ${region.name}` : ''} · Level ${fmtNum(mine.level || 1)}`),
          h('div', { class: 'wp-form-row wp-mt' },
            h('label', { class: 'wp-field' }, h('span', {}, 'Home name'), nameIn),
            h('label', { class: 'wp-field' }, h('span', {}, 'Style'), styleSel),
          ),
          h('label', { class: 'wp-check' }, visitBox, h('span', {}, 'Let other players visit my home')),
          h('div', { class: 'wp-actions wp-mt' },
            h('button', {
              class: 'wp-btn wp-btn-gold', disabled: busy,
              onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/housing/update', {
                name: nameIn.value.trim(), style: styleSel.value, visitors: visitBox.checked,
              })),
            }, 'Save home'),
          ),
        ),
        h('div', { class: 'wp-card' },
          h('h4', {}, 'Garden'),
          h('div', { class: 'wp-muted wp-small' }, 'Four plots. Planting costs 100 Crowns. Crops grow in one minute and give herbs.'),
          h('div', { class: 'wp-garden' },
            ...Array.from({ length: 4 }, (_, i) => {
              const plot = gardenOf(mine)[i];
              const planted = !!(plot && plot.crop);
              return h('div', { class: `wp-plot${planted ? ' planted' : ''}` },
                h('div', { class: 'wp-plot-num' }, `Plot ${i + 1}`),
                planted
                  ? h('div', {},
                    h('b', {}, CROPS.find(c => c[0] === plot.crop)?.[1] || plot.crop || 'Crop'),
                    (plot.readyAt ?? plot.ready_at) && (plot.readyAt ?? plot.ready_at) > Date.now()
                      ? h('div', { class: 'wp-muted wp-tiny' }, `Ready in ${timeLeft((plot.readyAt ?? plot.ready_at) - Date.now())}`)
                      : h('div', { class: 'wp-green wp-tiny' }, 'Ready to harvest'),
                  )
                  : h('div', { class: 'wp-muted wp-tiny' }, 'Empty soil'),
                planted
                  ? h('button', {
                    class: 'wp-btn wp-btn-sm wp-btn-gold',
                    disabled: busy || ((plot.readyAt ?? plot.ready_at) && (plot.readyAt ?? plot.ready_at) > Date.now()),
                    onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/housing/harvest', { index: i })),
                  }, (plot.readyAt ?? plot.ready_at) && (plot.readyAt ?? plot.ready_at) > Date.now() ? 'Growing' : 'Harvest')
                  : (() => {
                    const cropSel = h('select', { class: 'wp-input wp-input-sm', 'aria-label': 'Crop' }, ...CROPS.map(([k, n]) => h('option', { value: k }, n)));
                    return h('div', { class: 'wp-plot-plant' },
                      cropSel,
                      h('button', {
                        class: 'wp-btn wp-btn-sm', disabled: busy,
                        onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/housing/plant', { index: i, crop: cropSel.value })),
                      }, 'Plant · 100'),
                    );
                  })(),
              );
            }),
          ),
        ),
      ),
    );
  } else {
    const nameIn = h('input', { class: 'wp-input', type: 'text', maxlength: '40', placeholder: 'Name your home', 'aria-label': 'Home name' });
    const regionSel = h('select', { class: 'wp-input', 'aria-label': 'Home region' },
      ...regions.map(r => h('option', { value: `${r.continentId}|${r.id}` }, `${r.continentName || r.continentId} — ${r.name}`)));
    const styleSel = styleSelect(styles[0].key);
    root.append(h('div', { class: 'wp-card' },
      h('h4', {}, 'Buy a plot'),
      h('p', { class: 'wp-muted wp-small' }, 'Choose a region on any continent. A plot costs 50,000 Crowns. You can rename it and change its style later.'),
      h('div', { class: 'wp-form-row' },
        h('label', { class: 'wp-field' }, h('span', {}, 'Home name'), nameIn),
        h('label', { class: 'wp-field' }, h('span', {}, 'Region'), regionSel),
        h('label', { class: 'wp-field' }, h('span', {}, 'Style'), styleSel),
      ),
      h('div', { class: 'wp-actions wp-mt' },
        h('button', {
          class: 'wp-btn wp-btn-gold', disabled: busy,
          onclick: (e) => {
            const [continentId, regionId] = regionSel.value.split('|');
            return runAction(ctx, e.currentTarget, () => api('/api/world/housing/buy', {
              continentId, regionId, name: nameIn.value.trim() || 'My Home', style: styleSel.value,
            }));
          },
        }, 'Buy plot · 50,000 Crowns'),
      ),
    ));
  }

  const visitName = h('input', { class: 'wp-input', type: 'text', maxlength: '25', placeholder: 'Player name', 'aria-label': 'Player name to visit' });
  root.append(h('div', { class: 'wp-card' },
    h('h4', {}, 'Visit a home'),
    h('div', { class: 'wp-form-row' },
      h('label', { class: 'wp-field' }, h('span', {}, 'Player name'), visitName),
      h('button', {
        class: 'wp-btn', disabled: busy,
        onclick: async (e) => {
          if (busy) return;
          const uname = visitName.value.trim();
          if (!uname) return toast('Type a player name first.', 'error');
          busy = true;
          e.currentTarget.disabled = true;
          try {
            const r = await api('/api/world/housing/visit', { username: uname });
            houseVisit = r;
            toast(r.text || 'Visited the home.', 'good');
            busy = false;
            await ctx.refresh();
          } catch (err) {
            busy = false;
            e.currentTarget.disabled = false;
            toast(err.message, 'error');
          }
        },
      }, 'Visit home'),
    ),
    houseVisit ? h('div', { class: 'wp-visit-card' },
      h('b', {}, `${houseVisit.owner ? houseVisit.owner.username || houseVisit.owner : 'Player'}'s home`),
      h('div', { class: 'wp-small' }, `${houseVisit.home ? houseVisit.home.name || 'A quiet home' : 'A quiet home'}${houseVisit.home && houseVisit.home.style ? ` · ${houseVisit.home.style}` : ''}`),
      h('div', { class: 'wp-muted wp-tiny' }, houseVisit.text || 'You look around and leave a kind note.'),
    ) : null,
  ));
}

async function drawLore(root, ctx, d, seq, topRoot) {
  let entries = (d.lore && d.lore.entries) || d.loreEntries || [];
  if (!Array.isArray(entries) || !entries.length) {
    try {
      const r = await api('/api/world/lore');
      entries = Array.isArray(r) ? r : (r.entries || r.lore || []);
    } catch { entries = []; }
  }
  if (seq !== renderSeq || !topRoot.isConnected) return;
  clear(root);
  const continents = d.continents || [];
  const total = d.lore && typeof d.lore === 'object' ? Number(d.lore.total || 0) : continents.reduce((n, c) => n + Number(c.loreTotal || 0), 0);
  const found = d.lore && typeof d.lore === 'object' ? Number(d.lore.found || entries.length) : entries.length;
  root.append(
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, 'Lore Codex'),
          h('div', { class: 'wp-muted wp-small' }, `Recovered ${fmtNum(found)} of ${fmtNum(total)} lore entries. Survey discovery sites to find more.`),
        ),
        h('button', { class: 'wp-btn', onclick: () => jump(ctx, 'explore', 'sites') }, 'Survey sites →'),
      ),
      h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, 'Codex progress'), h('span', {}, `${pct(found, total)}%`)),
      bar(found, Math.max(1, total), 'exp'),
    ),
    h('div', { class: 'wp-grid wp-grid-3 wp-mt' },
      ...continents.map(c => h('div', { class: 'wp-card' },
        h('div', { class: 'wp-card-top' }, h('b', {}, c.name), h('span', { class: 'wp-badge' }, `${fmtNum(c.loreFound || 0)} / ${fmtNum(c.loreTotal || 0)}`)),
        h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, 'Entries'), h('span', {}, `${pct(c.loreFound || 0, c.loreTotal || 0)}%`)),
        bar(c.loreFound || 0, Math.max(1, c.loreTotal || 0), 'exp'),
        ...(c.regions || []).map(r => h('div', { class: 'wp-kv wp-kv-sm' },
          h('span', {}, r.name), h('span', { class: 'wp-muted' }, `${fmtNum(r.loreFound || 0)}/${fmtNum(r.loreTotal || 5)}`))),
      )),
    ),
    h('div', { class: 'wp-section-head' }, h('h3', {}, 'Recovered entries')),
  );
  if (!entries.length) {
    root.append(h('div', { class: 'wp-card wp-empty-card' },
      h('b', {}, 'No lore entries recovered yet.'),
      h('p', { class: 'wp-muted wp-small' }, 'Survey discovery sites on any continent. Every second new site can uncover a lore entry from its region.'),
    ));
    return;
  }
  const byCont = new Map();
  for (const e of entries) {
    const cid = e.continentId || e.continents_id || 'unknown';
    if (!byCont.has(cid)) byCont.set(cid, []);
    byCont.get(cid).push(e);
  }
  root.append(h('div', { class: 'wp-lore-list' },
    ...[...byCont.entries()].map(([cid, list]) => {
      const c = continents.find(x => x.id === cid);
      return h('div', {},
        h('h4', { class: 'wp-lore-cont' }, c ? c.name : 'Unknown lands'),
        h('div', { class: 'wp-grid wp-grid-2' },
          ...list.map(e => h('div', { class: 'wp-card wp-lore-card' },
            h('b', {}, e.title || 'Recovered page'),
            h('p', { class: 'wp-muted wp-small wp-mt-sm' }, e.text || ''),
          )),
        ),
      );
    }),
  ));
}

/* ------------------------------------------------------------- Achievements */
async function drawAchievements(root, ctx, seq, topRoot) {
  clear(root);
  root.append(h('div', { class: 'wp-empty' }, 'Loading achievements…'));
  let d;
  try { d = await api('/api/world/achievements'); } catch (e) {
    if (seq !== renderSeq) return;
    clear(root);
    root.append(h('div', { class: 'wp-card wp-error' }, e.message));
    return;
  }
  if (seq !== renderSeq || !topRoot.isConnected) return;
  clear(root);
  const all = d.list || d.achievements || [];
  const milestones = d.milestones || [];
  const cats = ['All', ...new Set(all.map(a => a.category || 'General')), ...(milestones.length ? ['Milestones'] : [])];
  if (!cats.includes(achFilter)) achFilter = 'All';
  const points = Number(d.points ?? all.reduce((n, a) => n + (a.claimed ? Number(a.points || 10) : 0), 0));
  const claimedCount = Number(d.claimedCount ?? all.filter(a => a.claimed).length);
  const total = Number(d.total ?? all.length);
  const msDone = Number(d.milestoneCount ?? milestones.filter(m => m.done).length);
  const msTotal = Number(d.milestoneTotal ?? milestones.length);
  const secretCount = all.filter(a => a.secret).length;
  root.append(
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, 'Achievement Book'),
          h('div', { class: 'wp-muted wp-small' }, `${fmtNum(claimedCount)} of ${fmtNum(total)} achievements claimed · ${fmtNum(msDone)} of ${fmtNum(msTotal)} milestones reached.`),
        ),
        h('div', { class: 'wp-actions' },
          secretCount ? h('span', { class: 'wp-badge wp-badge-secret' }, `${fmtNum(secretCount)} secret`) : null,
          h('span', { class: 'wp-badge wp-badge-gold' }, `${fmtNum(points)} points`),
        ),
      ),
      h('p', { class: 'wp-note' }, d.keeper
        ? 'The secret archive is open for RavenKnight. Claim rewards from finished achievements. Milestones unlock automatically and announce in global chat.'
        : 'Explore, fight, craft, trade, make friends and climb the Endless Tower. Milestones unlock automatically and announce in global chat. Claim rewards from every finished achievement.'),
    ),
    subTabs(ctx, cats.map(c => [c, c]), achFilter, (key) => { achFilter = key; ctx.refresh(); }),
  );
  if (achFilter === 'Milestones') {
    if (!milestones.length) {
      root.append(h('div', { class: 'wp-card wp-empty-card' }, 'No milestones yet.'));
      return;
    }
    root.append(h('div', { class: 'wp-grid wp-grid-2' },
      ...milestones.map(m => {
        const need = Math.max(1, Number(m.need || 1));
        const raw = Number(m.have || 0);
        const have = Math.min(need, raw);
        const done = !!m.done || raw >= need;
        return h('div', { class: `wp-card wp-ach-card wp-milestone-card${done ? ' done' : ''}` },
          h('div', { class: 'wp-card-top' },
            h('div', {},
              h('div', { class: 'wp-tiny wp-muted' }, `${String(m.category || 'Milestone').toUpperCase()} · MILESTONE`),
              h('h4', {}, m.name || m.key),
            ),
            h('span', { class: `wp-badge${done ? ' wp-badge-green' : ''}` }, done ? 'Reached' : `${fmtNum(have)}/${fmtNum(need)}`),
          ),
          h('p', { class: 'wp-muted wp-small' }, m.desc || ''),
          m.reward ? h('p', { class: 'wp-small' }, h('span', { class: 'wp-muted' }, 'Reward: '), rewardText(m.reward)) : null,
          h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, 'Progress'), h('span', {}, `${fmtNum(have)} / ${fmtNum(need)}`)),
          bar(have, need, 'exp'),
          h('div', { class: 'wp-small wp-muted wp-mt-sm' }, done
            ? (m.unlockedAt ? `Announced in global chat · ${new Date(m.unlockedAt).toLocaleDateString('en-GB')}` : 'Reached · Announcement on next progress update')
            : 'Unlocks automatically and announces in global chat.'),
        );
      }),
    ));
    return;
  }
  const shown = achFilter === 'All' ? all : all.filter(a => (a.category || 'General') === achFilter);
  if (!shown.length) {
    root.append(h('div', { class: 'wp-card wp-empty-card' }, 'No achievements in this category yet.'));
    return;
  }
  root.append(h('div', { class: 'wp-grid wp-grid-2' },
    ...shown.map(a => {
      const need = Math.max(1, Number(a.need || a.target || 1));
      const have = Math.min(need, Number(a.have ?? a.progress ?? 0));
      const done = !!a.done || have >= need;
      const claimed = !!a.claimed;
      return h('div', { class: `wp-card wp-ach-card${done ? ' done' : ''}${claimed ? ' claimed' : ''}${a.secret ? ' secret' : ''}` },
        h('div', { class: 'wp-card-top' },
          h('div', {},
            h('div', { class: 'wp-tiny wp-muted' }, `${a.secret ? 'SECRET · ' : ''}${String(a.category || 'General').toUpperCase()}`),
            h('h4', {}, a.name || a.key),
          ),
          h('span', { class: `wp-badge${claimed ? ' wp-badge-green' : done ? ' wp-badge-gold' : ''}` }, claimed ? 'Claimed' : done ? 'Ready' : `${fmtNum(have)}/${fmtNum(need)}`),
        ),
        h('p', { class: 'wp-muted wp-small' }, a.desc || ''),
        h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, 'Progress'), h('span', {}, `${fmtNum(have)} / ${fmtNum(need)}`)),
        bar(have, need, 'exp'),
        h('div', { class: 'wp-ach-foot' },
          h('span', { class: 'wp-small' }, h('span', { class: 'wp-muted' }, 'Reward: '), rewardText(a.reward)),
          claimed ? null : h('button', {
            class: 'wp-btn wp-btn-sm wp-btn-gold', disabled: busy || !done,
            title: done ? 'Claim this reward' : 'Finish the achievement first',
            onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/achievements/claim', { key: a.key })),
          }, done ? 'Claim' : 'Locked'),
        ),
      );
    }),
  ));
}

/* ------------------------------------------------------------- Endless Tower */
export async function renderTower(root, ctx) {
  const seq = ++renderSeq;
  clear(root);
  const holder = h('div', { class: 'wp-root wp-tower-page' }, h('div', { class: 'wp-empty' }, 'Loading the Endless Tower…'));
  root.append(holder);

  let d;
  try { d = await api('/api/world/tower'); } catch (e) {
    if (seq !== renderSeq || !root.isConnected) return;
    clear(holder);
    holder.append(h('div', { class: 'wp-card wp-error' }, e.message));
    return;
  }
  if (seq !== renderSeq || !root.isConnected) return;
  clear(holder);
  const next = d.next || d.nextFloor || null;
  const floor = Number(d.floor || 1);
  const best = Number(d.best ?? d.highest ?? 0);
  const cleared = Number(d.cleared ?? d.clears ?? 0);
  const board = d.leaderboard || d.ranking || [];
  const milestones = Array.isArray(d.milestones) ? d.milestones : [5, 10, 25, 50, 100, 250, 500].map(n => ({ floor: n, reward: n % 10 === 0 ? `${n / 10} Spiritstone, treasure map` : `${n} bonus Crowns` }));

  holder.append(
    h('div', { class: 'wp-hero wp-tower-hero' },
      h('div', { class: 'wp-hero-copy' },
        h('h2', { class: 'wp-hero-title' }, 'The Endless Tower'),
        h('p', { class: 'wp-hero-text' }, 'Infinite floors, stronger bosses and no final summit. Every win lifts you one floor. Every five floors adds a treasure map, and every ten floors adds Spiritstone.'),
      ),
      h('div', { class: 'wp-tower-mark' }, h('span', {}, 'FLOOR'), h('b', {}, fmtNum(floor))),
    ),
    h('div', { class: 'wp-stats' },
      h('div', { class: 'wp-stat' }, h('span', {}, 'Current floor'), h('b', {}, fmtNum(floor))),
      h('div', { class: 'wp-stat' }, h('span', {}, 'Best floor'), h('b', {}, fmtNum(best))),
      h('div', { class: 'wp-stat' }, h('span', {}, 'Floors cleared'), h('b', {}, fmtNum(cleared))),
    ),
  );

  if (next) {
    const reward = next.reward || { gold: floor * 200, exp: floor * 120, jade: Math.max(1, Math.round(floor / 10)) };
    holder.append(h('div', { class: 'wp-grid wp-grid-2 wp-mt' },
      h('div', { class: 'wp-card wp-tower-boss' },
        h('div', { class: 'wp-card-top' },
          h('div', {},
            h('div', { class: 'wp-tiny wp-muted' }, `FLOOR ${fmtNum(next.floor || floor)} GUARDIAN`),
            h('h4', {}, next.name || `Tower Guardian ${fmtNum(floor)}`),
          ),
          h('span', { class: 'wp-badge wp-badge-gold' }, `Level ${fmtNum(next.level || floor)}`),
        ),
        h('div', { class: 'wp-kv' }, h('span', {}, 'Health'), h('b', {}, fmtNum(next.hp || 0))),
        h('div', { class: 'wp-kv' }, h('span', {}, 'Attack'), h('b', {}, fmtNum(next.atk || next.attack || 0))),
        h('div', { class: 'wp-kv' }, h('span', {}, 'Defence'), h('b', {}, fmtNum(next.def || next.defence || 0))),
        h('div', { class: 'wp-kv' }, h('span', {}, 'Floor reward'), h('b', {}, rewardText(reward))),
        h('div', { class: 'wp-actions wp-mt' },
          h('button', {
            class: 'wp-btn wp-btn-gold wp-btn-big', disabled: busy,
            onclick: async (e) => {
              if (busy) return;
              busy = true;
              e.currentTarget.disabled = true;
              try {
                const r = await api('/api/world/tower/climb', {});
                towerResult = {
                  won: !!r.won, rounds: r.rounds,
                  lines: Array.isArray(r.lines) ? r.lines : (r.text ? [r.text] : []),
                  reward: r.reward || null,
                };
                toast(r.text || (r.won ? 'Floor cleared!' : 'You were defeated.'), r.won ? 'good' : 'error');
                busy = false;
                await ctx.refresh();
              } catch (err) {
                busy = false;
                e.currentTarget.disabled = false;
                toast(err.message, 'error');
              }
            },
          }, busy ? 'Climbing…' : `Climb floor ${fmtNum(next.floor || floor)}`),
          h('span', { class: 'wp-note' }, 'One climb per click. Defeat sends you back to try again.'),
        ),
      ),
      h('div', { class: 'wp-card' },
        h('h4', {}, 'Tower milestones'),
        h('div', { class: 'wp-milestones' },
          ...milestones.slice(0, 9).map(m => {
            const mf = typeof m === 'number' ? m : Number(m.floor || m.at || 0);
            const reached = mf > 0 && best >= mf;
            const desc = typeof m === 'string' ? m
              : (m.rewardText || rewardText(m.reward) || (mf > 0 && mf % 10 === 0 ? `${fmtNum(Math.max(1, Math.round(mf / 10)))} Spiritstone` : 'Bonus Crowns'));
            return h('div', { class: `wp-milestone${reached ? ' done' : ''}` },
              h('span', { class: 'wp-ms-floor' }, mf > 0 ? `Floor ${fmtNum(mf)}` : 'Milestone'),
              h('span', { class: 'wp-small' }, desc),
              h('span', { class: 'wp-badge' }, reached ? 'Reached' : 'Ahead'),
            );
          }),
        ),
      ),
    ));
  } else {
    holder.append(h('div', { class: 'wp-card wp-empty-card' }, 'The next floor is hidden in the clouds. Climb to reveal it.'));
  }

  if (towerResult) {
    holder.append(h('div', { class: `wp-card wp-tower-result ${towerResult.won ? 'won' : 'lost'}` },
      h('div', { class: 'wp-card-top' },
        h('h4', {}, towerResult.won ? 'Floor cleared!' : 'The guardian stands firm'),
        towerResult.reward ? h('span', { class: 'wp-badge wp-badge-gold' }, rewardText(towerResult.reward)) : null,
      ),
      h('div', { class: 'wp-fight-lines' },
        ...(towerResult.lines || []).map(l => h('p', {}, l))),
    ));
  }

  holder.append(h('div', { class: 'wp-section-head' }, h('h3', {}, 'Tower climbers'), h('span', { class: 'wp-note' }, 'Top 20 climbers by best floor.')));
  holder.append(h('div', { class: 'wp-card' },
    h('div', { class: 'wp-table-wrap' },
      h('table', { class: 'wp-table' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Climber'), h('th', { class: 'num' }, 'Best floor'), h('th', { class: 'num' }, 'Level'))),
        h('tbody', {},
          ...(board.length ? board.slice(0, 20).map((r, i) => h('tr', {},
            h('td', {}, i + 1),
            h('td', {}, r.username || r.name || 'Unknown'),
            h('td', { class: 'num' }, fmtNum(r.best ?? r.best_floor ?? r.bestFloor ?? 0)),
            h('td', { class: 'num' }, fmtNum(r.level || 0)),
          )) : [h('tr', {}, h('td', { colspan: '4', class: 'wp-muted' }, 'No one has climbed yet. Be the first.'))]),
        ),
      ),
    ),
  ));
}

/* ------------------------------------------------------------- Class sagas */
export async function renderClassStory(root, ctx) {
  const seq = ++renderSeq;
  clear(root);
  const holder = h('div', { class: 'wp-root wp-saga-page' }, h('div', { class: 'wp-empty' }, 'Loading your class saga…'));
  root.append(holder);
  let d;
  try { d = await api('/api/world/classstory'); } catch (e) {
    if (seq !== renderSeq || !root.isConnected) return;
    clear(holder);
    holder.append(h('div', { class: 'wp-card wp-error' }, e.message));
    return;
  }
  if (seq !== renderSeq || !root.isConnected) return;
  clear(holder);
  const chapters = d.chapters || [];
  const claimedCount = Number(d.claimedCount ?? chapters.filter(c => c.claimed).length);
  const total = chapters.length || 24;
  const next = chapters.find(c => !c.claimed);

  holder.append(
    h('div', { class: 'wp-hero' },
      h('div', { class: 'wp-hero-copy' },
        h('h2', { class: 'wp-hero-title' }, `${d.className || ctx.user.className || 'Class'} Saga`),
        h('p', { class: 'wp-hero-text' }, `Every class has its own 24-chapter saga. Win battles, climb the tower, explore the continents, recover lore and craft to finish each chapter. Rewards are class-specific and the final chapter gives a special prize.`),
      ),
      h('div', { class: 'wp-hero-seal' }, d.complete ? '✓' : String(claimedCount)),
    ),
    h('div', { class: 'wp-card wp-explore-head' },
      h('div', { class: 'wp-card-top' },
        h('div', {},
          h('h4', {}, 'Saga progress'),
          h('div', { class: 'wp-muted wp-small' }, `${fmtNum(claimedCount)} of ${fmtNum(total)} chapters complete${next ? ` · Next: Chapter ${fmtNum(next.n)} — ${next.title || ''}` : ''}`),
        ),
        h('span', { class: `wp-badge${d.complete ? ' wp-badge-green' : ' wp-badge-gold'}` }, d.complete ? 'Saga complete' : `${pct(claimedCount, total)}%`),
      ),
      h('div', { class: 'wp-bar-label wp-mt' }, h('span', {}, 'Chapters'), h('span', {}, `${fmtNum(claimedCount)} / ${fmtNum(total)}`)),
      bar(claimedCount, Math.max(1, total), 'exp'),
    ),
  );

  if (!chapters.length) {
    holder.append(h('div', { class: 'wp-card wp-empty-card' }, 'No chapters are available for this class yet.'));
    return;
  }

  holder.append(h('div', { class: 'wp-saga-list' },
    ...chapters.map(c => {
      const prog = c.progress || {};
      const objectives = (c.objectives || []).map(o => ({ ...o, have: Math.min(Number(o.need || 1), Number(prog[o.key] ?? o.have ?? 0)) }));
      const done = c.done ?? (c.ready || c.claimed) ?? objectives.every(o => o.have >= Number(o.need || 1));
      const unlocked = c.unlocked ?? !!(c.claimed || done || (next && next.n === c.n));
      const ready = c.ready ?? (!c.claimed && unlocked && done);
      const isOpen = !c.claimed && (ready || (next && next.n === c.n));
      return h('details', { class: `wp-saga-chapter${c.claimed ? ' claimed' : ''}${ready ? ' ready' : ''}`, open: isOpen ? true : undefined },
        h('summary', {},
          h('span', { class: 'wp-saga-num' }, c.claimed ? '✓' : fmtNum(c.n)),
          h('span', { class: 'wp-saga-title' }, c.title || `Chapter ${fmtNum(c.n)}`),
          h('span', { class: 'wp-saga-tags' },
            c.levelReq ? h('span', { class: 'wp-badge' }, `Level ${fmtNum(c.levelReq)}`) : null,
            c.claimed ? h('span', { class: 'wp-badge wp-badge-green' }, 'Claimed')
              : ready ? h('span', { class: 'wp-badge wp-badge-gold' }, 'Ready')
                : unlocked ? h('span', { class: 'wp-badge' }, 'In progress')
                  : h('span', { class: 'wp-badge' }, 'Locked'),
          ),
        ),
        h('div', { class: 'wp-saga-body' },
          h('p', { class: 'wp-saga-text' }, c.text || 'Continue your class trials.'),
          h('div', { class: 'wp-objectives' },
            ...objectives.map(o => h('div', { class: 'wp-objective' },
              h('div', { class: 'wp-bar-label' },
                h('span', {}, o.label || o.key),
                h('span', { class: o.have >= Number(o.need || 1) ? 'wp-green' : '' }, `${fmtNum(o.have)} / ${fmtNum(o.need)}`),
              ),
              bar(o.have, Math.max(1, Number(o.need || 1)), 'exp'),
            )),
          ),
          h('div', { class: 'wp-saga-foot' },
            h('div', { class: 'wp-small' }, h('span', { class: 'wp-muted' }, 'Reward: '), rewardText(c.reward)),
            c.claimed
              ? h('span', { class: 'wp-badge wp-badge-green' }, 'Reward claimed')
              : h('button', {
                class: 'wp-btn wp-btn-gold', disabled: busy || !ready,
                title: ready ? 'Claim chapter reward' : unlocked ? 'Finish every objective first' : 'Finish the previous chapter first',
                onclick: (e) => runAction(ctx, e.currentTarget, () => api('/api/world/classstory/claim', {})),
              }, ready ? 'Claim reward' : 'Not ready'),
          ),
        ),
      );
    }),
  ));
}
