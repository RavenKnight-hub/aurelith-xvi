// Mount racing: six players queue for a course, then race together. Each
// racer posts a best time for the course and wins Crowns and a chance at Gil.
import { api } from './api.js';
import { h, clear, toast, fmtNum, timeLeft } from './ui.js';

let busy = false;
let raceTimer = null;
let poll = null;
let chosenMount = null;
let viewSig = '';

const MOUNT_ICON_RULES = [
  [/bahamut/i, '🐉'],
  [/treant/i, '🌳'],
  [/goblin/i, '👺'],
  [/sunken knight/i, '🛡️'],
  [/frost giant/i, '❄️'],
  [/storm-eye/i, '⚡'],
  [/bandit lord/i, '🗡️'],
  [/bog queen/i, '🐸'],
  [/cinder titan|lord of ash|emberforge/i, '🔥'],
  [/abyss sovereign/i, '🐙'],
  [/celestial arbiter|arbiter/i, '🦅'],
  [/meadow warden/i, '🦌'],
  [/owl/i, '🦉'],
  [/roc|griffin|hippogryph|falcon|raptor/i, '🦅'],
  [/prismatic wyrm|elder drake|wardrake|drake|wyrm|dragon|wyvern|serpent|devourer|endless one/i, '🐉'],
  [/skywhale|whale/i, '🐋'],
  [/cloudray|skyfin|ray/i, '🐠'],
  [/tortoise/i, '🐢'],
  [/crab/i, '🦀'],
  [/automaton/i, '🤖'],
  [/golem|colossus/i, '🗿'],
  [/skiff/i, '🚤'],
  [/dreadnought/i, '🚢'],
  [/direwolf|wolf|\bhound\b/i, '🐺'],
  [/\blion\b/i, '🦁'],
  [/panther|prowler/i, '🐆'],
  [/bear/i, '🐻'],
  [/fox/i, '🦊'],
  [/longneck/i, '🦕'],
  [/tunneler|badger/i, '🦡'],
  [/carbuncle/i, '🐿️'],
  [/stag/i, '🦌'],
  [/\bram\b/i, '🐏'],
  [/boar/i, '🐗'],
  [/behemoth/i, '🦏'],
  [/charger|strider|runewalker/i, '🐎'],
];

function mountIcon(key, name) {
  if (key === 'mount_bahamut' || /bahamut/i.test(name || '')) return '🐉';
  for (const [re, icon] of MOUNT_ICON_RULES) {
    if (re.test(name || '')) return icon;
  }
  return '🐾';
}

function mountEmblem(key, name, color, extraClass = '') {
  return h('span', {
    class: `race-mount-emblem${extraClass ? ` ${extraClass}` : ''}`,
    style: { borderColor: color || '' },
    'aria-hidden': 'true',
    title: name || '',
  }, mountIcon(key, name));
}

function stopTimer() {
  if (raceTimer) { clearInterval(raceTimer); raceTimer = null; }
}

function stopPoll() {
  if (poll) { clearInterval(poll); poll = null; }
}

function signature(d) {
  return JSON.stringify({
    q: [d.queue.queued, d.queue.courseId, d.queue.count, d.queue.entries.map((e) => `${e.username}:${e.courseId}:${e.mountKey}`)],
    race: d.race ? [d.race.id, d.race.status] : null,
    last: d.lastRace ? d.lastRace.id : null,
    mounts: (d.mounts || []).map((m) => m.key).join(','),
    activeMount: d.activeMount || null,
    courses: (d.courses || []).map((c) => [c.id, c.unlocked, c.queued, c.best ? c.best.bestMs : 0]),
    history: (d.history || []).map((x) => `${x.finished}:${x.courseId}`).join(','),
    gold: d.gold,
    gil: d.gil,
  });
}

function needsPoll(d) {
  return !!d.queue.queued || !!d.race || (d.queue.entries && d.queue.entries.length > 0);
}

async function refresh(root, ctx) {
  if (busy) return;
  if (!document.body.contains(root)) { stopPoll(); stopTimer(); return; }
  try {
    const d = await api('/api/racing');
    if (!document.body.contains(root)) return;
    if (signature(d) !== viewSig) draw(root, d, ctx);
  } catch { /* keep the current view */ }
}

function startPoll(root, ctx) {
  stopPoll();
  poll = setInterval(() => {
    if (!document.body.contains(root)) { stopPoll(); return; }
    refresh(root, ctx);
  }, 1200);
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

export async function renderRacing(root, ctx) {
  stopTimer();
  stopPoll();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading race courses…'));
  let data;
  try { data = await api('/api/racing'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  if (!data.mounts.some((m) => m.key === chosenMount)) {
    chosenMount = data.activeMount && data.mounts.some((m) => m.key === data.activeMount)
      ? data.activeMount : (data.mounts[0] ? data.mounts[0].key : null);
  }
  draw(root, data, ctx);
}

function queueRow(e) {
  return h('div', { class: `race-queue-row${e.you ? ' is-you' : ''}` },
    mountEmblem(e.mountKey, e.mountName, e.rarityColor),
    h('span', { class: 'race-queue-name' }, e.you ? `${e.username} (You)` : e.username),
    h('span', { class: 'small muted race-queue-mount' }, e.mountName),
  );
}

function racerLane(p, index) {
  return h('div', { class: `race-lane${p.you ? ' is-you' : ''}` },
    h('div', { class: 'race-lane-info' },
      h('span', { class: 'race-lane-name' }, p.you ? `${p.username} (You)` : p.username),
      h('span', { class: 'race-lane-mount' }, `${p.mountName} · +${p.speedPct}% pace`),
    ),
    h('div', { class: 'race-lane-track' },
      h('div', { class: 'race-lane-fill', id: `raceFill-${p.id}` }),
      h('div', { class: 'race-runner', id: `raceRunner-${p.id}`, title: p.mountName, style: { borderColor: p.rarityColor || '' } },
        h('span', { 'aria-hidden': 'true' }, mountIcon(p.mountKey, p.mountName)),
      ),
      h('div', { class: 'race-finish-line', 'aria-hidden': 'true' }),
    ),
    h('div', { class: 'race-lane-place' }, `Lane ${index + 1}`),
  );
}

function resultsCard(last) {
  const you = last.participants.find((p) => p.you);
  return h('div', { class: 'card race-results' },
    h('h3', {}, `Latest race results: ${last.courseName}`),
    h('div', { class: 'race-results-table table-wrap' },
      h('table', { class: 'table dx-table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Place'), h('th', {}, 'Racer'), h('th', {}, 'Mount'), h('th', {}, 'Time'), h('th', {}, 'Rank'),
        )),
        h('tbody', {}, ...last.participants.map((p) => h('tr', { class: p.you ? 'race-result-you' : '' },
          h('td', {}, `#${fmtNum(p.placement)}`),
          h('td', {}, h('span', { class: 'race-result-racer' },
            mountEmblem(p.mountKey, p.mountName, p.rarityColor, 'race-mount-emblem-sm'),
            h('span', {}, p.you ? `${p.username} (You)` : p.username))),
          h('td', {}, p.mountName),
          h('td', {}, `${(p.finishMs / 1000).toFixed(2)}s`),
          h('td', {}, p.rank),
        ))),
      ),
    ),
    you ? h('p', { class: 'small', style: { marginTop: '8px', marginBottom: 0 } },
      `${you.placement === 1 ? 'You won the race!' : `You finished ${you.placement} of ${last.participants.length}.`} Rank ${you.rank} · ${(you.finishMs / 1000).toFixed(2)}s · Prize: ${fmtNum(you.rewardGold)} Crowns${you.rewardGil ? ` and ${fmtNum(you.rewardGil)} Gil` : ''}.`,
    ) : null,
  );
}

function draw(root, data, ctx) {
  stopTimer();
  stopPoll();
  clear(root);
  viewSig = signature(data);

  const q = data.queue;
  const race = data.race;
  const last = data.lastRace;
  const active = !!race;

  const mountSel = h('select', {
    id: 'raceMountSel', 'aria-label': 'Race mount',
    disabled: active || q.queued,
    onchange: (e) => { chosenMount = e.target.value; },
  }, ...(data.mounts.length
    ? data.mounts.map((m) => h('option', { value: m.key, selected: m.key === chosenMount }, `${m.name} · ${m.rarityName} · +${m.speedPct}% pace`))
    : [h('option', { value: '' }, 'No mounts owned')]));

  const mountList = data.mounts.length
    ? h('div', { class: 'race-mounts' }, ...data.mounts.map((m) => h('div', {
      class: `race-mount ${m.active ? 'active' : ''}`, style: { borderColor: m.rarityColor || '' },
    },
      mountEmblem(m.key, m.name, m.rarityColor, 'race-mount-emblem-sm'),
      h('b', { style: { color: m.rarityColor || '' } }, m.name),
      h('span', { class: 'small muted' }, `${m.rarityName} · +${m.speedPct}% pace${m.active ? ' · active mount' : ''}`),
      h('span', { class: 'small muted' }, m.effectText),
    )))
    : h('p', { class: 'small muted' }, 'You do not own a mount yet. Open the Mounts page to find or summon one.');

  const courseQueueRows = q.queued ? q.entries.filter((e) => e.courseId === q.courseId) : [];
  const queueCard = q.queued
    ? h('div', { class: 'card race-queue-card' },
      h('h3', {}, `In the ${q.courseName} queue`),
      h('p', { class: 'small' }, `Position ${q.position} of ${q.count}. Waiting ${timeLeft(q.waited)}. `,
        q.needed > 0
          ? `Need ${q.needed} more player${q.needed === 1 ? '' : 's'} for a ${q.matchSize}-player race (${q.count}/${q.matchSize}).`
          : 'The queue is full. The race is starting…'),
      courseQueueRows.length
        ? h('div', { class: 'race-queue-list' }, ...courseQueueRows.map(queueRow))
        : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: busy, onclick: () => post(root, ctx, '/api/racing/queue/leave', {}) }, 'Leave queue (refund entry fee)'),
      ),
    )
    : h('div', { class: 'card race-queue-card' },
      h('h3', {}, 'Race queue'),
      h('p', { class: 'small muted' }, data.rules && data.rules.note ? data.rules.note : 'Six real players queue for a course. When the queue is full, all six race at once.'),
      q.entries.length
        ? h('div', {},
          h('div', { class: 'race-queue-title small' }, 'Players waiting now'),
          h('div', { class: 'race-queue-list' }, ...q.entries.slice(0, 12).map(queueRow)),
        )
        : null,
      h('p', { class: 'small', style: { marginBottom: 0 } },
        `Pick a course below and join its queue. You need ${q.matchSize} players for a race. Your entry fee is held while you wait and returned if you leave the queue.`),
    );

  const raceCard = race
    ? h('div', { class: 'card race-active' },
      h('div', { class: 'race-active-head' },
        h('div', {},
          h('h3', {}, `Race #${race.id}: ${race.courseName}`),
          h('p', { class: 'small muted', style: { margin: 0 } },
            `${race.participants.length} racers · You ride ${(race.participants.find((p) => p.you) || {}).mountName || 'your mount'} · Entry fee ${fmtNum(race.entryFee)} Crowns`),
        ),
        h('span', { class: 'race-clock', id: 'raceClock' }, race.remainingMs > 0 ? `${(race.remainingMs / 1000).toFixed(1)}s` : 'Race finished!'),
      ),
      h('div', { class: 'race-lanes' }, ...race.participants.map((p, i) => racerLane(p, i))),
      h('p', { class: 'small muted', style: { marginTop: '8px', marginBottom: 0 } }, 'All six racers finish when the course timer ends. Results and prizes are given at the finish.'),
    )
    : null;

  const lastCard = !active && last ? resultsCard(last) : null;

  const courses = h('div', { class: 'race-courses' }, ...data.courses.map((c) => {
    const joinLabel = !c.unlocked
      ? `Needs level ${c.reqLevel}`
      : active ? 'Race in progress'
        : q.queued ? (q.courseId === c.id ? `Queued (${q.count}/${q.matchSize})` : 'Finish or leave your queue')
          : !data.mounts.length ? 'Need a mount'
            : `Join queue · ${fmtNum(c.entryFee)} Crowns`;
    return h('div', {
      class: `card race-course ${c.unlocked ? '' : 'locked'}`,
    },
      h('div', { class: 'race-course-head' },
        h('div', {},
          h('b', {}, c.name),
          h('div', { class: 'small muted' }, `${c.areaName} · level ${c.reqLevel}+`),
        ),
        h('span', { class: 'tag' }, c.best ? `Best ${(c.best.bestMs / 1000).toFixed(2)}s` : 'No best'),
      ),
      h('p', { class: 'small muted', style: { margin: '5px 0' } }, c.desc),
      h('div', { class: 'race-meta small' },
        h('span', {}, `Entry ${fmtNum(c.entryFee)} Crowns`),
        h('span', {}, `Prize up to ${fmtNum(c.prize)} Crowns`),
        h('span', {}, `Course time ${(c.durationMs / 1000).toFixed(c.durationMs < 1000 ? 2 : 0)}s`),
        h('span', { class: c.queued > 0 ? 'race-queue-count' : '' }, `Queue ${fmtNum(c.queued)}/${fmtNum(c.raceSize)}`),
      ),
      c.best
        ? h('p', { class: 'small muted', style: { marginTop: '4px' } }, `Personal best: ${(c.best.bestMs / 1000).toFixed(2)}s · score ${fmtNum(c.best.bestScore)} · ${c.best.mountName}`)
        : null,
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', {
          class: 'btn gold',
          disabled: busy || !!active || q.queued || !c.unlocked || !data.mounts.length,
          onclick: () => post(root, ctx, '/api/racing/queue/join', { courseId: c.id, mountKey: chosenMount || '' }),
        }, joinLabel),
      ),
    );
  }));

  const history = data.history.length
    ? h('div', { class: 'panel', style: { marginTop: '12px' } },
      h('h3', {}, 'Recent races'),
      h('div', { class: 'race-history' }, ...data.history.map((r) => h('div', { class: 'race-history-row' },
        h('span', {}, `${r.courseName} · ${r.mountName}`),
        h('span', { class: 'muted small' }, `${r.placement ? `#${r.placement} · ` : ''}${(r.finishMs / 1000).toFixed(2)}s · rank ${r.rank} · +${fmtNum(r.rewardGold)} Crowns${r.rewardGil ? ` · +${fmtNum(r.rewardGil)} Gil` : ''}`),
      ))),
    )
    : null;

  root.append(h('div', { class: 'race-page' },
    h('div', { class: 'race-head' },
      h('div', {},
        h('h2', {}, 'Mount Racing'),
        h('p', { class: 'small muted' }, 'Pick a mount, join a course queue, and wait for six players. When the queue is full, all six race together. Faster, rarer mounts post better times.'),
      ),
      h('div', { class: 'race-purse' },
        h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Crowns'), h('b', {}, fmtNum(data.gold))),
        h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Gil'), h('b', {}, fmtNum(data.gil))),
      ),
    ),
    queueCard,
    raceCard,
    lastCard,
    data.mounts.length
      ? h('div', { class: 'panel', style: { marginBottom: '12px' } },
        h('h3', {}, 'Choose your mount'),
        h('label', { class: 'field' }, h('span', {}, 'Race mount'), mountSel),
        mountList,
      )
      : h('div', { class: 'panel', style: { marginBottom: '12px' } },
        h('h3', {}, 'Choose your mount'),
        mountList,
        h('div', { class: 'btn-row', style: { marginTop: '8px' } },
          h('button', { class: 'btn gold', onclick: () => ctx.go('mounts') }, 'Open Mounts'),
        ),
      ),
    h('h3', { style: { marginTop: '14px' } }, 'Race courses'),
    courses,
    history,
  ));

  if (race) startClock(root, data, ctx, race);
  if (needsPoll(data)) startPoll(root, ctx);
}

function startClock(root, data, ctx, race) {
  const leftAtStart = Math.max(0, race.remainingMs || 0);
  const endsAt = Date.now() + leftAtStart;
  let ended = false;
  const clock = () => {
    if (!document.body.contains(root)) { stopTimer(); return; }
    const clockEl = root.querySelector('#raceClock');
    const left = endsAt - Date.now();
    const elapsed = Math.max(0, race.duration - left);
    for (const p of race.participants) {
      const runner = root.querySelector(`#raceRunner-${p.id}`);
      const fill = root.querySelector(`#raceFill-${p.id}`);
      const pct = Math.max(0, Math.min(1, elapsed / Math.max(1, p.finishMs || race.duration)));
      if (runner) {
        runner.style.left = `${pct * 100}%`;
        runner.style.transform = `translate(-${pct * 100}%, -50%)`;
        runner.classList.toggle('is-riding', left > 0 && pct < 1);
        runner.classList.toggle('is-done', pct >= 1);
      }
      if (fill) fill.style.width = `${pct * 100}%`;
    }
    if (left > 0) {
      if (clockEl) clockEl.textContent = `${(left / 1000).toFixed(1)}s`;
    } else {
      if (clockEl) clockEl.textContent = 'Race finished!';
      stopTimer();
      if (!ended) {
        ended = true;
        refresh(root, ctx);
      }
    }
  };
  clock();
  raceTimer = setInterval(clock, 60);
}
