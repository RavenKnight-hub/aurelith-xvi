// Duty Finder: join a daily roulette or a specific 8-player duty. The finder
// matches players by role. Duty Support adventurers fill empty roles after a
// short wait. Roulettes pay a daily bonus and the Role in Need bonus.
import { api } from './api.js';
import { h, clear, timeLeft, toast, nightNotice } from './ui.js';

let poll = null;
let fillChoice = true;
let busy = false;

const MODE_ORDER = ['normal', 'savage', 'trial', 'ultimate'];
const MODE_NOTE = {
  normal: 'Story mode. 8 players: 2 tanks, 2 healers, 4 DPS.',
  savage: 'Hard mode. One failed mechanic wipes the party.',
  trial: 'One boss for 8 players.',
  ultimate: 'Three phases. One mistake wipes the party.',
};

function stopPoll() {
  if (poll) { clearInterval(poll); poll = null; }
}

async function joinQueue(body) {
  if (busy) return;
  busy = true;
  try {
    const r = await api('/api/dutyfinder/join', body);
    toast(r.message || 'You join the queue.', 'good');
  } catch (err) {
    toast(err.message, 'error');
  }
  busy = false;
}

export async function renderDutyFinder(root, ctx) {
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading Duty Finder…'));
  let d;
  try { d = await api('/api/dutyfinder'); } catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  if (d.run) { ctx.go('raids'); return; }
  clear(root);
  draw(root, d, ctx);
  const wasQueued = !!d.queued;
  poll = setInterval(async () => {
    if (!document.body.contains(root)) { stopPoll(); return; }
    try {
      const n = await api('/api/dutyfinder');
      if (n.run) {
        stopPoll();
        toast('Party found! Opening Raids.', 'good');
        ctx.go('raids');
      } else if (wasQueued && !n.queued) {
        stopPoll();
        await ctx.refresh();
      }
    } catch { /* keep polling */ }
  }, 2000);
}

function fillControl(d) {
  return h('label', { class: 'small', style: { display: 'flex', gap: '6px', alignItems: 'center', margin: '6px 0' } },
    h('input', {
      type: 'checkbox', checked: fillChoice,
      onchange: (e) => { fillChoice = e.target.checked; },
    }),
    `Fill empty roles with Duty Support adventurers after ${Math.round(d.fillWait / 1000)} seconds`,
  );
}

function bonusLine(d) {
  const roleReady = d.role === d.roleInNeed && !d.roleBonusDone;
  const roleText = roleReady
    ? `You qualify for the Role in Need bonus today (+${d.rolePct}% Crowns and exp, +1 Raid Token).`
    : d.role === d.roleInNeed && d.roleBonusDone
      ? `Your Role in Need bonus is claimed today.`
      : `Role in Need today: ${d.roleInNeed}. Your role is ${d.role}.`;
  return h('div', { class: 'small', style: { marginTop: '4px' } },
    h('div', {}, `Daily roulette bonus: +${d.dailyPct}% Crowns and exp, +1 Raid Token. `, 'Each roulette pays once per UTC day.'),
    h('div', { class: roleReady ? 'gold' : 'muted' }, roleText),
  );
}

function draw(root, d, ctx) {
  const queued = d.queued;
  const night = (ctx.state && ctx.state.night) || null;
  const nightInfo = nightNotice(night, {
    dayTitle: 'Day: duties are normal',
    nightTitle: `Night: duties started now are ${night ? night.mult : 2.5}× stronger`,
    dayText: `Raids and Trials are normal. At night (${night ? night.nightStart : '20:00'} to ${night ? night.nightEnd : '06:00'} the party leader's local time), bosses have ${night ? night.nightMult : 2.5}× more health, attack, defence, accuracy and evasion. Clears give ${night ? night.nightMult : 2.5}× experience and Crowns and ${night ? night.nightMult : 2.5}× better mount and pet charm drop chances.`,
    nightText: `Duties started now (party leader's local time) have ${night ? night.mult : 2.5}× boss health, attack, defence, accuracy and evasion. Clears give ${night ? night.mult : 2.5}× experience and Crowns and ${night ? night.mult : 2.5}× better mount and pet charm drop chances.`,
  });
  const head = h('div', {},
    h('h2', {}, 'Duty Finder', night && night.active ? h('span', { class: 'night-mob-tag' }, `Night ×${night.mult}`) : null),
    h('p', { class: 'small muted' }, `Queue for a daily roulette or a specific 8-player duty in ${d.area.name}. The Duty Finder matches players by tank, healer and DPS.`),
    nightInfo,
  );

  let body;
  if (d.party) {
    body = h('div', { class: 'card' },
      h('p', {}, 'You are already in a party. Leave your party before you use the Duty Finder.'),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', { class: 'btn gold', onclick: () => ctx.go('party') }, 'Open Party')),
    );
    root.append(head, body);
    return;
  }

  if (queued) {
    const title = queued.roulette ? `In queue: ${queued.label}` : `In queue: ${queued.label} · Floor ${queued.floor}`;
    body = h('div', { class: 'card', style: { borderColor: '#c8a44a' } },
      h('h3', {}, title),
      h('p', { class: 'small' }, `Waiting ${timeLeft(Date.now() - queued.joined)}. `,
        queued.fill ? `Duty Support fills empty roles after ${Math.round(d.fillWait / 1000)} seconds in the queue.` : 'Real players only: the queue waits until a full party of players is found.'),
      queued.roulette ? h('p', { class: 'small muted' }, 'The roulette picks one duty for the party when a full group is found. Daily and Role in Need bonuses follow that duty.') : null,
      bonusLine(d),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', {
          class: 'btn', onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { await api('/api/dutyfinder/leave', {}); toast('You leave the queue.'); await ctx.refresh(); }
            catch (err) { toast(err.message, 'error'); e.currentTarget.disabled = false; }
          },
        }, 'Leave queue'),
      ),
    );
    root.append(head, body);
    return;
  }

  const summary = h('div', { class: 'card', style: { maxWidth: '760px' } },
    h('p', { class: 'small muted' }, `Your level is ${d.level} and your item level is ${d.ilvl}. Your role is ${d.role}. A duty needs both the required level and the required item level.`),
    fillControl(d),
    bonusLine(d),
  );

  const rouletteCard = h('div', { class: 'card', style: { maxWidth: '760px', marginBottom: '10px' } },
    h('h3', {}, 'Daily Roulettes'),
    h('p', { class: 'small muted' }, 'A roulette picks a random eligible duty when the party is found. Each roulette pays its daily bonus once per UTC day.'),
    ...(d.roulettes || []).map(r => h('div', { class: 'df-row' },
      h('div', { style: { flex: '1' } },
        h('b', {}, r.name),
        r.dailyDone ? h('span', { class: 'tiny muted' }, ' · Daily bonus claimed') : h('span', { class: 'tiny gold' }, ' · Daily bonus ready'),
        h('div', { class: 'tiny muted' }, `${r.note} Duties: ${r.duties.slice(0, 3).join(', ')}${r.duties.length > 3 ? '…' : ''}`),
        r.dailyDone ? null : h('div', { class: 'tiny gold' }, `Daily bonus: +${d.dailyPct}% Crowns and exp, +1 Raid Token`),
        d.role === d.roleInNeed
          ? (d.roleBonusDone ? h('div', { class: 'tiny muted' }, 'Role in Need bonus claimed today') : h('div', { class: 'tiny gold' }, `Role in Need bonus: +${d.rolePct}% Crowns and exp, +1 Raid Token`))
          : null,
        r.eligible ? null : h('div', { class: 'tiny red' }, r.reason),
      ),
      h('div', {},
        h('button', {
          class: 'btn gold sm', disabled: busy || !r.eligible,
          title: r.eligible ? '' : r.reason,
          onclick: () => joinQueue({ roulette: r.id, fill: fillChoice }).then(() => ctx.refresh()),
        }, 'Join Roulette'),
      ),
    )),
  );

  const groups = MODE_ORDER.map(mode => {
    const list = (d.duties || []).filter(x => x.mode === mode);
    if (!list.length) return null;
    return h('div', { class: 'card', style: { marginBottom: '10px', maxWidth: '760px' } },
      h('h3', {}, list[0].label),
      h('p', { class: 'small muted' }, MODE_NOTE[mode] || ''),
      ...list.map(x => {
        const shortLevel = d.level < x.reqLevel;
        const shortGear = d.ilvl < x.ilvl;
        const locked = !!x.weeklyLocked;
        const blocked = shortLevel || shortGear || locked;
        const title = shortLevel ? `Needs level ${x.reqLevel}. You are level ${d.level}.`
          : shortGear ? `Needs item level ${x.ilvl}. You have ${d.ilvl}.`
            : locked ? 'Weekly lockout. Resets Monday at 00:00 UTC.' : '';
        return h('div', { class: 'df-row' },
          h('div', {},
            h('b', {}, x.name),
            h('div', { class: 'tiny muted' }, `Level ${x.reqLevel}+ · Item level ${x.ilvl} · ${x.players} players · ${Math.round(x.enrage / 60)} min · ${x.phases} phase${x.phases > 1 ? 's' : ''} · Rewards: ${x.rewards}`),
            shortLevel ? h('div', { class: 'tiny red' }, `Needs level ${x.reqLevel}`) : null,
            shortGear ? h('div', { class: 'tiny red' }, `Needs item level ${x.ilvl}`) : null,
            locked ? h('div', { class: 'tiny red' }, 'Weekly lockout. Resets Monday at 00:00 UTC.') : null,
          ),
          h('div', {},
            h('button', {
              class: 'btn gold sm', disabled: busy || blocked,
              title,
              onclick: () => joinQueue({ mode: x.mode, floor: x.floor, fill: fillChoice }).then(() => ctx.refresh()),
            }, 'Join Queue'),
          ),
        );
      }),
    );
  });

  root.append(head, summary, rouletteCard, ...groups);
}
