// Daily hunts and elite marks: repeatable open-world targets plus a weekly
// Hunt Book with claimable reward tiers.
import { api } from './api.js';
import { h, clear, bar, fmtNum, timeLeft, toast } from './ui.js';

let busy = false;

async function act(btn, path, body, ctx) {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    const r = await api(path, body);
    toast(r.text || 'Done.', 'good');
    await ctx.refresh();
  } catch (err) {
    toast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
  busy = false;
}

function rewardText(reward) {
  const parts = [`${fmtNum(reward.gold)} Crowns`, `${fmtNum(reward.exp)} exp`];
  if (reward.gems) parts.push(`${reward.gems} gem${reward.gems === 1 ? '' : 's'}`);
  if (reward.jade) parts.push(`${fmtNum(reward.jade)} Spiritstone`);
  return parts.join(' · ');
}

function targetCard(t, ctx, isElite) {
  const done = isElite ? t.defeated : t.killedToday;
  const canFight = !isElite || !done;
  return h('div', { class: `card hunt-card${done ? ' hunt-card-done' : ''}` },
    h('div', { class: 'hunt-target-top' },
      h('div', {},
        h('div', { class: 'hunt-name' }, t.name),
        h('div', { class: 'tiny muted' }, `${t.areaName} · Level ${fmtNum(t.level)}`),
      ),
      h('span', { class: `hunt-badge${isElite ? ' elite' : ''}${done ? ' done' : ''}` },
        isElite ? (done ? 'Defeated' : 'Elite Mark') : (done ? 'Done today' : 'Daily Hunt')),
    ),
    h('div', { class: 'hunt-stats' },
      h('span', {}, `Health ${fmtNum(t.hp)}`),
      h('span', {}, `Attack ${fmtNum(t.attack)}`),
      h('span', {}, `Defence ${fmtNum(t.defence)}`),
    ),
    h('div', { class: 'hunt-rewards' }, rewardText(t.reward)),
    h('div', { class: 'tiny muted hunt-note' }, t.note),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } },
      h('button', {
        class: `btn sm${canFight ? ' gold' : ''}`,
        disabled: busy || !canFight,
        onclick: (e) => act(e.currentTarget, '/api/hunts/attack', { kind: t.kind, id: t.id }, ctx),
      }, !canFight ? 'Defeated this week' : (isElite ? 'Hunt elite mark' : (done ? 'Hunt again' : 'Hunt target'))),
      h('span', { class: 'tiny muted' }, `+${t.points} Hunt Book points${isElite ? ' on first defeat' : ' first time today'}`),
    ),
  );
}

function bookSection(d, ctx) {
  const tiers = d.bookTiers || [];
  const next = tiers.find((t) => !t.claimed);
  return h('div', { class: 'card hunt-book' },
    h('div', { class: 'hunt-book-head' },
      h('div', {},
        h('h3', {}, 'Weekly Hunt Book'),
        h('div', { class: 'small muted' }, `Resets Monday at 00:00 UTC · in ${timeLeft(Math.max(0, d.resetsAt - Date.now()))}`),
      ),
      h('div', { class: 'hunt-points' }, h('b', {}, fmtNum(d.points)), h('span', {}, ' points')),
    ),
    bar(d.points, Math.max(1, d.maxPoints || 1), 'exp'),
    h('div', { class: 'tiny muted', style: { marginTop: '4px' } },
      `Daily hunts first clear each day: ${d.dailyPoints} points. Elite marks: ${d.elitePoints} points each.`,
      next ? ` Next reward at ${next.threshold} points.` : ' All rewards are unlocked.'),
    h('div', { class: 'hunt-book-list' }, ...tiers.map((tier) => h('div', {
      class: `hunt-book-row${tier.claimed ? ' claimed' : ''}${tier.claimable ? ' ready' : ''}`,
    },
      h('div', { class: 'hunt-tier' },
        h('b', {}, tier.name),
        h('span', { class: 'tiny muted' }, `${fmtNum(tier.threshold)} points · ${rewardText(tier.reward)}`),
      ),
      h('div', { class: 'hunt-tier-act' },
        tier.claimed
          ? h('span', { class: 'small green' }, 'Claimed')
          : h('button', {
            class: 'btn sm gold', disabled: busy || !tier.canClaim,
            onclick: (e) => act(e.currentTarget, '/api/hunts/book/claim', { tier: tier.tier }, ctx),
          }, tier.canClaim ? 'Claim reward' : `Needs ${fmtNum(tier.threshold)} pts`),
      ),
    ))),
  );
}

function draw(root, d, ctx) {
  clear(root);
  const dailyDone = d.daily.filter((t) => t.killedToday).length;
  const eliteDone = d.elite.filter((t) => t.defeated).length;
  root.append(h('div', { class: 'hunt-page' },
    h('h2', {}, 'Daily Hunts'),
    h('p', { class: 'small muted' },
      `Hunt open-world targets in ${d.area.name}. Daily hunts are repeatable and reset every day at 00:00 UTC. Elite marks are tougher weekly targets. Both add progress to your Weekly Hunt Book.`),
    h('div', { class: 'hunt-meta' },
      h('span', { class: 'hunt-chip' }, 'Daily reset in ', h('b', {}, timeLeft(Math.max(0, d.dayResetsAt - Date.now())))),
      h('span', { class: 'hunt-chip' }, `Daily targets done today: ${dailyDone}/${d.daily.length}`),
      h('span', { class: 'hunt-chip' }, `Elite marks defeated: ${eliteDone}/${d.elite.length}`),
      h('span', { class: 'hunt-chip' }, `Hunt Book: ${fmtNum(d.points)} points`),
    ),
    h('h3', {}, 'Daily hunts'),
    h('div', { class: 'hunt-grid' }, ...d.daily.map((t) => targetCard(t, ctx, false))),
    h('h3', { style: { marginTop: '14px' } }, 'Elite marks'),
    h('p', { class: 'tiny muted' }, 'Elite marks are harder weekly targets. Each one can be defeated once per week for a larger reward and more Hunt Book points.'),
    h('div', { class: 'hunt-grid' }, ...d.elite.map((t) => targetCard(t, ctx, true))),
    h('h3', { style: { marginTop: '14px' } }, 'Hunt Book'),
    bookSection(d, ctx),
  ));
}

export async function renderHunts(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading daily hunts…'));
  let d;
  try { d = await api('/api/hunts'); } catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  draw(root, d, ctx);
}
