// Titles page: every title in the game, grouped by section.
import { api } from './api.js';
import { h, clear, fmtNum, toast, bar } from './ui.js';

// Sections are closed boxes. Click a box to open it and show its titles.
let openSectionKey = null;

function titleStyle(info) {
  return `--tc:${info.color};--tc2:${info.color2};color:${info.color}`;
}

function titleClasses(info) {
  return `title-name title-r-${info.rarity}${info.effect ? ' title-mythic' : ''}`;
}

function setSectionOpen(key, opts = {}) {
  const { toggle = false, scroll = false } = opts;
  if (toggle && openSectionKey === key) openSectionKey = null;
  else openSectionKey = key;

  for (const sec of document.querySelectorAll('.title-section')) {
    const isOpen = sec.dataset.section === openSectionKey;
    sec.classList.toggle('open', isOpen);
    sec.classList.toggle('collapsed', !isOpen);
    const toggleBtn = sec.querySelector('.title-section-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    const secBody = sec.querySelector('.title-section-body');
    if (secBody) secBody.hidden = !isOpen;
    const arrow = sec.querySelector('.title-section-arrow');
    if (arrow) arrow.textContent = isOpen ? '▾' : '▸';
    const jumpBtn = document.querySelector(`.title-jump-btn[data-section="${sec.dataset.section}"]`);
    if (jumpBtn) {
      jumpBtn.classList.toggle('on', isOpen);
      jumpBtn.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
    }
  }
  if (scroll && openSectionKey) {
    document.getElementById(`title-sec-${openSectionKey}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

export async function renderTitles(root, ctx) {
  clear(root);
  const page = h('div', { class: 'titles-page' });
  page.append(h('div', { class: 'story-head' }, h('h2', {}, 'Titles')));
  const body = h('div', { class: 'titles-body' }, h('div', { class: 'card' }, h('div', { class: 'small muted' }, 'Loading titles…')));
  page.append(body);
  root.append(page);

  let data;
  try {
    data = await api('/api/titles');
  } catch (e) {
    clear(body);
    body.append(h('div', { class: 'card red' }, e.message || 'Could not load titles.'));
    return;
  }
  if (!root.isConnected) return;
  draw(body, data, ctx);
}

function draw(body, data, ctx) {
  clear(body);
  const act = async (kind, id) => {
    try {
      const r = kind === 'equip'
        ? await api('/api/titles/equip', { id })
        : await api('/api/titles/unequip', {});
      ctx.setState(r.state);
      toast(kind === 'equip' ? `Title equipped: ${r.title.name}.` : 'Title removed.', 'good');
    } catch (e) { toast(e.message, 'error'); }
  };

  const sectionByKey = Object.fromEntries(data.sections.map(s => [s.key, s]));
  const counts = data.sections.map(s => `${s.label}: ${s.earned} of ${s.total}`).join(' · ');
  const openKey = data.sections.some(s => s.key === openSectionKey) ? openSectionKey : null;
  openSectionKey = openKey;

  const hero = h('div', { class: 'card titles-hero' },
    h('div', { class: 'story-kicker' }, 'Title collection'),
    h('h3', { class: 'story-title' }, 'Wear your deeds'),
    h('p', { class: 'story-summary' },
      'Equipped titles show on the left of your name in chat, the online list and your profile. Every title has its own colour. Rarity shows how hard a title is: Common, Uncommon, Rare, Epic, Legendary and Mythic. Mythic titles are the rarest and have a special glow. Click a section box below to open it and show its titles. Only one section opens at a time.'),
    h('div', { class: 'titles-current' },
      h('span', { class: 'small muted' }, 'Equipped: '),
      data.equippedInfo
        ? h('span', { class: titleClasses(data.equippedInfo), style: titleStyle(data.equippedInfo) }, data.equippedInfo.name)
        : h('span', { class: 'small muted' }, 'No title equipped.'),
    ),
    h('div', { class: 'titles-facts' },
      h('span', { class: 'tag gold' }, `${fmtNum(data.earnedCount)} / ${fmtNum(data.total)} earned`),
      h('span', { class: 'tag' }, `${fmtNum(data.existingCount)} existing titles`),
      h('span', { class: 'tag' }, `${fmtNum(data.newCount)} new titles`),
      h('span', { class: 'tag' }, `${fmtNum(data.sections.length)} sections`),
    ),
    h('div', { class: 'title-legend' },
      ...data.rarities.map(r => h('span', { class: `title-legend-item rarity-${r.key}` },
        h('span', { class: `title-rarity-badge rarity-${r.key}` }, r.label),
        r.key === 'mythic' ? h('span', { class: 'tiny muted' }, 'Extremely rare. Special colour and effect.') : null,
      )),
    ),
  );
  body.append(hero);

  const jump = h('div', { class: 'title-jump' },
    ...data.sections.map(s => {
      const active = openKey === s.key;
      return h('button', {
        class: `title-jump-btn${active ? ' on' : ''}`,
        type: 'button',
        dataset: { section: s.key },
        'aria-pressed': active ? 'true' : 'false',
        onclick: () => setSectionOpen(s.key, { scroll: true }),
      }, `${s.label} (${s.earned}/${s.total})`);
    }),
  );
  body.append(h('div', { class: 'title-jump-wrap' },
    h('div', { class: 'small muted' }, 'Choose a section box or a shortcut to show its titles.'),
    jump,
  ));

  for (const s of data.sections) {
    const list = data.titles.filter(t => t.section === s.key);
    if (!list.length) continue;
    const isOpen = openKey === s.key;
    const toggleBtn = h('button', {
      class: 'title-section-toggle',
      type: 'button',
      'aria-expanded': isOpen ? 'true' : 'false',
      'aria-controls': `title-body-${s.key}`,
      onclick: () => setSectionOpen(s.key, { toggle: true }),
    },
      h('span', { class: 'title-section-arrow', 'aria-hidden': 'true' }, isOpen ? '▾' : '▸'),
      h('span', { class: 'title-section-title' }, s.label),
      h('span', { class: 'tag gold' }, `${fmtNum(s.earned)} / ${fmtNum(s.total)} earned`),
    );
    const secBody = h('div', { class: 'title-section-body', id: `title-body-${s.key}`, hidden: !isOpen },
      h('p', { class: 'title-section-note small muted' }, s.note),
    );
    if (s.key === 'peerage') {
      secBody.append(h('div', { class: 'title-spend' },
        h('div', { class: 'bar-label' }, h('span', {}, `Total approved Gil Shop payments: $${fmtNum(data.spend)}`), h('span', {}, `$${fmtNum(data.spendCap)} highest rank`)),
        bar(Math.min(data.spend, data.spendCap), data.spendCap, 'exp'),
      ));
    }
    const grid = h('div', { class: 'title-grid' });
    for (const t of list) {
      const main = h('div', { class: 'title-row-main' },
        h('div', { class: 'title-row-top' },
          h('span', { class: `${titleClasses(t)}`, style: titleStyle(t) }, t.name),
          h('span', { class: `title-rarity-badge rarity-${t.rarity}` }, t.rarityLabel),
          t.equipped ? h('span', { class: 'tag gold' }, 'Equipped') : null,
        ),
        h('div', { class: 'title-source tiny muted' },
          t.secret ? 'How to earn: Hidden.' : t.source),
        (!t.secret && typeof t.target === 'number' && typeof t.progress === 'number' && !t.earned)
          ? h('div', { class: 'title-progress tiny muted' }, `Progress: ${fmtNum(Math.min(t.progress, t.target))} / ${fmtNum(t.target)}`)
          : null,
      );
      const action = t.equipped
        ? h('button', { class: 'btn sm ghost', onclick: () => act('unequip') }, 'Unequip')
        : t.earned
          ? h('button', { class: 'btn sm gold', onclick: () => act('equip', t.id) }, 'Equip')
          : h('span', { class: 'title-locked' }, t.section === 'staff' ? 'Staff only' : 'Locked');
      grid.append(h('div', {
        class: `title-row title-r-${t.rarity}${t.earned ? ' earned' : ' locked'}${t.equipped ? ' equipped' : ''}`,
        dataset: { id: t.id, rarity: t.rarity, secret: t.secret ? '1' : '0' },
      }, main, h('div', { class: 'title-row-act' }, action)));
    }
    secBody.append(grid);
    body.append(h('section', {
      class: `card title-section ${isOpen ? 'open' : 'collapsed'}`,
      id: `title-sec-${s.key}`,
      dataset: { section: s.key },
    }, toggleBtn, secBody));
  }
  // Read by tests and screen readers.
  hero.setAttribute('aria-label', `Titles earned: ${data.earnedCount} of ${data.total}. ${counts}`);
}
