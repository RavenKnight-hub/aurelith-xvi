// Company workshop: guild crafting projects and submersible deep-sea trips.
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
  root.append(h('div', { class: 'empty' }, 'Loading company workshop…'));
  let data;
  try {
    data = await api('/api/workshop');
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
  if (!data.guild) {
    root.append(h('div', { class: 'ws-page' },
      h('h2', {}, 'Company Workshop'),
      h('div', { class: 'card' },
        h('p', {}, data.message || 'Join a guild to use the company workshop.'),
        h('div', { class: 'btn-row', style: { marginTop: '8px' } },
          h('button', { class: 'btn gold', onclick: () => ctx.go('guild') }, 'Open Guild'),
        ),
      ),
      h('div', { class: 'card', style: { marginTop: '10px' } },
        h('h3', {}, 'Deep-sea routes'),
        h('div', { class: 'table-wrap' },
          h('table', { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', { class: 'num' }, 'Sub tier'), h('th', { class: 'num' }, 'Time'), h('th', {}, 'Rewards'))),
            h('tbody', {}, ...data.routes.map(route => h('tr', {},
              h('td', {}, h('b', {}, route.name), h('div', { class: 'small muted' }, route.desc)),
              h('td', { class: 'num' }, `Tier ${route.reqTier}`),
              h('td', { class: 'num' }, timeLeft(route.durationMs)),
              h('td', { class: 'small muted' }, `${fmtNum(route.minGold)}–${fmtNum(route.maxGold)} Crowns, ${route.gems} gems, ${route.credits} Guild Credits.`),
            ))),
          ),
        ),
      ),
    ));
    return;
  }

  const g = data.guild;
  const routeOptions = (sub) => data.routes.map(route => h('option', {
    value: route.id, disabled: sub.tier < route.reqTier,
  }, `${route.name}${sub.tier < route.reqTier ? ` (needs tier ${route.reqTier})` : ''} · ${timeLeft(route.durationMs)}${route.cost ? ` · ${fmtNum(route.cost)} Crowns` : ''}`));

  const buildBtn = data.canManage
    ? h('button', {
      class: 'btn gold', disabled: busy || !data.canBuild,
      title: !data.canBuild ? `Needs ${fmtNum(data.buildCost)} Guild Credits and an open dock.` : '',
      onclick: () => run(root, ctx, () => api('/api/workshop/submersible/build', {}), 'Submersible built.'),
    }, `Build submersible (${fmtNum(data.buildCost)} credits)`)
    : h('span', { class: 'small muted' }, 'Only the guild leader or an officer can build, upgrade and send submersibles.');

  const projectCards = data.projects.map(p => {
    const pct = p.need > 0 ? Math.round((p.progress / p.need) * 100) : 0;
    let action;
    if (p.status === 'done') {
      action = p.canClaim
        ? h('button', {
          class: 'btn gold sm', disabled: busy,
          onclick: () => run(root, ctx, () => api('/api/workshop/project/claim', { projectKey: p.key }), 'Reward claimed.'),
        }, `Claim ${fmtNum(p.reward.gold)} Crowns + ${p.reward.gems} gems`)
        : h('span', { class: 'small muted' }, p.claimed ? 'Reward claimed.' : (p.myContribution > 0 ? 'Complete.' : 'Complete. Only contributors can claim the reward.'));
    } else if (p.status === 'locked') {
      action = h('span', { class: 'small muted' }, p.lockedReason);
    } else {
      const qtyInput = h('input', {
        type: 'number', min: '1', max: String(Math.max(1, p.remaining)), value: '1',
        style: { width: '70px' }, 'aria-label': `Amount of ${p.itemName}`,
      });
      action = h('div', { class: 'ws-row-actions' },
        qtyInput,
        h('button', {
          class: 'btn sm gold', disabled: busy,
          onclick: () => run(root, ctx, () => api('/api/workshop/contribute', {
            projectKey: p.key, qty: Number(qtyInput.value) || 1,
          }), 'Contribution added.'),
        }, `Contribute ${p.itemName}`),
      );
    }
    return h('div', { class: 'card ws-card' },
      h('div', { class: 'ws-card-head' },
        h('div', {},
          h('h3', {}, p.name),
          h('span', { class: 'ws-badge' }, `Tier ${p.tier} project`),
        ),
        h('span', { class: `ws-status ${p.status}` }, p.status === 'done' ? 'Complete' : p.status === 'locked' ? 'Locked' : 'Open'),
      ),
      h('p', { class: 'small muted' }, p.desc),
      h('div', { class: 'ws-progress-row' },
        h('span', { class: 'small' }, `${fmtNum(p.progress)} / ${fmtNum(p.need)} x ${p.itemName}`),
        h('span', { class: 'small muted' }, `${pct}%`),
      ),
      bar(p.progress, p.need, 'exp'),
      h('div', { class: 'small muted ws-req' },
        `Needs ${p.reqProfName} level ${p.reqLevel} and guild level ${p.reqGuildLevel}. `,
        `Progress so far: ${fmtNum(p.myContribution)}. Reward: ${fmtNum(p.reward.gold)} Crowns + ${p.reward.gems} gems.`,
      ),
      h('div', { class: 'ws-action-row' }, action),
    );
  });

  const subCards = data.submersibles.length
    ? data.submersibles.map(sub => {
      const trip = sub.activeTrip;
      let tripBox;
      if (trip) {
        const ready = trip.ready;
        tripBox = h('div', { class: 'ws-trip-active' },
          h('div', {},
            h('b', {}, trip.routeName),
            h('span', { class: 'muted small' }, ' · '),
            h('span', { class: 'ws-timer', 'data-ends': String(trip.ends), 'data-auto-reload': ready ? '0' : '1' },
              ready ? 'Ready' : timeLeft(trip.ends - Date.now())),
          ),
          h('button', {
            class: 'btn sm gold', disabled: busy || !ready,
            onclick: () => run(root, ctx, () => api('/api/workshop/submersible/claim', { tripId: trip.id }), 'Trip claimed.'),
          }, ready ? 'Claim trip' : 'At sea'),
        );
      } else {
        const routeSel = h('select', { 'aria-label': `Route for ${sub.name}` }, ...routeOptions(sub));
        const canSend = data.canManage;
        tripBox = h('div', { class: 'ws-trip-start' },
          routeSel,
          h('button', {
            class: 'btn sm gold', disabled: busy || !canSend,
            onclick: () => run(root, ctx, () => api('/api/workshop/submersible/send', { subId: sub.id, routeId: routeSel.value }), 'Submersible sent.'),
          }, 'Send trip'),
        );
      }
      const upgradeBtn = data.canManage && sub.upgradeCost
        ? h('button', {
          class: 'btn sm', disabled: busy || g.credits < sub.upgradeCost,
          title: g.credits < sub.upgradeCost ? `Needs ${fmtNum(sub.upgradeCost)} Guild Credits.` : '',
          onclick: () => run(root, ctx, () => api('/api/workshop/submersible/upgrade', { subId: sub.id }), 'Submersible upgraded.'),
        }, `Upgrade (${fmtNum(sub.upgradeCost)} credits)`)
        : null;
      return h('div', { class: 'card ws-sub-card' },
        h('div', { class: 'ws-card-head' },
          h('div', {},
            h('h3', {}, sub.name),
            h('span', { class: 'ws-badge' }, `Tier ${sub.tier} / ${sub.maxTier}`),
          ),
          upgradeBtn,
        ),
        tripBox,
      );
    })
    : [h('div', { class: 'card' }, h('p', { class: 'small muted' }, 'No submersibles yet. Build one to start deep-sea trips.'))];

  const tripHistory = data.trips.length
    ? h('div', { class: 'table-wrap' },
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', {}, 'Status'), h('th', {}, 'Reward'))),
        h('tbody', {}, ...data.trips.map(t => h('tr', {},
          h('td', {}, t.routeName),
          h('td', {}, t.status === 'done' ? 'Ready to claim' : t.status === 'running' ? 'At sea' : 'Claimed'),
          h('td', { class: 'small muted' }, t.reward ? `${fmtNum(t.reward.gold)} Crowns, ${t.reward.gems} gems, ${t.reward.credits} Guild Credits` : '—'),
        ))),
      ))
    : h('p', { class: 'small muted' }, 'No trips sent yet.');

  root.append(h('div', { class: 'ws-page' },
    h('div', { class: 'ws-head' },
      h('div', {},
        h('h2', {}, 'Company Workshop'),
        h('p', { class: 'small muted' }, `${g.name} [${g.tag}] · Guild level ${fmtNum(g.level)} · ${fmtNum(g.credits)} Guild Credits`),
      ),
      h('div', { class: 'ws-build' }, buildBtn),
    ),

    h('h3', { class: 'ws-section-title' }, 'Workshop projects'),
    h('p', { class: 'small muted' }, 'Contribute materials to guild crafting projects. Each contributor can claim a personal reward when the project finishes.'),
    h('div', { class: 'ws-grid' }, ...projectCards),

    h('h3', { class: 'ws-section-title' }, 'Submersible fleet'),
    h('p', { class: 'small muted' }, `Send submersibles on timed deep-sea trips. Docks: ${data.submersibles.length}/${data.maxSubs}.`),
    h('div', { class: 'ws-grid' }, ...subCards),

    h('div', { class: 'card', style: { marginTop: '12px' } },
      h('h3', {}, 'Recent trips'),
      tripHistory,
    ),

    h('div', { class: 'card', style: { marginTop: '10px' } },
      h('h3', {}, 'Deep-sea routes'),
      h('div', { class: 'table-wrap' },
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', { class: 'num' }, 'Sub tier'), h('th', { class: 'num' }, 'Cost'), h('th', { class: 'num' }, 'Time'), h('th', {}, 'Rewards'))),
          h('tbody', {}, ...data.routes.map(route => h('tr', {},
            h('td', {}, h('b', {}, route.name), h('div', { class: 'small muted' }, route.desc)),
            h('td', { class: 'num' }, `Tier ${route.reqTier}`),
            h('td', { class: 'num' }, route.cost ? `${fmtNum(route.cost)} Crowns` : 'Free'),
            h('td', { class: 'num' }, timeLeft(route.durationMs)),
            h('td', { class: 'small muted' }, `${fmtNum(route.minGold)}–${fmtNum(route.maxGold)} Crowns, ${route.gems} gems, ${route.credits} Guild Credits, ${route.mats.map(m => `${m.qty} x ${m.name}`).join(' + ')}.`),
          ))),
        ),
      ),
    ),
  ));
}

export async function renderWorkshop(root, ctx) {
  stopTimer();
  busy = false;
  await load(root, ctx);
  timer = setInterval(() => {
    if (!document.body.contains(root)) { stopTimer(); return; }
    tick(root, ctx);
  }, 1000);
}
