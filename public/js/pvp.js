// PvP Battlefield: fixed-stat 3v3 team battles with queue, round actions,
// a small separate reward track and a local leaderboard.
import { api } from './api.js';
import { h, clear, bar, fmtNum, timeLeft, toast } from './ui.js';
import { renderVanguard } from './vanguard.js';
import { renderTriad } from './triad.js';

let poll = null;
let busy = false;
let pvpTab = 'battlefield';

function stopPoll() {
  if (poll) { clearInterval(poll); poll = null; }
}

async function refresh(root, ctx) {
  try {
    const d = await api('/api/pvp');
    clear(root);
    draw(root, d, ctx);
  } catch { /* keep the current view */ }
}

function startPoll(root, ctx) {
  stopPoll();
  poll = setInterval(async () => {
    if (!document.body.contains(root)) { stopPoll(); return; }
    if (busy) return;
    await refresh(root, ctx);
  }, 1200);
}

async function post(root, ctx, path, body) {
  if (busy) return;
  busy = true;
  try {
    const r = await api(path, body);
    if (r.text) toast(r.text, 'good');
    if (r.state) ctx.setState(r.state);
    else await refresh(root, ctx);
  } catch (err) {
    toast(err.message, 'error');
  }
  busy = false;
}

function fighterCard(p) {
  const cls = ['pvp-fighter', p.team, p.you ? 'you' : '', p.alive ? '' : 'dead', p.acted && p.alive ? 'acted' : ''].filter(Boolean).join(' ');
  return h('div', { class: cls, title: p.username },
    h('div', { class: 'pvp-fighter-top' },
      h('span', { class: 'pvp-name' }, p.username),
      h('span', { class: 'pvp-tags' },
        p.you ? h('span', { class: 'pvp-tag you' }, 'You') : null,
        p.focused ? h('span', { class: 'pvp-tag focus' }, 'Focus') : null,
        p.acted && p.alive ? h('span', { class: 'pvp-tag locked' }, 'Locked') : null,
      ),
    ),
    h('div', { class: 'pvp-hp-row' },
      h('span', {}, p.alive ? `${fmtNum(p.hp)} / ${fmtNum(p.maxHp)} HP` : 'Knocked out'),
      h('span', { class: 'pvp-dmg' }, `Damage ${fmtNum(p.damageDone || 0)}`),
    ),
    bar(p.hp, p.maxHp, p.team === 'dawn' ? 'exp' : 'boss'),
  );
}

function teamColumn(name, team, parts) {
  return h('div', { class: `pvp-team ${team}` },
    h('div', { class: 'pvp-team-head' },
      h('b', {}, `${name} team`),
      h('span', { class: 'small muted' }, `${parts.filter((p) => p.alive).length}/${parts.length} standing`),
    ),
    ...parts.map(fighterCard),
  );
}

function draw(root, d, ctx) {
  const m = d.match;
  const r = d.record;
  const queueCard = m ? null : d.queued
    ? h('div', { class: 'card pvp-queue-card' },
      h('h3', {}, 'In the PvP queue'),
      h('p', { class: 'small' }, `Position ${d.queue.position} of ${d.queue.count}. Waiting ${timeLeft(d.queue.waited)}. `,
        d.queue.needed > 0
          ? `Need ${d.queue.needed} more real player${d.queue.needed === 1 ? '' : 's'} for a 3v3 match.`
          : 'Match is starting.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => post(root, ctx, '/api/pvp/queue/leave', {}) }, 'Leave queue'),
      ),
    )
    : h('div', { class: 'card pvp-queue-card' },
      h('h3', {}, 'Join the battlefield'),
      h('p', { class: 'small muted' }, 'Queue with other players. Teams are 3v3 with real players only. A match starts when 6 players are ready. All fighters use fixed stats.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn gold', disabled: busy, onclick: () => post(root, ctx, '/api/pvp/queue/join', {}) }, 'Join queue'),
      ),
    );

  const matchCard = m ? h('div', { class: `card pvp-match-card ${m.status === 'done' ? 'done' : ''}` },
    h('div', { class: 'pvp-match-head' },
      h('div', {},
        h('h3', {}, `Battlefield #${m.id}`),
        h('span', { class: 'small muted' }, m.status === 'open'
          ? `Round ${m.round} of ${m.maxRounds}${m.roundEnds ? ` · round closes in ${timeLeft(m.roundEnds - Date.now())}` : ''}`
          : `Finished · ${m.winnerLabel === 'Draw' ? 'Draw' : `${m.winnerLabel} wins`}`),
      ),
      m.status === 'open' && m.myTeam
        ? h('span', { class: `pvp-side-pill ${m.myTeam}` }, `You fight for ${m.myTeam === 'dawn' ? 'Dawn' : 'Dusk'}`)
        : h('span', { class: `pvp-side-pill ${m.winner === 'draw' ? 'draw' : (m.winner || '')}` }, m.winnerLabel || 'Open'),
    ),
    h('div', { class: 'pvp-teams' },
      teamColumn('Dawn', 'dawn', m.teams.dawn),
      teamColumn('Dusk', 'dusk', m.teams.dusk),
    ),
    m.status === 'open' ? h('div', { class: 'pvp-actions' },
      h('div', { class: 'pvp-actions-title' }, m.canAct ? 'Choose your action this round' : (m.youAlive ? 'Action locked in. Waiting for the round to resolve.' : 'You are knocked out. Watching the rest of the match.')),
      m.canAct ? h('div', { class: 'btn-row pvp-action-btns' },
        ...d.rules.actions.map((a) => h('button', {
          class: `btn ${a.id === 'strike' ? 'gold' : ''}`,
          title: a.desc,
          disabled: busy,
          onclick: () => post(root, ctx, '/api/pvp/action', { matchId: m.id, action: a.id }),
        }, a.name)),
      ) : null,
    ) : null,
    m.reward ? h('p', { class: 'pvp-reward-line' }, m.reward.capped
      ? `Daily PvP reward limit reached (${d.rewards.dailyCap} matches).`
      : `Match reward: ${fmtNum(m.reward.crowns)} Crowns and ${fmtNum(m.reward.marks)} PvP Mark${m.reward.marks === 1 ? '' : 's'}.`) : null,
    h('div', { class: 'pvp-log' },
      h('div', { class: 'pvp-log-title' }, 'Battle log'),
      ...m.log.map((line) => h('p', {}, line)),
    ),
  ) : null;

  root.append(
    h('div', { class: 'pvp-page' },
      h('h2', {}, 'PvP Battlefield'),
      h('p', { class: 'small muted' }, d.rules.note),
      h('div', { class: 'pvp-summary' },
        h('div', { class: 'card pvp-record-card' },
          h('div', { class: 'pvp-stat-row' },
            h('div', {}, h('span', { class: 'muted small' }, 'Record'), h('b', {}, `${fmtNum(r.wins)}W ${fmtNum(r.losses)}L ${fmtNum(r.draws)}D`)),
            h('div', {}, h('span', { class: 'muted small' }, 'PvP Marks'), h('b', {}, fmtNum(r.marks))),
            h('div', {}, h('span', { class: 'muted small' }, 'Daily rewards'), h('b', {}, `${fmtNum(d.rewards.dailyUsed)} / ${fmtNum(d.rewards.dailyCap)}`)),
          ),
          h('p', { class: 'small muted', style: { marginTop: '6px' } },
            `Win: ${d.rewards.win.crowns} Crowns + ${d.rewards.win.marks} Marks. Loss: ${d.rewards.loss.crowns} Crowns + ${d.rewards.loss.marks} Mark. Draw: ${d.rewards.draw.crowns} Crowns + ${d.rewards.draw.marks} Mark. The first ${d.rewards.dailyCap} completed matches each UTC day pay rewards.`),
        ),
        h('div', { class: 'card pvp-rules-card' },
          h('div', { class: 'pvp-card-title' }, 'Fixed-stat rules'),
          ...d.rules.actions.map((a) => h('div', { class: 'pvp-rule-line' },
            h('b', {}, a.name), h('span', { class: 'small muted' }, ` ${a.desc}`))),
        ),
      ),
      d.lastResult && !m ? h('div', { class: 'pvp-last-result small' },
        `Last match #${d.lastResult.matchId}: ${d.lastResult.result || 'finished'}.`,
        d.lastResult.capped ? ' Daily reward limit reached.' : ` +${fmtNum(d.lastResult.crowns || 0)} Crowns, +${fmtNum(d.lastResult.marks || 0)} PvP Marks.`,
      ) : null,
      matchCard,
      queueCard,
      h('div', { class: 'pvp-lower' },
        h('div', { class: 'card' },
          h('h3', {}, 'PvP leaderboard'),
          d.leaderboard.length
            ? h('div', { class: 'table-wrap' },
              h('table', { class: 'table' },
                h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', { class: 'num' }, 'W'), h('th', { class: 'num' }, 'L'), h('th', { class: 'num' }, 'D'), h('th', { class: 'num' }, 'Marks'))),
                h('tbody', {}, ...d.leaderboard.map((p, i) => h('tr', {},
                  h('td', {}, `${i + 1}. ${p.username}`),
                  h('td', { class: 'num' }, fmtNum(p.wins)),
                  h('td', { class: 'num' }, fmtNum(p.losses)),
                  h('td', { class: 'num' }, fmtNum(p.draws)),
                  h('td', { class: 'num' }, fmtNum(p.marks)),
                ))),
              )) : h('p', { class: 'small muted' }, 'No ranked fighters yet. Be the first to finish a match.'),
        ),
        h('div', { class: 'card' },
          h('h3', {}, 'Your recent matches'),
          d.recent.length
            ? h('div', { class: 'table-wrap' },
              h('table', { class: 'table' },
                h('thead', {}, h('tr', {}, h('th', {}, 'Match'), h('th', {}, 'Team'), h('th', {}, 'Result'), h('th', { class: 'num' }, 'Rounds'))),
                h('tbody', {}, ...d.recent.map((x) => h('tr', {},
                  h('td', {}, `#${x.id} ${x.winnerLabel ? `· ${x.winnerLabel}` : ''}`),
                  h('td', {}, x.myTeamLabel || '—'),
                  h('td', { class: x.result === 'win' ? 'green' : (x.result === 'loss' ? 'red' : 'muted') }, x.result === 'win' ? 'Win' : (x.result === 'loss' ? 'Loss' : 'Draw')),
                  h('td', { class: 'num' }, fmtNum(x.rounds)),
                ))),
              )) : h('p', { class: 'small muted' }, 'You have not finished a PvP match yet.'),
        ),
      ),
    ),
  );
}

async function renderBattlefield(root, ctx) {
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading PvP Battlefield…'));
  let data;
  try { data = await api('/api/pvp'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  if (!root.isConnected) return;
  clear(root);
  draw(root, data, ctx);
  startPoll(root, ctx);
}

export async function renderPvp(root, ctx) {
  stopPoll();
  const tabs = [
    { id: 'battlefield', label: 'PvP Battlefield' },
    { id: 'vanguard', label: 'Crystal Vanguard' },
    { id: 'triad', label: 'Triad Warfront' },
  ];
  const mount = () => {
    clear(root);
    const tabBar = h('div', { class: 'tabs' },
      ...tabs.map((t) => h('button', {
        class: pvpTab === t.id ? 'on' : '',
        onclick: () => {
          if (pvpTab === t.id) return;
          pvpTab = t.id;
          stopPoll();
          mount();
        },
      }, t.label)),
    );
    const body = h('div', { class: 'pvp-tab-body' });
    root.append(tabBar, body);
    if (pvpTab === 'vanguard') renderVanguard(body, ctx);
    else if (pvpTab === 'triad') renderTriad(body, ctx);
    else renderBattlefield(body, ctx);
  };
  mount();
}
