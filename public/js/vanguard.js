// Crystal Vanguard: 5v5 push-the-crystal PvP with a rotating arena, five-minute
// matches, checkpoints, overtime, arena events and ranked play.
import { api } from './api.js';
import { h, clear, bar, fmtNum, toast } from './ui.js';

let poll = null;
let busy = false;
let joinCode = '';
let chatDraft = '';

function stopPoll() {
  if (poll) { clearInterval(poll); poll = null; }
}

function clock(ms) {
  const s = Math.max(0, Math.ceil((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function secs(ms) {
  return `${Math.max(0, Math.ceil((ms || 0) / 1000))}s`;
}
function fmtWait(ms) {
  const s = Math.max(0, Math.ceil((ms || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function needsPoll(d) {
  return !!(d.queue.queued || d.match || d.custom);
}

function arenaFeatureLabels(a) {
  const out = [];
  if ((a.features || []).includes('sprint')) out.push('Sprint zones');
  if ((a.features || []).includes('jump')) out.push('Jump glyphs');
  if (a.event === 'eruption') out.push('Eruption event');
  if (a.event === 'turbulence') out.push('Turbulence event');
  out.push('Medicine kits');
  return out;
}

function featureChips(a) {
  return arenaFeatureLabels(a).map((label) => h('span', { class: 'cv-chip' }, label));
}

async function refresh(root, ctx) {
  if (busy) return;
  if (!document.body.contains(root)) { stopPoll(); return; }
  try {
    const d = await api('/api/vanguard');
    if (!document.body.contains(root)) return;
    draw(root, d, ctx);
  } catch { /* keep the current view */ }
}

function startPoll(root, ctx) {
  stopPoll();
  poll = setInterval(() => {
    if (!document.body.contains(root)) { stopPoll(); return; }
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    refresh(root, ctx);
  }, 1000);
}

async function post(root, ctx, path, body) {
  if (busy) return;
  busy = true;
  try {
    const r = await api(path, body);
    busy = false;
    if (r.text) toast(r.text, 'good');
    if (r.state && ctx.setState) ctx.setState(r.state);
    if (r.view) draw(root, r.view, ctx);
    else await refresh(root, ctx);
  } catch (err) {
    busy = false;
    toast(err.message, 'error');
    if (err.status !== 401) await refresh(root, ctx);
  }
}

export async function renderVanguard(root, ctx) {
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading Crystal Vanguard…'));
  let data;
  try { data = await api('/api/vanguard'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  if (!root.isConnected) return;
  draw(root, data, ctx);
}

function selfOf(m) {
  if (!m) return null;
  return [...(m.teams.aurora || []), ...(m.teams.crimson || [])].find((p) => p.you) || null;
}

function fighterCard(p, m) {
  const tags = [];
  if (p.you) tags.push(h('span', { class: 'cv-tag you' }, 'You'));
  if (p.abandoned) tags.push(h('span', { class: 'cv-tag left' }, 'Left'));
  else if (!p.alive) tags.push(h('span', { class: 'cv-tag down' }, 'Down'));
  if (p.alive && p.outOfRing) tags.push(h('span', { class: 'cv-tag out' }, p.action === 'glyph' ? 'Glyph' : 'Sprint'));
  if (p.alive && p.action === 'guard') tags.push(h('span', { class: 'cv-tag guard' }, 'Guard'));
  if (p.alive && p.acted && p.action !== 'guard' && !p.outOfRing) tags.push(h('span', { class: 'cv-tag locked' }, 'Locked'));
  if (p.alive && p.buffDamage) tags.push(h('span', { class: 'cv-tag buff' }, 'Core +25%'));
  const status = p.abandoned
    ? 'Left the arena'
    : !p.alive
      ? (m.phase === 'done' ? 'Knocked out' : `Returns in ${secs(p.respawnInMs)}`)
      : `${fmtNum(p.hp)} / ${fmtNum(p.maxHp)} HP`;
  return h('div', { class: `cv-fighter ${p.team} ${p.you ? 'you' : ''} ${(!p.alive || p.abandoned) ? 'down' : ''}` },
    h('div', { class: 'cv-fighter-top' },
      h('div', { class: 'cv-fighter-id' },
        h('span', { class: 'cv-fighter-name' }, p.username),
        h('span', { class: 'cv-fighter-class' }, `${p.className} · ${p.role}`),
      ),
      h('div', { class: 'cv-tags' }, ...tags),
    ),
    p.alive && !p.abandoned ? bar(p.hp, p.maxHp, p.team === 'aurora' ? 'exp' : 'boss') : null,
    h('div', { class: 'cv-fighter-row small' },
      h('span', { class: 'cv-muted' }, status),
      h('span', { class: 'cv-muted' }, `Surge ${fmtNum(p.surge)}/100`),
    ),
    h('div', { class: 'cv-surge' }, h('div', { class: `cv-surge-fill ${p.team}`, style: { width: `${Math.max(0, Math.min(100, p.surge))}%` } })),
    h('div', { class: 'cv-fighter-stats small cv-muted' },
      `Damage ${fmtNum(p.damageDone)} · Healing ${fmtNum(p.healingDone)} · KOs ${p.kills} · Falls ${p.deaths}`),
  );
}

function teamPanel(name, team, parts, m) {
  const ringCount = team === 'aurora' ? m.ringCounts.countA : m.ringCounts.countB;
  const up = parts.filter((p) => p.alive && !p.abandoned).length;
  return h('div', { class: `cv-team ${team}` },
    h('div', { class: 'cv-team-head' },
      h('b', { class: `cv-team-name ${team}` }, `${name} team`),
      h('span', { class: 'small cv-muted' }, `${up}/${parts.length} up · ${ringCount} in ring`),
    ),
    ...parts.map((p) => fighterCard(p, m)),
  );
}

function crystalTrack(m) {
  const posPct = Math.max(0, Math.min(100, ((m.crystalPos + 100) / 200) * 100));
  const recordA = Math.max(0, Math.min(100, 50 + m.progressA / 2));
  const recordB = Math.max(0, Math.min(100, 50 - m.progressB / 2));
  const showCpA = m.crystalPos >= 50 && m.checkpointA < 100;
  const showCpB = m.crystalPos <= -50 && m.checkpointB < 100;
  let status;
  if (m.phase === 'waiting') status = 'The battle crystal is bound until the match begins.';
  else if (m.crystalBound) status = `The battle crystal is bound for ${secs(m.boundRemainingMs)} more.`;
  else if (m.ringCounts.countA > 0 && m.ringCounts.countB === 0) status = 'Aurora holds the ring alone and moves the crystal toward the Crimson base.';
  else if (m.ringCounts.countB > 0 && m.ringCounts.countA === 0) status = 'Crimson holds the ring alone and moves the crystal toward the Aurora base.';
  else if (m.ringCounts.countA > 0 && m.ringCounts.countB > 0) status = 'Both teams are in the ring. The crystal is halted.';
  else status = 'No one is in the ring. The crystal moves back toward the center.';
  return h('div', { class: 'cv-track-wrap' },
    h('div', { class: 'cv-track-labels small cv-muted' },
      h('span', {}, 'Aurora base'), h('span', {}, 'Center'), h('span', {}, 'Crimson base')),
    h('div', { class: 'cv-track' },
      h('div', { class: `cv-track-checkpoint left ${m.checkpointA >= 100 ? 'is-cleared' : ''}`, title: `Aurora checkpoint ${Math.round(m.checkpointA)}%` }),
      h('div', { class: `cv-track-checkpoint right ${m.checkpointB >= 100 ? 'is-cleared' : ''}`, title: `Crimson checkpoint ${Math.round(m.checkpointB)}%` }),
      posPct > 50 ? h('div', { class: 'cv-track-fill aurora', style: { left: '50%', width: `${posPct - 50}%` } }) : null,
      posPct < 50 ? h('div', { class: 'cv-track-fill crimson', style: { left: `${posPct}%`, width: `${50 - posPct}%` } }) : null,
      h('div', { class: 'cv-track-record aurora', style: { left: `${recordA}%` }, title: `Aurora best progress ${Math.round(m.progressA)}%` }),
      h('div', { class: 'cv-track-record crimson', style: { left: `${recordB}%` }, title: `Crimson best progress ${Math.round(m.progressB)}%` }),
      h('div', { class: 'cv-crystal-marker', style: { left: `${posPct}%` }, title: `Battle crystal (${m.crystalPos})` }, '◆'),
    ),
    h('div', { class: 'cv-track-meta small' }, status),
    h('div', { class: 'cv-track-stats small' },
      h('span', { class: 'cv-aura' }, `Aurora progress ${Math.round(m.progressA)}%`),
      h('span', { class: 'cv-crimson' }, `Crimson progress ${Math.round(m.progressB)}%`),
      h('span', {}, `Medicine kits ${m.kits}/${m.maxKits}`),
      m.eventInMs != null && m.phase !== 'waiting'
        ? h('span', {}, `${m.arena.event === 'eruption' ? 'Eruption' : 'Turbulence'} in ${secs(m.eventInMs)}`)
        : null,
    ),
    showCpA || showCpB
      ? h('div', { class: 'cv-checkpoint' },
        h('div', { class: 'small' }, showCpA ? `Aurora checkpoint clear ${Math.round(m.checkpointA)}%` : `Crimson checkpoint clear ${Math.round(m.checkpointB)}%`),
        h('div', { class: 'cv-cp-bar' }, h('div', { class: `cv-cp-fill ${showCpA ? 'aurora' : 'crimson'}`, style: { width: `${showCpA ? m.checkpointA : m.checkpointB}%` } })),
      )
      : null,
  );
}

function matchCard(d, m, root, ctx) {
  const live = m.phase === 'live' || m.phase === 'overtime';
  const me = selfOf(m);
  const mySurge = me ? d.rules.surges[me.role] : null;
  const phaseText = m.phase === 'waiting'
    ? `Warm-up · starts in ${clock(m.remainingMs)}`
    : m.phase === 'overtime'
      ? `Overtime · ${clock(m.remainingMs)} left`
      : `Time left ${clock(m.remainingMs)}`;
  let phaseNote = '';
  if (m.phase === 'waiting') phaseNote = `The arena opens in ${clock(m.remainingMs)}. Teams are locked.`;
  else if (m.phase === 'live' && m.crystalBound) phaseNote = `The crystal unlocks in ${secs(m.boundRemainingMs)}.`;
  else if (m.phase === 'overtime') {
    if (m.overtimeLead === 'tie') phaseNote = 'Both teams have the same progress record. Push the crystal past the other team\'s record to win.';
    else {
      const leadName = m.overtimeLead === 'aurora' ? 'Aurora' : 'Crimson';
      const leadProg = m.overtimeLead === 'aurora' ? m.progressA : m.progressB;
      phaseNote = `${leadName} leads on progress (${Math.round(leadProg)}%). ${leadName} wins by keeping the other team out of the ring for ${secs(m.overtimeHoldMs)}. The other team wins by beating that progress record.`;
      if (m.overtimeHoldLeftMs != null) phaseNote += ` Ring clear hold: ${secs(m.overtimeHoldLeftMs)} left.`;
    }
  }

  const actionPanel = live
    ? h('div', { class: 'cv-actions' },
      h('div', { class: 'cv-actions-title' },
        m.youAbandoned ? 'You left this match.'
          : !m.youAlive ? `You are knocked out. You return in ${secs(me ? me.respawnInMs : 0)}.`
            : m.canAct ? `Choose your action for round ${m.round}`
              : 'Action locked in. Waiting for the round to resolve.'),
      m.canAct
        ? h('div', { class: 'btn-row cv-action-btns' },
          ...m.actions.map((a) => {
            const label = a.id === 'surge' && mySurge ? `${mySurge.name} Surge` : a.name;
            return h('button', {
              class: `btn ${a.id === 'surge' ? 'gold' : ''}`,
              disabled: busy || !a.enabled,
              title: `${a.desc}${a.reason ? ` ${a.reason}` : ''}`,
              onclick: () => post(root, ctx, '/api/vanguard/action', { matchId: m.id, action: a.id }),
            }, label);
          }),
        )
        : null,
      h('details', { class: 'cv-rules-details' },
        h('summary', {}, 'Action rules'),
        ...m.actions.map((a) => h('div', { class: 'small' },
          h('b', {}, a.name), ` — ${a.desc}${a.reason ? ` (${a.reason})` : ''}`)),
        mySurge ? h('div', { class: 'small' }, h('b', {}, `${mySurge.name} surge`), ` — ${mySurge.desc}`) : null,
      ),
      h('p', { class: 'small cv-muted', style: { marginBottom: 0 } },
        'Fighters in the ring count for control even while they attack. Guard, Sprint and Jump Glyph change your presence in the ring.'),
    )
    : null;

  const sendCustomChat = () => {
    const text = chatDraft.trim();
    if (!text) return;
    chatDraft = '';
    post(root, ctx, '/api/vanguard/chat', { matchId: m.id, text });
  };
  const chatInput = m.mode === 'custom'
    ? h('div', { class: 'cv-chat-input-row' },
      h('input', {
        type: 'text', maxlength: '120', placeholder: 'Message your room', value: chatDraft,
        'aria-label': 'Custom match chat',
        oninput: (e) => { chatDraft = e.target.value; },
        onkeydown: (e) => { if (e.key === 'Enter') sendCustomChat(); },
      }),
      h('button', { class: 'btn sm', disabled: busy, onclick: sendCustomChat }, 'Send'),
    )
    : null;
  const chatCard = h('div', { class: 'cv-match-chat' },
    h('div', { class: 'cv-subtitle' }, m.mode === 'custom' ? 'Chat' : 'Quick chat only'),
    chatInput,
    h('div', { class: 'cv-chat-btns' },
      ...d.rules.quickChat.map((phrase) => h('button', {
        class: 'btn sm ghost', disabled: busy,
        onclick: () => post(root, ctx, '/api/vanguard/chat', { matchId: m.id, text: phrase }),
      }, phrase)),
    ),
    m.chat.length
      ? h('div', { class: 'cv-chat-log' }, ...m.chat.map((c) => h('div', { class: 'cv-chat-row' },
        h('b', { class: c.team }, `${c.username}:`), ` ${c.text}`)))
      : h('div', { class: 'small cv-muted' }, 'No quick chat yet.'),
  );

  return h('div', { class: `card cv-match cv-phase-${m.phase}` },
    h('div', { class: 'cv-match-head' },
      h('div', {},
        h('h3', {}, `Crystal Vanguard #${m.id} · ${m.arena.name}`),
        h('p', { class: 'small cv-muted', style: { margin: 0 } },
          `${m.modeLabel} · You fight for ${m.yourTeamLabel || '—'} · ${m.arena.desc}`),
      ),
      h('div', { class: 'cv-match-clock' },
        h('span', { class: `cv-phase-pill ${m.phase}` }, m.statusLabel),
        h('b', { class: 'cv-clock' }, m.phase === 'waiting' ? `Starts ${clock(m.remainingMs)}` : clock(m.remainingMs)),
      ),
    ),
    featureChips(m.arena),
    crystalTrack(m),
    phaseNote ? h('div', { class: `cv-phase-note small ${m.phase === 'overtime' ? 'cv-warn' : 'cv-muted'}` }, phaseNote) : null,
    h('div', { class: 'cv-teams' },
      teamPanel('Aurora', 'aurora', m.teams.aurora, m),
      teamPanel('Crimson', 'crimson', m.teams.crimson, m),
    ),
    actionPanel,
    h('div', { class: 'cv-match-lower' },
      chatCard,
      h('div', { class: 'cv-match-log' },
        h('div', { class: 'cv-subtitle' }, 'Match log'),
        h('div', { class: 'cv-log-box' },
          ...(m.log.length ? m.log.slice(-18).map((line) => h('p', {}, line)) : [h('p', { class: 'cv-muted' }, 'No events yet.')])),
      ),
    ),
    h('div', { class: 'btn-row cv-match-footer' },
      h('button', {
        class: 'btn sm ghost', disabled: busy,
        onclick: async () => {
          let yes = true;
          if (ctx.ask) {
            yes = await ctx.ask('Leave arena',
              m.mode === 'custom' ? 'Leave this custom match? Results do not affect rank.' : 'Leave this match? You get no rewards and cannot queue for 30 minutes.',
              'Leave');
          }
          if (yes) post(root, ctx, '/api/vanguard/leave', { matchId: m.id });
        },
      }, 'Leave arena'),
      h('span', { class: 'small cv-muted' }, 'Inactive players are removed after 2 minutes.'),
    ),
  );
}

function queueCard(d, root, ctx) {
  const q = d.queue;
  if (q.queued) {
    return h('div', { class: 'card cv-queue-card' },
      h('h3', {}, `In the ${q.modeLabel} queue`),
      h('p', { class: 'small' },
        `Position ${q.position} of ${q.count}. Waiting ${fmtWait(q.waited)}. Need ${q.needed} more player${q.needed === 1 ? '' : 's'} for a ${d.rules.teamSize}v${d.rules.teamSize} match (${q.count}/${q.matchSize}).`),
      h('div', { class: 'cv-queue-list' },
        ...q.entries.map((e) => h('div', { class: 'cv-queue-row' },
          h('b', {}, e.you ? `${e.username} (You)` : e.username),
          h('span', { class: 'small cv-muted' }, e.className)))),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: busy, onclick: () => post(root, ctx, '/api/vanguard/queue/leave', {}) }, 'Leave queue')),
    );
  }
  const can = d.canQueue && d.record.penaltyMs <= 0;
  return h('div', { class: 'card cv-queue-card' },
    h('h3', {}, 'Join a match'),
    h('p', { class: 'small cv-muted' },
      `Casual and Ranked matches need ${d.rules.matchSize} real players (${d.rules.teamSize}v${d.rules.teamSize}). Each team can have only one player of each class.`),
    h('div', { class: 'cv-queue-modes' },
      ...['casual', 'ranked'].map((mode) => h('div', { class: 'cv-queue-mode' },
        h('div', {},
          h('b', {}, mode === 'casual' ? 'Casual match' : 'Ranked match'),
          h('div', { class: 'small cv-muted' }, mode === 'casual' ? 'No rank changes. Play for fun and rewards.' : 'Results change your tier, stars or Rating.')),
        h('div', { class: 'cv-queue-mode-foot' },
          h('span', { class: 'small' }, `${q.counts[mode]}/${d.rules.matchSize} queued`),
          h('button', {
            class: 'btn gold sm', disabled: busy || !can,
            title: !d.canQueue ? `Needs level ${d.rules.minLevel}.` : d.record.penaltyMs > 0 ? 'Queue penalty active.' : '',
            onclick: () => post(root, ctx, '/api/vanguard/queue/join', { mode }),
          }, mode === 'casual' ? 'Join Casual' : 'Join Ranked')),
      )),
    ),
    !d.canQueue ? h('p', { class: 'small cv-bad' }, `Crystal Vanguard needs level ${d.rules.minLevel}. You are level ${d.level}.`) : null,
    d.record.penaltyMs > 0 ? h('p', { class: 'small cv-bad' }, `You cannot queue for ${fmtWait(d.record.penaltyMs)} after abandoning a match.`) : null,
  );
}

function customCard(d, root, ctx) {
  const c = d.custom;
  if (c) {
    const rows = (team) => c.members.filter((m) => m.team === team).map((m) => h('div', { class: 'cv-queue-row' },
      h('b', {}, m.you ? `${m.username} (You)` : m.username),
      h('span', { class: 'small cv-muted' }, m.className)));
    return h('div', { class: 'card cv-custom-card' },
      h('h3', {}, `Custom room ${c.code}`),
      h('p', { class: 'small' }, c.host ? 'You are the host. Share the code with 9 other players.' : 'Waiting for the host to start the match.'),
      h('div', { class: 'cv-queue-modes' },
        h('div', { class: 'cv-queue-mode' },
          h('b', {}, `Aurora ${c.counts.aurora}/${c.teamSize}`),
          h('div', { class: 'cv-queue-list' }, ...rows('aurora'))),
        h('div', { class: 'cv-queue-mode' },
          h('b', {}, `Crimson ${c.counts.crimson}/${c.teamSize}`),
          h('div', { class: 'cv-queue-list' }, ...rows('crimson'))),
      ),
      h('div', { class: 'btn-row' },
        c.host ? h('button', {
          class: 'btn gold', disabled: busy || !c.canStart,
          title: c.canStart ? '' : `Need ${c.teamSize} players on each team.`,
          onclick: () => post(root, ctx, '/api/vanguard/custom/start', {}),
        }, 'Start match') : null,
        h('button', { class: 'btn ghost', disabled: busy, onclick: () => post(root, ctx, '/api/vanguard/custom/leave', {}) }, c.host ? 'Close room' : 'Leave room'),
      ),
      h('p', { class: 'small cv-muted', style: { marginBottom: 0 } }, 'Custom matches have no class limits, give no rewards and do not change rank.'),
    );
  }
  const codeInput = h('input', {
    type: 'text', maxlength: '10', placeholder: 'Room code', value: joinCode,
    'aria-label': 'Custom room code',
    oninput: (e) => { joinCode = e.target.value.toUpperCase(); },
    onkeydown: (e) => {
      if (e.key === 'Enter' && joinCode.trim()) post(root, ctx, '/api/vanguard/custom/join', { code: joinCode.trim() });
    },
  });
  return h('div', { class: 'card cv-custom-card' },
    h('h3', {}, 'Custom match'),
    h('p', { class: 'small cv-muted' }, `Create a room or join with a code. A custom match starts with ${d.rules.teamSize} players on each team.`),
    h('div', { class: 'cv-custom-actions' },
      h('button', { class: 'btn', disabled: busy, onclick: () => post(root, ctx, '/api/vanguard/custom/create', {}) }, 'Create room'),
      h('div', { class: 'cv-join-code' },
        codeInput,
        h('button', {
          class: 'btn', disabled: busy,
          onclick: () => {
            if (!joinCode.trim()) return toast('Enter a room code.', 'error');
            post(root, ctx, '/api/vanguard/custom/join', { code: joinCode.trim() });
          },
        }, 'Join room'),
      ),
    ),
  );
}

function lastMatchCard(d, m) {
  const me = selfOf(m);
  const res = me && me.rewards ? me.rewards : {};
  const resultLabel = m.winnerLabel === 'Draw' ? 'Draw' : (m.yourTeam === m.winner ? 'Victory' : 'Defeat');
  return h('div', { class: 'card cv-last-card' },
    h('h3', {}, `Last match: ${m.arena.name}`),
    h('p', { class: 'small' },
      `${m.modeLabel} · ${resultLabel}${m.winnerLabel ? ` · ${m.winnerLabel === 'Draw' ? 'Draw' : `${m.winnerLabel} won`}` : ''}`),
    m.mode === 'custom'
      ? h('p', { class: 'small cv-muted' }, 'Custom match: no rewards or rank changes.')
      : (res && res.xp
        ? h('p', { class: 'small' }, `Reward: ${fmtNum(res.xp)} Vanguard EXP, ${fmtNum(res.seriesXp)} Season EXP, ${fmtNum(res.marks)} Vanguard Marks.`)
        : h('p', { class: 'small cv-muted' }, 'No reward (you left the match).')),
    me ? h('div', { class: 'cv-last-stats small cv-muted' },
      `Damage ${fmtNum(me.damageDone)} · Healing ${fmtNum(me.healingDone)} · KOs ${me.kills} · Falls ${me.deaths}`) : null,
    h('details', { class: 'cv-rules-details' },
      h('summary', {}, 'Final teams and match log'),
      h('div', { class: 'cv-teams cv-teams-compact' },
        teamPanel('Aurora', 'aurora', m.teams.aurora, m),
        teamPanel('Crimson', 'crimson', m.teams.crimson, m)),
      h('div', { class: 'cv-log-box' }, ...m.log.slice(-18).map((line) => h('p', {}, line))),
    ),
  );
}

function rulesCard(d) {
  const r = d.rules;
  return h('div', { class: 'card cv-rules-card' },
    h('h3', {}, 'How Crystal Vanguard works'),
    h('div', { class: 'cv-rule-grid' },
      h('div', {},
        h('b', {}, 'Victory conditions'),
        ...r.victory.map((t) => h('p', { class: 'small cv-muted' }, t))),
      h('div', {},
        h('b', {}, 'Battle crystal'),
        ...r.crystal.map((t) => h('p', { class: 'small cv-muted' }, t))),
    ),
    h('details', { class: 'cv-more-rules' },
      h('summary', {}, 'Actions, arena events, ranks and rewards'),
      ...Object.values(r.activeActions).map((a) => h('div', { class: 'small' },
        h('b', {}, a.name), ` — ${a.desc}`)),
      ...Object.values(r.surges).map((s) => h('div', { class: 'small' },
        h('b', {}, `${s.name} surge`), ` — ${s.desc}`)),
      h('div', { class: 'small' },
        h('b', {}, 'Arena events'),
        ' — Eruption: guard or leave the ring to avoid the bombs and claim a bomb core (+25% next Strike, +20 Surge). Turbulence: guard or use a Jump Glyph to avoid the gust; other fighters take 12 damage and are knocked out of the ring.'),
      h('div', { class: 'small' },
        h('b', {}, 'Medicine kits'),
        ' — Each arena has 4 medicine kits. A kit restores 50% health, can only be claimed below full health, and returns after a short time once used.'),
      h('div', { class: 'small' },
        h('b', {}, 'Retaliation'),
        ' — Knocked-out fighters return to base after 8 seconds with full health and all timers reset.'),
      h('div', { class: 'small' },
        h('b', {}, 'Ranked tiers'),
        ' — Quartz, Topaz, Jade, Sapphire and Amethyst use risers and stars (0 to 3). Win with 3 stars to move up a riser; a 3-win streak gives 2 stars per win. A loss at 0 stars drops to the previous riser with 2 stars. Prism, Nova and Ascendant use Rating: wins add 100, losses remove 100. A new season lowers your rank by five risers and resets stars.'),
      h('div', { class: 'small' },
        h('b', {}, 'Rewards'),
        ` — Casual and Ranked: win gives ${r.rewards.win.xp} Vanguard EXP, ${r.rewards.win.seriesXp} Season EXP and ${r.rewards.win.marks} Vanguard Marks; a loss gives ${r.rewards.loss.xp} Vanguard EXP, ${r.rewards.loss.seriesXp} Season EXP and ${r.rewards.loss.marks} Vanguard Marks. Custom matches give no rewards and do not change rank.`),
      h('div', { class: 'small' },
        h('b', {}, 'Restrictions'),
        ` — Real players only, level ${r.minLevel}+. Casual and Ranked teams never have two players of the same class. After the 30-second warm-up, mounts, gear changes, items and teleports are not used in the arena. Quick chat is the only chat in Casual and Ranked matches; Custom matches allow free text chat too. Leaving a match gives no rewards and blocks queueing for 30 minutes. Inactive players are removed after 2 minutes.`),
      h('div', { class: 'small' },
        h('b', {}, 'Custom matches'),
        ' — Create a room, share the code with 9 other players, and start with 5 on each team. There are no class limits and no penalties for leaving.'),
    ),
  );
}

function arenaRotationCard(d) {
  return h('div', { class: 'card cv-arena-rotation' },
    h('h3', {}, 'Arena rotation'),
    h('p', { class: 'small cv-muted' },
      `One arena is active at a time. It changes every ${Math.round(d.arena.rotateMs / 60000)} minutes and rotates in order. Next change in ${fmtWait(d.arena.rotatesInMs)}.`),
    h('div', { class: 'cv-arena-list' },
      ...d.arenas.map((a) => h('div', { class: `cv-arena-item ${a.active ? 'active' : ''}` },
        h('div', { class: 'cv-arena-item-head' },
          h('b', {}, `${a.order}. ${a.name}`),
          a.active ? h('span', { class: 'cv-tag active' }, 'Active') : null),
        h('div', { class: 'small cv-muted' }, a.desc),
        h('div', { class: 'cv-feature-chips' }, ...featureChips(a)),
      )),
    ),
  );
}

function leaderboardCard(d) {
  return h('div', { class: 'card cv-board-card' },
    h('h3', {}, 'Ranked leaderboard'),
    d.leaderboard.length
      ? h('div', { class: 'table-wrap' },
        h('table', { class: 'table dx-table' },
          h('thead', {}, h('tr', {},
            h('th', {}, '#'), h('th', {}, 'Player'), h('th', {}, 'Rank'), h('th', { class: 'num' }, 'W'), h('th', { class: 'num' }, 'L'), h('th', { class: 'num' }, 'Marks'))),
          h('tbody', {}, ...d.leaderboard.map((p) => h('tr', {},
            h('td', {}, fmtNum(p.place)),
            h('td', {}, p.username),
            h('td', {}, h('span', { style: { color: p.tierColor } }, p.label)),
            h('td', { class: 'num' }, fmtNum(p.wins)),
            h('td', { class: 'num' }, fmtNum(p.losses)),
            h('td', { class: 'num' }, fmtNum(p.marks))))),
        ))
      : h('p', { class: 'small cv-muted' }, 'No ranked fighters yet. Be the first to finish a ranked match.'),
  );
}

function recentCard(d) {
  if (!d.recent.length) return null;
  return h('div', { class: 'card cv-recent-card' },
    h('h3', {}, 'Your recent matches'),
    h('div', { class: 'table-wrap' },
      h('table', { class: 'table dx-table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'When'), h('th', {}, 'Arena'), h('th', {}, 'Mode'), h('th', {}, 'Result'), h('th', {}, 'Reward'))),
        h('tbody', {}, ...d.recent.map((r) => h('tr', {},
          h('td', { class: 'small cv-muted' }, new Date(r.finished).toLocaleString()),
          h('td', {}, r.arenaName),
          h('td', {}, r.modeLabel),
          h('td', { class: r.result === 'win' ? 'cv-good' : (r.result === 'loss' ? 'cv-bad' : 'cv-muted') },
            r.result === 'win' ? 'Win' : (r.result === 'loss' ? 'Loss' : 'Draw')),
          h('td', { class: 'small' }, r.mode === 'custom'
            ? 'None'
            : `${fmtNum(r.rewards.xp || 0)} EXP · ${fmtNum(r.rewards.marks || 0)} Marks`))),
        )),
    ),
  );
}

function draw(root, d, ctx) {
  stopPoll();
  clear(root);
  const rec = d.record;
  const m = d.match;

  const rankCard = h('div', { class: 'card cv-rank-card' },
    h('div', { class: 'cv-rank-top' },
      h('b', { class: 'cv-rank-name', style: { color: rec.tierColor } }, rec.label),
      h('span', { class: 'cv-tag' }, `${rec.isCredit ? 'Rating' : `${rec.stars}/${rec.maxStars} stars`}`),
    ),
    h('div', { class: 'small cv-muted' },
      `Record ${fmtNum(rec.wins)}W ${fmtNum(rec.losses)}L ${fmtNum(rec.draws)}D · Marks ${fmtNum(rec.marks)} · Season EXP ${fmtNum(rec.seriesXp)}${rec.isCredit ? '' : ` · Streak ${fmtNum(rec.streak)}`}`),
    rec.streak >= 3 ? h('div', { class: 'small cv-good' }, 'Streak bonus active: ranked wins give 2 stars.') : null,
    h('div', { class: 'small cv-muted' }, `Season ${d.season.number} ends in ${fmtWait(d.season.endsAt - d.serverNow)}.`),
    rec.penaltyMs > 0 ? h('div', { class: 'small cv-bad' }, `Queue penalty: ${fmtWait(rec.penaltyMs)} left.`) : null,
  );

  const arenaCard = h('div', { class: 'card cv-arena-now' },
    h('div', { class: 'cv-arena-now-top' },
      h('b', {}, `Active arena: ${d.arena.name}`),
      h('span', { class: 'cv-tag' }, `Rotates in ${fmtWait(d.arena.rotatesInMs)}`)),
    h('p', { class: 'small cv-muted' }, d.arena.desc),
    h('div', { class: 'cv-feature-chips' }, ...featureChips(d.arena)),
  );

  const content = m
    ? [
      matchCard(d, m, root, ctx),
      h('div', { class: 'cv-lower-grid' }, arenaRotationCard(d), leaderboardCard(d)),
    ]
    : [
      queueCard(d, root, ctx),
      customCard(d, root, ctx),
      d.lastMatch ? lastMatchCard(d, d.lastMatch) : null,
      h('div', { class: 'cv-lower-grid' },
        rankCard,
        arenaCard),
      h('div', { class: 'cv-lower-grid' },
        rulesCard(d),
        h('div', {},
          arenaRotationCard(d),
          leaderboardCard(d),
          recentCard(d))),
    ];

  root.append(h('div', { class: 'cv-page' },
    h('div', { class: 'cv-head' },
      h('div', {},
        h('h2', {}, 'Crystal Vanguard'),
        h('p', { class: 'small cv-muted' }, 'Two teams of five push the battle crystal along the line to the enemy goal. Five-minute matches, checkpoints, overtime, arena events and a ranked ladder.'),
      ),
      h('div', { class: 'cv-head-badges' },
        h('span', { class: 'cv-chip' }, `Level ${d.rules.minLevel}+`),
        h('span', { class: 'cv-chip' }, `${d.rules.teamSize}v${d.rules.teamSize} real players`),
        h('span', { class: 'cv-chip' }, `Season ${d.season.number}`),
      ),
    ),
    ...content.filter(Boolean),
  ));

  if (needsPoll(d)) startPoll(root, ctx);
}
