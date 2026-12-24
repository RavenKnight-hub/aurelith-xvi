// Retainers: storage helpers, sales and timed ventures.
import { api } from './api.js';
import { h, clear, timeLeft, toast, fmtNum, bar } from './ui.js';

let timer = null;
let busy = false;

function stopTimer() {
  if (timer) { clearInterval(timer); timer = null; }
}

function tick(root, ctx) {
  const now = Date.now();
  let reload = false;
  for (const el of root.querySelectorAll('[data-ends]')) {
    if (el.dataset.claimed === '1') continue;
    const ends = Number(el.dataset.ends) || 0;
    if (ends > now) {
      el.textContent = timeLeft(ends - now);
    } else {
      el.textContent = 'Ready';
      if (el.dataset.autoReload === '1' && el.dataset.reloaded !== '1') {
        el.dataset.reloaded = '1';
        reload = true;
      }
    }
  }
  if (reload) load(root, ctx);
}

async function load(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading retainers…'));
  let data;
  try {
    data = await api('/api/retainers');
  } catch (e) {
    clear(root);
    root.append(h('p', { class: 'red' }, e.message));
    return;
  }
  clear(root);
  draw(root, data, ctx);
}

async function run(root, ctx, request, fallback) {
  if (busy) return;
  busy = true;
  try {
    const res = await request();
    toast(res.text || fallback, 'good');
    if (res.state) ctx.setState(res.state);
    else await load(root, ctx);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    busy = false;
  }
}

function draw(root, data, ctx) {
  let storeInvId = data.bag.length ? String(data.bag[0].invId) : '';
  let storeRetId = data.retainers.length ? String(data.retainers[0].id) : '';

  const bagSel = h('select', {
    id: 'retStoreItem', 'aria-label': 'Item to store',
    onchange: (e) => { storeInvId = e.target.value; },
  }, data.bag.length
    ? data.bag.map(it => h('option', { value: String(it.invId) }, `${it.name}${it.qty > 1 ? ` x${it.qty}` : ''}`))
    : h('option', { value: '' }, 'Your bag has no storable items'));

  const retSel = h('select', {
    id: 'retStoreRetainer', 'aria-label': 'Retainer',
    onchange: (e) => { storeRetId = e.target.value; },
  }, data.retainers.map(r => h('option', { value: String(r.id) }, `${r.name} · ${r.used}/${r.cap} slots`)));

  const hireBtn = data.canHire && data.hireCost
    ? h('button', {
      class: 'btn gold', disabled: busy || data.gold < data.hireCost,
      title: data.gold < data.hireCost ? 'Not enough Crowns.' : '',
      onclick: () => run(root, ctx, () => api('/api/retainers/hire', {}), 'Retainer hired.'),
    }, `Hire ${data.hireCandidate ? data.hireCandidate.name : 'retainer'} (${fmtNum(data.hireCost)} Crowns)`)
    : null;

  root.append(h('div', { class: 'ret-page' },
    h('div', { class: 'ret-head' },
      h('div', {},
        h('h2', {}, 'Retainers & Ventures'),
        h('p', { class: 'small muted' }, 'Your retainers store items, sell goods and travel on timed ventures. You can keep up to ' + data.maxRetainers + ' retainers.'),
      ),
      h('div', { class: 'ret-summary' },
        h('span', { class: 'ret-crowns' }, `${fmtNum(data.gold)} Crowns`),
        hireBtn,
      ),
    ),

    h('div', { class: 'ret-grid' }, ...data.retainers.map(r => {
      const active = r.activeVenture;
      const storage = r.storage.length
        ? h('div', { class: 'ret-storage-list' }, ...r.storage.map(it => h('div', { class: 'ret-storage-row' },
          h('div', { class: 'ret-item-main' },
            h('b', {}, it.name),
            h('span', { class: 'muted small' }, ` x${it.qty}${it.slot ? ` · ${it.slot}` : ''}`),
          ),
          h('div', { class: 'ret-row-actions' },
            h('button', {
              class: 'btn sm', disabled: busy,
              onclick: () => run(root, ctx, () => api('/api/retainers/withdraw', { storageId: it.id }), 'Item withdrawn.'),
            }, 'Withdraw'),
            h('button', {
              class: 'btn sm', disabled: busy,
              onclick: () => run(root, ctx, () => api('/api/retainers/sell', { storageId: it.id }), 'Item sold.'),
            }, 'Sell'),
          ),
        )))
        : h('p', { class: 'small muted' }, `${r.name} has no stored items.`);

      let ventureBox;
      if (active) {
        const ready = active.ready;
        ventureBox = h('div', { class: 'ret-venture-active' },
          h('div', {},
            h('b', {}, active.routeName),
            h('span', { class: 'muted small' }, ' · '),
            h('span', {
              class: 'ret-timer', 'data-ends': String(active.ends),
              'data-auto-reload': ready ? '0' : '1',
            }, ready ? 'Ready' : timeLeft(active.ends - Date.now())),
          ),
          h('button', {
            class: 'btn sm gold', disabled: busy || !ready,
            onclick: () => run(root, ctx, () => api('/api/retainers/venture/claim', { ventureId: active.id }), 'Venture claimed.'),
          }, ready ? 'Claim venture' : 'On the way'),
        );
      } else {
        const routeSel = h('select', { 'aria-label': `Venture route for ${r.name}` },
          ...data.routes.map(route => h('option', { value: route.id },
            `${route.name} · ${fmtNum(route.cost)} Crowns · ${timeLeft(route.durationMs)}`)));
        ventureBox = h('div', { class: 'ret-venture-start' },
          routeSel,
          h('button', {
            class: 'btn sm gold', disabled: busy,
            onclick: async () => {
              const routeId = routeSel.value;
              await run(root, ctx, () => api('/api/retainers/venture/start', { retainerId: r.id, routeId }), 'Venture started.');
            },
          }, 'Start venture'),
        );
      }

      return h('div', { class: 'card ret-card' },
        h('div', { class: 'ret-card-head' },
          h('div', {},
            h('h3', {}, r.name),
            h('span', { class: 'ret-badge' }, r.vocation),
          ),
          h('span', { class: 'muted small' }, `Storage ${r.used}/${r.cap}`),
        ),
        h('div', { class: 'ret-level-row' },
          h('span', { class: 'small muted' }, `Level ${fmtNum(r.level)}`),
          h('span', { class: 'small muted' }, `${fmtNum(r.exp)} / ${fmtNum(r.expNeed)} exp`),
        ),
        bar(r.exp, r.expNeed, 'exp'),
        h('div', { class: 'ret-section-label' }, 'Venture'),
        ventureBox,
        h('div', { class: 'ret-section-label' }, 'Stored items'),
        storage,
      );
    })),

    h('div', { class: 'card ret-store-card' },
      h('h3', {}, 'Store an item'),
      data.bag.length
        ? h('div', { class: 'ret-controls' }, bagSel, retSel,
          h('button', {
            class: 'btn gold', disabled: busy || !storeInvId || !storeRetId,
            onclick: () => run(root, ctx, () => api('/api/retainers/store', { invId: Number(storeInvId), retainerId: Number(storeRetId) }), 'Item stored.'),
          }, 'Store item'))
        : h('p', { class: 'small muted' }, 'You have no unequipped items to store.'),
      h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Retainers sell stored goods for Crowns. Stored gear keeps its quality, upgrade level and augment.'),
    ),

    h('div', { class: 'card' },
      h('h3', {}, 'Venture routes'),
      h('div', { class: 'table-wrap' },
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', { class: 'num' }, 'Cost'), h('th', { class: 'num' }, 'Time'), h('th', {}, 'Rewards'))),
          h('tbody', {}, ...data.routes.map(route => h('tr', {},
            h('td', {}, h('b', {}, route.name), h('div', { class: 'small muted' }, route.desc)),
            h('td', { class: 'num' }, `${fmtNum(route.cost)} Crowns`),
            h('td', { class: 'num' }, timeLeft(route.durationMs)),
            h('td', { class: 'small muted' }, 'Crowns, a gathered material and retainer experience.'),
          ))),
        ),
      ),
    ),
  ));
}

export async function renderRetainers(root, ctx) {
  stopTimer();
  busy = false;
  await load(root, ctx);
  timer = setInterval(() => {
    if (!document.body.contains(root)) { stopTimer(); return; }
    tick(root, ctx);
  }, 1000);
}
