// Card minigame: collect cards from area bosses and NPCs, then win short
// best-of-three matches against NPC card players.
import { api } from './api.js';
import { h, clear, toast, fmtNum, timeLeft } from './ui.js';

let busy = false;

function rarityStyle(card) {
  return { color: card.rarityColor || '#d7cfff', borderColor: card.rarityColor || '#4b4e54' };
}

function cardTile(card, opts = {}) {
  return h('div', { class: `card-tile ${card.owned ? '' : 'locked'}`, style: rarityStyle(card) },
    h('div', { class: 'card-tile-top' },
      h('span', { class: 'card-rarity' }, card.rarityName),
      card.owned ? h('span', { class: 'card-qty' }, `x${fmtNum(card.qty)}`) : null,
    ),
    h('div', { class: 'card-name' }, card.name),
    h('div', { class: 'card-kind' }, `${card.elementName} · ${card.kind === 'boss' ? 'Boss' : 'NPC'}`),
    h('div', { class: 'card-stats' },
      h('span', {}, `Power ${fmtNum(card.power)}`),
      h('span', {}, `Guard ${fmtNum(card.guard)}`),
    ),
    opts.extra || null,
  );
}

async function play(root, ctx, view, matchId, cardKey) {
  if (busy) return;
  busy = true;
  try {
    const res = await api('/api/cards/play', { matchId, cardKey });
    toast(res.text || 'Card played.', res.finished ? (res.won ? 'good' : 'error') : 'info');
    if (res.view) draw(root, res.view, ctx);
    if (res.finished) ctx.refresh();
  } catch (err) {
    toast(err.message, 'error');
    if (err.status !== 401) {
      try { draw(root, await api('/api/cards'), ctx); } catch { /* ignore */ }
    }
  }
  busy = false;
}

async function challenge(root, ctx, opponentId) {
  if (busy) return;
  busy = true;
  try {
    const res = await api('/api/cards/challenge', { opponentId });
    toast(res.text || 'Match started.', 'good');
    draw(root, res.view, ctx);
  } catch (err) {
    toast(err.message, 'error');
    try { draw(root, await api('/api/cards'), ctx); } catch { /* ignore */ }
  }
  busy = false;
}

export async function renderCards(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading card collection…'));
  let data;
  try { data = await api('/api/cards'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  draw(root, data, ctx);
}

function draw(root, data, ctx) {
  clear(root);
  const active = data.match;
  const ownedCards = data.collection.filter((c) => c.owned);
  const used = new Set((active && active.used) || []);
  const hand = ownedCards.filter((c) => !used.has(c.key));

  const header = h('div', { class: 'card-game-head' },
    h('div', {},
      h('h2', {}, 'Card Game'),
      h('p', { class: 'small muted' }, 'Collect cards from area bosses and NPC card players. Win short matches to earn Crowns, experience and new cards.'),
    ),
    h('div', { class: 'card-game-summary' },
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Cards owned'), h('b', {}, `${fmtNum(data.ownedCount)} / ${fmtNum(data.catalogCount)}`)),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Daily reset'), h('b', {}, timeLeft(data.resetsAt - Date.now()))),
    ),
  );

  const matchBox = active
    ? h('div', { class: 'panel card-match' },
      h('h3', {}, `Match vs ${active.opponentName}${active.opponentTitle ? ` · ${active.opponentTitle}` : ''}`),
      h('div', { class: 'card-score-line' },
        h('b', {}, `You ${fmtNum(active.playerWins)}`),
        h('span', { class: 'muted' }, `Round ${Math.min(3, active.rounds + 1)} of 3`),
        h('b', {}, `${fmtNum(active.oppWins)} ${active.opponentName}`),
      ),
      h('p', { class: 'small muted' }, active.rounds === active.log.length && active.log.length
        ? active.log[active.log.length - 1].text
        : 'Pick a card from your hand. Each card can be used once this match. First to two round wins takes the match.'),
      active.log && active.log.length
        ? h('div', { class: 'card-log' }, ...active.log.map((r) => h('div', { class: `card-log-row ${r.winner === 'player' ? 'win' : 'lose'}` }, `${r.round}. ${r.text}`)))
        : null,
      h('h4', { class: 'card-hand-title' }, 'Your hand'),
      hand.length
        ? h('div', { class: 'card-hand' }, ...hand.map((card) => h('button', {
          class: 'card-play-btn',
          disabled: busy,
          title: `Power ${card.power}, Guard ${card.guard}, ${card.elementName}`,
          onclick: () => play(root, ctx, data, active.id, card.key),
        }, cardTile(card))))
        : h('p', { class: 'small muted' }, 'No cards left to play this match.'),
      h('h4', { class: 'card-hand-title' }, `${active.opponentName}'s cards`),
      h('div', { class: 'card-hand card-opp-deck' }, ...(active.opponentDeck || []).map((c) => cardTile(c, { extra: h('div', { class: 'card-used' }, used.size > 0 ? 'Seen in this match' : '') }))),
    )
    : h('div', { class: 'panel' },
      h('h3', {}, 'Start a match'),
      h('p', { class: 'small muted' }, 'Pick an NPC opponent below. First win each day gives full Crowns, experience and their signature card. Repeat wins give a small reward up to three wins per day.'),
    );

  const opponents = h('div', { class: 'card-opponents' }, ...data.opponents.map((opp) => h('div', { class: 'card-opponent' },
    h('div', { class: 'card-opp-head' },
      h('div', {},
        h('b', {}, opp.name),
        h('div', { class: 'small muted' }, due(opp)),
      ),
      h('span', { class: 'tag' }, `Difficulty ${opp.difficulty}`),
    ),
    h('p', { class: 'small card-opp-quote' }, `“${opp.quote}”`),
    h('div', { class: 'card-opp-deck-row' }, ...opp.deck.map((c) => h('span', { class: 'card-mini', style: rarityStyle(c) }, `${c.name} (${c.power}/${c.guard})`))),
    h('div', { class: 'small muted card-opp-reward' },
      h('span', {}, `Reward: ${fmtNum(opp.rewardCrowns)} Crowns, ${fmtNum(opp.rewardExp)} exp`),
      h('span', {}, ` · Card: ${opp.cardReward.name}`),
    ),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } },
      h('button', {
        class: 'btn gold', disabled: busy || !!active,
        onclick: () => challenge(root, ctx, opp.id),
      }, active ? 'Finish your match first' : `Challenge ${opp.name}`),
      h('span', { class: 'small muted' }, opp.rewardNote),
    ),
  )));

  const history = data.history.length
    ? h('div', { class: 'panel', style: { marginTop: '12px' } },
      h('h3', {}, 'Recent matches'),
      h('div', { class: 'card-history' }, ...data.history.map((m) => h('div', { class: 'card-history-row' },
        h('span', {}, m.won ? 'Win' : 'Loss'),
        h('span', { class: 'muted small' }, `vs ${m.opponentName} · ${m.playerWins}-${m.oppWins}${m.reward && m.reward.gold ? ` · +${fmtNum(m.reward.gold)} Crowns` : ''}`),
      ))),
    )
    : null;

  root.append(
    h('div', { class: 'card-game-page' },
      header,
      matchBox,
      h('h3', { style: { marginTop: '14px' } }, 'Card opponents'),
      opponents,
      h('h3', { style: { marginTop: '16px' } }, `Your collection (${fmtNum(data.ownedCount)} of ${fmtNum(data.catalogCount)})`),
      h('div', { class: 'card-grid' }, ...data.collection.map((card) => cardTile(card, {
        extra: !card.owned ? h('div', { class: 'card-source' }, card.source) : null,
      }))),
      history,
    ),
  );
}

function due(opp) {
  if (opp.cardClaimedToday) {
    return opp.repeatRewardLeft > 0
      ? `Daily card claimed · ${opp.repeatRewardLeft} small repeat reward${opp.repeatRewardLeft === 1 ? '' : 's'} left`
      : 'Daily rewards claimed';
  }
  return 'First win today: full reward and signature card';
}
