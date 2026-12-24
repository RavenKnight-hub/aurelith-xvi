'use strict';
// Async Postgres port of server/cards.js. The SQLite module stays in server/.
const { get, all, run, seed, getChar, now, log } = require('./db');
const G = require('./game');
const { AREAS, BOSS_NAMES, AREA_ELEMENT } = seed;
const fmt = G.fmt;

const RARITY_INFO = {
  common: { name: 'Common', order: 0, color: '#9aa6b2' },
  uncommon: { name: 'Uncommon', order: 1, color: '#77d88c' },
  rare: { name: 'Rare', order: 2, color: '#6db8ff' },
  epic: { name: 'Epic', order: 3, color: '#c08cff' },
  legendary: { name: 'Legendary', order: 4, color: '#ffd166' },
};

const AREA_CARDS = AREAS.map((area) => {
  const rarity = area.id <= 2 ? 'common' : area.id <= 5 ? 'uncommon' : area.id <= 9 ? 'rare' : area.id <= 13 ? 'epic' : 'legendary';
  return {
    key: `boss_${area.id}`,
    name: BOSS_NAMES[area.id],
    kind: 'boss',
    rarity,
    power: 10 + area.id * 2 + RARITY_INFO[rarity].order * 2,
    guard: 6 + Math.round(area.id * 1.6) + RARITY_INFO[rarity].order * 2,
    element: AREA_ELEMENT[area.id] || 'earth',
    areaId: area.id,
    source: `Defeat the area boss in ${area.name} or win it from a card match.`,
  };
});

const NPC_CARDS = [
  { key: 'npc_old_tarrow', name: 'Old Tarrow', kind: 'npc', rarity: 'common', power: 14, guard: 12, element: 'earth', source: 'First win against Old Tarrow.' },
  { key: 'npc_corin', name: 'Corin', kind: 'npc', rarity: 'uncommon', power: 21, guard: 17, element: 'wind', source: 'First win against Corin.' },
  { key: 'npc_mirelle', name: 'Mirelle', kind: 'npc', rarity: 'rare', power: 27, guard: 25, element: 'water', source: 'First win against Mirelle.' },
  { key: 'npc_ysolde', name: 'Ysolde', kind: 'npc', rarity: 'rare', power: 32, guard: 21, element: 'fire', source: 'First win against Ysolde.' },
  { key: 'npc_sylas', name: 'Sylas', kind: 'npc', rarity: 'epic', power: 38, guard: 31, element: 'earth', source: 'First win against Sylas.' },
];

const CARD_LIST = [...AREA_CARDS, ...NPC_CARDS];
const CARD_BY_KEY = Object.fromEntries(CARD_LIST.map((c) => [c.key, c]));

const OPPONENTS = [
  {
    id: 'old_tarrow', name: 'Old Tarrow', title: 'Wandering Merchant', difficulty: 1,
    quote: 'A quiet game to pass the afternoon?',
    deck: ['boss_1', 'boss_2', 'npc_old_tarrow'], cardReward: 'npc_old_tarrow',
    rewardCrowns: 150, rewardExp: 40,
  },
  {
    id: 'corin', name: 'Corin', title: 'Road Scout', difficulty: 2,
    quote: 'Keep up. I do not hold back.',
    deck: ['boss_2', 'boss_3', 'npc_corin'], cardReward: 'npc_corin',
    rewardCrowns: 260, rewardExp: 75,
  },
  {
    id: 'mirelle', name: 'Mirelle', title: 'Tide Healer', difficulty: 3,
    quote: 'The tide decides the winner.',
    deck: ['boss_4', 'boss_7', 'npc_mirelle'], cardReward: 'npc_mirelle',
    rewardCrowns: 420, rewardExp: 110,
  },
  {
    id: 'ysolde', name: 'Ysolde', title: 'Flame Scholar', difficulty: 4,
    quote: 'Let us see how your deck handles the heat.',
    deck: ['boss_5', 'boss_11', 'npc_ysolde'], cardReward: 'npc_ysolde',
    rewardCrowns: 650, rewardExp: 160,
  },
  {
    id: 'sylas', name: 'Sylas', title: 'Oathbound Knight', difficulty: 5,
    quote: 'Show me the strength of your collection.',
    deck: ['boss_13', 'boss_16', 'npc_sylas'], cardReward: 'npc_sylas',
    rewardCrowns: 900, rewardExp: 230,
  },
];
const OPP_BY_ID = Object.fromEntries(OPPONENTS.map((o) => [o.id, o]));

const STARTER_KEYS = ['boss_1', 'boss_2', 'boss_3', 'boss_4'];
const MAX_REPEAT_REWARD_WINS = 3;

const ELEMENT_BEATS = { fire: 'ice', ice: 'wind', wind: 'earth', earth: 'lightning', lightning: 'water', water: 'fire' };
const ELEMENT_LABEL = { fire: 'Fire', ice: 'Ice', wind: 'Wind', earth: 'Earth', lightning: 'Lightning', water: 'Water' };

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function dayKey(at = now()) {
  return new Date(at).toISOString().slice(0, 10);
}

function dayEnds(key) {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d + 1);
}

async function addCard(userId, cardKey, qty = 1) {
  const def = CARD_BY_KEY[cardKey];
  if (!def) return null;
  const t = now();
  await run(`INSERT INTO card_inventory (user_id, card_key, qty, first_at, updated)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT(user_id, card_key) DO UPDATE SET qty = card_inventory.qty + excluded.qty, updated = excluded.updated`,
  [userId, cardKey, qty, t, t]);
  return { key: cardKey, name: def.name, qty };
}

async function ensureStarter(userId) {
  const count = (await get('SELECT COUNT(*)::int AS n FROM card_inventory WHERE user_id = $1', [userId])).n;
  if (count > 0) return;
  for (const key of STARTER_KEYS) await addCard(userId, key, 1);
}

function cardView(card, qty = 0) {
  return {
    ...card,
    rarityName: RARITY_INFO[card.rarity].name,
    rarityOrder: RARITY_INFO[card.rarity].order,
    rarityColor: RARITY_INFO[card.rarity].color,
    elementName: ELEMENT_LABEL[card.element] || card.element,
    qty,
    owned: qty > 0,
  };
}

async function collectionFor(userId) {
  const rows = await all('SELECT card_key, qty FROM card_inventory WHERE user_id = $1', [userId]);
  const qtyBy = Object.fromEntries(rows.map((r) => [r.card_key, r.qty]));
  return CARD_LIST.map((c) => cardView(c, qtyBy[c.key] || 0));
}

async function opponentView(opp, userId, day) {
  const daily = await get('SELECT wins, rewarded FROM card_daily WHERE user_id = $1 AND day_key = $2 AND opponent_id = $3', [userId, day, opp.id]);
  const card = CARD_BY_KEY[opp.cardReward];
  const wins = daily ? daily.wins : 0;
  return {
    id: opp.id, name: opp.name, title: opp.title, difficulty: opp.difficulty, quote: opp.quote,
    deck: opp.deck.map((k) => cardView(CARD_BY_KEY[k])),
    cardReward: cardView(card),
    rewardCrowns: opp.rewardCrowns, rewardExp: opp.rewardExp,
    dailyWins: wins,
    cardClaimedToday: !!(daily && daily.rewarded),
    repeatRewardLeft: Math.max(0, MAX_REPEAT_REWARD_WINS - wins),
    rewardNote: daily && daily.rewarded
      ? (wins < MAX_REPEAT_REWARD_WINS ? 'Repeat win small reward still available today.' : 'Daily rewards claimed. You can still play for fun.')
      : 'First win today: full Crowns, exp and a card.',
  };
}

function matchView(row) {
  if (!row) return null;
  const opp = OPP_BY_ID[row.opponent_id];
  return {
    id: row.id, opponentId: row.opponent_id, opponentName: row.opponent_name,
    opponentTitle: opp ? opp.title : '',
    playerWins: row.player_wins, oppWins: row.opp_wins, rounds: row.rounds,
    status: row.status, won: !!row.won, reward: parse(row.reward_json, {}),
    used: parse(row.used_json, []), log: parse(row.log_json, []),
    created: row.created, updated: row.updated, finished: row.finished,
    opponentDeck: opp ? opp.deck.map((k) => cardView(CARD_BY_KEY[k])) : [],
  };
}

async function recentHistory(userId) {
  return (await all("SELECT * FROM card_matches WHERE user_id = $1 AND status = 'done' ORDER BY id DESC LIMIT 8", [userId]))
    .map(matchView);
}

async function view(userId) {
  await ensureStarter(userId);
  const day = dayKey();
  const active = await get("SELECT * FROM card_matches WHERE user_id = $1 AND status = 'open' ORDER BY id DESC LIMIT 1", [userId]);
  const collection = await collectionFor(userId);
  const ownedCount = collection.filter((c) => c.owned).length;
  const totalQty = collection.reduce((a, c) => a + c.qty, 0);
  const opponents = [];
  for (const o of OPPONENTS) opponents.push(await opponentView(o, userId, day));
  return {
    collection,
    catalog: CARD_LIST,
    ownedCount,
    totalQty,
    catalogCount: CARD_LIST.length,
    opponents,
    match: matchView(active),
    history: await recentHistory(userId),
    dayKey: day,
    resetsAt: dayEnds(day),
    repeatWinLimit: MAX_REPEAT_REWARD_WINS,
  };
}

async function startMatch(userId, opponentId) {
  await ensureStarter(userId);
  const opp = OPP_BY_ID[String(opponentId || '')];
  if (!opp) return { error: 'Pick a card opponent.' };
  const active = await get("SELECT id FROM card_matches WHERE user_id = $1 AND status = 'open' LIMIT 1", [userId]);
  if (active) return { error: 'Finish your current card match first.', matchId: active.id };
  const t = now();
  const info = await run(`INSERT INTO card_matches
    (user_id, opponent_id, opponent_name, created, updated) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
  [userId, opp.id, opp.name, t, t]);
  const row = await get('SELECT * FROM card_matches WHERE id = $1', [Number(info.lastInsertRowid)]);
  return { ok: true, match: matchView(row), text: `${opp.name} accepts your challenge. Pick a card.` };
}

function roundScore(card, oppCard) {
  let score = card.power + card.guard * 0.4;
  if (ELEMENT_BEATS[card.element] === oppCard.element) score += 5;
  else if (ELEMENT_BEATS[oppCard.element] === card.element) score -= 2;
  return Math.round(score * 10) / 10;
}

async function playRound(userId, matchId, cardKey) {
  const id = parseInt(matchId, 10);
  const row = await get('SELECT * FROM card_matches WHERE id = $1 AND user_id = $2', [id, userId]);
  if (!row) return { error: 'That card match does not exist.' };
  if (row.status !== 'open') return { error: 'That card match is already finished.' };
  const card = CARD_BY_KEY[String(cardKey || '')];
  if (!card) return { error: 'Choose a card from your collection.' };
  const owned = await get('SELECT qty FROM card_inventory WHERE user_id = $1 AND card_key = $2', [userId, card.key]);
  if (!owned || owned.qty < 1) return { error: 'You do not own that card.' };
  const used = parse(row.used_json, []);
  if (used.includes(card.key)) return { error: 'You already played that card in this match.' };
  const opp = OPP_BY_ID[row.opponent_id];
  if (!opp) return { error: 'The opponent is no longer available.' };
  const oppCard = CARD_BY_KEY[opp.deck[Math.min(row.rounds, opp.deck.length - 1)]];
  if (!oppCard) return { error: 'The opponent has no card to play.' };
  const pScore = roundScore(card, oppCard);
  const oScore = roundScore(oppCard, card);
  let playerWon;
  if (pScore !== oScore) playerWon = pScore > oScore;
  else if (card.power !== oppCard.power) playerWon = card.power > oppCard.power;
  else playerWon = false;
  used.push(card.key);
  const playerWins = row.player_wins + (playerWon ? 1 : 0);
  const oppWins = row.opp_wins + (playerWon ? 0 : 1);
  const rounds = row.rounds + 1;
  const finished = playerWins >= 2 || oppWins >= 2 || rounds >= 3;
  const won = finished && playerWins > oppWins;
  const logRows = parse(row.log_json, []);
  const roundResult = {
    round: rounds, cardKey: card.key, cardName: card.name,
    oppCardKey: oppCard.key, oppCardName: oppCard.name,
    playerScore: pScore, oppScore: oScore, winner: playerWon ? 'player' : 'opponent',
    text: playerWon
      ? `${card.name} beat ${oppCard.name} (${pScore} to ${oScore}).`
      : `${oppCard.name} beat ${card.name} (${oScore} to ${pScore}).`,
  };
  logRows.push(roundResult);
  const reward = {};
  let rewardText = '';
  if (finished) {
    if (won) {
      const day = dayKey();
      let daily = await get('SELECT * FROM card_daily WHERE user_id = $1 AND day_key = $2 AND opponent_id = $3', [userId, day, opp.id]);
      if (!daily) {
        await run('INSERT INTO card_daily (user_id, day_key, opponent_id, wins, rewarded, updated) VALUES ($1,$2,$3,0,0,$4)',
          [userId, day, opp.id, now()]);
        daily = await get('SELECT * FROM card_daily WHERE user_id = $1 AND day_key = $2 AND opponent_id = $3', [userId, day, opp.id]);
      }
      let gold = 0, exp = 0, cardGranted = null;
      if (daily.wins === 0 && !daily.rewarded) {
        gold = opp.rewardCrowns;
        exp = opp.rewardExp;
        cardGranted = await addCard(userId, opp.cardReward, 1);
        rewardText = `First win today: ${fmt(gold)} Crowns, ${fmt(exp)} exp and the ${cardGranted.name} card.`;
      } else if (daily.wins < MAX_REPEAT_REWARD_WINS) {
        gold = Math.max(10, Math.round(opp.rewardCrowns * 0.2));
        exp = Math.max(5, Math.round(opp.rewardExp * 0.25));
        rewardText = `Repeat win: ${fmt(gold)} Crowns and ${fmt(exp)} exp. Daily card reward already claimed.`;
      } else {
        rewardText = 'Daily reward limit reached for this opponent. This win is for pride only.';
      }
      if (gold > 0) await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [gold, userId]);
      if (exp > 0) {
        const char = await getChar(userId);
        if (char) await G.addExp(char, exp);
      }
      await run('UPDATE card_daily SET wins = wins + 1, rewarded = $1, updated = $2 WHERE user_id = $3 AND day_key = $4 AND opponent_id = $5',
        [cardGranted ? 1 : daily.rewarded, now(), userId, day, opp.id]);
      reward.gold = gold;
      reward.exp = exp;
      reward.card = cardGranted;
      reward.fullReward = !!cardGranted;
    } else {
      rewardText = 'No reward for a loss. Change your picks and try again.';
    }
  }
  const status = finished ? 'done' : 'open';
  const rewardJson = JSON.stringify(reward);
  await run(`UPDATE card_matches SET used_json = $1, log_json = $2, player_wins = $3, opp_wins = $4, rounds = $5,
    status = $6, won = $7, reward_json = $8, updated = $9, finished = $10 WHERE id = $11`,
  [JSON.stringify(used), JSON.stringify(logRows), playerWins, oppWins, rounds, status, won ? 1 : 0,
    rewardJson, now(), finished ? now() : null, id]);
  if (finished) {
    await log(userId, `Card match vs ${opp.name}: ${won ? 'win' : 'loss'} ${playerWins}-${oppWins}.${rewardText ? ` ${rewardText}` : ''}`);
  }
  const updated = await get('SELECT * FROM card_matches WHERE id = $1', [id]);
  const text = finished
    ? (won ? `You win the match ${playerWins}-${oppWins}! ${rewardText}` : `You lose the match ${oppWins}-${playerWins}. ${rewardText}`)
    : `${roundResult.text} Score: you ${playerWins}, ${opp.name} ${oppWins}.`;
  return {
    ok: true, round: roundResult, finished, won, reward,
    match: matchView(updated), view: await view(userId), text,
  };
}

async function onBossKill(userId, areaId) {
  try {
    const area = Number(areaId);
    const key = `boss_${area}`;
    if (!CARD_BY_KEY[key] || !userId) return null;
    const user = await get('SELECT npc FROM users WHERE id = $1', [userId]);
    if (!user || user.npc) return null;
    const got = await addCard(userId, key, 1);
    if (got) await log(userId, `Card collected: ${got.name}. Open the Card Game page to view your collection.`);
    return got;
  } catch (e) {
    console.error('Card boss hook failed:', e.message);
    return null;
  }
}

function register(app, helpers = {}) {
  const { auth, bad, clean } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Card route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/cards', auth, safe(async (req, res) => {
    res.json(await view(req.userId));
  }));
  app.post('/api/cards/challenge', auth, safe(async (req, res) => {
    const opponentId = clean ? clean(req.body.opponentId, 40) : String(req.body.opponentId || '');
    const r = await startMatch(req.userId, opponentId);
    if (r.error) {
      if (r.matchId) return res.status(400).json({ error: r.error, matchId: r.matchId, view: await view(req.userId) });
      return bad(res, r.error);
    }
    res.json({ ...r, view: await view(req.userId) });
  }));
  app.post('/api/cards/play', auth, safe(async (req, res) => {
    const cardKey = clean ? clean(req.body.cardKey, 40) : String(req.body.cardKey || '');
    const r = await playRound(req.userId, req.body.matchId, cardKey);
    if (r.error) return bad(res, r.error);
    res.json(r);
  }));
}

module.exports = {
  register, view, startMatch, playRound, onBossKill,
  CARD_LIST, CARD_BY_KEY, OPPONENTS, OPP_BY_ID, STARTER_KEYS, MAX_REPEAT_REWARD_WINS,
  addCard, collectionFor, dayKey, dayEnds, roundScore,
};
