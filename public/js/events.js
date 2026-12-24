// Seasonal events and fashion contests: timed festival tasks, community
// voting on outfits and cosmetic rewards.
import { api } from './api.js';
import { h, clear, fmtNum, timeLeft, toast } from './ui.js';

let timer = null;
let busy = false;

function stopTimer() {
  if (timer) { clearInterval(timer); timer = null; }
}

async function post(root, ctx, path, body) {
  if (busy) return;
  busy = true;
  try {
    const r = await api(path, body);
    if (r.text) toast(r.text, 'good');
    if (r.state) ctx.setState(r.state);
    else {
      const d = await api('/api/events');
      clear(root);
      draw(root, d, ctx);
    }
  } catch (err) {
    toast(err.message, 'error');
  }
  busy = false;
}

function lookChips(look) {
  return h('div', { class: 'evt-look' }, ...(look || []).map((l) => h('span', {
    class: `evt-look-chip ${l.glamour ? 'glamour' : ''}`,
    title: l.glamour ? 'Wardrobe look' : 'Equipped gear',
  }, `${l.slotLabel || l.slot}: ${l.name}`)));
}

function tokenLeft(ms) {
  if (ms <= 0) return 'now';
  const d = Math.floor(ms / 86400000);
  if (!d) return timeLeft(ms);
  const hh = Math.floor((ms % 86400000) / 3600000);
  const mm = Math.floor((ms % 3600000) / 60000);
  return `${d}d ${hh}h ${mm}m`;
}

function tokenCard(t) {
  if (!t) return null;
  return h('div', { class: 'card evt-token-card' },
    h('div', { class: 'evt-section-head' },
      h('div', {},
        h('h3', {}, 'Monthly Token Chest'),
        h('p', { class: 'small muted' }, 'Tokens are rare monster drops. At the start of each month (00:00 UTC) your Tokens open one treasure chest automatically. More Tokens give a better chest, from Common to Mystic.'),
      ),
      h('div', { class: 'evt-timer' }, h('span', { class: 'small muted' }, 'Chest opens in '), h('b', { id: 'evtTokenReset' }, tokenLeft(t.nextResetAt - Date.now()))),
    ),
    h('div', { class: 'evt-reward-box' },
      h('div', {},
        h('b', {}, `${fmtNum(t.count)} Token${t.count === 1 ? '' : 's'} this month`),
        h('div', { class: 'small muted' }, t.currentTier ? `Current chest: ${t.currentTier}` : 'Collect at least 1 Token before the month ends to get a chest.'),
      ),
    ),
    t.lastChest ? h('div', { class: 'evt-token-last' },
      h('b', {}, `Last chest (${t.lastChest.monthName}): ${t.lastChest.rarity} Token Chest from ${fmtNum(t.lastChest.tokens)} Token${t.lastChest.tokens === 1 ? '' : 's'}`),
      h('div', { class: 'small muted' }, `Rewards: ${t.lastChest.rewards}`),
    ) : null,
    h('div', { class: 'table-wrap' },
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Chest'), h('th', {}, 'Tokens needed'), h('th', {}, 'Rewards when it opens'))),
        h('tbody', {}, ...t.tiers.map((tier) => h('tr', { class: tier.current ? 'evt-token-row current' : 'evt-token-row' },
          h('td', {}, h('b', {}, tier.name)),
          h('td', {}, tier.range),
          h('td', { class: 'small' }, tier.rewards),
        ))),
      ),
    ),
  );
}

function draw(root, d, ctx, tokens) {
  const ev = d.event;
  const c = d.contest;
  const timerEl = h('b', { id: 'evtEnds' }, timeLeft(ev.ends - Date.now()));
  const titleInput = h('input', { type: 'text', maxlength: '40', placeholder: 'Contest title', 'aria-label': 'Fashion contest title' });
  const noteInput = h('input', { type: 'text', maxlength: '120', placeholder: 'Short note (optional)', 'aria-label': 'Fashion contest note' });
  const enterBtn = h('button', {
    class: 'btn gold', disabled: busy,
    onclick: () => post(root, ctx, '/api/events/fashion/enter', { title: titleInput.value, note: noteInput.value }),
  }, c.myEntry ? 'Update entry' : 'Enter contest');

  const myEntry = c.myEntry;
  const entries = c.entries;
  const canEdit = !myEntry || myEntry.votes === 0;

  const entryCard = (e) => h('div', { class: `evt-entry ${e.mine ? 'mine' : ''}` },
    h('div', { class: 'evt-entry-head' },
      h('div', {},
        h('b', {}, e.title),
        h('span', { class: 'muted small' }, ` by ${e.username}`),
        e.mine ? h('span', { class: 'evt-badge' }, 'Your entry') : null,
      ),
      h('span', { class: 'evt-votes' }, `${fmtNum(e.votes)} vote${e.votes === 1 ? '' : 's'}`),
    ),
    e.note ? h('p', { class: 'small muted' }, e.note) : null,
    lookChips(e.look),
    h('div', { class: 'btn-row', style: { marginTop: '7px' } },
      e.mine ? null : (e.canVote
        ? h('button', { class: 'btn sm', disabled: busy, onclick: () => post(root, ctx, '/api/events/fashion/vote', { entryId: e.id }) }, 'Vote')
        : h('span', { class: 'small muted' }, c.votedEntryId ? 'You already voted in this contest.' : 'You cannot vote for this entry.')),
      e.voted ? h('span', { class: 'evt-voted-tag' }, 'Your vote') : null,
      e.mine && e.votes >= 1 && !c.fashionClaimed
        ? h('button', { class: 'btn sm gold', disabled: busy, onclick: () => post(root, ctx, '/api/events/fashion/claim', { entryId: e.id }) }, 'Claim fashion reward')
        : null,
      e.mine && c.fashionClaimed ? h('span', { class: 'small green' }, 'Fashion reward claimed') : null,
    ),
  );

  root.append(
    h('div', { class: 'evt-page' },
      h('h2', {}, 'Seasonal Events'),
      h('p', { class: 'small muted' }, 'Short timed festivals with daily tasks, community fashion voting and cosmetic rewards. Events rotate every three days.'),
      h('div', { class: 'evt-hero', style: { '--evt-accent': ev.color || '#ffd166' } },
        h('div', { class: 'evt-hero-head' },
          h('div', {},
            h('div', { class: 'evt-kicker' }, `Live now · ${ev.place}`),
            h('h3', {}, ev.name),
            h('div', { class: 'evt-tagline' }, ev.tagline),
          ),
          h('div', { class: 'evt-timer' }, h('span', { class: 'small muted' }, 'Ends in '), timerEl),
        ),
        h('p', { class: 'small evt-desc' }, ev.desc),
        h('div', { class: 'evt-progress-row' },
          h('span', {}, h('b', {}, `Event tokens: ${fmtNum(ev.tokens)} / ${fmtNum(ev.tokenThreshold)}`)),
          h('span', { class: 'small muted' }, `Next event: ${d.upcoming.name} in ${timeLeft(d.upcoming.startsIn)}`),
        ),
        h('div', { class: 'evt-tasks' },
          ...ev.tasks.map((t) => h('div', { class: `evt-task ${t.doneToday ? 'done' : ''}` },
            h('div', { class: 'evt-task-main' },
              h('b', {}, t.name),
              h('span', { class: 'small muted' }, `${t.desc} (+${t.tokens} event token${t.tokens === 1 ? '' : 's'}, once per day)`),
            ),
            t.doneToday
              ? h('span', { class: 'evt-done-tag' }, 'Done today')
              : h('button', { class: 'btn sm', disabled: busy, onclick: () => post(root, ctx, '/api/events/task', { taskId: t.key }) }, 'Do task'),
          )),
        ),
        h('div', { class: 'evt-reward-box' },
          h('div', {},
            h('b', {}, `Festival reward: ${ev.rewards.festival.name}`),
            h('div', { class: 'small muted' }, ev.rewards.festival.desc),
          ),
          ev.festivalClaimed
            ? h('span', { class: 'evt-done-tag' }, 'Claimed')
            : h('button', {
              class: 'btn gold sm', disabled: busy || !ev.canClaimFestival,
              title: ev.canClaimFestival ? 'Claim the festival cosmetic reward' : `Earn ${ev.tokenThreshold} event tokens first`,
              onclick: () => post(root, ctx, '/api/events/reward/claim', {}),
            }, ev.canClaimFestival ? 'Claim reward' : `Need ${ev.tokenThreshold} tokens`),
        ),
      ),
      tokenCard(tokens),
      h('div', { class: 'evt-contest' },
        h('div', { class: 'evt-section-head' },
          h('div', {},
            h('h3', {}, 'Fashion contest'),
            h('p', { class: 'small muted' }, c.rules),
          ),
          h('span', { class: 'small muted' }, `${fmtNum(c.entryCount)} entr${c.entryCount === 1 ? 'y' : 'ies'}`),
        ),
        h('div', { class: 'card evt-enter-card' },
          h('div', { class: 'evt-enter-head' },
            h('b', {}, myEntry ? `Your entry: ${myEntry.title}` : 'Enter the fashion contest'),
            myEntry ? h('span', { class: `evt-votes ${myEntry.votes >= 1 ? 'good' : ''}` }, `${fmtNum(myEntry.votes)} vote${myEntry.votes === 1 ? '' : 's'}`) : null,
          ),
          myEntry ? lookChips(myEntry.look) : h('p', { class: 'small muted' }, 'Your current equipped gear and wardrobe looks become your contest outfit. You can enter once per event.'),
          myEntry && myEntry.votes > 0
            ? h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Your entry has votes and is locked. Ask other players to vote for you to claim the fashion cosmetic.')
            : h('div', { class: 'evt-form' },
              titleInput, noteInput, enterBtn,
            ),
        ),
        h('div', { class: 'evt-reward-note small muted' },
          `Fashion reward: ${ev.rewards.fashion.name}. ${ev.rewards.fashion.desc} Needs at least ${c.claimThreshold} vote${c.claimThreshold === 1 ? '' : 's'}.`,
        ),
        entries.length
          ? h('div', { class: 'evt-entries' }, ...entries.map(entryCard))
          : h('div', { class: 'card evt-empty' }, h('p', { class: 'small muted' }, 'No entries yet. Be the first to walk the festival stage.')),
      ),
      d.history.length ? h('div', { class: 'card evt-history' },
        h('h3', {}, 'Past contest winners'),
        h('div', { class: 'table-wrap' },
          h('table', { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Event'), h('th', {}, 'Winner'), h('th', {}, 'Entry'), h('th', { class: 'num' }, 'Votes'))),
            h('tbody', {}, ...d.history.map((x) => h('tr', {},
              h('td', {}, x.eventName), h('td', {}, x.username), h('td', {}, x.title), h('td', { class: 'num' }, fmtNum(x.votes)),
            ))),
          ),
        ),
      ) : null,
    ),
  );
}

export async function renderEvents(root, ctx) {
  stopTimer();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading seasonal events…'));
  let data, tokens;
  try { [data, tokens] = await Promise.all([api('/api/events'), api('/api/tokens')]); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);
  draw(root, data, ctx, tokens);
  timer = setInterval(() => {
    if (!document.body.contains(root)) { stopTimer(); return; }
    const el = root.querySelector('#evtEnds');
    if (el) el.textContent = timeLeft(data.event.ends - Date.now());
    const tokenEl = root.querySelector('#evtTokenReset');
    if (tokenEl && tokens) tokenEl.textContent = tokenLeft(tokens.nextResetAt - Date.now());
  }, 1000);
}
