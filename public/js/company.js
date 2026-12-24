// Grand Company page: join an order, earn seals, rise in rank, buy and deliver.
import { api } from './api.js';
import { h, clear, fmtNum, toast, bar } from './ui.js';
import { nameLink } from './profile.js';

let pageTab = 'overview';
let rosterKey = null;

function kv(k, v) {
  return h('div', { class: 'kv' }, h('span', { class: 'k' }, k), h('b', {}, v));
}

function rosterTable(rows, ranks) {
  if (!rows.length) return h('p', { class: 'muted small' }, 'This company has no members yet. Be the first to join.');
  return h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', { class: 'num' }, 'Level'), h('th', {}, 'Grand Company rank'), h('th', { class: 'num' }, 'Seals'))),
    h('tbody', {}, rows.map(r => h('tr', {},
      h('td', {}, nameLink(r.username)),
      h('td', { class: 'num' }, fmtNum(r.level)),
      h('td', {}, h('span', { class: r.rank > 0 ? 'tag gold' : 'tag' }, ranks && ranks[r.rank] ? ranks[r.rank].name : 'Recruit')),
      h('td', { class: 'num' }, fmtNum(r.seals)),
    ))),
  );
}

function rosterPanel(data, preferredKey) {
  const companies = data.companies;
  const keys = companies.map(c => c.key);
  if (!keys.includes(rosterKey)) rosterKey = preferredKey && keys.includes(preferredKey) ? preferredKey : keys[0];
  const tabs = h('div', { class: 'tabs' });
  const body = h('div', {});
  const draw = () => {
    clear(tabs);
    for (const c of companies) {
      const rows = data.rosters[c.key] || [];
      tabs.append(h('button', {
        class: rosterKey === c.key ? 'on' : '',
        onclick: () => { rosterKey = c.key; draw(); },
      }, `${c.name} (${rows.length} / ${data.maxMembers})`));
    }
    const c = companies.find(x => x.key === rosterKey) || companies[0];
    clear(body);
    body.append(rosterTable(data.rosters[c.key] || [], data.ranks));
  };
  draw();
  return h('div', { class: 'panel' },
    h('h2', {}, 'Members'),
    h('p', { class: 'muted small' }, `Every member of each order, highest rank first. Each order takes up to ${fmtNum(data.maxMembers)} members.`),
    tabs, body,
  );
}

export async function renderCompany(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'panel' }, h('h2', {}, 'Grand Company'), h('p', { class: 'muted small' }, 'Loading…')));
  let data;
  try {
    data = await api('/api/company');
  } catch (err) {
    clear(root);
    root.append(h('div', { class: 'panel' }, h('h2', {}, 'Grand Company'), h('p', { class: 'red' }, err.message)));
    return;
  }
  if (!root.isConnected) return;

  const rerender = () => { if (root.isConnected) renderCompany(root, ctx); };
  const run = async (path, body, okText) => {
    try {
      const res = await api(path, body);
      if (res.state) ctx.setState(res.state);
      toast(okText, 'good');
      rerender();
    } catch (err) { toast(err.message, 'error'); }
  };

  clear(root);

  const totalMembers = data.companies.reduce((n, c) => n + (data.rosters[c.key] || []).length, 0);
  const tabs = h('div', { class: 'tabs' });
  const content = h('div', {});
  root.append(h('div', { class: 'panel' }, h('h2', {}, 'Grand Company'), tabs), content);

  const draw = () => {
    clear(tabs);
    tabs.append(
      h('button', { class: pageTab !== 'members' ? 'on' : '', onclick: () => { pageTab = 'overview'; draw(); } }, data.mine ? 'Company' : 'Orders'),
      h('button', { class: pageTab === 'members' ? 'on' : '', onclick: () => { pageTab = 'members'; draw(); } }, `Members (${fmtNum(totalMembers)})`),
    );
    clear(content);
    if (pageTab === 'members') {
      content.append(rosterPanel(data, data.mine ? data.mine.key : null));
      return;
    }
    if (!data.mine) {
      content.append(
        h('div', { class: 'panel' },
          h('h2', {}, 'Choose an order'),
          h('p', { class: 'muted' }, 'Three orders stand ready to take you in. Each one gives a different bonus and its own quartermaster. You can serve one order at a time.'),
          h('p', { class: 'muted small' }, 'You earn Company Seals from monsters, quests and duties. Seals raise your rank and buy goods.'),
        ),
        h('div', { class: 'grid3' }, data.companies.map(c => h('div', { class: 'card' },
          h('h4', {}, c.name),
          h('p', { class: 'small muted' }, c.city),
          h('p', { class: 'small' }, c.motto),
          h('p', { class: 'small', style: { color: '#c8a44a' } }, c.bonus),
          h('p', { class: c.full ? 'small red' : 'small muted' }, `Members: ${fmtNum(c.members)} / ${fmtNum(data.maxMembers)}`),
          h('div', { class: 'btn-row' },
            h('button', {
              class: 'btn gold sm', disabled: c.full,
              onclick: () => run('/api/company/join', { company: c.key }, `You now serve the ${c.name}.`),
            }, c.full ? 'Full' : c.served ? 'Return to this order' : 'Join'),
          ),
        ))),
      );
      return;
    }

    const m = data.mine;
    const gear = (ctx.state.inventory || []).filter(i => !i.equipped && i.kind === 'gear');
    const gearSel = h('select', { class: 'input', 'aria-label': 'Gear to deliver' },
      gear.map(i => h('option', { value: String(i.id) }, `${i.name} (iLvl ${i.iLvl})`)));

    content.append(
      h('div', { class: 'panel' },
        h('h2', {}, m.name),
        h('div', { class: 'grid2' },
          h('div', {},
            kv('City', m.city),
            kv('Order bonus', m.bonus),
            kv('Your rank', `${m.rankName} (${m.rank + 1} of ${data.ranks.length})`),
            kv('Company Seals', `${fmtNum(m.seals)} / ${fmtNum(m.max)}`),
            m.title ? kv('Title', m.title) : null,
          ),
          h('div', {},
            h('div', { class: 'bar-label' },
              h('span', {}, m.top ? 'Top rank' : `Next rank: ${data.ranks[m.rank + 1].name}`),
              h('span', {}, m.top ? '' : `${fmtNum(m.seals)} / ${fmtNum(m.next)}`)),
            bar(m.seals, m.top ? m.max : m.next),
            h('p', { class: 'progress-note' }, m.top
              ? 'You hold the highest rank. Seals still buy goods from the quartermaster.'
              : 'Seals carry over. Reach the mark and the next rank is yours.'),
            h('div', { class: 'btn-row' },
              h('span', { class: 'small muted' }, `Kill monsters: 5 seals · Quests: 30 · Duties: 120`),
            ),
          ),
        ),
      ),
      h('div', { class: 'panel' },
        h('h2', {}, 'Quartermaster'),
        h('p', { class: 'muted small' }, 'Pay with Company Seals. Higher ranks open better goods, including company mounts. Each mount has its own rarity and bonus.'),
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'num' }, 'Seals'), h('th', {}, 'Rank'), h('th', {}, ''))),
          h('tbody', {}, data.stock.map(s => h('tr', {},
            h('td', {}, s.name, s.kind === 'mount'
              ? h('div', { class: 'small muted' }, `${s.rarityName || 'Mount'} · ${s.effectText || ''}`)
              : null),
            h('td', { class: 'num' }, fmtNum(s.price)),
            h('td', {}, data.ranks[s.rank].name),
            h('td', { class: 'right' }, h('button', {
              class: 'btn sm', disabled: !s.owned,
              onclick: () => run('/api/company/buy', { itemId: s.id }, `Bought ${s.name}.`),
            }, s.owned ? 'Buy' : m.rank < s.rank ? 'Locked' : 'Need seals')),
          ))),
        ),
      ),
      h('div', { class: 'panel' },
        h('h2', {}, 'Gear delivery'),
        m.canDeliver
          ? h('div', {},
            h('p', { class: 'muted small' }, 'Hand in spare gear for seals. Better and rarer gear pays more.'),
            gear.length
              ? h('div', { class: 'btn-row' }, gearSel,
                h('button', { class: 'btn gold sm', onclick: () => {
                  const item = gear.find(i => String(i.id) === String(gearSel.value)) || gear[0];
                  if (!item) return toast('You hold no spare gear.', 'error');
                  run('/api/company/deliver', { invId: item.id }, `Delivered ${item.name}.`);
                } }, 'Deliver'))
              : h('p', { class: 'muted small' }, 'You hold no spare gear.'),
          )
          : h('p', { class: 'muted small' }, `Gear delivery unlocks at ${data.ranks[6].name}.`),
      ),
      h('div', { class: 'panel' },
        h('h2', {}, 'Change order'),
        h('p', { class: 'muted small' }, m.canChange
          ? `Your rank in each order is kept. The first change is free. Later changes cost ${data.changeCost ? '50,000 Crowns' : 'nothing yet'}.`
          : `You must reach ${data.ranks[8].name} to change order.`),
        h('div', { class: 'btn-row' }, data.companies.filter(c => !c.current).map(c => h('button', {
          class: 'btn sm', disabled: !m.canChange || c.full,
          onclick: () => run('/api/company/change', { company: c.key }, `You now serve the ${c.name}.`),
        }, c.full ? `${c.name} is full` : `Join ${c.name}`))),
        h('p', { class: 'progress-note' }, `Each order takes up to ${fmtNum(data.maxMembers)} members.`),
      ),
      h('div', { class: 'panel' },
        h('h2', {}, 'Ranks'),
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '#'), h('th', {}, 'Rank'), h('th', { class: 'num' }, 'Seals needed'), h('th', { class: 'num' }, 'Seal cap'), h('th', {}, ''))),
          h('tbody', {}, data.ranks.map(r => h('tr', {},
            h('td', { class: 'num' }, r.rank + 1),
            h('td', {}, r.name),
            h('td', { class: 'num' }, fmtNum(r.need)),
            h('td', { class: 'num' }, fmtNum(r.max)),
            h('td', {}, r.rank === m.rank ? h('span', { class: 'tag gold' }, 'You') : r.rank < m.rank ? h('span', { class: 'tag' }, 'Done') : null),
          ))),
        ),
      ),
    );
  };

  draw();
}
