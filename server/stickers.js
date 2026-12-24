'use strict';
// Weekly sticker book: duty clears add one random sticker to a 3x3 board.
// Filled rows, columns and diagonals can be claimed once per week for bonus
// rewards. The board resets on Monday at 00:00 UTC.
const { db, getChar } = require('./db');
const G = require('./game');
const now = () => Date.now();
const fmt = G.fmt;

const STICKERS = [
  { id: 'dawn_star', name: 'Dawn Star', symbol: '✦', color: '#f2d795' },
  { id: 'moonsilver', name: 'Moonsilver', symbol: '☾', color: '#b9d6ff' },
  { id: 'ember_rose', name: 'Ember Rose', symbol: '✿', color: '#ff9d7a' },
  { id: 'river_pearl', name: 'River Pearl', symbol: '●', color: '#a8e4ff' },
  { id: 'storm_bell', name: 'Storm Bell', symbol: '♜', color: '#c7a8ff' },
  { id: 'oak_heart', name: 'Oak Heart', symbol: '◆', color: '#a9d38b' },
  { id: 'crown_lily', name: 'Crown Lily', symbol: '★', color: '#ffe38f' },
  { id: 'mountain_guard', name: 'Mountain Guard', symbol: '▲', color: '#d2c4a5' },
  { id: 'fox_fire', name: 'Fox Fire', symbol: '✧', color: '#ffc76b' },
  { id: 'harbor_gull', name: 'Harbor Gull', symbol: '❖', color: '#d6ecff' },
  { id: 'frost_bloom', name: 'Frost Bloom', symbol: '❄', color: '#9de8ff' },
  { id: 'lantern_moth', name: 'Lantern Moth', symbol: '✹', color: '#ffbf8a' },
];
const STICKER_BY_ID = Object.fromEntries(STICKERS.map((s) => [s.id, s]));

const ROW_REWARD = { gold: 500, gems: 1, jade: 0 };
const COL_REWARD = { gold: 800, gems: 1, jade: 0 };
const DIAG_REWARD = { gold: 1200, gems: 2, jade: 0 };

const LINES = [
  { id: 'row-0', kind: 'row', name: 'Top Row', indexes: [0, 1, 2], reward: ROW_REWARD },
  { id: 'row-1', kind: 'row', name: 'Middle Row', indexes: [3, 4, 5], reward: ROW_REWARD },
  { id: 'row-2', kind: 'row', name: 'Bottom Row', indexes: [6, 7, 8], reward: ROW_REWARD },
  { id: 'col-0', kind: 'column', name: 'Left Column', indexes: [0, 3, 6], reward: COL_REWARD },
  { id: 'col-1', kind: 'column', name: 'Middle Column', indexes: [1, 4, 7], reward: COL_REWARD },
  { id: 'col-2', kind: 'column', name: 'Right Column', indexes: [2, 5, 8], reward: COL_REWARD },
  { id: 'diag-0', kind: 'diagonal', name: 'Main Diagonal', indexes: [0, 4, 8], reward: DIAG_REWARD },
  { id: 'diag-1', kind: 'diagonal', name: 'Other Diagonal', indexes: [2, 4, 6], reward: DIAG_REWARD },
];
const LINE_BY_ID = Object.fromEntries(LINES.map((l) => [l.id, l]));

db.exec(`CREATE TABLE IF NOT EXISTS sticker_boards (
  user_id INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  cells TEXT NOT NULL DEFAULT '[]',
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, week_key)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS sticker_line_claims (
  user_id INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  line_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, week_key, line_id)
)`);

function weekKey(t = now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return new Date(mon).toISOString().slice(0, 10);
}

function weeklyResetAt(t = now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  const mon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  return mon + 7 * 86400000;
}

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function normalizeCells(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = new Array(9).fill(null);
  for (let i = 0; i < 9; i++) if (arr[i] && STICKER_BY_ID[arr[i]]) out[i] = arr[i];
  return out;
}

function boardRow(userId, week = weekKey()) {
  let row = db.prepare('SELECT * FROM sticker_boards WHERE user_id = ? AND week_key = ?').get(userId, week);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO sticker_boards (user_id, week_key, cells, updated) VALUES (?,?,?,?)')
      .run(userId, week, '[]', now());
    row = db.prepare('SELECT * FROM sticker_boards WHERE user_id = ? AND week_key = ?').get(userId, week);
  }
  return { ...row, cells: normalizeCells(parse(row.cells, [])) };
}

function completeLines(cells, claimedSet) {
  return LINES.map((line) => {
    const complete = line.indexes.every((i) => !!cells[i]);
    const claimed = claimedSet.has(line.id);
    return {
      ...line, reward: { ...line.reward },
      complete, claimed,
      claimable: complete && !claimed,
      canClaim: complete && !claimed,
    };
  });
}

function view(userId) {
  const week = weekKey();
  const row = boardRow(userId, week);
  const cells = row.cells;
  const claimed = new Set(db.prepare('SELECT line_id FROM sticker_line_claims WHERE user_id = ? AND week_key = ?').all(userId, week).map((r) => r.line_id));
  const lines = completeLines(cells, claimed);
  const filled = cells.filter(Boolean).length;
  const collection = {};
  for (const id of cells) if (id) collection[id] = (collection[id] || 0) + 1;
  return {
    weekKey: week,
    resetsAt: weeklyResetAt(),
    cells: cells.map((id, index) => ({
      index,
      sticker: id ? { ...STICKER_BY_ID[id] } : null,
    })),
    board: cells.map((id) => (id ? { ...STICKER_BY_ID[id] } : null)),
    filled,
    total: 9,
    empty: 9 - filled,
    full: filled >= 9,
    lines,
    completedLines: lines.filter((l) => l.complete),
    claimableLines: lines.filter((l) => l.canClaim),
    pool: STICKERS.map((s) => ({ ...s, count: collection[s.id] || 0 })),
    collection,
  };
}

// Called by the Duty Finder reward code once per real player on a clear.
function onDutyClear(userId, run) {
  if (!userId) return null;
  const week = weekKey();
  const row = boardRow(userId, week);
  const cells = row.cells;
  const empty = [];
  for (let i = 0; i < 9; i++) if (!cells[i]) empty.push(i);
  if (!empty.length) return null;
  const index = empty[0];
  const sticker = STICKERS[Math.floor(Math.random() * STICKERS.length)];
  cells[index] = sticker.id;
  db.prepare('UPDATE sticker_boards SET cells = ?, updated = ? WHERE user_id = ? AND week_key = ?')
    .run(JSON.stringify(cells), now(), userId, week);
  return `Sticker book: got ${sticker.name}.`;
}

function claimLine(userId, body = {}) {
  const lineId = String(body.lineId || body.line || body.id || '').trim();
  const line = LINE_BY_ID[lineId];
  if (!line) return { error: 'Pick a valid sticker book line.' };
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const week = weekKey();
  const row = boardRow(userId, week);
  if (!line.indexes.every((i) => !!row.cells[i])) {
    return { error: `${line.name} is not complete yet. It needs ${line.indexes.filter((i) => !row.cells[i]).length} more sticker${line.indexes.filter((i) => !row.cells[i]).length === 1 ? '' : 's'}.` };
  }
  const already = db.prepare('SELECT 1 FROM sticker_line_claims WHERE user_id = ? AND week_key = ? AND line_id = ?').get(userId, week, line.id);
  if (already) return { error: `${line.name} is already claimed this week.` };
  db.prepare('INSERT INTO sticker_line_claims (user_id, week_key, line_id, claimed_at) VALUES (?,?,?,?)')
    .run(userId, week, line.id, now());
  db.prepare('UPDATE chars SET gold = gold + ?, jade = jade + ? WHERE user_id = ?')
    .run(line.reward.gold, line.reward.jade, userId);
  if (line.reward.gems > 0) G.addGems(userId, line.reward.gems);
  const parts = [`${fmt(line.reward.gold)} Crowns`, `${line.reward.gems} gem${line.reward.gems === 1 ? '' : 's'}`];
  if (line.reward.jade) parts.push(`${fmt(line.reward.jade)} Spiritstone`);
  const text = `Claimed ${line.name}: ${parts.join(', ')}.`;
  try { require('./db').log(userId, `Sticker book: claimed ${line.name}.`); } catch { /* log is optional */ }
  return { ok: true, lineId: line.id, name: line.name, reward: { ...line.reward }, text, view: view(userId), state: null };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor, clean } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); } catch (e) {
      console.error('Sticker route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/stickers', auth, safe((req, res) => {
    res.json(view(req.userId));
  }));
  app.post('/api/stickers/claim', auth, safe((req, res) => {
    const body = req.body || {};
    const lineId = clean ? clean(body.lineId || body.line || body.id, 30) : (body.lineId || body.line || body.id);
    const r = claimLine(req.userId, { lineId });
    if (r.error) return bad(res, r.error);
    if (stateFor) r.state = stateFor(req.userId);
    res.json(r);
  }));
}

module.exports = {
  register, view, onDutyClear, claimLine, weekKey, weeklyResetAt,
  STICKERS, LINES, ROW_REWARD, COL_REWARD, DIAG_REWARD,
};
