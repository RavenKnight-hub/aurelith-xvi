// Relic weapon page: eight long stages with attunement waits and weekly caps.
import { api } from './api.js';
import { h, clear, bar, fmtNum, fmtMoney, timeLeft, toast } from './ui.js';

let busy = false;

export async function renderRelic(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading relic…'));
  let d;
  try { d = await api('/api/relic'); } catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);
  const cur = d.current;

  const balances = h('div', { class: 'card', style: { maxWidth: '640px' } },
    h('h4', {}, 'Relic materials'),
    h('div', { class: 'kv' }, h('span', {}, 'Aethercite'), h('b', {}, `${fmtNum(d.aether)} held · ${fmtNum(d.weekAether)} / ${d.cap.aether} earned this week`)),
    bar(d.weekAether, d.cap.aether, 'exp'),
    h('div', { class: 'kv', style: { marginTop: '6px' } }, h('span', {}, 'Wardstone'), h('b', {}, `${fmtNum(d.ward)} held · ${fmtNum(d.weekWard)} / ${d.cap.ward} earned this week`)),
    bar(d.weekWard, d.cap.ward, 'exp'),
    h('p', { class: 'tiny muted', style: { marginTop: '6px' } }, `Weekly caps reset on Monday (UTC). Aethercite comes from FATEs, duties and dungeon bosses. Wardstone comes from duty clears only.`),
  );

  let main;
  if (!d.started) {
    main = h('div', { class: 'card', style: { maxWidth: '640px' } },
      h('h3', {}, 'Begin the Relic Quest'),
      h('p', {}, `Forge a relic weapon that grows through ${d.total} stages. The full chain takes at least 19 weeks of real time, even if you reach the weekly cap every week.`),
      h('p', { class: 'small muted' }, `To begin you must be level ${d.levelReq} and pay ${fmtNum(d.startCost)} Crowns.`),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', {
          class: 'btn gold', disabled: busy || !d.canStart,
          onclick: async () => {
            if (busy) return;
            busy = true;
            try {
              const r = await api('/api/relic/start', {});
              toast(r.text, 'good');
              await ctx.refresh();
            } catch (e) { toast(e.message, 'error'); }
            busy = false;
          },
        }, `Begin Relic Quest (${fmtNum(d.startCost)} Crowns)`),
        !d.canStart ? h('span', { class: 'small red' }, ctx.user.level < d.levelReq ? `You must be level ${d.levelReq}. You are level ${ctx.user.level}.` : 'You cannot afford the fee.') : null,
      ),
    );
  } else if (d.done) {
    main = h('div', { class: 'card', style: { maxWidth: '640px' } },
      h('h3', {}, 'Your relic is complete'),
      h('p', {}, 'You finished the Zeta Relic. The weapon is in your inventory. Equip it from the Inventory page.'),
    );
  } else {
    const tasks = cur.tasks.map(t => h('div', { style: { marginBottom: '6px' } },
      h('div', { class: 'bar-label' },
        h('span', { class: t.done ? 'green' : '' }, `${t.done ? '✓ ' : ''}${t.label}`),
        h('span', {}, `${fmtNum(t.have)} / ${fmtNum(t.need)}`)),
      bar(t.have, t.need, 'exp'),
    ));
    main = h('div', { class: 'card', style: { maxWidth: '640px' } },
      h('h3', {}, `Stage ${cur.index} of ${d.total}: ${cur.name}`),
      h('p', { class: 'small muted' }, cur.desc),
      h('div', { class: 'kv', style: { marginTop: '6px' } },
        h('span', {}, 'Attunement'),
        h('b', {}, cur.waitLeft > 0 ? `${timeLeft(cur.waitLeft)} left` : 'Finished')),
      bar(Math.max(0, cur.waitH * 3600000 - cur.waitLeft), cur.waitH * 3600000, 'exp'),
      h('div', { style: { marginTop: '8px' } }, ...tasks),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', {
          class: 'btn gold', disabled: busy || !cur.ready,
          onclick: async () => {
            if (busy) return;
            busy = true;
            try {
              const r = await api('/api/relic/complete', {});
              toast(r.text, 'good');
              await ctx.refresh();
            } catch (e) { toast(e.message, 'error'); }
            busy = false;
          },
        }, cur.ready ? `Complete Stage ${cur.index}` : 'Not ready yet'),
        h('span', { class: 'small muted' }, `Reward: ${cur.name}`),
      ),
    );
    if (cur.waitLeft > 0) main._waitUntil = cur.waitUntil;
  }

  const stageTable = h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Stage'), h('th', {}, 'Wait'), h('th', {}, 'Power'), h('th', {}, 'Status'))),
    h('tbody', {}, ...d.stages.map(s => h('tr', {},
      h('td', {}, String(s.index)),
      h('td', {}, h('div', {}, s.name), h('div', { class: 'tiny muted' }, s.desc)),
      h('td', { class: 'nowrap' }, `${s.waitH} h`),
      h('td', { class: 'num' }, fmtNum(s.power)),
      h('td', { class: s.done ? 'green' : s.current ? 'gold' : 'muted' }, s.done ? 'Complete' : s.current ? 'In progress' : 'Locked'),
    ))),
  );

  root.append(h('div', {},
    h('h2', {}, 'Relic Weapon'),
    h('p', { class: 'small muted' }, 'A long questline for one weapon that grows with every stage. It is bound to you and cannot be sold.'),
    d.itemId && d.stage > 0 ? h('p', { class: 'small gold' }, `Current relic stage: ${d.stage} of ${d.total}.`) : null,
    balances,
    h('div', { style: { marginTop: '10px' } }, main),
    h('h3', { style: { marginTop: '16px' } }, 'All stages'),
    h('div', { class: 'table-wrap' }, stageTable),
  ));
}
