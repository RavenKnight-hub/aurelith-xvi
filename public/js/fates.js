// FATEs: open zone events with five difficulty ranks.
import { api } from './api.js';
import { h, clear, bar, fmtNum, timeLeft, toast, nightNotice } from './ui.js';

let lines = [];
let timer = null;
let busy = false;

function stopTimer() {
  if (timer) { clearInterval(timer); timer = null; }
}

function rankBadge(name, color) {
  return h('span', {
    class: 'fate-rank',
    style: { color, borderColor: color },
  }, name);
}

export async function renderFates(root, ctx) {
  stopTimer();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading FATEs…'));
  let data;
  try { data = await api('/api/fates'); } catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);
  draw(root, data, ctx);
}

function draw(root, data, ctx) {
  const f = data.fate;
  const night = data.night || null;
  const nightInfo = nightNotice(night, {
    dayTitle: 'Day: FATEs are normal',
    nightTitle: `Night: FATEs are ${night ? night.mult : 2.5}× stronger`,
    dayText: `FATE enemies are normal. At night (${night ? night.nightStart : '20:00'} to ${night ? night.nightEnd : '06:00'} your local time), FATE enemies have ${night ? night.nightMult : 2.5}× more health, attack, defence, accuracy and evasion. Each attacker gets ${night ? night.nightMult : 2.5}× experience and Crowns and ${night ? night.nightMult : 2.5}× better pet charm drop chances.`,
    nightText: `FATE enemies have ${night ? night.mult : 2.5}× more health, attack, defence, accuracy and evasion. Each attacker gets ${night ? night.mult : 2.5}× experience and Crowns and ${night ? night.mult : 2.5}× better pet charm drop chances.`,
  });
  const logBox = lines.length
    ? h('div', { class: 'fight-log', style: { marginTop: '10px', maxHeight: '180px' } }, ...lines.map(l => h('p', {}, l)))
    : null;

  const fateCard = f
    ? h('div', { class: 'card fate-card', style: { borderColor: f.rankColor } },
      h('div', { class: 'kv' },
        h('div', {}, h('b', { style: { fontSize: '15px' } }, f.name), ' ', rankBadge(f.rankName, f.rankColor),
          f.nightActive ? h('span', { class: 'night-mob-tag' }, `Night ×${f.nightMult}`) : null),
        h('span', { class: 'small muted' }, `Level ${fmtNum(f.level)} · ends in `,
          h('b', { id: 'fateTimer', dataset: { ends: String(f.ends) } }, timeLeft(f.ends - Date.now())))),
      h('div', { class: 'small muted', style: { margin: '4px 0 6px' } }, f.rankDesc),
      h('div', { class: 'bar-label' }, h('span', {}, 'FATE health'), h('span', {}, `${fmtNum(f.hp)} / ${fmtNum(f.maxHp)}`)),
      bar(f.hp, f.maxHp, 'exp'),
      h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Rewards: Limit Break points, Crowns, exp, Grand Company seals, gems and Aethercite (on the Relic quest).'),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', {
          class: 'btn gold', disabled: busy || ctx.user.healthNow <= 1,
          onclick: () => attack(ctx),
        }, ctx.user.healthNow <= 1 ? 'You are knocked out' : 'Attack!'),
        h('span', { class: 'small muted' }, 'One attack every 2 seconds. The enemy can strike back.'),
      ),
      f.contributors.length
        ? h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Damage: ',
          f.contributors.map((c, i) => h('span', {}, i ? ', ' : '', `${c.username} ${fmtNum(c.damage)}`)))
        : h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Nobody has struck this FATE yet.'),
    )
    : h('div', { class: 'card' },
      h('p', {}, `No FATE is active in ${data.areaName} right now.`),
      h('p', { class: 'small muted' }, `A new FATE appears in about ${timeLeft(data.nextIn)}.`),
    );

  root.append(h('div', {},
    h('h2', {}, 'FATEs'),
    h('p', { class: 'small muted' }, 'FATEs are open events in the world. Everyone in the same area attacks the same enemy. Ranks run from Easy to Extreme.'),
    nightInfo,
    fateCard,
    logBox,
    h('h3', { style: { marginTop: '14px' } }, 'FATE ranks'),
    h('div', { class: 'table-wrap' },
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Rank'), h('th', {}, 'Difficulty'), h('th', { class: 'num' }, 'Time'), h('th', { class: 'num' }, 'Limit Break points'))),
        h('tbody', {}, ...data.ranks.map(r => h('tr', {},
          h('td', {}, rankBadge(r.name, r.color)),
          h('td', { class: 'muted small' }, r.desc),
          h('td', { class: 'num' }, `${r.mins} min`),
          h('td', { class: 'num' }, fmtNum(r.lb)),
        ))),
      ),
    ),
    data.others.length
      ? h('div', { style: { marginTop: '12px' } },
        h('h3', {}, 'FATEs in other areas'),
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Area'), h('th', {}, 'FATE'), h('th', {}, 'Rank'), h('th', { class: 'num' }, 'Health'), h('th', { class: 'num' }, 'Ends in'))),
          h('tbody', {}, ...data.others.map(o => h('tr', {},
            h('td', {}, `${o.areaId}. ${o.areaName}`),
            h('td', {}, `${o.name} (lvl ${o.level})`),
            h('td', {}, rankBadge(o.rankName, o.rankColor)),
            h('td', { class: 'num' }, `${Math.round((o.hp / o.maxHp) * 100)}%`),
            h('td', { class: 'num' }, timeLeft(o.ends - Date.now())),
          ))),
        ),
      )
      : null,
  ));

  const el = document.getElementById('fateTimer');
  if (el) {
    timer = setInterval(() => {
      const node = document.getElementById('fateTimer');
      if (!node) { stopTimer(); return; }
      const left = Number(node.dataset.ends) - Date.now();
      node.textContent = timeLeft(left);
      if (left <= 0) { stopTimer(); ctx.refresh(); }
    }, 1000);
  }
}

async function attack(ctx) {
  if (busy) return;
  busy = true;
  try {
    const r = await api('/api/fates/attack', {});
    lines = (r.lines || []).slice(-30);
    if (r.cleared) toast(r.reward ? `FATE complete! ${r.reward}.` : 'FATE complete!', 'good');
    await ctx.refresh();
  } catch (e) {
    toast(e.message, 'error');
    if (e.message && e.message.includes('Wait a moment')) {
      await new Promise((res) => setTimeout(res, 1900));
    } else if (e.message && e.message.includes('No FATE is active')) {
      await ctx.refresh();
    }
  }
  busy = false;
}
