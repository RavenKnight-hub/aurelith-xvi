// Materia extraction and gear breaking: turn gear into gemstones and materials.
import { api } from './api.js';
import { h, clear, fmtNum, toast } from './ui.js';

let busy = false;
let gearFilter = 'all';

const GEAR_FILTERS = [
  ['all', 'All'],
  ['full', 'Fully upgraded'],
  ['equipped', 'Equipped'],
  ['breakable', 'Breakable'],
];

function matchesFilter(it, filter) {
  if (filter === 'full') return !!it.fullyUpgraded;
  if (filter === 'equipped') return !!it.equipped;
  if (filter === 'breakable') return !!it.canBreak;
  return true;
}

function matLine(materials) {
  if (!materials || !materials.length) return '—';
  return materials.map((m) => `${fmtNum(m.qty)} x ${m.name}`).join(', ');
}

function gemText(byType, total) {
  const order = [['diamond', 'Starstones'], ['sapphire', 'Skystones'], ['ruby', 'Emberstones'], ['emerald', 'Verdstones'], ['opal', 'Miststones']];
  const parts = order.filter(([k]) => Number(byType?.[k]) > 0).map(([k, label]) => `${fmtNum(byType[k])} ${label}`);
  return parts.length ? parts.join(' · ') : `${fmtNum(total)} gemstones`;
}

async function doGearAction(btn, path, invId, ctx, title, prompt) {
  if (busy) return;
  let yes = true;
  if (ctx.ask) yes = await ctx.ask(title, prompt, 'Yes');
  if (!yes) return;
  busy = true;
  btn.disabled = true;
  try {
    const r = await api(path, { invId });
    toast(r.text || 'Done.', 'good');
    busy = false;
    await ctx.refresh();
  } catch (err) {
    toast(err.message, 'error');
    busy = false;
    btn.disabled = false;
  }
}

function gearCard(it, ctx) {
  const status = it.fullyUpgraded
    ? h('span', { class: 'dx-badge dx-badge-good' }, it.fullUpgrade && it.fullAugment ? `Full: +${it.upgradeMax} & Augment ${it.augmentMax}` : it.fullUpgrade ? `+${it.upgradeMax} upgrades` : `Augment ${it.augmentMax}`)
    : h('span', { class: 'dx-badge' }, `Not fully upgraded`);
  const equipped = it.equipped ? h('span', { class: 'dx-badge dx-badge-warn' }, 'Equipped') : null;
  return h('div', { class: `dx-gear ${it.fullyUpgraded ? 'is-full' : ''}` },
    h('div', { class: 'dx-gear-head' },
      h('div', { class: 'dx-gear-name' },
        h('b', {}, it.name),
        h('div', { class: 'small dx-muted' }, `${it.slot} · ${it.rarityName} · Power ${fmtNum(it.power)} · +${fmtNum(it.upgrade)} upgrade${it.upgrade === 1 ? '' : 's'} · Augment ${fmtNum(it.augment)}${it.socketCount ? ` · ${it.socketCount} socketed gem${it.socketCount === 1 ? '' : 's'}` : ''}`),
      ),
      h('div', { class: 'dx-badges' }, status, equipped),
    ),
    h('div', { class: 'dx-preview-grid' },
      h('div', { class: 'dx-preview' },
        h('span', { class: 'dx-preview-title' }, 'Extract (fully upgraded)'),
        h('div', { class: 'small' }, it.fullyUpgraded
          ? h('span', {}, `${fmtNum(it.rewards.extract.gems)} gemstones + ${matLine(it.rewards.extract.materials)}`)
          : h('span', { class: 'dx-muted' }, 'Unavailable until fully upgraded.')),
        h('button', {
          class: 'btn gold sm', disabled: busy || !it.canExtract,
          title: it.extractReason || '',
          onclick: (e) => doGearAction(e.currentTarget, '/api/extraction/extract', it.id, ctx, 'Extract gear',
            `Extract ${it.name}? This removes the gear and gives gemstones and materials. Fully upgraded gear cannot be recovered.`),
        }, 'Extract'),
        it.extractReason && !it.canExtract ? h('div', { class: 'tiny dx-muted' }, it.extractReason) : null,
      ),
      h('div', { class: 'dx-preview' },
        h('span', { class: 'dx-preview-title' }, 'Break down'),
        h('div', { class: 'small' }, matLine(it.rewards.break.materials)),
        h('button', {
          class: 'btn sm', disabled: busy || !it.canBreak,
          title: it.breakReason || '',
          onclick: (e) => doGearAction(e.currentTarget, '/api/extraction/break', it.id, ctx, 'Break gear',
            `Break down ${it.name}? This removes the gear and gives crafting materials. Broken gear cannot be recovered.`),
        }, 'Break down'),
        it.breakReason && !it.canBreak ? h('div', { class: 'tiny dx-muted' }, it.breakReason) : null,
      ),
    ),
  );
}

export async function renderExtraction(root, ctx) {
  busy = false;
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading extraction…'));
  let d;
  try { d = await api('/api/extraction'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);

  const rules = d.rules || {};
  const items = d.items || [];
  const fullItems = items.filter((i) => i.fullyUpgraded);
  const history = d.history || [];

  const gearBody = h('div', { class: 'dx-gear-body' });
  const filterButtons = GEAR_FILTERS.map(([key, label]) => h('button', {
    type: 'button',
    class: `btn sm dx-filter-btn${gearFilter === key ? ' is-active' : ''}`,
    'data-filter': key,
    onclick: () => {
      gearFilter = key;
      paintGear();
    },
  }, `${label} (${fmtNum(items.filter((it) => matchesFilter(it, key)).length)})`));

  function paintGear() {
    for (const btn of filterButtons) {
      btn.classList.toggle('is-active', btn.dataset.filter === gearFilter);
    }
    clear(gearBody);
    const shown = items.filter((it) => matchesFilter(it, gearFilter));
    if (!items.length) {
      gearBody.append(h('p', { class: 'small dx-muted' }, 'You have no gear to extract or break.'));
    } else if (!shown.length) {
      gearBody.append(h('p', { class: 'small dx-muted' }, 'No gear matches this filter.'));
    } else {
      gearBody.append(h('div', { class: 'dx-gear-list' }, ...shown.map((it) => gearCard(it, ctx))));
    }
  }

  root.append(h('div', { class: 'dx-page' },
    h('div', { class: 'dx-head' },
      h('h2', {}, 'Materia Extraction and Gear Breaking'),
      h('p', { class: 'small dx-muted' }, `Turn fully upgraded gear into gemstones and materials, or break any unequipped gear into crafting materials. ${rules.fullyUpgraded || ''} ${rules.unequip || ''}`),
    ),
    h('div', { class: 'dx-grid dx-grid-main' },
      h('div', { class: 'card dx-card' },
        h('h3', {}, 'Your gemstones'),
        h('div', { class: 'dx-big' }, fmtNum(d.gems.total)),
        h('div', { class: 'small dx-muted' }, gemText(d.gems.byType, d.gems.total)),
      ),
      h('div', { class: 'card dx-card' },
        h('h3', {}, 'How it works'),
        h('div', { class: 'dx-rule' }, h('b', {}, 'Extract: '), rules.extract || ''),
        h('div', { class: 'dx-rule' }, h('b', {}, 'Break down: '), rules.break || ''),
        h('div', { class: 'dx-rule' }, h('b', {}, 'Fully upgraded: '), `+${fmtNum(d.upgrades.max)} upgrades or Augment ${fmtNum(d.augmentMax)}.`),
        h('div', { class: 'dx-rule' }, h('b', {}, 'Gear state: '), `${fmtNum(fullItems.length)} of ${fmtNum(items.length)} pieces are fully upgraded.`),
      ),
    ),
    h('div', { class: 'card dx-card', style: { marginTop: '10px' } },
      h('h3', {}, 'Gear'),
      h('div', { class: 'dx-filter-row' },
        h('span', { class: 'small dx-filter-label' }, 'Show:'),
        ...filterButtons,
      ),
      gearBody,
    ),
    h('div', { class: 'card dx-card', style: { marginTop: '10px' } },
      h('h3', {}, 'Materials'),
      (d.materials || []).length
        ? h('div', { class: 'dx-mat-grid' }, ...d.materials.map((m) => h('div', { class: 'dx-mat' },
          h('span', {}, m.name), h('b', {}, fmtNum(m.qty)),
        )))
        : h('p', { class: 'small dx-muted' }, 'No crafting materials yet. Break down gear to get materials.'),
    ),
    h('div', { class: 'card dx-card', style: { marginTop: '10px' } },
      h('h3', {}, 'History'),
      history.length
        ? h('div', { class: 'table-wrap' },
          h('table', { class: 'table dx-table' },
            h('thead', {}, h('tr', {},
              h('th', {}, 'When'), h('th', {}, 'Action'), h('th', {}, 'Item'), h('th', {}, 'Reward'),
            )),
            h('tbody', {}, ...history.map((hrow) => h('tr', {},
              h('td', { class: 'small dx-muted' }, new Date(hrow.created).toLocaleString()),
              h('td', {}, h('span', { class: `dx-badge ${hrow.action === 'extract' ? 'dx-badge-good' : ''}` }, hrow.action === 'extract' ? 'Extracted' : 'Broken down')),
              h('td', {}, hrow.name),
              h('td', { class: 'small' }, hrow.action === 'extract'
                ? `${fmtNum(hrow.gems)} gemstones + ${matLine(hrow.materials)}`
                : matLine(hrow.materials)),
            ))),
          ),
        )
        : h('p', { class: 'small dx-muted' }, 'No actions yet.'),
    ),
  ));
  paintGear();
}
