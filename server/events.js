'use strict';
// Seasonal events and fashion contests: short timed festivals with daily
// event tasks, community voting on player outfits and cosmetic rewards.
// Outfit looks reuse the existing wardrobe and equipped gear data.
const { db, seed, getChar, addItem, log, now } = require('./db');

const CYCLE_MS = 3 * 86400000;
const TOKEN_THRESHOLD = 2;
const SLOT_ORDER = ['weapon', 'shield', 'helmet', 'body', 'gauntlets', 'legs', 'boots', 'cape', 'earring', 'amulet', 'bracelet', 'ring'];
const SLOT_LABEL = {
  weapon: 'Main Hand', shield: 'Off Hand', helmet: 'Head', body: 'Body', gauntlets: 'Hands',
  legs: 'Legs', boots: 'Feet', cape: 'Cloak', earring: 'Ears', amulet: 'Neck', bracelet: 'Wrists', ring: 'Ring',
};

function cosmetic(id, name, slot, desc) {
  return { id, name, kind: 'gear', slot, cls: null, tier: 0, power: 0, reqLevel: 1, price: 0, cosmetic: true, desc };
}

const THEMES = [
  {
    key: 'lantern',
    name: 'Winter Lantern Festival',
    tagline: 'Warm lights against the long night.',
    place: 'Lantern Square',
    desc: 'Lanterns rise over the square and the whole town shares food, songs and stories. Complete festival tasks and vote for the best dressed adventurers.',
    color: '#8fd8ff',
    festival: cosmetic('event_lantern_cape', 'Lanternlight Cape', 'cape', 'A glow-woven cape from the Winter Lantern Festival. A cosmetic look with no combat power.'),
    fashion: cosmetic('event_lantern_circlet', 'Lanternlight Circlet', 'helmet', 'A bright festival circlet from the Winter Lantern Festival fashion contest. A cosmetic look with no combat power.'),
    tasks: [
      { key: 'visit', name: 'Walk the lantern square', desc: 'Visit the festival grounds and greet the lantern keepers.', tokens: 1 },
      { key: 'stoke', name: 'Light a festival lantern', desc: 'Help the keepers light a lantern for the evening.', tokens: 1 },
    ],
  },
  {
    key: 'blossom',
    name: 'Spring Blossom Fair',
    tagline: 'Petal banners and sweet spring air.',
    place: 'Blossom Market',
    desc: 'The market streets fill with blossom garlands and bright ribbons. Join the fair, trade stories and show off a spring outfit.',
    color: '#ffb7d1',
    festival: cosmetic('event_blossom_cape', 'Blossomfair Cape', 'cape', 'A petal-lined cape from the Spring Blossom Fair. A cosmetic look with no combat power.'),
    fashion: cosmetic('event_blossom_circlet', 'Blossomfair Circlet', 'helmet', 'A flower circlet from the Spring Blossom Fair fashion contest. A cosmetic look with no combat power.'),
    tasks: [
      { key: 'visit', name: 'Stroll the blossom market', desc: 'Visit the fairground stalls and smell the spring flowers.', tokens: 1 },
      { key: 'stoke', name: 'Hang a petal banner', desc: 'Help the stall keepers decorate the lane with blossom banners.', tokens: 1 },
    ],
  },
  {
    key: 'starlight',
    name: 'Starlight Wishing Night',
    tagline: 'Write a wish and send it skyward.',
    place: 'Starfall Terrace',
    desc: 'Paper stars drift over the terrace while townsfolk share wishes. Take part in the festival tasks and vote in the fashion contest.',
    color: '#c4b5ff',
    festival: cosmetic('event_starlight_cape', 'Starlight Cape', 'cape', 'A star-speckled cape from the Starlight Wishing Night. A cosmetic look with no combat power.'),
    fashion: cosmetic('event_starlight_circlet', 'Starlight Circlet', 'helmet', 'A silver star circlet from the Starlight Wishing Night fashion contest. A cosmetic look with no combat power.'),
    tasks: [
      { key: 'visit', name: 'Visit the star terrace', desc: 'Look over the terrace and read the wishes on the wall.', tokens: 1 },
      { key: 'stoke', name: 'Send up a wishing star', desc: 'Write a wish on a paper star and release it with the crowd.', tokens: 1 },
    ],
  },
  {
    key: 'harvest',
    name: 'Harvest Moon Feast',
    tagline: 'Tables full of autumn food and music.',
    place: 'Harvest Hall',
    desc: 'The hall opens its doors for a long autumn feast. Share food, help the cooks and show your finest harvest outfit.',
    color: '#ffcc7a',
    festival: cosmetic('event_harvest_cape', 'Harvestfeast Cape', 'cape', 'A warm autumn cape from the Harvest Moon Feast. A cosmetic look with no combat power.'),
    fashion: cosmetic('event_harvest_circlet', 'Harvestfeast Circlet', 'helmet', 'A leaf-gold circlet from the Harvest Moon Feast fashion contest. A cosmetic look with no combat power.'),
    tasks: [
      { key: 'visit', name: 'Enter the harvest hall', desc: 'Visit the long tables and greet the festival cooks.', tokens: 1 },
      { key: 'stoke', name: 'Set a place at the table', desc: 'Help the cooks set out dishes for the evening feast.', tokens: 1 },
    ],
  },
];

for (const theme of THEMES) {
  for (const item of [theme.festival, theme.fashion]) {
    if (!seed.ITEMS[item.id]) seed.ITEMS[item.id] = item;
  }
}
const THEME_BY_KEY = Object.fromEntries(THEMES.map((t) => [t.key, t]));

db.exec(`
CREATE TABLE IF NOT EXISTS liveevent_progress (
  user_id INTEGER NOT NULL,
  event_key TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_key)
);
CREATE TABLE IF NOT EXISTS liveevent_task_log (
  user_id INTEGER NOT NULL,
  event_key TEXT NOT NULL,
  task_key TEXT NOT NULL,
  day_key TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_key, task_key, day_key)
);
CREATE TABLE IF NOT EXISTS liveevent_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  look_json TEXT NOT NULL DEFAULT '[]',
  votes INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  UNIQUE (event_key, user_id)
);
CREATE INDEX IF NOT EXISTS liveevent_entries_event ON liveevent_entries (event_key, votes DESC, id ASC);
CREATE TABLE IF NOT EXISTS liveevent_votes (
  event_key TEXT NOT NULL,
  entry_id INTEGER NOT NULL,
  voter_id INTEGER NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (event_key, voter_id)
);
CREATE TABLE IF NOT EXISTS liveevent_claims (
  user_id INTEGER NOT NULL,
  event_key TEXT NOT NULL,
  reward_key TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_key, reward_key)
);
`);

const parse = (json, fallback) => {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
};
function dayKey(at = now()) { return new Date(at).toISOString().slice(0, 10); }

function currentCycle(at = now()) {
  const cycleStart = Math.floor(at / CYCLE_MS) * CYCLE_MS;
  const index = Math.floor(at / CYCLE_MS) % THEMES.length;
  const theme = THEMES[index];
  const nextTheme = THEMES[(index + 1) % THEMES.length];
  return {
    theme, eventKey: `${theme.key}:${cycleStart}`,
    start: cycleStart, ends: cycleStart + CYCLE_MS, nextTheme,
  };
}

function progressOf(userId, eventKey) {
  const row = db.prepare('SELECT tokens FROM liveevent_progress WHERE user_id = ? AND event_key = ?').get(userId, eventKey);
  return row ? row.tokens : 0;
}

function taskDone(userId, eventKey, taskKey, day = dayKey()) {
  return !!db.prepare('SELECT 1 FROM liveevent_task_log WHERE user_id = ? AND event_key = ? AND task_key = ? AND day_key = ?')
    .get(userId, eventKey, taskKey, day);
}

function claimedKeys(userId, eventKey) {
  const rows = db.prepare('SELECT reward_key FROM liveevent_claims WHERE user_id = ? AND event_key = ?').all(userId, eventKey);
  return new Set(rows.map((r) => r.reward_key));
}

function outfitLook(userId) {
  const equipped = db.prepare('SELECT i.item_id, i.rarity, i.upgrade FROM items i WHERE i.owner = ? AND i.equipped = 1').all(userId);
  const bySlot = new Map();
  for (const row of equipped) {
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear' || !def.slot) continue;
    bySlot.set(def.slot, { itemId: row.item_id, name: def.name, glamour: false });
  }
  let lookFor = null;
  try { lookFor = require('./trade').lookFor; } catch { /* wardrobe optional */ }
  if (lookFor) {
    for (const slot of SLOT_ORDER) {
      try {
        const look = lookFor(userId, slot);
        if (look && look.name) bySlot.set(slot, { itemId: look.itemId || '', name: look.name, glamour: true });
      } catch { /* ignore look errors */ }
    }
  }
  const out = [];
  for (const slot of SLOT_ORDER) {
    const item = bySlot.get(slot);
    if (!item) continue;
    out.push({
      slot, slotLabel: SLOT_LABEL[slot] || slot, itemId: item.itemId,
      name: item.name, glamour: !!item.glamour,
    });
  }
  if (!out.length) {
    out.push({ slot: 'body', slotLabel: 'Body', itemId: '', name: 'Adventurer Garb', glamour: false });
  }
  return out.slice(0, 8);
}

function entryView(row, userId, votedEntryId) {
  const look = parse(row.look_json, []);
  return {
    id: row.id, username: row.username, title: row.title, note: row.note || '',
    look, lookText: look.map((l) => l.name).join(', '),
    votes: row.votes || 0, mine: row.user_id === userId,
    voted: votedEntryId === row.id,
    canVote: row.user_id !== userId && !votedEntryId,
    created: row.created, updated: row.updated,
  };
}

function view(userId, at = now()) {
  const cycle = currentCycle(at);
  const { theme, eventKey } = cycle;
  const char = getChar(userId);
  const username = char ? (db.prepare('SELECT username FROM users WHERE id = ?').get(userId)?.username || 'Adventurer') : 'Adventurer';
  const tokens = progressOf(userId, eventKey);
  const claimed = claimedKeys(userId, eventKey);
  const day = dayKey(at);
  const entries = db.prepare('SELECT * FROM liveevent_entries WHERE event_key = ? ORDER BY votes DESC, created ASC, id ASC').all(eventKey);
  const voteRow = db.prepare('SELECT entry_id FROM liveevent_votes WHERE event_key = ? AND voter_id = ?').get(eventKey, userId);
  const votedEntryId = voteRow ? voteRow.entry_id : null;
  const mapped = entries.map((r) => entryView(r, userId, votedEntryId));
  const myEntry = mapped.find((e) => e.mine) || null;
  const myEntryRow = entries.find((r) => r.user_id === userId) || null;
  const historyRows = db.prepare(`SELECT e.*, e.event_key AS past_event_key FROM liveevent_entries e
    WHERE e.event_key != ? AND e.votes > 0 ORDER BY e.event_key DESC, e.votes DESC, e.id ASC LIMIT 12`).all(eventKey);
  const past = historyRows.map((r) => {
    const themeKey = String(r.event_key || '').split(':')[0];
    const pastTheme = THEME_BY_KEY[themeKey];
    return {
      eventName: pastTheme ? pastTheme.name : r.event_key, eventKey: r.event_key,
      username: r.username, title: r.title, votes: r.votes, lookText: parse(r.look_json, []).map((l) => l.name).join(', '),
    };
  });
  const tasks = theme.tasks.map((t) => ({
    ...t, doneToday: taskDone(userId, eventKey, t.key, day),
  }));
  const festivalClaimed = claimed.has('festival');
  const fashionClaimed = claimed.has('fashion');
  return {
    now: at,
    event: {
      key: theme.key, eventKey, name: theme.name, tagline: theme.tagline, place: theme.place,
      desc: theme.desc, color: theme.color, start: cycle.start, ends: cycle.ends,
      endsIn: Math.max(0, cycle.ends - at),
      tokens, tokenThreshold: TOKEN_THRESHOLD,
      canClaimFestival: tokens >= TOKEN_THRESHOLD && !festivalClaimed,
      festivalClaimed,
      rewards: {
        festival: { id: 'festival', name: theme.festival.name, itemId: theme.festival.id, desc: theme.festival.desc },
        fashion: { id: 'fashion', name: theme.fashion.name, itemId: theme.fashion.id, desc: theme.fashion.desc },
      },
      tasks,
    },
    contest: {
      entries: mapped, entryCount: mapped.length, myEntry,
      votedEntryId, hasVoted: !!votedEntryId,
      fashionClaimed,
      canClaimFashion: !!myEntry && myEntry.votes >= 1 && !fashionClaimed,
      claimThreshold: 1,
      rules: 'Enter once per event with your current outfit look. Each player gets one vote and cannot vote for their own entry. An entry with at least 1 vote can claim the contest cosmetic reward once.',
    },
    upcoming: {
      name: cycle.nextTheme.name, tagline: cycle.nextTheme.tagline,
      startsAt: cycle.ends, startsIn: Math.max(0, cycle.ends - at),
    },
    history: past,
    username,
    character: char ? { className: char.class, level: char.level } : null,
  };
}

/* ------------------------------------------------------------------ actions */
function doTask(userId, taskId, at = now()) {
  const cycle = currentCycle(at);
  const { theme, eventKey } = cycle;
  const task = theme.tasks.find((t) => t.key === taskId);
  if (!task) return { error: 'That festival task does not exist.' };
  const day = dayKey(at);
  const info = db.prepare(`INSERT OR IGNORE INTO liveevent_task_log (user_id, event_key, task_key, day_key, created) VALUES (?,?,?,?,?)`)
    .run(userId, eventKey, task.key, day, at);
  if (!info.changes) return { error: 'You already did that task today. Come back after the daily reset.' };
  db.prepare(`INSERT INTO liveevent_progress (user_id, event_key, tokens, updated) VALUES (?,?,?,?)
    ON CONFLICT(user_id, event_key) DO UPDATE SET tokens = tokens + excluded.tokens, updated = excluded.updated`)
    .run(userId, eventKey, task.tokens, at);
  const text = `${task.name}: +${task.tokens} event token${task.tokens === 1 ? '' : 's'}.`;
  log(userId, `${theme.name}: ${text}`);
  return { ok: true, text, task: task.key };
}

function claimFestival(userId, at = now()) {
  const cycle = currentCycle(at);
  const { theme, eventKey } = cycle;
  const tokens = progressOf(userId, eventKey);
  if (tokens < TOKEN_THRESHOLD) return { error: `You need ${TOKEN_THRESHOLD} event tokens to claim the festival reward. You have ${tokens}.` };
  if (claimedKeys(userId, eventKey).has('festival')) return { error: 'You already claimed the festival reward for this event.' };
  const item = theme.festival;
  const owns = db.prepare('SELECT 1 FROM items WHERE owner = ? AND item_id = ?').get(userId, item.id);
  if (!owns) addItem(userId, item.id, 1);
  db.prepare('INSERT INTO liveevent_claims (user_id, event_key, reward_key, claimed_at) VALUES (?,?,?,?)')
    .run(userId, eventKey, 'festival', at);
  const text = owns ? `You already own ${item.name}. The festival reward is marked as claimed.` : `Festival reward claimed: ${item.name}!`;
  log(userId, `${theme.name}: ${text}`);
  return { ok: true, text, item: { id: item.id, name: item.name }, owned: !!owns };
}

function enterFashion(userId, body, at = now()) {
  const clean = (v, max) => String(v ?? '').trim().slice(0, max);
  const title = clean(body.title ?? body.name, 40);
  const note = clean(body.note, 120);
  if (title.length < 2) return { error: 'Enter a contest title of at least 2 characters.' };
  const cycle = currentCycle(at);
  const { theme, eventKey } = cycle;
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const username = db.prepare('SELECT username FROM users WHERE id = ?').get(userId)?.username || 'Adventurer';
  const existing = db.prepare('SELECT * FROM liveevent_entries WHERE event_key = ? AND user_id = ?').get(eventKey, userId);
  const look = outfitLook(userId);
  if (existing) {
    if (existing.votes > 0) return { error: 'Your entry already has votes and cannot be changed.' };
    db.prepare(`UPDATE liveevent_entries SET title = ?, note = ?, look_json = ?, updated = ? WHERE id = ?`)
      .run(title, note, JSON.stringify(look), at, existing.id);
    log(userId, `${theme.name}: updated fashion contest entry "${title}".`);
    return { ok: true, text: `Your fashion contest entry "${title}" is updated.`, updated: true };
  }
  const info = db.prepare(`INSERT INTO liveevent_entries (event_key, user_id, username, title, note, look_json, created, updated)
    VALUES (?,?,?,?,?,?,?,?)`).run(eventKey, userId, username, title, note, JSON.stringify(look), at, at);
  log(userId, `${theme.name}: entered the fashion contest as "${title}".`);
  return { ok: true, text: `You enter the fashion contest as "${title}".`, entryId: Number(info.lastInsertRowid) };
}

function voteFashion(userId, entryId, at = now()) {
  const cycle = currentCycle(at);
  const { eventKey } = cycle;
  const entry = db.prepare('SELECT * FROM liveevent_entries WHERE id = ? AND event_key = ?').get(entryId, eventKey);
  if (!entry) return { error: 'That fashion contest entry is not in the active event.' };
  if (entry.user_id === userId) return { error: 'You cannot vote for your own entry.' };
  const already = db.prepare('SELECT entry_id FROM liveevent_votes WHERE event_key = ? AND voter_id = ?').get(eventKey, userId);
  if (already) return { error: 'You already voted in this fashion contest.' };
  db.transaction(() => {
    db.prepare('INSERT INTO liveevent_votes (event_key, entry_id, voter_id, created) VALUES (?,?,?,?)').run(eventKey, entryId, userId, at);
    db.prepare('UPDATE liveevent_entries SET votes = votes + 1, updated = ? WHERE id = ?').run(at, entryId);
  })();
  log(userId, `${cycle.theme.name}: voted for ${entry.username}'s fashion contest entry "${entry.title}".`);
  return { ok: true, text: `You vote for ${entry.username}'s entry "${entry.title}".` };
}

function claimFashion(userId, entryId, at = now()) {
  const cycle = currentCycle(at);
  const { theme, eventKey } = cycle;
  const entry = db.prepare('SELECT * FROM liveevent_entries WHERE id = ? AND user_id = ? AND event_key = ?').get(entryId, userId, eventKey);
  if (!entry) return { error: 'You do not have an entry in the active fashion contest.' };
  if ((entry.votes || 0) < 1) return { error: 'Your entry needs at least 1 vote before you can claim the fashion reward.' };
  if (claimedKeys(userId, eventKey).has('fashion')) return { error: 'You already claimed the fashion contest reward for this event.' };
  const item = theme.fashion;
  const owns = db.prepare('SELECT 1 FROM items WHERE owner = ? AND item_id = ?').get(userId, item.id);
  if (!owns) addItem(userId, item.id, 1);
  db.prepare('INSERT INTO liveevent_claims (user_id, event_key, reward_key, claimed_at) VALUES (?,?,?,?)')
    .run(userId, eventKey, 'fashion', at);
  const text = owns ? `You already own ${item.name}. The fashion reward is marked as claimed.` : `Fashion contest reward claimed: ${item.name}!`;
  log(userId, `${theme.name}: ${text}`);
  return { ok: true, text, item: { id: item.id, name: item.name }, owned: !!owns };
}

/* ------------------------------------------------------------------ routes */
function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Events route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  const send = (res, result, userId) => {
    if (result.error) return bad(res, result.error);
    res.json({
      ...result,
      view: view(userId),
      state: stateFor ? stateFor(userId) : undefined,
    });
  };

  app.get('/api/events', auth, safe((req, res) => res.json(view(req.userId))));

  app.post('/api/events/task', auth, safe((req, res) => {
    const taskId = String(req.body.taskId || '').trim();
    const result = doTask(req.userId, taskId);
    if (result.error) return bad(res, result.error);
    res.json({ ...result, view: view(req.userId), state: stateFor ? stateFor(req.userId) : undefined });
  }));

  app.post('/api/events/reward/claim', auth, safe((req, res) => {
    send(res, claimFestival(req.userId), req.userId);
  }));

  app.post('/api/events/fashion/enter', auth, safe((req, res) => {
    send(res, enterFashion(req.userId, req.body || {}), req.userId);
  }));

  app.post('/api/events/fashion/vote', auth, safe((req, res) => {
    const entryId = parseInt(req.body.entryId, 10);
    if (!Number.isFinite(entryId)) return bad(res, 'Pick a fashion contest entry.');
    send(res, voteFashion(req.userId, entryId), req.userId);
  }));

  app.post('/api/events/fashion/claim', auth, safe((req, res) => {
    const entryId = parseInt(req.body.entryId, 10);
    if (!Number.isFinite(entryId)) return bad(res, 'Pick your fashion contest entry.');
    send(res, claimFashion(req.userId, entryId), req.userId);
  }));
}

module.exports = {
  register, THEMES, CYCLE_MS, TOKEN_THRESHOLD, view, currentCycle,
  doTask, claimFestival, enterFashion, voteFashion, claimFashion, outfitLook,
};
