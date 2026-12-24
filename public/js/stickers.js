// Weekly sticker book: duty clears add stickers to a 3x3 board. Complete rows,
// columns and diagonals to claim bonus rewards once per week.
import { api } from './api.js';
import { h, clear, bar, fmtNum, timeLeft, toast } from './ui.js';

let busy = false;

function rewardText(reward) {
  const parts = [`${fmtNum(reward.gold)} Crowns`, `${reward.gems} gem${reward.gems === 1 ? '' : 's'}`];
  if (reward.jade) parts.push(`${fmtNum(reward.jade)} Spiritstone`);
  return parts.join(' · ');
}

function cellView(cell) {
  if (!cell.sticker) {
    return h('div', { class: 'sticker-cell sticker-empty', title: 'Empty sticker slot' },
      h('span', { class: 'sticker-empty-mark' }, '+'),
      h('span', { class: 'sticker-empty-text' }, 'Empty'),
    );
  }
  const s = cell.sticker;
  return h('div', { class: 'sticker-cell', title: `${s.name} · slot ${cell.index + 1}` },
    h('span', { class: 'sticker-sym', style: { color: s.color || 'var(--gold2)' } }, s.symbol || '✦'),
    h('span', { class: 'sticker-name' }, s.name),
  );
}

function lineRow(line, ctx) {
  return h('div', { class: `sticker-line${line.complete ? ' complete' : ''}${line.claimed ? ' claimed' : ''}` },
    h('div', { class: 'sticker-line-main' },
      h('b', {}, line.name),
      h('span', { class: 'tiny muted' }, `${line.kind} · ${line.complete ? 'Complete' : 'Incomplete'} · ${rewardText(line.reward)}`),
    ),
    h('div', {},
      line.claimed
        ? h('span', { class: 'small green' }, 'Claimed')
        : h('button', {
          class: 'btn sm gold', disabled: busy || !line.canClaim,
          onclick: async (e) => {
            if (busy) return;
            busy = true;
            e.currentTarget.disabled = true;
            try {
              const r = await api('/api/stickers/claim', { lineId: line.id });
              toast(r.text || 'Reward claimed.', 'good');
              await ctx.refresh();
            } catch (err) {
              toast(err.message, 'error');
              e.currentTarget.disabled = false;
            }
            busy = false;
          },
        }, line.canClaim ? 'Claim' : 'Not complete'),
    ),
  );
}

function draw(root, d, ctx) {
  clear(root);
  const pct = d.total ? (d.filled / d.total) * 100 : 0;
  root.append(h('div', { class: 'sticker-page' },
    h('h2', {}, 'Sticker Book'),
    h('p', { class: 'small muted' },
      'Clear duties in the Duty Finder to get one random sticker for your weekly 3×3 board. Fill a row, column or diagonal and claim its bonus reward. The book resets every Monday at 00:00 UTC.'),
    h('div', { class: 'sticker-layout' },
      h('div', { class: 'card sticker-board-card' },
        h('div', { class: 'sticker-board-head' },
          h('div', { class: 'sticker-board-title', style: { '--pct': `${pct}%` } }, `Board: ${d.filled} / ${d.total} stickers`),
          h('span', { class: 'small muted' }, `Resets in ${timeLeft(Math.max(0, d.resetsAt - Date.now()))}`),
        ),
        bar(d.filled, d.total, 'exp'),
        h('div', { class: 'sticker-board' }, ...d.cells.map(cellView)),
        h('div', { class: 'tiny muted', style: { marginTop: '8px' } },
          d.full ? 'Your board is full for this week. Claim any remaining completed lines.' : `Clear ${d.empty} more dut${d.empty === 1 ? 'y' : 'ies'} to fill the board.`),
      ),
      h('div', { class: 'card sticker-lines-card' },
        h('h3', {}, 'Completed lines'),
        h('p', { class: 'tiny muted' }, 'Rows, columns and diagonals pay once each week.'),
        h('div', { class: 'sticker-lines' }, ...d.lines.map((line) => lineRow(line, ctx))),
      ),
    ),
    h('div', { class: 'card sticker-pool-card' },
      h('h3', {}, 'Sticker collection'),
      h('p', { class: 'tiny muted' }, 'Every duty clear adds a random sticker from this pool until the board is full.'),
      h('div', { class: 'sticker-pool' }, ...d.pool.map((s) => h('div', { class: 'sticker-pool-item' },
        h('span', { class: 'sticker-sym', style: { color: s.color || 'var(--gold2)' } }, s.symbol || '✦'),
        h('span', { class: 'sticker-pool-name' }, s.name),
        h('span', { class: 'tiny muted' }, s.count ? `×${s.count}` : '—'),
      ))),
    ),
  ));
}

export async function renderStickers(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading sticker book…'));
  let d;
  try { d = await api('/api/stickers'); } catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  draw(root, d, ctx);
}
