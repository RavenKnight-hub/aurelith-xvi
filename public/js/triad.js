// Triad Warfront: 72-player three-team warfront with rotating campaigns,
// objectives, War Zeal, respawn wards and placement rewards.
import { api } from './api.js';
import { h, clear, fmtNum, toast } from './ui.js';

const TEAMS = ['aurora', 'crimson', 'amber'];
const TEAM_LABEL = { aurora: 'Aurora', crimson: 'Crimson', amber: 'Amber' };
const KIND_LABEL = {
  secure: 'Banner control',
  seize: 'Pylon data',
  shatter: 'Relic break',
  naadam: 'Oathstone claim',
  triumph: 'Crest claim and weather',
};
let poll = null;
let busy = false;
let chatDraft = '';
let chatMatchId = 0;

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
function placeLabel(place) {
  return place === 1 ? '1st place' : place === 2 ? '2nd place' : place === 3 ? '3rd place' : 'Finished';
}
function needsPoll(d) {
  return !!(d.queue.queued || d.match);
}

async function refresh(root, ctx) {
  if (busy) return;
  if (!document.body.contains(root)) { stopPoll(); return; }
  try {
    const d = await api('/api/triad');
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
  }, 900);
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

export async function renderTriad(root, ctx) {
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading Triad Warfront…'));
  let data;
  try { data = await api('/api/triad'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  if (!root.isConnected) return;
  draw(root, data, ctx);
}

function selfOf(m) {
  if (!m) return null;
  for (const t of TEAMS) {
    const p = (m.teams[t] || []).find((x) => x.you);
    if (p) return p;
  }
  return null;
}

function fighterCard(p, m) {
  const tags = [];
  if (p.you) tags.push(h('span', { class: 'tw-tag you' }, 'You'));
  if (!p.alive && !p.abandoned) tags.push(h('span', { class: 'tw-tag down' }, 'Down'));
  if (p.alive && p.wardMs > 0) tags.push(h('span', { class: 'tw-tag ward' }, 'Ward'));
  if (p.alive && p.acted) tags.push(h('span', { class: 'tw-tag locked' }, 'Locked'));
  if (p.battleHighTier > 0) tags.push(h('span', { class: 'tw-tag zeal' }, p.battleHighLabel));
  const status = p.abandoned
    ? 'Left the battle'
    : !p.alive
      ? (m.phase === 'done' ? 'Knocked out' : `Returns in ${secs(p.respawnInMs)}`)
      : `${fmtNum(p.hp)} / ${fmtNum(p.maxHp)} HP${p.barrier ? ` · Barrier ${fmtNum(p.barrier)}` : ''}`;
  return h('div', { class: `tw-fighter ${p.team} ${p.you ? 'you' : ''} ${(!p.alive || p.abandoned) ? 'down' : ''}` },
    h('div', { class: 'tw-fighter-top' },
      h('div', { class: 'tw-fighter-id' },
        h('span', { class: 'tw-fighter-name' }, p.username),
        h('span', { class: 'tw-fighter-class' }, `${p.className} · ${p.role}`),
      ),
      h('div', { class: 'tw-tags' }, ...tags),
    ),
    p.alive && !p.abandoned
      ? h('div', { class: 'tw-hp' }, h('div', { class: `tw-hp-fill ${p.team}`, style: { width: `${Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100))}%` } }))
      : null,
    h('div', { class: 'tw-fighter-row small' },
      h('span', { class: 'tw-muted' }, status),
      h('span', { class: 'tw-muted' }, `Zeal ${fmtNum(p.battleHigh)}`),
    ),
    h('div', { class: 'tw-fighter-stats small tw-muted' },
      `${p.kills}K ${p.assists}A ${p.deaths}D · Damage ${fmtNum(p.damageDone)}`),
  );
}

function teamPanel(team, parts, m) {
  const up = parts.filter((p) => p.alive && !p.abandoned).length;
  const you = m.yourTeam === team;
  return h('div', { class: `tw-team ${team} ${you ? 'you' : ''}` },
    h('div', { class: 'tw-team-head' },
      h('b', { class: `tw-team-name ${team}` }, `${TEAM_LABEL[team]}${you ? ' (You)' : ''}`),
      h('span', { class: 'small tw-muted' }, `${up}/${parts.length} up`),
    ),
    h('div', { class: 'tw-team-body' }, ...parts.map((p) => fighterCard(p, m))),
  );
}

function scoreCard(team, m) {
  const row = m.rankings.find((r) => r.team === team) || { score: m.scores[team] || 0, place: 3 };
  const pct = m.threshold > 0 ? Math.max(0, Math.min(100, (row.score / m.threshold) * 100)) : 0;
  return h('div', { class: `tw-score-card ${team} ${m.yourTeam === team ? 'you' : ''}` },
    h('div', { class: 'tw-score-head' },
      h('b', { class: `tw-team-name ${team}` }, TEAM_LABEL[team]),
      h('span', { class: 'tw-place' }, `#${row.place}`),
    ),
    h('div', { class: 'tw-score-main' },
      h('b', {}, fmtNum(row.score)),
      h('span', { class: 'small tw-muted' }, ` / ${fmtNum(m.threshold)}`),
    ),
    h('div', { class: 'tw-score-bar' }, h('div', { class: `tw-score-fill ${team}`, style: { width: `${pct}%` } })),
    h('div', { class: 'small tw-muted' }, `Knockout swing ${m.koPoints}`),
  );
}

function captureRows(site, m) {
  return TEAMS
    .filter((t) => (site.capture && site.capture[t]) > 0)
    .map((t) => h('div', { class: 'tw-site-progress' },
      h('span', { class: `tw-team-text ${t}` }, TEAM_LABEL[t]),
      h('span', {}, `${site.capture[t]}/${m.captureNeed}`),
    ));
}

function siteCard(site, m) {
  const kind = m.campaign.kind;
  let stateText = '';
  let detail = null;
  if (kind === 'secure') {
    stateText = site.owner ? `${TEAM_LABEL[site.owner]} holds` : 'Neutral';
    const rows = captureRows(site, m);
    if (rows.length) detail = h('div', { class: 'tw-site-detail' }, ...rows);
  } else if (kind === 'seize') {
    stateText = site.owner ? `${TEAM_LABEL[site.owner]} holds` : 'Unclaimed';
    detail = h('div', { class: 'tw-site-detail' },
      h('div', { class: 'tw-site-bar' }, h('div', { class: 'tw-site-bar-fill', style: { width: `${Math.max(0, Math.min(100, (site.pool / site.maxPool) * 100))}%` } })),
      h('div', { class: 'small tw-muted' }, `Data ${fmtNum(site.pool)} / ${fmtNum(site.maxPool)} · +${site.drain}/tick`),
      ...TEAMS.filter((t) => (site.pressure && site.pressure[t]) > 0).map((t) => h('div', { class: 'tw-site-progress' },
        h('span', { class: `tw-team-text ${t}` }, TEAM_LABEL[t]), h('span', {}, `Work ${site.pressure[t]}`))),
    );
  } else if (kind === 'shatter') {
    stateText = `${fmtNum(site.hp)} / ${fmtNum(site.maxHp)} HP`;
    const dmg = TEAMS.filter((t) => (site.damage && site.damage[t]) > 0)
      .map((t) => `${TEAM_LABEL[t]} ${fmtNum(site.damage[t])}`).join(' · ');
    detail = h('div', { class: 'tw-site-detail' },
      h('div', { class: 'tw-site-bar' }, h('div', { class: 'tw-site-bar-fill', style: { width: `${Math.max(0, Math.min(100, (site.hp / site.maxHp) * 100))}%` } })),
      h('div', { class: 'small tw-muted' }, dmg || 'No damage yet'),
    );
  } else {
    if (site.state === 'claimed' && site.owner) {
      const left = site.expires_at ? Math.max(0, site.expires_at - (m.serverNow || 0)) : 0;
      stateText = `${TEAM_LABEL[site.owner]} holds`;
      detail = h('div', { class: 'tw-site-detail small tw-muted' }, `+${site.rate} per score tick · ${left ? `${secs(left)} left` : 'active'}`);
    } else if (site.state === 'active') {
      stateText = 'Active';
      const rows = TEAMS.filter((t) => (site.work && site.work[t]) > 0).map((t) => h('div', { class: 'tw-site-progress' },
        h('span', { class: `tw-team-text ${t}` }, TEAM_LABEL[t]), h('span', {}, `${site.work[t]}/${m.captureNeed}`)));
      detail = rows.length ? h('div', { class: 'tw-site-detail' }, ...rows) : null;
    } else {
      stateText = 'Inactive';
      detail = h('div', { class: 'tw-site-detail small tw-muted' }, 'Returns after a short delay');
    }
  }
  return h('div', { class: `tw-site ${site.owner ? site.owner : ''} ${site.state || ''}` },
    h('div', { class: 'tw-site-head' },
      h('b', {}, site.name),
      site.rank ? h('span', { class: `tw-rank ${site.rank}` }, site.rank) : null,
    ),
    h('div', { class: 'small tw-site-state' }, stateText),
    detail,
  );
}

function objectivesBoard(m) {
  return h('div', { class: 'card tw-objectives' },
    h('div', { class: 'tw-section-head' },
      h('div', {},
        h('h3', {}, `${m.campaign.objectiveLabel} board · ${m.campaign.campaign}`),
        h('p', { class: 'small tw-muted', style: { margin: 0 } }, m.campaign.objectiveDesc),
      ),
      h('span', { class: 'tw-chip' }, `${m.campaign.objectiveVerb} work ${m.captureNeed}`),
    ),
    h('div', { class: 'tw-site-grid' }, ...m.objectives.map((s) => siteCard(s, m))),
  );
}

function sendChatMessage(root, ctx, m) {
  const text = chatDraft.trim();
  if (!text) { toast('Type a message first.', 'error'); return; }
  chatDraft = '';
  post(root, ctx, '/api/triad/chat', { matchId: m.id, text });
}

function teamChatCard(m, root, ctx) {
  const chat = m.chat || [];
  const canChat = m.phase !== 'done';
  const input = canChat
    ? h('input', {
      type: 'text', maxlength: '200', placeholder: `Message ${m.yourTeamLabel || 'your'} team`,
      value: chatDraft, 'aria-label': 'Team chat',
      oninput: (e) => { chatDraft = e.target.value; },
      onkeydown: (e) => { if (e.key === 'Enter') sendChatMessage(root, ctx, m); },
    })
    : null;
  return h('div', { class: 'tw-team-chat' },
    h('div', { class: 'tw-section-head' },
      h('div', { class: 'tw-subtitle' }, `${m.yourTeamLabel || 'Team'} team chat`),
      h('span', { class: 'tw-chip' }, 'Only your team can see this'),
    ),
    input
      ? h('div', { class: 'tw-chat-input-row' },
        input,
        h('button', { class: 'btn sm', disabled: busy, onclick: () => sendChatMessage(root, ctx, m) }, 'Send'))
      : null,
    chat.length
      ? h('div', { class: 'tw-chat-log' }, ...chat.map((c) => h('div', { class: 'tw-chat-row' },
        h('b', { class: `tw-team-text ${c.team}` }, c.you ? 'You:' : `${c.username}:`), ` ${c.text}`)))
      : h('div', { class: 'small tw-muted' }, canChat ? 'No team messages yet. Plan together here.' : 'No team messages.'),
  );
}

function matchCard(d, m, root, ctx) {
  const me = selfOf(m);
  const live = m.phase === 'live';
  const phaseText = m.phase === 'waiting'
    ? `Muster · gates open in ${clock(m.remainingMs)}`
    : live
      ? `Battle · ${clock(m.remainingMs)} left`
      : `Finished · ${m.winnerLabel === 'Draw' ? 'Draw' : `${m.winnerLabel || 'Battle'} won`}`;
  let note = '';
  if (m.phase === 'waiting') note = 'All fighters are locked in their starting camps. Actions unlock when the gates open.';
  else if (live && m.youWardedMs > 0) note = `Your respawn ward blocks incoming damage for ${secs(m.youWardedMs)}.`;
  else if (live && m.weather === 'snow') note = 'Snow: every living fighter gained a 25-point snow barrier.';
  else if (live && m.weather === 'aurora') note = 'Aurora: objective work is 50% stronger.';

  const actionPanel = live
    ? h('div', { class: 'tw-actions' },
      h('div', { class: 'tw-actions-title' },
        m.youAbandoned ? 'You left this battle.'
          : !m.youAlive ? `You are knocked out. You return in ${secs(me ? me.respawnInMs : 0)}.`
            : m.canAct ? `Choose your order for round ${m.round}`
              : 'Order locked in. Waiting for the round to resolve.'),
      m.canAct
        ? h('div', { class: 'btn-row tw-action-btns' },
          ...m.actions.map((a) => h('button', {
            class: `btn ${a.id === 'objective' ? 'gold' : ''}`,
            disabled: busy || !a.enabled,
            title: a.desc,
            onclick: () => post(root, ctx, '/api/triad/action', { matchId: m.id, action: a.id }),
          }, a.name)),
        )
        : null,
      h('details', { class: 'tw-rules-details' },
        h('summary', {}, 'Order details'),
        ...m.actions.map((a) => h('div', { class: 'small' },
          h('b', {}, a.name), ` — ${a.desc}`)),
        h('div', { class: 'small tw-muted' }, 'Fighters who do not choose an order make a basic strike.'),
      ),
    )
    : null;

  return h('div', { class: `card tw-match tw-phase-${m.phase}` },
    h('div', { class: 'tw-match-head' },
      h('div', {},
        h('h3', {}, `Triad Warfront #${m.id} · ${m.campaign.name}`),
        h('p', { class: 'small tw-muted', style: { margin: 0 } },
          `${m.campaign.campaign} · You fight for ${m.yourTeamLabel || '—'} · Round ${m.round}`),
      ),
      h('div', { class: 'tw-match-clock' },
        h('span', { class: `tw-phase-pill ${m.phase}` }, m.statusLabel),
        m.weatherLabel ? h('span', { class: `tw-weather ${m.weather || 'clear'}` }, m.weatherLabel) : null,
        h('b', { class: 'tw-clock' }, m.phase === 'done' ? 'Done' : phaseText),
      ),
    ),
    note ? h('div', { class: `tw-phase-note small ${m.youWardedMs > 0 ? 'tw-ward-note' : 'tw-muted'}` }, note) : null,
    h('div', { class: 'tw-scoreboard' },
      ...TEAMS.map((t) => scoreCard(t, m)),
    ),
    objectivesBoard(m),
    h('div', { class: 'tw-teams' },
      ...TEAMS.map((t) => teamPanel(t, m.teams[t] || [], m)),
    ),
    actionPanel,
    h('div', { class: 'tw-match-lower' },
      teamChatCard(m, root, ctx),
      h('div', { class: 'tw-match-log' },
        h('div', { class: 'tw-subtitle' }, 'Battle log'),
        h('div', { class: 'tw-log-box' },
          ...(m.log.length
            ? m.log.slice(-24).map((line) => h('p', {}, line))
            : [h('p', { class: 'tw-muted' }, 'No events yet.')]),
        ),
      ),
    ),
  );
}

function queueCard(d, root, ctx) {
  const q = d.queue;
  if (q.queued) {
    return h('div', { class: 'card tw-queue-card' },
      h('h3', {}, 'In the Triad Warfront queue'),
      h('p', { class: 'small' },
        `Position ${q.position} of ${q.count}. Waiting ${fmtWait(q.waited)}. Need ${q.needed} more real player${q.needed === 1 ? '' : 's'} for a 3-team match of ${q.matchSize} (${q.count}/${q.matchSize}).`),
      h('div', { class: 'tw-queue-list' },
        ...q.entries.map((e) => h('div', { class: 'tw-queue-row' },
          h('b', {}, e.you ? `${e.username} (You)` : e.username),
          h('span', { class: 'small tw-muted' }, `${e.className} · ${e.role}`)))),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: busy, onclick: () => post(root, ctx, '/api/triad/queue/leave', {}) }, 'Leave queue')),
    );
  }
  const can = d.canQueue;
  return h('div', { class: 'card tw-queue-card' },
    h('h3', {}, 'Join the warfront'),
    h('p', { class: 'small tw-muted' },
      `Three teams of ${d.rules.teamSize} fight for control of the active campaign. A match starts when ${d.rules.matchSize} real players are ready. Teams are assigned in balanced order.`),
    h('div', { class: 'tw-queue-summary' },
      h('span', { class: 'tw-chip' }, `${d.queue.count}/${d.rules.matchSize} queued`),
      h('span', { class: 'tw-chip' }, `${d.rules.teamCount} teams of ${d.rules.teamSize}`),
      h('span', { class: 'tw-chip' }, `Level ${d.rules.minLevel}+`),
    ),
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn gold', disabled: busy || !can,
        title: can ? '' : `Needs level ${d.rules.minLevel}.`,
        onclick: () => post(root, ctx, '/api/triad/queue/join', {}),
      }, 'Join queue')),
    !d.canQueue ? h('p', { class: 'small tw-bad' }, `Triad Warfront needs level ${d.rules.minLevel}. You are level ${d.level}.`) : null,
  );
}

function campaignNowCard(d) {
  const c = d.campaign;
  return h('div', { class: 'card tw-campaign-now' },
    h('div', { class: 'tw-section-head' },
      h('div', {},
        h('h3', {}, `${c.name} · ${c.campaign}`),
        h('p', { class: 'small tw-muted', style: { margin: 0 } }, c.desc),
      ),
      h('span', { class: 'tw-chip' }, `Rotates in ${fmtWait(c.rotatesInMs)}`),
    ),
    h('div', { class: 'tw-chip-row' },
      h('span', { class: 'tw-chip' }, KIND_LABEL[c.kind] || c.kind),
      h('span', { class: 'tw-chip' }, `Win at ${fmtNum(c.threshold)} rating`),
      h('span', { class: 'tw-chip' }, `Knockout swing ${c.koPoints}`),
      h('span', { class: 'tw-chip' }, `${c.objectiveVerb} ${c.objectiveLabel}`),
    ),
  );
}

function recordCard(d) {
  const r = d.record;
  return h('div', { class: 'card tw-record-card' },
    h('div', { class: 'tw-stat-row' },
      h('div', {}, h('span', { class: 'small tw-muted' }, '1st places'), h('b', {}, fmtNum(r.firsts))),
      h('div', {}, h('span', { class: 'small tw-muted' }, '2nd places'), h('b', {}, fmtNum(r.seconds))),
      h('div', {}, h('span', { class: 'small tw-muted' }, '3rd places'), h('b', {}, fmtNum(r.thirds))),
      h('div', {}, h('span', { class: 'small tw-muted' }, 'Played'), h('b', {}, fmtNum(r.played))),
      h('div', {}, h('span', { class: 'small tw-muted' }, 'Warfront Marks'), h('b', {}, fmtNum(r.marks))),
    ),
    h('div', { class: 'small tw-muted', style: { marginTop: '5px' } },
      `Warfront EXP ${fmtNum(r.xp)} · Season EXP ${fmtNum(r.seriesXp)}${r.thirdBonusStacks ? ` · Third-place bonus ready: +${r.thirdBonusPct}%` : ''}`),
  );
}

function lastMatchCard(m) {
  if (!m) return null;
  const me = selfOf(m);
  const reward = m.yourReward || {};
  return h('div', { class: 'card tw-last-card' },
    h('div', { class: 'tw-section-head' },
      h('div', {},
        h('h3', {}, `Last battle: ${m.campaign.name} · ${m.campaign.campaign}`),
        h('p', { class: 'small tw-muted', style: { margin: 0 } },
          `${m.winnerLabel === 'Draw' ? 'Draw' : `${m.winnerLabel} won`} · You placed ${m.place ? placeLabel(m.place) : '—'} with ${m.yourTeamLabel || '—'}`),
      ),
      m.place ? h('span', { class: `tw-place-big place-${m.place}` }, placeLabel(m.place)) : null,
    ),
    h('div', { class: 'tw-last-scores small' },
      ...TEAMS.map((t) => h('span', { class: `tw-team-text ${t}` }, `${TEAM_LABEL[t]} ${fmtNum(m.scores[t] || 0)}`))),
    reward.place ? h('p', { class: 'small', style: { marginBottom: 0 } },
      `Reward: ${fmtNum(reward.xp)} Warfront EXP, ${fmtNum(reward.seriesXp)} Season EXP, ${fmtNum(reward.marks)} Warfront Marks${reward.levelExp ? `, ${fmtNum(reward.levelExp)} character EXP` : ''}.${reward.bonusPct ? ` Includes +${reward.bonusPct}% third-place bonus.` : ''}`) : null,
    me ? h('div', { class: 'small tw-muted', style: { marginTop: '3px' } },
      `${me.kills}K ${me.assists}A ${me.deaths}D · Damage ${fmtNum(me.damageDone)} · Healing ${fmtNum(me.healingDone)} · Zeal ${fmtNum(me.battleHigh)}`) : null,
  );
}

function rulesCard(d) {
  const r = d.rules;
  return h('div', { class: 'card tw-rules-card' },
    h('h3', {}, 'How Triad Warfront works'),
    h('p', { class: 'small tw-muted' },
      `${r.teamCount} teams of ${r.teamSize} (${r.matchSize} real players) fight on one rotating campaign. The first team to reach the rating target wins at once. If time runs out, the highest rating wins; a tie is a draw.`),
    h('div', { class: 'tw-rule-grid' },
      h('div', {},
        h('b', {}, 'Muster and respawn'),
        h('p', { class: 'small tw-muted' }, `Fighters prepare in their starting camps for ${secs(r.prepMs)}. Fallen fighters return after ${secs(r.respawnMs)} with full health. All fighters get a ${secs(r.wardMs)} ward that blocks incoming damage when the gates open and when they return.`),
      ),
      h('div', {},
        h('b', {}, 'War Zeal'),
        h('p', { class: 'small tw-muted' }, 'Knockouts and assists build Zeal up to 100. Every 20 Zeal adds 10% damage and healing, up to +50% at Zeal V. Zeal stays with you after a knockout.'),
      ),
      h('div', {},
        h('b', {}, 'Scoring and knockouts'),
        h('p', { class: 'small tw-muted' }, `Each campaign lists its objective rules. A knockout adds ${d.campaign.koPoints} rating to the attacker's team and removes up to ${d.campaign.koPoints} from the fallen fighter's team.`),
      ),
      h('div', {},
        h('b', {}, 'Campaign rotation'),
        h('p', { class: 'small tw-muted' }, `One campaign is active at a time and changes every ${Math.round(r.rotateMs / 3600000)} hours. Each campaign has its own objective and rank values.`),
      ),
    ),
    h('details', { class: 'tw-rules-details' },
      h('summary', {}, 'Rewards, Weather and zone rules'),
      h('div', { class: 'small' },
        h('b', {}, 'Placement rewards'),
        ` — 1st: ${r.rewards.first.xp} Warfront EXP, ${r.rewards.first.seriesXp} Season EXP, ${r.rewards.first.marks} Warfront Marks and ${Math.round(r.rewards.first.pvePct * 100)}% of a level. 2nd: ${r.rewards.second.xp} / ${r.rewards.second.seriesXp} / ${r.rewards.second.marks} and ${Math.round(r.rewards.second.pvePct * 100)}%. 3rd: ${r.rewards.third.xp} / ${r.rewards.third.seriesXp} / ${r.rewards.third.marks} and ${Math.round(r.rewards.third.pvePct * 100)}%.`),
      h('div', { class: 'small' },
        h('b', {}, 'Third-place bonus'),
        ` — After a 3rd place, the next battle pays +${r.rewards.thirdBonusStepPct}% Warfront EXP, Season EXP and Warfront Marks. Each further 3rd place adds another +${r.rewards.thirdBonusStepPct}%, up to +${r.rewards.thirdBonusCapPct}%. A 2nd place keeps the bonus, and a 1st place resets it.`),
      h('div', { class: 'small' },
        h('b', {}, 'Team chat'),
        ' — Team chat allows free text during the muster and battle so your team can plan together. Only fighters on your team can read it. Enemy teams cannot see your team chat.'),
      h('div', { class: 'small' },
        h('b', {}, 'Weather on Snowspine Pass'),
        ' — Snow grants every living fighter a 25-point barrier. Later, auroras make objective work 50% stronger.'),
      h('div', { class: 'small' },
        h('b', {}, 'Zone objectives'),
        ' — Sunken Ruins: hold banners for rating every score tick. Driftrock Isle: work pylons to take control and drain data. Frostfield Basin: break relics to share their data by damage. Highsteppe Grounds: claim oathstones for an instant reward and rating over time. Snowspine Pass: claim crests while weather changes the fight.'),
    ),
  );
}

function campaignRotationCard(d) {
  return h('div', { class: 'card tw-rotation-card' },
    h('h3', {}, 'Campaign rotation'),
    h('p', { class: 'small tw-muted' },
      `One campaign is active at a time. It changes every ${Math.round(d.campaign.rotateMs / 3600000)} hours. Next change in ${fmtWait(d.campaign.rotatesInMs)}.`),
    h('div', { class: 'tw-campaign-list' },
      ...d.campaigns.map((c) => h('div', { class: `tw-campaign-item ${c.active ? 'active' : ''}` },
        h('div', { class: 'tw-campaign-item-head' },
          h('b', {}, `${c.order}. ${c.name} · ${c.campaign}`),
          c.active ? h('span', { class: 'tw-tag active' }, 'Active') : null,
        ),
        h('div', { class: 'small tw-muted' }, c.desc),
        h('div', { class: 'tw-chip-row' },
          h('span', { class: 'tw-chip' }, KIND_LABEL[c.kind] || c.kind),
          h('span', { class: 'tw-chip' }, `Target ${fmtNum(c.threshold)}`),
          h('span', { class: 'tw-chip' }, `Knockout ${c.koPoints}`),
        ),
      )),
    ),
  );
}

function leaderboardCard(d) {
  return h('div', { class: 'card tw-board-card' },
    h('h3', {}, 'Warfront leaderboard'),
    d.leaderboard.length
      ? h('div', { class: 'table-wrap' },
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {},
            h('th', {}, '#'), h('th', {}, 'Player'), h('th', { class: 'num' }, '1st'),
            h('th', { class: 'num' }, '2nd'), h('th', { class: 'num' }, '3rd'),
            h('th', { class: 'num' }, 'Played'), h('th', { class: 'num' }, 'Marks'))),
          h('tbody', {}, ...d.leaderboard.map((p) => h('tr', {},
            h('td', {}, fmtNum(p.place)),
            h('td', {}, p.username),
            h('td', { class: 'num' }, fmtNum(p.firsts)),
            h('td', { class: 'num' }, fmtNum(p.seconds)),
            h('td', { class: 'num' }, fmtNum(p.thirds)),
            h('td', { class: 'num' }, fmtNum(p.played)),
            h('td', { class: 'num' }, fmtNum(p.marks))))),
        ))
      : h('p', { class: 'small tw-muted' }, 'No finished battles yet. Be the first to lead a banner to victory.'),
  );
}

function recentCard(d) {
  if (!d.recent.length) return null;
  return h('div', { class: 'card tw-recent-card' },
    h('h3', {}, 'Your recent battles'),
    h('div', { class: 'table-wrap' },
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'When'), h('th', {}, 'Campaign'), h('th', {}, 'Team'),
          h('th', {}, 'Place'), h('th', { class: 'num' }, 'K / A / D'), h('th', {}, 'Reward'))),
        h('tbody', {}, ...d.recent.map((x) => h('tr', {},
          h('td', { class: 'small tw-muted' }, new Date(x.finished).toLocaleString()),
          h('td', {}, `${x.campaignName} · ${x.campaignMode}`),
          h('td', {}, x.yourTeamLabel || '—'),
          h('td', { class: x.place === 1 ? 'tw-good' : 'tw-muted' }, placeLabel(x.place)),
          h('td', { class: 'num' }, `${x.kills} / ${x.assists} / ${x.deaths}`),
          h('td', { class: 'small' }, `${fmtNum(x.rewards.xp || 0)} EXP · ${fmtNum(x.rewards.marks || 0)} Marks`),
        ))),
      ),
    ),
  );
}

function draw(root, d, ctx) {
  stopPoll();
  clear(root);
  const m = d.match;
  if (m) {
    if (chatMatchId !== m.id) { chatMatchId = m.id; chatDraft = ''; }
  } else {
    chatMatchId = 0;
    chatDraft = '';
  }
  const content = m
    ? [
      matchCard(d, m, root, ctx),
      h('div', { class: 'tw-lower-grid' }, campaignNowCard(d), campaignRotationCard(d)),
      h('div', { class: 'tw-lower-grid' }, recordCard(d), rulesCard(d)),
      h('div', { class: 'tw-lower-grid' }, leaderboardCard(d), recentCard(d)),
    ]
    : [
      queueCard(d, root, ctx),
      lastMatchCard(d.lastMatch),
      h('div', { class: 'tw-lower-grid' }, campaignNowCard(d), recordCard(d)),
      h('div', { class: 'tw-lower-grid' }, rulesCard(d), campaignRotationCard(d)),
      h('div', { class: 'tw-lower-grid' }, leaderboardCard(d), recentCard(d)),
    ];

  root.append(h('div', { class: 'tw-page' },
    h('div', { class: 'tw-head' },
      h('div', {},
        h('h2', {}, 'Triad Warfront'),
        h('p', { class: 'small tw-muted' }, 'Three teams of 24 clash across rotating campaigns. Capture objectives, build War Zeal and outscore both rival banners in a 20-minute battle.'),
      ),
      h('div', { class: 'tw-head-badges' },
        h('span', { class: 'tw-chip' }, `Level ${d.rules.minLevel}+`),
        h('span', { class: 'tw-chip' }, `${d.rules.teamCount} x ${d.rules.teamSize} real players`),
        h('span', { class: 'tw-chip' }, `${d.campaign.name}`),
      ),
    ),
    ...content.filter(Boolean),
  ));

  if (needsPoll(d)) startPoll(root, ctx);
}
