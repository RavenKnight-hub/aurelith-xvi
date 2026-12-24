'use strict';
// Async Postgres port of server/fishing.js. The SQLite module stays in server/.
const { get, run, seed, getChar, addItem, log, now } = require('./db');
require('./professions');

const DEFAULT_WAIT_MIN = 2000;
const DEFAULT_WAIT_SPAN = 3000;
const DEFAULT_WINDOW = 3000;
const MAX_LEVEL = 100;

const SPOTS = [
  { key: 'pond', name: 'Mill Pond', desc: 'Calm water beside the old mill wheel. Easy fishing for a quiet afternoon.', hqBonus: 0, rareBonus: 0 },
  { key: 'reeds', name: 'Reed Bank', desc: 'Tall reeds sway in the shallows. Small fish gather here in numbers.', hqBonus: 0.03, rareBonus: 0.01 },
  { key: 'bridge', name: 'Old Bridge', desc: 'Weathered planks over deep green water. Bigger fish hide under the arch.', hqBonus: 0.01, rareBonus: 0.03 },
  { key: 'pool', name: 'Deep Pool', desc: 'Still, dark water far from the bank. Patient anglers find rare catches here.', hqBonus: 0.02, rareBonus: 0.05 },
];
const SPOT_BY_KEY = Object.fromEntries(SPOTS.map((s) => [s.key, s]));

function numEnv(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function expNeed(level) {
  return 40 + Math.max(1, Number(level) || 1) * 20;
}

function tierForChar(char) {
  return Math.max(0, Math.min(9, Math.floor(((char ? char.level : 1) - 1) / 30)));
}

async function ensureProfile(userId) {
  const row = await get('SELECT * FROM fishing_profile WHERE user_id = $1', [userId]);
  if (row) return row;
  await run("INSERT INTO fishing_profile (user_id, casts, catches, best_catch, best_tier, level, exp, updated) VALUES ($1,0,0,'',0,1,0,$2)",
    [userId, now()]);
  return get('SELECT * FROM fishing_profile WHERE user_id = $1', [userId]);
}

async function activeCast(userId, t = now()) {
  const row = await get('SELECT * FROM fishing_casts WHERE user_id = $1', [userId]);
  if (!row) return null;
  if (t > row.expires_at) {
    await run('DELETE FROM fishing_casts WHERE user_id = $1', [userId]);
    return null;
  }
  return row;
}

function fishView(tier) {
  const fishId = `fish_${tier}`;
  const hqId = `hq_fish_${tier}`;
  const rareTier = Math.min(9, tier + 1);
  const rareId = tier >= 9 ? 'fish_9' : `fish_${rareTier}`;
  const nameOf = (id) => seed.ITEMS[id]?.name || id;
  return {
    tier,
    tierLabel: `Tier ${tier + 1}`,
    id: fishId,
    name: nameOf(fishId),
    hqId,
    hqName: nameOf(hqId),
    rareId,
    rareName: nameOf(rareId),
  };
}

async function view(userId, charArg) {
  const char = charArg || await getChar(userId);
  await ensureProfile(userId);
  const t = now();
  const prof = await get('SELECT * FROM fishing_profile WHERE user_id = $1', [userId]);
  const cast = await activeCast(userId, t);
  const tier = tierForChar(char);
  let castView = null;
  if (cast) {
    const spot = SPOT_BY_KEY[cast.spot] || SPOTS[0];
    const biting = t >= cast.bite_at;
    castView = {
      spot: spot.key, spotName: spot.name,
      started: cast.started, biteAt: cast.bite_at, expiresAt: cast.expires_at,
      status: biting ? 'biting' : 'waiting',
      waitLeft: Math.max(0, cast.bite_at - t),
      windowLeft: Math.max(0, cast.expires_at - t),
    };
  }
  return {
    tier,
    fish: fishView(tier),
    spots: SPOTS.map((s) => ({
      key: s.key, name: s.name, desc: s.desc,
      hqChance: Math.round((0.15 + s.hqBonus) * 100),
      rareChance: Math.round((0.06 + s.rareBonus) * 100),
    })),
    cast: castView,
    stats: {
      casts: prof.casts, catches: prof.catches,
      level: prof.level, exp: prof.exp, need: expNeed(prof.level),
      max: prof.level >= MAX_LEVEL,
      best: prof.best_catch || null, bestTier: prof.best_tier || 0,
    },
  };
}

async function addFishingExp(userId, amount) {
  const prof = await ensureProfile(userId);
  let level = prof.level;
  let exp = prof.exp + Math.max(0, amount);
  let gained = 0;
  while (level < MAX_LEVEL && exp >= expNeed(level)) {
    exp -= expNeed(level);
    level++;
    gained++;
  }
  if (level >= MAX_LEVEL) exp = 0;
  await run('UPDATE fishing_profile SET level = $1, exp = $2, updated = $3 WHERE user_id = $4', [level, exp, now(), userId]);
  return { level, exp, gained };
}

async function cast(userId, body = {}) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  await ensureProfile(userId);
  const t = now();
  const existing = await activeCast(userId, t);
  if (existing) return { error: 'You already have a line in the water. Wait for a bite or reel it in.' };
  const wanted = String(body.spot || 'pond');
  const spot = SPOT_BY_KEY[wanted] || SPOTS[0];
  const overrideWait = numEnv('FISH_WAIT_MS', 0);
  const wait = overrideWait > 0 ? overrideWait : DEFAULT_WAIT_MIN + Math.floor(Math.random() * DEFAULT_WAIT_SPAN);
  const windowMs = numEnv('FISH_WINDOW_MS', DEFAULT_WINDOW);
  const biteAt = t + wait;
  const expiresAt = biteAt + windowMs;
  await run(`INSERT INTO fishing_casts (user_id, spot, started, bite_at, expires_at, status, created)
    VALUES ($1,$2,$3,$4,$5,'active',$6)
    ON CONFLICT(user_id) DO UPDATE SET spot = excluded.spot, started = excluded.started, bite_at = excluded.bite_at,
      expires_at = excluded.expires_at, status = 'active', created = excluded.created`,
  [userId, spot.key, t, biteAt, expiresAt, t]);
  await run('UPDATE fishing_profile SET casts = casts + 1, updated = $1 WHERE user_id = $2', [t, userId]);
  await log(userId, `Fishing: cast a line at ${spot.name}.`);
  return {
    ok: true,
    text: `You cast your line into the ${spot.name}. Watch the float and strike when it dips.`,
    cast: { spot: spot.key, spotName: spot.name, started: t, biteAt, expiresAt },
    view: await view(userId, char),
  };
}

async function strike(userId) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  await ensureProfile(userId);
  const t = now();
  const row = await get('SELECT * FROM fishing_casts WHERE user_id = $1', [userId]);
  if (!row) return { error: 'You do not have a line in the water. Cast first.' };
  if (t < row.bite_at) return { error: 'Nothing is biting yet. Wait for the float to dip.' };
  if (t > row.expires_at) {
    await run('DELETE FROM fishing_casts WHERE user_id = $1', [userId]);
    await log(userId, 'Fishing: struck too late and the fish got away.');
    return { ok: true, caught: false, text: 'Too slow. The fish got away.', view: await view(userId, char) };
  }
  await run('DELETE FROM fishing_casts WHERE user_id = $1', [userId]);
  const spot = SPOT_BY_KEY[row.spot] || SPOTS[0];
  const tier = tierForChar(char);
  const items = [];

  const qty = Math.random() < 0.4 ? 2 : 1;
  const mainId = `fish_${tier}`;
  await addItem(userId, mainId, qty);
  items.push({ itemId: mainId, name: seed.ITEMS[mainId].name, qty });
  const parts = [`${qty} x ${seed.ITEMS[mainId].name}`];

  let hq = false;
  const hqChance = 0.15 + (spot.hqBonus || 0);
  if (Math.random() < hqChance) {
    const hqId = `hq_fish_${tier}`;
    await addItem(userId, hqId, 1);
    items.push({ itemId: hqId, name: seed.ITEMS[hqId].name, qty: 1 });
    parts.push(`1 x ${seed.ITEMS[hqId].name}`);
    hq = true;
  }

  let rare = null;
  const rareChance = 0.06 + (spot.rareBonus || 0);
  if (Math.random() < rareChance) {
    const rareTier = tier >= 9 ? 9 : tier + 1;
    const rareId = `fish_${rareTier}`;
    const rareQty = tier >= 9 ? 2 : 1;
    await addItem(userId, rareId, rareQty);
    rare = { itemId: rareId, name: seed.ITEMS[rareId].name, qty: rareQty };
    items.push(rare);
    parts.push(`Rare catch: ${rareQty} x ${rare.name}`);
  }

  let gold = 0;
  if (Math.random() < 0.12) {
    gold = 15 + tier * 25 + Math.floor(Math.random() * 21);
    await run('UPDATE chars SET gold = gold + $1 WHERE user_id = $2', [gold, userId]);
    parts.push(`${gold.toLocaleString('en-GB')} Crowns from a lost coin purse`);
  }

  const expGain = 12 + tier * 3 + (rare ? 6 : 0) + (hq ? 3 : 0);
  const progress = await addFishingExp(userId, expGain);

  const caughtName = rare ? rare.name : seed.ITEMS[mainId].name;
  const caughtTier = rare ? Math.min(9, tier + 1) : tier;
  const prof = await get('SELECT * FROM fishing_profile WHERE user_id = $1', [userId]);
  const keepOld = prof.best_catch && (prof.best_tier || 0) > caughtTier;
  await run('UPDATE fishing_profile SET catches = catches + 1, best_catch = $1, best_tier = $2, updated = $3 WHERE user_id = $4',
    [keepOld ? prof.best_catch : caughtName, keepOld ? prof.best_tier : caughtTier, now(), userId]);

  let text = `You strike and land ${parts.join(', ')}. Fishing exp +${expGain}.`;
  if (progress.gained > 0) text += ` Fishing level up! You are now level ${progress.level}.`;
  await log(userId, `Fishing: caught ${parts.join(', ')}.`);

  return {
    ok: true, caught: true, tier, hq, rare, gold, expGain, levelsGained: progress.gained,
    items, text,
    view: await view(userId, char),
  };
}

async function reel(userId) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  await ensureProfile(userId);
  const row = await get('SELECT * FROM fishing_casts WHERE user_id = $1', [userId]);
  if (!row) return { error: 'You do not have a line in the water.' };
  await run('DELETE FROM fishing_casts WHERE user_id = $1', [userId]);
  return { ok: true, text: 'You reel in your empty line.', view: await view(userId, char) };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Fishing route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/fishing', auth, safe(async (req, res) => {
    res.json(await view(req.userId));
  }));
  app.post('/api/fishing/cast', auth, safe(async (req, res) => {
    const r = await cast(req.userId, req.body || {});
    if (r.error) return bad(res, r.error);
    if (stateFor) r.state = await stateFor(req.userId);
    res.json(r);
  }));
  app.post('/api/fishing/strike', auth, safe(async (req, res) => {
    const r = await strike(req.userId);
    if (r.error) return bad(res, r.error);
    if (stateFor) r.state = await stateFor(req.userId);
    res.json(r);
  }));
  app.post('/api/fishing/reel', auth, safe(async (req, res) => {
    const r = await reel(req.userId);
    if (r.error) return bad(res, r.error);
    if (stateFor) r.state = await stateFor(req.userId);
    res.json(r);
  }));
}

module.exports = { register, view, cast, strike, reel, SPOTS, expNeed, tierForChar };
