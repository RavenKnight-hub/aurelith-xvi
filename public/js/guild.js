// Guild page: ranks, credits, actions, airship voyages and the guild chest.
import { api } from './api.js';
import { h, clear, fmtNum, toast, bar } from './ui.js';
import { openProfile } from './profile.js';
import { renderWorkshop } from './workshop.js';

function loading(root) {
  clear(root);
  root.append(h('div', { class: 'panel' }, h('h2', {}, 'Guild'), h('p', { class: 'muted small' }, 'Loading…')));
}

function kv(k, v) {
  return h('div', { class: 'kv' }, h('span', { class: 'k' }, k), h('b', {}, v));
}

function left(ms) {
  if (ms <= 0) return 'ready';
  const m = Math.ceil(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

function lastActive(ts) {
  if (!ts) return 'Unknown';
  const diff = Date.now() - ts;
  if (diff < 5 * 60000) return 'Online now';
  if (diff < 60000) return 'Just now';
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString('en-GB');
}

let guildTab = 'overview';
let shrineTimer = null;

function stopShrineTimer() {
  if (shrineTimer) { clearInterval(shrineTimer); shrineTimer = null; }
}

function timeLeft(ms) {
  if (ms <= 0) return '0s';
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export async function renderGuildPage(root, ctx) {
  stopShrineTimer();
  loading(root);
  let data;
  try {
    data = await api('/api/guilds');
  } catch (err) {
    clear(root);
    root.append(h('div', { class: 'panel' }, h('h2', {}, 'Guild'), h('p', { class: 'red' }, err.message)));
    return;
  }
  if (!root.isConnected) return;

  const rerender = () => { if (root.isConnected) renderGuildPage(root, ctx); };
  const run = async (fn, okText) => {
    try {
      const res = await fn();
      if (res.state) ctx.setState(res.state);
      if (okText) toast(okText, 'good');
      rerender();
    } catch (err) { toast(err.message, 'error'); }
  };

  clear(root);

  if (!data.mine) {
    root.append(lobby(data, ctx, rerender));
    return;
  }

  const g = data.mine;
  const x = data.extra || {};
  let shrineData = x.shrine || {};
  const wheels = x.wheels || {};
  const active = x.active || [];
  const inv = (ctx.state.inventory || []).filter(i => !i.equipped && i.qty > 0 && i.kind !== 'gear' && i.kind !== 'mount');
  const depositSel = h('select', { class: 'input', 'aria-label': 'Item to deposit' },
    inv.map(i => h('option', { value: String(i.id) }, `${i.name} x${i.qty}`)));

  // ---- header + rank progress
  const donateInput = h('input', { type: 'number', min: '1', value: '1000', 'aria-label': 'Donation amount in Crowns' });
  const donate = () => run(async () => {
    const amount = Math.floor(Number(donateInput.value));
    if (!amount || amount < 1) throw new Error('Enter an amount to donate.');
    return api('/api/guild/donate', { amount });
  }, 'Donation received.');

  const leave = async () => {
    if (!(await ctx.ask('Leave guild?', `You will leave ${g.name}. Your donated Crowns stay with the guild.`, 'Leave'))) return;
    try {
      const res = await api('/api/guild/leave');
      ctx.setState(res.state);
      toast('You left the guild.', 'good');
      rerender();
    } catch (err) { toast(err.message, 'error'); }
  };

  const shrineBody = h('div');
  const paintShrine = () => {
    clear(shrineBody);
    const s = shrineData || {};
    const sf = s.active;
    const lastF = s.last;
    const my = sf && sf.my;
    const statusText = (st) => st === 'fighting' ? 'Fighting' : st === 'dead' ? 'Fallen' : st === 'left' ? 'Left' : st;
    const partTable = (parts) => (parts && parts.length)
      ? h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Member'), h('th', { class: 'num' }, 'Damage'), h('th', {}, 'Status'))),
        h('tbody', {}, parts.map(p => h('tr', {},
          h('td', {}, p.username),
          h('td', { class: 'num' }, fmtNum(p.damage)),
          h('td', {}, h('span', { class: p.status === 'fighting' ? 'tag gold' : 'tag' }, statusText(p.status))),
        ))),
      )
      : h('p', { class: 'muted small' }, 'No member has joined this fight yet.');

    shrineBody.append(
      h('p', { class: 'muted small' }, 'The guild leader can summon a guild boss. All members can join the fight and auto attack it. The boss attacks back. If you fall, you cannot rejoin that fight. Each guild gets 2 fights per real-life day (UTC).'),
      h('div', { class: 'grid2' },
        h('div', {},
          kv('Fights today', `${fmtNum(s.fightsToday || 0)} / ${fmtNum(s.maxFights || 2)}`),
          kv('Next reset', s.resetsAt ? new Date(s.resetsAt).toLocaleString('en-GB') : 'Unknown'),
          kv('Your role', s.isLeader ? 'Leader (can summon)' : 'Member'),
        ),
        h('div', {},
          sf
            ? h('div', {},
              h('p', { class: 'small' }, `Guild boss: ${sf.name} · level ${sf.level}`),
              h('div', { class: 'bar-label' }, h('span', {}, 'Boss health'), h('span', {}, `${fmtNum(sf.hp)} / ${fmtNum(sf.maxHp)}`)),
              bar(sf.hp, sf.maxHp),
              h('p', { class: 'progress-note' }, `Time left: ${timeLeft(sf.ends - Date.now())}.`),
            )
            : h('p', { class: 'muted small' }, 'The Shrine is quiet. No guild boss is here.'),
        ),
      ),
    );

    if (sf) {
      if (my) {
        if (my.status === 'fighting') {
          shrineBody.append(h('p', { class: 'small' }, `You are in the fight. Auto attacking every 1.5 seconds. Your health: ${fmtNum(my.health)} / ${fmtNum(my.maxHealth)}.`));
        } else if (my.status === 'dead') {
          shrineBody.append(h('p', { class: 'small red' }, 'You fell in battle and cannot rejoin this fight. Wait for the next guild boss.'));
        } else {
          shrineBody.append(h('p', { class: 'small muted' }, 'You are not in this fight.'));
        }
      } else if ((ctx.user.healthNow || 0) <= 0) {
        shrineBody.append(h('p', { class: 'small red' }, 'You are knocked out. Heal before you join the fight.'));
      } else {
        shrineBody.append(h('div', { class: 'btn-row' },
          h('button', { class: 'btn gold sm', onclick: joinShrine }, 'Join fight (auto attack)'),
        ));
      }
      shrineBody.append(h('h3', {}, 'Fighters'), partTable(sf.participants));
    } else {
      if (s.isLeader) {
        const usedUp = (s.fightsToday || 0) >= (s.maxFights || 2);
        shrineBody.append(h('div', { class: 'btn-row' },
          h('button', { class: 'btn gold sm', disabled: usedUp, onclick: summonShrine }, usedUp ? 'No fights left today' : 'Summon guild boss'),
        ));
      } else {
        shrineBody.append(h('p', { class: 'muted small' }, 'Only the guild leader can summon the guild boss.'));
      }
      if (lastF) {
        const rw = lastF.rewards;
        shrineBody.append(h('h3', {}, 'Last fight'),
          h('p', { class: 'small' }, lastF.status === 'defeated'
            ? `Defeated! ${lastF.name} fell. Guild reward: ${fmtNum(rw ? rw.credits : 0)} Guild Credits, ${fmtNum(rw ? rw.guildExp : 0)} guild experience and ${rw && rw.wheels && rw.wheels[3] ? '1 Grade 2 and 1 Grade 3 Aetherial Wheel' : '1 Grade 2 Aetherial Wheel'}.`
            : `${lastF.name} left when time ran out. The fight is over.`),
          partTable(lastF.participants),
        );
      }
    }

    const stable = x.stable || [];
    shrineBody.append(
      h('h3', { style: { marginTop: '16px' } }, 'Guild stable'),
      h('p', { class: 'muted small' }, 'Buy guild mounts with Guild Credits. A bought mount stays with that member. Fighters who defeat the guild boss also have a small chance to find a secret guild mount.'),
      stable.length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Mount'), h('th', {}, 'Rarity'), h('th', {}, 'Bonus'), h('th', { class: 'num' }, 'Credits'), h('th', {}, 'Guild rank'), h('th', {}, ''))),
          h('tbody', {}, stable.map(it => {
            const rankOk = (x.rank || g.level || 1) >= it.guildRank;
            const costOk = (x.credits || 0) >= it.cost;
            return h('tr', {},
              h('td', {}, h('span', { class: `mount-name mount-r-${it.rarity}` }, it.name)),
              h('td', {}, it.rarityName),
              h('td', { class: 'muted small' }, it.effectText),
              h('td', { class: 'num' }, fmtNum(it.cost)),
              h('td', {}, `Rank ${it.guildRank}`),
              h('td', { class: 'right' }, h('button', {
                class: 'btn sm gold', disabled: it.owned || !rankOk || !costOk,
                onclick: () => run(() => api('/api/guild/stable/buy', { key: it.key }), `${it.name} joins your mount collection.`),
              }, it.owned ? 'Owned' : !rankOk ? `Needs rank ${it.guildRank}` : !costOk ? 'Need credits' : 'Buy')),
            );
          })),
        )
        : h('p', { class: 'muted small' }, 'The guild stable has no mounts on sale.'),
    );
  };

  const startShrinePoll = () => {
    stopShrineTimer();
    if (!shrineData.active) return;
    shrineTimer = setInterval(async () => {
      if (!root.isConnected) { stopShrineTimer(); return; }
      try {
        const res = await api('/api/guild/shrine');
        const hadActive = !!shrineData.active;
        shrineData = res.shrine || {};
        if (hadActive && !shrineData.active) {
          stopShrineTimer();
          window.dispatchEvent(new Event('aurelith:chat'));
          rerender();
          return;
        }
        paintShrine();
        if (!shrineData.active) stopShrineTimer();
      } catch (err) {
        stopShrineTimer();
      }
    }, 2000);
  };

  const summonShrine = async () => {
    try {
      const res = await api('/api/guild/shrine/summon', {});
      shrineData = res.shrine || {};
      window.dispatchEvent(new Event('aurelith:chat'));
      toast(`${res.name || 'The guild boss'} is summoned and ready to fight.`, 'good');
      paintShrine();
      startShrinePoll();
    } catch (err) { toast(err.message, 'error'); }
  };

  const joinShrine = async () => {
    try {
      const res = await api('/api/guild/shrine/join', {});
      if (res.state) ctx.setState(res.state);
      shrineData = res.shrine || {};
      toast('You joined the fight. Auto attack started.', 'good');
      paintShrine();
      startShrinePoll();
    } catch (err) { toast(err.message, 'error'); }
  };

  const workshopBody = h('div');
  const workshopPanel = h('div', { class: 'panel' }, workshopBody);

  const panelList = [
    h('div', { class: 'panel' },
      h('h2', {},
        h('span', { style: { color: (x.crest || {}).color || '#c8a44a', marginRight: '8px' } }, (x.crest || {}).symbol || '✦'),
        g.name, h('span', { class: 'spacer' }), h('span', { class: 'tag gold' }, `[${g.tag}]`)),
      h('div', { class: 'grid2' },
        h('div', {},
          kv('Guild rank', `${x.rank || g.level} / 30`),
          kv('Members', `${x.members || g.members.length} / 50`),
          kv('Guild Credits', `${fmtNum(x.credits || 0)} Guild Credits`),
          kv('Your role', g.rank || 'Member'),
          kv('Aetherial wheels', `Grade 1: ${wheels[1] || 0} · Grade 2: ${wheels[2] || 0} · Grade 3: ${wheels[3] || 0}`),
        ),
        h('div', {},
          h('div', { class: 'bar-label' },
            h('span', {}, `Rank ${x.rank || 1}`),
            h('span', {}, x.need ? `${fmtNum(x.exp || 0)} / ${fmtNum(x.need)}` : 'Top rank')),
          bar(x.exp || 0, x.need || 1),
          h('p', { class: 'progress-note' }, 'A higher member count raises the experience each rank needs. Rank 30 is the top.'),
          h('p', { class: 'progress-note' }, `Donate Crowns. You have ${fmtNum(ctx.user.gold)} Crowns. 100 Crowns give 1 Guild Credit and 10 guild experience.`),
          h('div', { class: 'btn-row' },
            h('div', { style: { width: '180px', display: 'flex', alignItems: 'center', gap: '6px' } }, donateInput, h('span', { class: 'small muted' }, 'Crowns')),
            h('button', { class: 'btn gold sm', onclick: donate }, 'Donate Crowns'),
            h('button', { class: 'btn danger sm', onclick: leave }, 'Leave guild'),
          ),
        ),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Guild crest and hall'),
      h('div', { class: 'grid2' },
        h('div', {},
          h('p', { class: 'muted small' }, x.fullCrest
            ? 'All eight marks and six colours are open.'
            : 'Four marks are open. Rank 7 opens the rest.'),
          h('div', { class: 'btn-row' },
            h('select', { class: 'input', 'aria-label': 'Crest mark', style: { width: '90px' } },
              (x.crestMarks || []).map(m => h('option', { value: m, selected: m === (x.crest || {}).symbol }, m))),
            h('select', { class: 'input', 'aria-label': 'Crest colour', style: { width: '130px' } },
              (x.crestColors || []).map(c => h('option', { value: c, selected: c === (x.crest || {}).color }, c))),
            h('button', {
              class: 'btn sm', disabled: !x.canCrest,
              onclick: (e) => {
                const row = e.target.parentElement;
                const [markSel, colorSel] = row.querySelectorAll('select');
                run(() => api('/api/guild/crest', { symbol: markSel.value, color: colorSel.value }), 'The crest is set.');
              },
            }, x.canCrest ? 'Save crest' : 'Rank 2 opens crests'),
          ),
        ),
        h('div', {},
          kv('Guild hall', x.land ? 'Bought' : 'Not bought'),
          h('p', { class: 'muted small' }, x.land
            ? `The hall adds 5% Guild Credits from every activity.`
            : 'The hall costs 25,000 Guild Credits and adds 5% Guild Credits from every activity. Rank 6 is needed.'),
          h('div', { class: 'btn-row' },
            x.land ? null : h('button', {
              class: 'btn sm', disabled: (x.rank || 1) < 6 || (x.credits || 0) < 25000,
              onclick: () => run(() => api('/api/guild/land'), 'The guild hall is yours.'),
            }, 'Buy the guild hall'),
          ),
        ),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Guild activities'),
      h('p', { class: 'muted small' }, 'Every member earns guild experience and Guild Credits for the guild.'),
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Activity'), h('th', {}, 'Guild experience'), h('th', {}, 'Credits'))),
        h('tbody', {},
          h('tr', {}, h('td', {}, 'Defeat monsters'), h('td', {}, 'Monster level'), h('td', {}, 'One tenth of the level')),
          h('tr', {}, h('td', {}, 'Hand in a quest'), h('td', {}, 'One fifth of the quest experience'), h('td', {}, '5')),
          h('tr', {}, h('td', {}, 'Clear a duty'), h('td', {}, 'Twice the duty level'), h('td', {}, '20')),
          h('tr', {}, h('td', {}, 'Recruit a member'), h('td', {}, '100'), h('td', {}, '10')),
          h('tr', {}, h('td', {}, 'Donate Crowns'), h('td', {}, '1 for each 10 Crowns'), h('td', {}, '1 for each 100 Crowns')),
        ),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Rank entitlements'),
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'num' }, 'Rank'), h('th', {}, 'Entitlement'), h('th', {}, 'Effect'), h('th', {}, ''))),
        h('tbody', {}, (x.entitlements || []).map(e => h('tr', {},
          h('td', { class: 'num' }, e.rank),
          h('td', {}, e.name),
          h('td', { class: 'muted small' }, e.text),
          h('td', {}, h('span', { class: e.unlocked ? 'tag gold' : 'tag' }, e.unlocked ? 'Unlocked' : 'Locked')),
        ))),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Guild actions'),
      h('p', { class: 'muted small' }, `${active.length} of ${x.maxActions || 2} actions run. Each lasts 24 hours. One effect counts at a time.`),
      active.length
        ? h('div', { class: 'btn-row' }, active.map(a => h('span', { class: 'tag gold' },
          `${a.name} · ${left(a.ends - Date.now())}`)))
        : h('p', { class: 'muted small' }, 'No action is running.'),
      ...[1, 2, 3].map(grade => h('div', { class: 'mt' },
        h('h3', {}, `Grade ${grade}`),
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'Effect'), h('th', {}, 'Cost'), h('th', {}, ''))),
          h('tbody', {}, (x.actions || []).filter(a => a.grade === grade).map(a => h('tr', {},
            h('td', {}, a.name),
            h('td', { class: 'muted small' }, a.desc),
            h('td', {}, grade === 3 ? `1 wheel (${wheels[3] || 0} held)` : `${fmtNum(a.cost)} credits`),
            h('td', { class: 'right' }, h('button', {
              class: 'btn sm', disabled: a.running || (grade === 3 && !(wheels[3] > 0)),
              onclick: () => run(() => api('/api/guild/action', { key: a.key }), `${a.name} started.`),
            }, a.running ? 'Running' : 'Start')),
          ))),
        ),
      )),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Airship and submersible'),
      h('p', { class: 'muted small' }, 'A voyage takes 6 hours and returns with Guild Credits, a Grade 1, 2 or 3 Aetherial Wheel, gems and Spiritstone. Grade 3 wheels start Grade 3 actions. Unlocks at rank 5.'),
      x.voyage
        ? h('div', { class: 'btn-row' },
          h('span', { class: 'small muted' }, x.voyage.away ? `Away · returns in ${left(x.voyage.ends - Date.now())}` : 'The airship has returned.'),
          x.voyage.away
            ? null
            : h('button', { class: 'btn gold sm', onclick: () => run(async () => {
              const res = await api('/api/guild/voyage', { action: 'claim' });
              toast(res.text || 'The airship returns.', 'good');
              return res;
            }) }, 'Bring in the loot'),
        )
        : h('div', { class: 'btn-row' },
          h('button', { class: 'btn sm', onclick: () => run(() => api('/api/guild/voyage', { action: 'send' }), 'The airship departs.') }, 'Send the airship'),
        ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Shrine'),
      shrineBody,
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Guild bank'),
      h('p', { class: 'muted small' }, 'All resources the guild can use, and the latest donations from members. Guild Credits are a guild currency, not Crowns. Crowns donated by members are spent to earn Guild Credits.'),
      h('h3', {}, 'Guild resources'),
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Resource'), h('th', { class: 'num' }, 'Amount'), h('th', {}, 'Use'))),
        h('tbody', {},
          h('tr', {}, h('td', {}, 'Guild Credits'), h('td', { class: 'num' }, `${fmtNum(x.credits || 0)} credits`), h('td', { class: 'muted small' }, 'Pays for guild actions and the guild hall.')),
          h('tr', {}, h('td', {}, 'Grade 1 Aetherial Wheel'), h('td', { class: 'num' }, `${fmtNum(wheels[1] || 0)} wheels`), h('td', { class: 'muted small' }, 'Held by the guild from airship voyages.')),
          h('tr', {}, h('td', {}, 'Grade 2 Aetherial Wheel'), h('td', { class: 'num' }, `${fmtNum(wheels[2] || 0)} wheels`), h('td', { class: 'muted small' }, 'Held by the guild from airship voyages.')),
          h('tr', {}, h('td', {}, 'Grade 3 Aetherial Wheel'), h('td', { class: 'num' }, `${fmtNum(wheels[3] || 0)} wheels`), h('td', { class: 'muted small' }, 'Starts Grade 3 guild actions.')),
          h('tr', {}, h('td', {}, 'Guild hall'), h('td', { class: 'num' }, x.land ? 'Bought' : 'Not bought'), h('td', { class: 'muted small' }, x.land ? 'Adds 5% Guild Credits from every activity.' : 'Costs 25,000 Guild Credits at rank 6.')),
          h('tr', {}, h('td', {}, 'Chest items'), h('td', { class: 'num' }, `${fmtNum((x.chestItems || []).length)} / ${fmtNum((x.tabs || 1) * 10)} stacks`), h('td', { class: 'muted small' }, 'Shared materials and potions in the guild chest.')),
        ),
      ),
      h('h3', {}, 'Guild chest'),
      h('p', { class: 'muted small' }, `${x.tabs || 1} tab${(x.tabs || 1) > 1 ? 's' : ''} of ten stacks. Materials and potions only.`),
      (x.chestItems || []).length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', { class: 'num' }, 'Amount'), h('th', {}, ''))),
          h('tbody', {}, x.chestItems.map(it => h('tr', {},
            h('td', {}, it.name),
            h('td', { class: 'num' }, fmtNum(it.qty)),
            h('td', { class: 'right' }, h('button', {
              class: 'btn sm',
              onclick: () => run(() => api('/api/guild/chest/withdraw', { itemId: it.itemId, qty: Math.min(1, it.qty) }), `Took 1 ${it.name}.`),
            }, 'Take 1')),
          ))),
        )
        : h('div', { class: 'empty' }, 'The chest is empty.'),
      inv.length
        ? h('div', { class: 'btn-row' }, depositSel,
        h('button', { class: 'btn sm', onclick: () => {
          const item = inv.find(i => String(i.id) === String(depositSel.value)) || inv[0];
          if (!item) return toast('You have nothing to deposit.', 'error');
          run(() => api('/api/guild/chest/deposit', { invId: item.id, qty: item.qty }), `Put ${item.name} in the chest.`);
        } }, 'Deposit all'))
        : h('p', { class: 'muted small' }, 'You hold no materials or potions to deposit.'),
      h('h3', {}, 'Donation log'),
      h('p', { class: 'muted small' }, 'Crowns and items given to the guild by its members. The latest 50 donations show first.'),
      (x.donations || []).length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, 'Member'), h('th', {}, 'Donated'), h('th', { class: 'num' }, 'Amount'))),
          h('tbody', {}, x.donations.map(d => h('tr', {},
            h('td', { class: 'muted small' }, new Date(d.created).toLocaleString('en-GB')),
            h('td', {}, d.member),
            h('td', {}, d.kind === 'crowns' ? 'Crowns' : (d.itemName || d.itemId || 'Item')),
            h('td', { class: 'num' }, fmtNum(d.amount)),
          ))),
        )
        : h('div', { class: 'empty' }, 'No member has donated yet.'),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Members'),
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', { class: 'num' }, 'Level'), h('th', {}, 'Rank'), h('th', {}, 'Last active'), h('th', { class: 'num' }, 'Kills'))),
        h('tbody', {}, g.members.map(m => h('tr', {},
          h('td', {}, h('span', { class: 'clickname', title: 'View character', onclick: () => openProfile(m.username) }, m.username)),
          h('td', { class: 'num' }, fmtNum(m.level)),
          h('td', {}, h('span', { class: m.guild_rank === 'Leader' ? 'tag gold' : 'tag' }, m.guild_rank || 'Member')),
          h('td', { class: 'muted small', title: m.last_seen ? new Date(m.last_seen).toLocaleString('en-GB') : 'Never' }, lastActive(m.last_seen)),
          h('td', { class: 'num' }, fmtNum(m.kills)),
        ))),
      ),
    ),
    workshopPanel,
  ];

  const tabItems = [
    ['overview', 'Overview'],
    ['crest', 'Crest & Hall'],
    ['members', 'Members'],
    ['ranks', 'Ranks'],
    ['actions', 'Actions'],
    ['airship', 'Airship'],
    ['workshop', 'Workshop'],
    ['shrine', 'Shrine'],
    ['bank', 'Bank'],
  ];
  if (!tabItems.some(([key]) => key === guildTab)) guildTab = 'overview';
  const panelByTab = {
    overview: [panelList[0], panelList[2]],
    crest: [panelList[1]],
    members: [panelList[8]],
    ranks: [panelList[3]],
    actions: [panelList[4]],
    airship: [panelList[5]],
    workshop: [panelList[9]],
    shrine: [panelList[6]],
    bank: [panelList[7]],
  };
  const tabsBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Guild sections' });
  const body = h('div');
  const paintTabs = () => {
    clear(tabsBar);
    clear(body);
    for (const [key, label] of tabItems) {
      tabsBar.append(h('button', {
        type: 'button', role: 'tab', 'aria-selected': key === guildTab ? 'true' : 'false',
        class: key === guildTab ? 'on' : '',
        onclick: () => { guildTab = key; paintTabs(); },
      }, label));
    }
    body.append(...panelByTab[guildTab]);
    if (guildTab === 'workshop') renderWorkshop(workshopBody, ctx);
  };
  paintShrine();
  paintTabs();
  root.append(tabsBar, body);
  startShrinePoll();
}

function lobby(data, ctx, rerender) {
  const nameInput = h('input', { type: 'text', maxlength: '24', placeholder: 'The Silver Wardens', 'aria-label': 'Guild name' });
  const tagInput = h('input', { type: 'text', maxlength: '4', placeholder: 'SW', 'aria-label': 'Guild tag' });
  const canCreate = (ctx.user.gold || 0) >= 25000;

  const create = async () => {
    const name = nameInput.value.trim();
    const tag = tagInput.value.trim().toUpperCase();
    if (name.length < 3) return toast('Guild names need at least 3 characters.', 'error');
    if (tag.length < 2) return toast('The tag needs 2 to 4 letters or numbers.', 'error');
    if (!(await ctx.ask('Found guild?', `This costs 25,000c Crowns. You will be the leader of ${name}.`, 'Found guild'))) return;
    try {
      const res = await api('/api/guild/create', { name, tag });
      ctx.setState(res.state);
      toast(`${name} is founded.`, 'good');
      rerender();
    } catch (err) { toast(err.message, 'error'); }
  };

  const join = async (g) => {
    if (!(await ctx.ask('Join guild?', `Join ${g.name} [${g.tag}]? Everyone can see your name in the member list.`, 'Join'))) return;
    try {
      const res = await api('/api/guild/join', { id: g.id });
      ctx.setState(res.state);
      toast(`You joined ${g.name}.`, 'good');
      rerender();
    } catch (err) { toast(err.message, 'error'); }
  };

  return h('div', {},
    h('div', { class: 'panel' },
      h('h2', {}, 'Guild'),
      h('p', { class: 'muted' }, 'A guild ranks up to 30 with the work of its members. Every fight, quest, duty and new member earns guild experience and Guild Credits. Credits pay for guild actions.'),
      h('p', { class: 'muted small' }, 'You are not in a guild yet. Join an open guild below, or pay 25,000c Crowns to found your own.'),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Found a guild'),
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', {}, 'Guild name'), nameInput),
        h('label', { class: 'field' }, h('span', {}, 'Tag (2 to 4)'), tagInput),
      ),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn gold', onclick: create, disabled: !canCreate }, 'Found guild for 25,000c'),
        h('span', { class: canCreate ? 'small muted' : 'small red' },
          canCreate ? `You hold ${ctx.money(ctx.user.gold)}` : 'You need 25,000c Crowns. Fight monsters and sell loot to earn it.'),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Open guilds'),
      data.guilds.length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'Guild'), h('th', {}, 'Tag'), h('th', { class: 'num' }, 'Rank'), h('th', { class: 'num' }, 'Members'), h('th', {}, ''))),
          h('tbody', {}, data.guilds.map(g => h('tr', {},
            h('td', {}, g.name),
            h('td', {}, h('span', { class: 'tag' }, g.tag)),
            h('td', { class: 'num' }, fmtNum(g.level)),
            h('td', { class: 'num' }, fmtNum(g.members)),
            h('td', { class: 'right' }, h('button', { class: 'btn sm', onclick: () => join(g) }, 'Join')),
          ))),
        )
        : h('div', { class: 'empty' }, 'No guilds yet. Be the first to found one.'),
    ),
  );
}
