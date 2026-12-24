// Training dummy challenge: solo damage test, score ranks and no wipe risk.
import { api } from './api.js';
import { h, clear, fmtNum, toast } from './ui.js';

let busy = false;
let lastResult = null;

function rankBadge(key) {
  return h('span', { class: `dx-rank rank-${String(key || 'd').toLowerCase()}` }, key || '—');
}

function rankClass(key) {
  return `dx-rank rank-${String(key || 'd').toLowerCase()}`;
}

function runRow(r, showPosition = null) {
  return h('tr', {},
    showPosition ? h('td', { class: 'num' }, showPosition) : null,
    h('td', {}, h('b', {}, r.username), r.username === lastResult?.username ? h('span', { class: 'dx-muted' }, ' (you)') : null),
    h('td', { class: 'num' }, fmtNum(r.level)),
    h('td', { class: 'num' }, fmtNum(r.totalDamage)),
    h('td', { class: 'num' }, fmtNum(r.dps)),
    h('td', { class: 'num' }, fmtNum(r.maxHit)),
    h('td', {}, rankBadge(r.rank)),
  );
}

export async function renderDummy(root, ctx) {
  busy = false;
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading training dummy…'));
  let d;
  try { d = await api('/api/dummy'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);

  const best = d.best;
  const showResult = lastResult || d.lastResult;
  const resultCard = showResult
    ? h('div', { class: 'dx-result' },
      h('div', { class: 'dx-result-head' },
        rankBadge(showResult.rank),
        h('div', {},
          h('b', {}, showResult === lastResult ? 'This test' : 'Last test'),
          h('div', { class: 'small dx-muted' }, `${fmtNum(showResult.totalDamage)} total damage · ${fmtNum(showResult.dps)} per turn`),
        ),
      ),
      h('div', { class: 'dx-stat-grid' },
        h('div', { class: 'dx-stat' }, h('span', {}, 'Total damage'), h('b', {}, fmtNum(showResult.totalDamage))),
        h('div', { class: 'dx-stat' }, h('span', {}, 'Damage / turn'), h('b', {}, fmtNum(showResult.dps))),
        h('div', { class: 'dx-stat' }, h('span', {}, 'Best hit'), h('b', {}, fmtNum(showResult.maxHit))),
        h('div', { class: 'dx-stat' }, h('span', {}, 'Critical hits'), h('b', {}, `${fmtNum(showResult.crits)} / ${fmtNum(showResult.hits)}`)),
      ),
    )
    : h('div', { class: 'dx-result dx-result-empty' }, 'Run a test to see your rank and damage.');

  const startBtn = h('button', {
    class: 'btn gold', disabled: busy,
    onclick: async (e) => {
      if (busy) return;
      busy = true;
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Testing…';
      try {
        const r = await api('/api/dummy/test', { turns: d.turns });
        lastResult = r.run;
        busy = false;
        toast(r.text || 'Test complete.', 'good');
        await ctx.refresh();
      } catch (err) {
        busy = false;
        toast(err.message, 'error');
        e.currentTarget.disabled = false;
        e.currentTarget.textContent = 'Run damage test';
      }
    },
  }, 'Run damage test');

  const ranksTable = h('div', { class: 'table-wrap' },
    h('table', { class: 'table dx-table' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Rank'), h('th', {}, 'Title'), h('th', { class: 'num' }, 'Target damage'), h('th', {}, 'Note'),
      )),
      h('tbody', {}, ...d.ranks.map((r) => h('tr', { class: r.key === best?.rank ? 'dx-best-row' : '' },
        h('td', {}, rankBadge(r.key)),
        h('td', {}, h('b', {}, r.name)),
        h('td', { class: 'num' }, `${fmtNum(r.minDamage)} (${r.minPct}%+)`),
        h('td', { class: 'small dx-muted' }, r.desc),
      ))),
    ),
  );

  const leaderboard = d.leaderboard && d.leaderboard.length
    ? h('div', { class: 'table-wrap' },
      h('table', { class: 'table dx-table' },
        h('thead', {}, h('tr', {},
          h('th', { class: 'num' }, '#'), h('th', {}, 'Player'), h('th', { class: 'num' }, 'Level'),
          h('th', { class: 'num' }, 'Total'), h('th', { class: 'num' }, 'Per turn'),
          h('th', { class: 'num' }, 'Best hit'), h('th', {}, 'Rank'),
        )),
        h('tbody', {}, ...d.leaderboard.map((r) => runRow(r, r.position))),
      ),
    )
    : h('p', { class: 'small dx-muted' }, 'No test scores yet. Be the first on the board.');

  const recent = d.recent && d.recent.length
    ? h('div', { class: 'table-wrap' },
      h('table', { class: 'table dx-table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'When'), h('th', { class: 'num' }, 'Total'), h('th', { class: 'num' }, 'Per turn'),
          h('th', { class: 'num' }, 'Best hit'), h('th', { class: 'num' }, 'Crits'), h('th', {}, 'Rank'),
        )),
        h('tbody', {}, ...d.recent.map((r) => h('tr', {},
          h('td', { class: 'small dx-muted' }, new Date(r.created).toLocaleString()),
          h('td', { class: 'num' }, fmtNum(r.totalDamage)),
          h('td', { class: 'num' }, fmtNum(r.dps)),
          h('td', { class: 'num' }, fmtNum(r.maxHit)),
          h('td', { class: 'num' }, fmtNum(r.crits)),
          h('td', {}, rankBadge(r.rank)),
        ))),
      ),
    )
    : h('p', { class: 'small dx-muted' }, 'No personal runs yet.');

  root.append(h('div', { class: 'dx-page' },
    h('div', { class: 'dx-head' },
      h('h2', {}, 'Training Dummy'),
      h('p', { class: 'small dx-muted' }, d.rules),
    ),
    h('div', { class: 'dx-grid dx-grid-main' },
      h('div', { class: 'card dx-card dx-summary' },
        h('div', { class: 'dx-summary-top' },
          h('div', {},
            h('b', {}, d.dummy.name),
            h('div', { class: 'small dx-muted' }, `Level ${fmtNum(d.player.level)} · ${d.player.magic ? 'Magic' : 'Physical'} attacker · Power ${fmtNum(d.player.power)} · Accuracy ${fmtNum(d.player.accuracy)}`),
          ),
          h('div', { class: 'dx-par' }, h('span', {}, 'Baseline'), h('b', {}, fmtNum(d.parDamage))),
        ),
        h('div', { class: 'dx-actions' },
          startBtn,
          h('span', { class: 'small dx-muted' }, `${d.turns} turns · no damage taken · no cost`),
        ),
        best ? h('div', { class: 'dx-best' },
          h('span', { class: 'small dx-muted' }, 'Personal best'),
          h('div', { class: 'dx-best-line' }, rankBadge(best.rank), h('b', {}, `${fmtNum(best.totalDamage)} damage`), h('span', { class: 'small dx-muted' }, ` · ${fmtNum(best.dps)} per turn`)),
        ) : null,
      ),
      h('div', { class: 'card dx-card' },
        h('h3', {}, 'Result'),
        resultCard,
      ),
    ),
    h('div', { class: 'dx-grid' },
      h('div', { class: 'card dx-card' },
        h('h3', {}, 'Score ranks'),
        h('p', { class: 'small dx-muted' }, `Ranks compare your damage with the ${fmtNum(d.parDamage)} baseline for level ${fmtNum(d.player.level)}. Upgraded and augmented gear raises your score.`),
        ranksTable,
      ),
      h('div', { class: 'card dx-card' },
        h('h3', {}, 'Leaderboard'),
        h('p', { class: 'small dx-muted' }, 'Best score for each player.'),
        leaderboard,
      ),
    ),
    h('div', { class: 'card dx-card', style: { marginTop: '10px' } },
      h('h3', {}, 'Your recent runs'),
      recent,
    ),
  ));
}
