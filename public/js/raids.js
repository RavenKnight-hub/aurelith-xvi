// Party, raid and trial panels. Duties follow the FFXIV model: fixed party
// sizes, role composition, item level gates, mechanics and enrage timers.
import { api } from './api.js';
import { h, clear, bar, fmtNum, fmtMoney, toast, nightNotice, timeLeft } from './ui.js';
import { nameLink } from './profile.js';

let lastLines = [];
let poll = null;
let endgameBusy = false;

function stopPoll() {
  if (poll) { clearInterval(poll); poll = null; }
}

const MODE_ORDER = ['normal', 'savage', 'ultimate', 'alliance', 'chaotic'];
const MODE_INFO = {
  trial: { label: 'Trial (Extreme)', note: 'One boss for 8 players. It hits hard and casts mechanics.' },
  normal: { label: 'Normal', note: 'Story mode. 8 players: 2 tanks, 2 healers, 4 DPS.' },
  savage: { label: 'Savage', note: 'Hard mode. One failed mechanic wipes the party.' },
  ultimate: { label: 'Ultimate', note: 'Three phases. No checkpoints. One mistake wipes.' },
  alliance: { label: 'Alliance', note: '24 players in three alliances of eight.' },
  chaotic: { label: 'Chaotic', note: '24 players. One boss. Near-Savage difficulty.' },
};
const ACTIONS = ['Dodge', 'Stack', 'Spread', 'Mitigate', 'Heal', 'Interrupt', 'Soak'];

async function loadParty() {
  try { return await api('/api/party'); } catch { return { party: null, run: null }; }
}

function countRoles(party) {
  const out = { Tank: 0, Healer: 0, DPS: 0 };
  for (const m of party.members) out[m.role] = (out[m.role] || 0) + 1;
  return out;
}

function memberLine(m, leaderId) {
  return h('div', { class: 'kv' },
    h('span', { class: 'k' }, nameLink(m.username), `${m.userId === leaderId ? ' (leader)' : ''} · ${m.role || 'DPS'}${m.mount ? ' · ' + m.mount : ''}`),
    h('span', {}, `lvl ${fmtNum(m.level)} · ${fmtNum(m.health)} / ${fmtNum(m.maxHealth)}`));
}

async function start(duty, ctx, btn) {
  btn.disabled = true;
  try {
    lastLines = [];
    await api('/api/raid/start', { mode: duty.mode, floor: duty.floor });
    await ctx.refresh();
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
  }
}

async function attack(ctx, btn) {
  btn.disabled = true;
  try {
    const r = await api('/api/raid/attack', {});
    lastLines = r.lines || [];
    if (r.state) ctx.setState(r.state);
    if (r.status === 'won') toast('Duty cleared!', 'good');
    else if (r.status === 'lost') toast('The duty failed.', 'error');
    await ctx.refresh();
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
  }
}

async function limitBreak(ctx, btn) {
  btn.disabled = true;
  try {
    const r = await api('/api/raid/limitbreak', {});
    lastLines = r.lines || [];
    if (r.state) ctx.setState(r.state);
    if (r.status === 'won') toast('Duty cleared!', 'good');
    else if (r.status === 'lost') toast('The duty failed.', 'error');
    await ctx.refresh();
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
  }
}

async function respond(ctx, action, btn) {
  btn.disabled = true;
  try {
    const r = await api('/api/raid/respond', { action });
    lastLines = r.lines || [];
    if (r.state) ctx.setState(r.state);
    await ctx.refresh();
  } catch (e) {
    toast(e.message, 'error');
    btn.disabled = false;
  }
}

function dutyRow(duty, party, ctx, ilvl) {
  const isLeader = party && party.leader === ctx.user.id;
  const comp = `${duty.comp.Tank} tanks, ${duty.comp.Healer} healers, ${duty.comp.DPS} DPS`;
  const counts = party ? countRoles(party) : null;
  let reason = '';
  if (!party) reason = 'No party.';
  else if (party.members.length !== duty.players) reason = `Needs ${duty.players} players. Your party has ${party.members.length}.`;
  else if (counts.Tank !== duty.comp.Tank || counts.Healer !== duty.comp.Healer || counts.DPS !== duty.comp.DPS) reason = `Needs ${comp}.`;
  else if (ctx.user.level < duty.reqLevel) reason = `Needs level ${duty.reqLevel}. You are level ${ctx.user.level}.`;
  else if (ilvl < duty.ilvl) reason = `Needs item level ${duty.ilvl}. You have ${ilvl}.`;
  else if (duty.weeklyLocked) reason = 'Weekly lockout. Resets Monday at 00:00 UTC.';
  else if (!isLeader) reason = 'Only the leader can start.';
  return h('div', { style: { borderTop: '1px solid #2a2a2a', padding: '8px 0' } },
    h('div', { class: 'kv' }, h('b', {}, duty.name), h('span', { class: 'small muted' }, `${duty.players} players${duty.weeklyLocked ? ' · Weekly lockout' : ''}`)),
    h('div', { class: 'small muted' }, `${comp} · level ${duty.reqLevel}+ · item level ${duty.ilvl} · ${Math.round(duty.enrage / 60)} min · ${duty.phases} phase${duty.phases > 1 ? 's' : ''}`),
    h('div', { class: 'small' }, `Rewards: ${duty.rewards}`),
    duty.weeklyLocked ? h('div', { class: 'small red' }, 'Weekly lockout: cleared this week. Resets Monday at 00:00 UTC.') : null,
    h('div', { class: 'btn-row', style: { marginTop: '6px' } },
      h('button', { class: 'btn gold', disabled: !!reason, onclick: (e) => start(duty, ctx, e.currentTarget) }, 'Start'),
      reason ? h('span', { class: 'small red' }, reason) : null),
  );
}

function section(mode, list, party, ctx, ilvl) {
  const info = MODE_INFO[mode];
  return h('div', { class: 'card', style: { marginBottom: '10px' } },
    h('h3', {}, info.label),
    h('p', { class: 'small muted' }, info.note),
    ...list.map(d => dutyRow(d, party, ctx, ilvl)),
  );
}

function renderRun(root, ctx, run, party) {
  const mode = MODE_INFO[run.mode] || { label: run.mode };
  const mech = run.mech;
  const open = run.status === 'open';
  const aliveCount = party ? party.members.filter(m => m.health > 0).length : 0;
  const castBox = h('div', {});
  if (mech) {
    const secs = Math.max(0, Math.ceil((mech.ends - Date.now()) / 1000));
    const ruleText = mech.rule === 'any' ? 'One member must answer.' : 'Every member must answer.';
    castBox.append(h('div', { class: 'card', style: { borderColor: '#a33', marginTop: '8px' } },
      h('div', { class: 'kv' }, h('b', { class: 'red' }, `Turn prompt: ${mech.name}`), h('span', { id: 'castTimer', 'data-ends': mech.ends }, `${secs}s`)),
      h('p', { class: 'small' }, mech.text),
      h('p', { class: 'small muted' }, `${mech.kind === 'check' ? 'Check' : 'Marker'} · Turn ${mech.turn} · ${ruleText} · ${mech.answered}${aliveCount ? ` / ${aliveCount}` : ''} answered`),
      h('div', { class: 'btn-row', style: { marginTop: '6px' } },
        ...ACTIONS.map(a => h('button', {
          class: 'btn', disabled: !open,
          onclick: (e) => respond(ctx, a, e.currentTarget),
        }, a))),
    ));
  }
  const enrageLeft = Math.max(0, Math.ceil(((run.enrage || 0) - Date.now()) / 1000));
  const title = run.stageName || run.name;
  const stageText = run.stageCount > 1 ? ` · Stage ${run.stage + 1}/${run.stageCount} (${run.stageKind})` : '';
  const phaseText = run.phaseName ? `Phase ${run.phase}/${run.phaseCount}: ${run.phaseName}` : `Phase ${run.phase}`;
  const rouletteText = run.rouletteName ? ` · ${run.rouletteName}` : '';
  const runNight = h('div', { class: `night-box ${run.nightActive ? 'is-night' : 'is-day'}` },
    h('div', { class: 'night-head' },
      h('span', { class: 'night-pill' }, run.nightActive ? 'Night' : 'Day'),
      h('span', { class: 'night-title' }, run.nightActive ? `Night duty: enemies are ${run.nightMult}× stronger` : 'Day duty: enemies are normal'),
      h('span', { class: 'muted small' }, 'Bonus locked when this duty started (party leader local time)'),
    ),
    h('div', { class: 'small muted' }, run.nightActive
      ? `This duty's bosses have ${run.nightMult}× more health, attack, defence, accuracy and evasion. The clear gives ${run.nightMult}× experience and Crowns and ${run.nightMult}× better mount and pet charm drop chances.`
      : 'This duty was started during the day in the party leader\'s local time. Enemies are normal. A duty started at night (20:00 to 06:00 party leader local time) has 2.5× stronger bosses and 2.5× better rewards.'),
  );
  root.append(h('div', {},
    h('h2', {}, title),
    h('p', { class: 'small muted' }, `${mode.label} · Floor ${run.floor}${stageText}${rouletteText} · ${phaseText} · Turn ${run.turns || 0} · Level ${fmtNum(run.level)} · ${run.element ? run.element[0].toUpperCase() + run.element.slice(1) : 'Earth'} element · Enrage ${Math.floor(enrageLeft / 60)}:${String(enrageLeft % 60).padStart(2, '0')}${run.nightActive ? ` · Night ×${run.nightMult}` : ''}`),
    runNight,
    run.rage > 0 && open ? h('p', { class: 'small red' }, `The boss is enraged. It has a ${run.rage}% chance each hit to wipe the whole party.`) : null,
    h('div', { class: 'bar-label' }, h('span', {}, run.stageKind === 'trash' ? 'Wave health' : 'Boss health'), h('span', {}, `${fmtNum(run.hp)} / ${fmtNum(run.maxHp)}`)),
    bar(run.hp, run.maxHp, 'exp'),
    h('div', { class: 'bar-label', style: { marginTop: '8px' } }, h('span', {}, 'Limit Break'), h('span', {}, `${fmtNum(run.lb || 0)} / ${fmtNum(run.lbMax || 100)}`)),
    bar(run.lb || 0, run.lbMax || 100, 'exp'),
    !ctx.user.lb || !ctx.user.lb.unlocked
      ? h('p', { class: 'small muted' }, `Limit Break is locked. Earn 1,000 Limit Break points from duties, FATEs and dungeon bosses. You have ${fmtNum(ctx.user.lb ? ctx.user.lb.points : 0)}.`)
      : (run.lb || 0) >= (run.lbMax || 100)
        ? h('div', { class: 'btn-row', style: { marginTop: '6px' } },
          h('button', { class: 'btn gold', disabled: !open, onclick: (e) => limitBreak(ctx, e.currentTarget) }, `Limit Break: ${(run.lbActions || {})[ctx.user.role] || 'Release'}`),
          h('span', { class: 'small muted' }, `Rank ${ctx.user.lb.rankName}. Uses the whole bar.`))
        : h('p', { class: 'small muted' }, `Your Limit Break (${ctx.user.lb.rankName}) is ${(run.lbActions || {})[ctx.user.role] || 'Release'}. It is ready when the bar is full.`),
    run.lbGuard ? h('p', { class: 'small', style: { color: '#8fc7ff' } }, 'Shield Wall is active: the boss deals 35% less damage.') : null,
    (() => {
      const g = ctx.user.gauge;
      if (!g) return null;
      return h('div', { class: 'meter-box', style: { maxWidth: '440px' } },
        h('div', { class: 'bar-label' }, h('span', {}, `${g.gaugeName} meter`), h('span', {}, g.active ? `${g.active.release} · ${g.active.fights} fight${g.active.fights === 1 ? '' : 's'} left` : `${fmtNum(g.value)} / ${fmtNum(g.max)}`)),
        bar(g.value, g.max, 'exp'),
        g.value >= g.max && !g.active
          ? h('div', { class: 'btn-row', style: { marginTop: '6px' } },
            h('button', {
              class: 'btn sm gold',
              onclick: async () => {
                try {
                  const r = await api('/api/gauge/release', {});
                  toast(r.text, 'good');
                  if (r.state) ctx.setState(r.state);
                  await ctx.refresh();
                } catch (e) { toast(e.message, 'error'); }
              },
            }, `Release ${g.release}`))
          : null,
      );
    })(),
    open ? h('div', { class: 'btn-row', style: { marginTop: '10px' } },
      h('button', {
        class: 'btn gold', disabled: ctx.user.healthNow <= 0 || !!mech,
        onclick: (e) => attack(ctx, e.currentTarget),
      }, ctx.user.healthNow <= 0 ? 'You are down' : mech ? 'Resolve turn prompt first' : 'Attack')) : null,
    run.status === 'won' ? h('p', { class: 'gold' }, 'Duty cleared. Every member shares the reward.') : null,
    run.status === 'lost' ? h('p', { class: 'red' }, 'The duty failed.') : null,
    castBox,
    run.damage.length ? h('p', { class: 'small muted', style: { marginTop: '8px' } },
      'Damage: ', run.damage.map((d, i) => h('span', {}, i ? ', ' : '', nameLink(d.username), ` ${fmtNum(d.damage)}`))) : null,
    party ? h('div', { style: { marginTop: '8px' } }, ...party.members.map(m => memberLine(m, party.leader))) : null,
    h('div', { class: 'fight-log', style: { marginTop: '8px' } }, ...lastLines.map(l => h('p', {}, l))),
  ));
  startPoll(ctx, run);
}

function startPoll(ctx, run) {
  stopPoll();
  let last = JSON.stringify({ s: run.status, hp: run.hp, m: run.mech && `${run.mech.key}:${run.mech.turn}`, a: run.mech ? run.mech.answered : 0, p: run.phase, t: run.turns || 0, lb: run.lb || 0 });
  poll = setInterval(async () => {
    const cast = document.getElementById('castTimer');
    if (cast && cast.dataset.ends) {
      cast.textContent = `${Math.max(0, Math.ceil((Number(cast.dataset.ends) - Date.now()) / 1000))}s`;
    }
    try {
      const d = await api('/api/raid');
      const r = d.run;
      const now = JSON.stringify({ s: r ? r.status : 'none', hp: r ? r.hp : 0, m: r && r.mech ? `${r.mech.key}:${r.mech.turn}` : null, a: r && r.mech ? r.mech.answered : 0, p: r ? r.phase : 0, t: r ? (r.turns || 0) : 0, lb: r ? (r.lb || 0) : 0 });
      if (now !== last) { stopPoll(); ctx.refresh(); }
    } catch { /* keep polling */ }
  }, 1500);
}

function endgamePanel(d, ctx) {
  const resetIn = Math.max(0, (d.resetsAt || 0) - Date.now());
  const capPct = d.cap ? Math.min(100, Math.round((d.earned / d.cap) * 100)) : 0;
  const gear = (d.gear || []).slice(0, 12);
  const runAction = async (btn, fn) => {
    if (endgameBusy) return;
    endgameBusy = true;
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message, 'error'); btn.disabled = false; } finally { endgameBusy = false; }
  };
  return h('div', { class: 'card', style: { marginBottom: '10px' } },
    h('h3', {}, 'Weekly Endgame'),
    h('p', { class: 'small muted' }, `Weekly reset: Monday 00:00 UTC (${timeLeft(resetIn)}). Weekly lockouts cover Savage, Ultimate and Chaotic duties.`),
    h('div', { class: 'bar-label' }, h('span', {}, `Raid Tokens held: ${fmtNum(d.balance)}`), h('span', {}, `${fmtNum(d.earned)} / ${fmtNum(d.cap)} earned this week (${capPct}%)`)),
    bar(d.earned, d.cap, 'exp'),
    h('p', { class: d.capped ? 'small gold' : 'small muted' }, d.capped
      ? 'Weekly Raid Token cap reached. You can still spend tokens and open chests.'
      : `${fmtNum(d.left)} Raid Tokens left before the weekly cap.`),
    h('h4', { style: { marginTop: '10px' } }, 'First-clear chests'),
    (d.chests || []).length
      ? h('div', {}, ...d.chests.map(c => h('div', { class: 'df-row' },
        h('div', { style: { flex: '1' } },
          h('b', {}, c.name),
          h('div', { class: 'tiny muted' }, `${(MODE_INFO[c.mode] && MODE_INFO[c.mode].label) || c.mode} · floor ${c.floor} · ${fmtNum((c.reward || {}).tokens || 0)} Raid Tokens, ${fmtNum((c.reward || {}).gold || 0)} Crowns, ${(c.reward || {}).gems || 0} gems and gear`)),
        h('button', {
          class: 'btn gold sm', disabled: endgameBusy,
          onclick: (e) => runAction(e.currentTarget, async () => {
            const r = await api('/api/endgame/chest/claim', { id: c.id });
            toast(r.text, 'good');
            if (r.state) ctx.setState(r.state);
            await ctx.refresh();
          }),
        }, 'Open chest'))))
      : h('p', { class: 'small muted' }, 'No unopened first-clear chests. Clear a Savage, Ultimate or Chaotic duty for a chest this week.'),
    (d.cleared || []).length ? h('p', { class: 'small muted' }, `Cleared this week: ${d.cleared.map(c => c.name).join(', ')}`) : null,
    h('h4', { style: { marginTop: '10px' } }, 'Endgame gear augments'),
    h('p', { class: 'small muted' }, `Spend Raid Tokens and Crowns to add up to ${d.augmentMax} augments to Steel gear or better. Each augment adds ${d.augmentPowerPct}% of the gear's base power to its item level.`),
    gear.length
      ? h('div', {}, ...gear.map(g => h('div', { class: 'df-row' },
        h('div', { style: { flex: '1' } },
          h('b', {}, g.name),
          h('div', { class: 'tiny muted' }, `Item level ${fmtNum(g.power)} · Augment ${g.augment}/${g.augmentMax}${g.equipped ? ' · Equipped' : ''}`),
          g.next ? h('div', { class: 'tiny muted' }, `Next augment: ${fmtNum(g.next.tokens)} Raid Tokens and ${fmtNum(g.next.crowns)} Crowns`) : h('div', { class: 'tiny muted' }, 'Highest augment reached.'),
          g.next && !g.next.canAfford ? h('div', { class: 'tiny red' }, g.next.reason) : null),
        g.next ? h('button', {
          class: 'btn gold sm', disabled: endgameBusy || !g.next.canAfford, title: g.next.canAfford ? '' : g.next.reason,
          onclick: (e) => runAction(e.currentTarget, async () => {
            const r = await api('/api/endgame/upgrade', { invId: g.id });
            toast(r.text, 'good');
            if (r.state) ctx.setState(r.state);
            await ctx.refresh();
          }),
        }, 'Augment +1') : null,
      )))
      : h('p', { class: 'small muted' }, 'No gear found.'),
  );
}

async function renderDuties(root, ctx, modes, title, note, showEndgame = false) {
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading…'));
  const [data, endgame] = await Promise.all([
    loadParty(),
    showEndgame ? api('/api/endgame').catch(() => null) : Promise.resolve(null),
  ]);
  clear(root);
  const party = data.party;
  const run = data.run;
  if (run) { renderRun(root, ctx, run, party); return; }
  const ilvl = ctx.user.itemLevel || 0;
  const duties = (ctx.state.duties || []).filter(d => modes.includes(d.mode));
  const byMode = {};
  for (const d of duties) (byMode[d.mode] ||= []).push(d);
  const night = (ctx.state && ctx.state.night) || null;
  const m = night ? (night.active ? night.mult : night.nightMult) : 2.5;
  const nightInfo = nightNotice(night, {
    dayTitle: 'Day: duties started now are normal',
    nightTitle: `Night: duties started now are ${m}× stronger`,
    dayText: `Raids and Trials are normal. At night (${night ? night.nightStart : '20:00'} to ${night ? night.nightEnd : '06:00'} the party leader's local time), bosses have ${night ? night.nightMult : 2.5}× more health, attack, defence, accuracy and evasion. Clears give ${night ? night.nightMult : 2.5}× experience and Crowns and ${night ? night.nightMult : 2.5}× better mount and pet charm drop chances. A duty keeps the bonus it started with.`,
    nightText: `Duties started now by you as party leader have ${m}× boss health, attack, defence, accuracy and evasion. Clears give ${m}× experience and Crowns and ${m}× better mount and pet charm drop chances. A duty keeps the bonus it started with.`,
  });
  root.append(h('div', {},
    h('h2', {}, title, night && night.active ? h('span', { class: 'night-mob-tag' }, `Night ×${night.mult}`) : null),
    h('p', { class: 'small muted' }, `${note} Your item level is ${ilvl}. You are in ${ctx.state.area.name}. The party leader's local time sets whether a duty is a night duty when it starts.`),
    nightInfo,
    showEndgame && endgame ? endgamePanel(endgame, ctx) : null,
    !party ? h('div', { class: 'card' },
      h('p', {}, 'You need a party before you can enter.'),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', { class: 'btn gold', onclick: () => ctx.go('party') }, 'Open Party'))) : null,
    ...modes.map(mode => section(mode, byMode[mode] || [], party, ctx, ilvl)),
  ));
}

export function renderRaids(root, ctx) {
  return renderDuties(root, ctx, MODE_ORDER, 'Raids',
    'Four floors per tier. Normal is for story. Savage, Ultimate and Chaotic are for endgame.', true);
}

export function renderTrials(root, ctx) {
  return renderDuties(root, ctx, ['trial'], 'Trials',
    'One boss for eight players. It hits hard and casts mechanics.');
}

export async function renderParty(root, ctx) {
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading…'));
  const data = await loadParty();
  const party = data.party;
  const run = data.run;
  clear(root);

  const body = h('div', {});
  if (!party) {
    body.append(h('div', { class: 'card' },
      h('p', {}, 'A party lets you enter raids and trials together. A party holds up to 24 players.'),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', {
          class: 'btn gold',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { await api('/api/party/create', {}); await ctx.refresh(); }
            catch (err) { toast(err.message, 'error'); e.currentTarget.disabled = false; }
          },
        }, 'Create party'))));
  } else {
    const isLeader = party.leader === ctx.user.id;
    const counts = countRoles(party);
    const invite = h('input', { id: 'inviteName', maxlength: '25', placeholder: 'Player name' });
    body.append(h('div', { class: 'card' },
      h('h4', {}, `Party (${party.members.length} / 24)`),
      h('p', { class: 'small muted' }, `${counts.Tank} tanks · ${counts.Healer} healers · ${counts.DPS} DPS. An 8-player duty needs 2/2/4. A 24-player duty needs 3/6/15.`),
      ...party.members.map(m => memberLine(m, party.leader)),
      isLeader ? h('div', { class: 'btn-row', style: { marginTop: '10px' } },
        invite,
        h('button', {
          class: 'btn gold',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await api('/api/party/invite', { username: invite.value.trim() });
              await ctx.refresh();
            } catch (err) { toast(err.message, 'error'); e.currentTarget.disabled = false; }
          },
        }, 'Invite')) : null,
      h('div', { class: 'btn-row', style: { marginTop: '10px' } },
        h('button', {
          class: 'btn',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { await api('/api/party/leave', {}); await ctx.refresh(); }
            catch (err) { toast(err.message, 'error'); e.currentTarget.disabled = false; }
          },
        }, isLeader ? 'Disband party' : 'Leave party')),
    ));
    if (run) body.append(h('div', { class: 'card' }, h('p', {}, `${run.name} is in progress.`)));
    body.append(h('div', { class: 'btn-row', style: { marginTop: '10px' } },
      h('button', { class: 'btn', onclick: () => ctx.go('raids') }, 'Raids'),
      h('button', { class: 'btn', onclick: () => ctx.go('trials') }, 'Trials')));
  }
  root.append(h('div', {}, h('h2', {}, 'Party'), body));
}
