'use strict';
// Async Postgres port of direct index routes: Gil orders, guilds, bosses,
// dungeons, FATEs, relics, mail and notices.
const PDB = require('./db');
const { get, all, run, transaction, getChar, addItem, log, now } = PDB;
const G = require('./game');
const CL = require('../classes');
const LBM = require('../limitbreak');
const seed = require('../seed');
const GUILD = require('./guild');
const GB = require('./guildboss');
const DUNGEONS = require('./dungeons');
const FATES = require('./fates');
const RL = require('./relic');
const COURIER = require('./mail');
const MOUNTS = require('./mounts');
const GC = require('./gc');
const B = require('./boosts');
const PETS = require('./pets');
const PROF = require('./professions');
const TITLES = require('./titles');
const STORY = require('./story');
const TICKETS = require('./tickets');
const CARDS = require('./cards');

const { ITEMS, AREA_BY_ID, AREAS } = G;

const STAFF_RANK = { player: 0, support: 1, moderator: 2, community: 3, admin: 4, owner: 5 };

async function myRole(userId) {
  const u = await get('SELECT role FROM users WHERE id = $1', [userId]);
  const role = (u && u.role) || 'player';
  return { role, rank: STAFF_RANK[role] || 0 };
}

async function staffLog(actorId, actorName, action, targetId, targetName, detail) {
  await run('INSERT INTO staff_log (actor,actor_name,action,target,target_name,detail,created) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [actorId, actorName, action, targetId || null, targetName || '', detail || '', now()]);
}

async function actorName(userId) {
  const row = await get('SELECT username FROM users WHERE id = $1', [userId]);
  return (row && row.username) || 'Owner';
}

// ---------- Gil Shop ------------------------------------------------------
const GIL_ZELLE_PHONE = '9047295894';
const GIL_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'];
const GIL_BULK = [[20, 5], [50, 10], [100, 15], [200, 20], [500, 25], [1000, 30], [2000, 35], [5000, 40]];

function gilQuote(amount) {
  const bulkPct = GIL_BULK.reduce((best, [min, pct]) => amount >= min ? pct : best, 0);
  return { gil: Math.round(amount * 25 * 6 * 1.25 * (1 + bulkPct / 100)), credits: amount * 10 * 2, bulkPct };
}

function gilOrderView(row, viewerId) {
  return {
    id: row.id, userId: row.user_id, username: row.username, giftTo: row.gift_to || '',
    recipientName: row.recipient_name || row.username, amount: row.amount, currency: row.currency,
    gil: row.gil, credits: row.credits, reference: row.reference, status: row.status,
    created: row.created, updated: row.updated, mine: row.user_id === viewerId,
  };
}

async function bossFor(areaId, force, night) {
  let boss = await get('SELECT * FROM bosses WHERE area_id = $1 AND dead = 0 AND ends > $2 ORDER BY id DESC', [areaId, now()]);
  if (!boss && force !== false) {
    const area = AREA_BY_ID[areaId];
    if (!area) return null;
    const level = area.reqLevel + 300;
    const hp = 800 + level * 120;
    const ends = now() + 2 * 60 * 60 * 1000;
    const info = await run('INSERT INTO bosses (area_id,name,level,max_hp,hp,ends) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [areaId, seed.BOSS_NAMES[areaId], level, hp, hp, ends]);
    boss = await get('SELECT * FROM bosses WHERE id = $1', [info.lastInsertRowid]);
  }
  if (!boss) return null;
  const contributors = await all(`SELECT b.user_id, b.damage, u.username FROM boss_hits b JOIN users u ON u.id = b.user_id
    WHERE b.boss_id = $1 ORDER BY b.damage DESC LIMIT 10`, [boss.id]);
  const mult = night && night.active ? night.mult : 1;
  return {
    id: boss.id, name: boss.name, level: boss.level,
    hp: Math.max(0, Math.round(boss.hp * mult)), maxHp: Math.round(boss.max_hp * mult),
    baseHp: boss.hp, baseMaxHp: boss.max_hp, nightMult: mult, nightActive: mult > 1,
    ends: boss.ends, contributors,
  };
}

async function handleMailError(res, bad, r) {
  if (r && r.error) { bad(res, r.error); return true; }
  return false;
}

function register(app, helpers) {
  const { auth, bad, stateFor, clean } = helpers;

  app.get('/api/gil/orders', auth, async (req, res) => {
    const me = await myRole(req.userId);
    const sql = `SELECT o.*, ru.username AS recipient_name FROM gil_orders o JOIN users ru ON ru.id = o.recipient`;
    const rows = me.rank >= 5
      ? await all(`${sql} ORDER BY o.id DESC LIMIT 200`)
      : await all(`${sql} WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 100`, [req.userId]);
    res.json({ phone: GIL_ZELLE_PHONE, isOwner: me.rank >= 5, orders: rows.map(r => gilOrderView(r, req.userId)) });
  });

  app.post('/api/gil/orders', auth, async (req, res) => {
    const amount = Math.floor(Number(req.body.amount));
    if (!Number.isFinite(amount) || amount < 1 || amount > 10000) return bad(res, 'Enter an amount from $1 to $10,000.');
    const currency = String(req.body.currency || 'USD').toUpperCase();
    if (!GIL_CURRENCIES.includes(currency)) return bad(res, 'Unknown currency.');
    const reference = clean(req.body.reference, 80);
    if (reference.length < 4) return bad(res, 'Enter the Zelle confirmation number.');
    const giftName = clean(req.body.giftTo, 25);
    let recipient = req.userId;
    let giftTo = '';
    if (giftName) {
      const target = await get('SELECT id, username FROM users WHERE username_lc = $1', [giftName.toLowerCase()]);
      if (!target) return bad(res, `No player named ${giftName}.`);
      if (target.id === req.userId) return bad(res, 'Leave the gift field empty to buy for yourself.');
      recipient = target.id;
      giftTo = target.username;
    }
    const quote = gilQuote(amount);
    const u = await get('SELECT username FROM users WHERE id = $1', [req.userId]);
    if (!u) return bad(res, 'No account.');
    const t = now();
    const info = await run(`INSERT INTO gil_orders (user_id,username,recipient,gift_to,amount,currency,gil,credits,reference,status,created,updated)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10,$11) RETURNING id`,
    [req.userId, u.username, recipient, giftTo, amount, currency, quote.gil, quote.credits, reference, t, t]);
    const row = await get(`SELECT o.*, ru.username AS recipient_name FROM gil_orders o JOIN users ru ON ru.id = o.recipient WHERE o.id = $1`,
      [info.lastInsertRowid]);
    res.json({ ok: true, order: gilOrderView(row, req.userId), phone: GIL_ZELLE_PHONE });
  });

  app.post('/api/gil/orders/:id/approve', auth, async (req, res) => {
    const me = await myRole(req.userId);
    if (me.rank < 5) return bad(res, 'Only the Lead Game Master can approve Zelle payments.', 403);
    const id = parseInt(req.params.id, 10);
    const row = await get('SELECT * FROM gil_orders WHERE id = $1', [id]);
    if (!row) return bad(res, 'Order not found.');
    if (row.status !== 'pending') return bad(res, `That order is already ${row.status}.`);
    if (!await getChar(row.recipient)) return bad(res, 'The recipient account no longer exists.');
    const t = now();
    await run('UPDATE gil_orders SET status = $1, updated = $2 WHERE id = $3', ['paid', t, id]);
    await run('UPDATE chars SET tokens = tokens + $1, credits = credits + $2 WHERE user_id = $3', [row.gil, row.credits, row.recipient]);
    await log(row.recipient, `Zelle payment approved: +${G.fmt(row.gil)} Gil and +${G.fmt(row.credits)} Credits.`);
    await TITLES.check(row.user_id);
    await staffLog(req.userId, await actorName(req.userId), 'approve', row.user_id, row.username,
      `Gil order #${row.id}: $${row.amount} -> +${row.gil} Gil, +${row.credits} Credits`);
    res.json({ ok: true });
  });

  app.post('/api/gil/orders/:id/reject', auth, async (req, res) => {
    const me = await myRole(req.userId);
    if (me.rank < 5) return bad(res, 'Only the Lead Game Master can reject Zelle payments.', 403);
    const id = parseInt(req.params.id, 10);
    const row = await get('SELECT * FROM gil_orders WHERE id = $1', [id]);
    if (!row) return bad(res, 'Order not found.');
    if (row.status !== 'pending') return bad(res, `That order is already ${row.status}.`);
    await run('UPDATE gil_orders SET status = $1, updated = $2 WHERE id = $3', ['rejected', now(), id]);
    await staffLog(req.userId, await actorName(req.userId), 'reject', row.user_id, row.username,
      `Gil order #${row.id}: $${row.amount} rejected`);
    res.json({ ok: true });
  });

  // ---------- guilds ------------------------------------------------------
  app.get('/api/guilds', auth, async (req, res) => {
    const guilds = await all(`SELECT g.*, (SELECT COUNT(*) FROM chars c WHERE c.guild_id = g.id) members, u.username leader
      FROM guilds g JOIN users u ON u.id = g.leader ORDER BY g.level DESC, g.exp DESC LIMIT 100`);
    for (const g of guilds) {
      g.members = Number(g.members) || 0;
      try { g.crest = JSON.parse(g.crest || 'null'); } catch { g.crest = null; }
    }
    const char = await getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    let mine = null;
    if (char.guild_id) {
      const g = await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id]);
      if (g) {
        const members = await all(`SELECT u.username, u.last_seen, c.level, c.guild_rank, c.kills FROM chars c
          JOIN users u ON u.id = c.user_id WHERE c.guild_id = $1 ORDER BY c.level DESC`, [g.id]);
        mine = { ...g, members, rank: char.guild_rank };
      }
    }
    res.json({
      guilds, mine, gold: char.gold,
      extra: mine ? { ...(await GUILD.view(req.userId)), shrine: await GB.view(req.userId), stable: await MOUNTS.stableFor(req.userId) } : null,
    });
  });

  app.post('/api/guild/create', auth, async (req, res) => {
    const name = clean(req.body.name, 24);
    const tag = clean(req.body.tag, 4).toUpperCase();
    if (!/^[A-Za-z0-9 ']{3,24}$/.test(name)) return bad(res, "Guild names are 3 to 24 letters, numbers, spaces or apostrophes.");
    if (!/^[A-Z0-9]{2,4}$/.test(tag)) return bad(res, 'The tag must be 2 to 4 letters or numbers.');
    const r = await transaction(async () => {
      const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!char) return { error: 'No character.' };
      if (char.guild_id) return { error: 'You are already in a guild.' };
      if (char.gold < 25000) return { error: 'Starting a guild costs 25,000c Crowns.' };
      if (await get('SELECT id FROM guilds WHERE name = $1', [name])) return { error: 'That name is taken.' };
      const info = await run('INSERT INTO guilds (name,tag,leader,created) VALUES ($1,$2,$3,$4) RETURNING id',
        [name, tag, req.userId, now()]);
      await run('UPDATE chars SET guild_id = $1, guild_rank = $2 WHERE user_id = $3', [info.lastInsertRowid, 'Leader', req.userId]);
      await run('UPDATE chars SET gold = gold - 25000 WHERE user_id = $1', [req.userId]);
      return { ok: true };
    });
    if (r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });

  app.post('/api/guild/join', auth, async (req, res) => {
    const id = parseInt(req.body.id, 10);
    const r = await transaction(async () => {
      const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!char) return { error: 'No character.' };
      if (char.guild_id) return { error: 'Leave your guild first.' };
      const g = await get('SELECT * FROM guilds WHERE id = $1', [id]);
      if (!g) return { error: 'No such guild.' };
      const members = (await get('SELECT COUNT(*)::int AS c FROM chars WHERE guild_id = $1', [id])).c;
      if (members >= 50) return { error: 'That guild is full.' };
      await run('UPDATE chars SET guild_id = $1, guild_rank = $2 WHERE user_id = $3', [id, 'Member', req.userId]);
      await run('DELETE FROM duty_queue WHERE user_id = $1', [req.userId]);
      return { ok: true };
    });
    if (r.error) return bad(res, r.error);
    await GUILD.addProgress(req.userId, 100, 10);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });

  app.post('/api/guild/leave', auth, async (req, res) => {
    const r = await transaction(async () => {
      const char = await get('SELECT * FROM chars WHERE user_id = $1 FOR UPDATE', [req.userId]);
      if (!char) return { error: 'No character.' };
      if (!char.guild_id) return { error: 'You are not in a guild.' };
      const g = await get('SELECT * FROM guilds WHERE id = $1', [char.guild_id]);
      if (g && g.leader === req.userId) {
        const next = await get('SELECT user_id FROM chars WHERE guild_id = $1 AND user_id != $2 LIMIT 1', [g.id, req.userId]);
        if (next) {
          await run('UPDATE guilds SET leader = $1 WHERE id = $2', [next.user_id, g.id]);
          await run('UPDATE chars SET guild_rank = $1 WHERE user_id = $2', ['Leader', next.user_id]);
        } else {
          await run('DELETE FROM guild_boss_participants WHERE fight_id IN (SELECT id FROM guild_boss_fights WHERE guild_id = $1)', [g.id]);
          await run('DELETE FROM guild_boss_fights WHERE guild_id = $1', [g.id]);
          await run('DELETE FROM guild_donations WHERE guild_id = $1', [g.id]);
          await run('DELETE FROM guilds WHERE id = $1', [g.id]);
        }
      }
      await run('UPDATE chars SET guild_id = NULL, guild_rank = NULL WHERE user_id = $1', [req.userId]);
      return { ok: true };
    });
    if (r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });

  app.post('/api/guild/donate', auth, async (req, res) => {
    const amount = Math.max(1, parseInt(req.body.amount, 10) || 0);
    const r = await GUILD.donateCrowns(req.userId, amount);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });

  app.post('/api/guild/action', auth, async (req, res) => {
    const r = await GUILD.activate(req.userId, clean(req.body.key, 20));
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, extra: await GUILD.view(req.userId) });
  });

  app.post('/api/guild/crest', auth, async (req, res) => {
    const r = await GUILD.setCrest(req.userId, clean(req.body.symbol, 4), clean(req.body.color, 9));
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, extra: await GUILD.view(req.userId) });
  });

  app.post('/api/guild/land', auth, async (req, res) => {
    const r = await GUILD.buyLand(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, extra: await GUILD.view(req.userId) });
  });

  app.post('/api/guild/voyage', auth, async (req, res) => {
    const action = req.body.action === 'claim' ? 'claim' : 'send';
    const r = action === 'claim' ? await GUILD.claimVoyage(req.userId) : await GUILD.sendVoyage(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, text: (r && r.text) || '', extra: await GUILD.view(req.userId) });
  });

  app.post('/api/guild/chest/deposit', auth, async (req, res) => {
    const r = await GUILD.deposit(req.userId, parseInt(req.body.invId, 10) || 0, parseInt(req.body.qty, 10) || 1);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId), extra: await GUILD.view(req.userId) });
  });

  app.post('/api/guild/chest/withdraw', auth, async (req, res) => {
    const r = await GUILD.withdraw(req.userId, clean(req.body.itemId, 40), Math.min(999, parseInt(req.body.qty, 10) || 1));
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId), extra: await GUILD.view(req.userId) });
  });

  app.get('/api/guild/shrine', auth, async (req, res) => {
    const shrine = await GB.view(req.userId);
    if (!shrine) return bad(res, 'You are not in a guild.');
    res.json({ ok: true, shrine });
  });

  app.post('/api/guild/shrine/summon', auth, async (req, res) => {
    const r = await GB.summon(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, name: r.name, shrine: await GB.view(req.userId) });
  });

  app.post('/api/guild/shrine/join', auth, async (req, res) => {
    const r = await GB.join(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, already: !!r.already, shrine: await GB.view(req.userId), state: await stateFor(req.userId) });
  });

  app.post('/api/guild/stable/buy', auth, async (req, res) => {
    const r = await MOUNTS.buyStable(req.userId, clean(req.body.key, 40));
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, mount: r.name, rarityName: r.rarityName, state: await stateFor(req.userId) });
  });

  // ---------- bosses ------------------------------------------------------
  app.get('/api/boss', auth, async (req, res) => {
    const char = await getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    const night = G.nightForChar(char);
    res.json({ boss: await bossFor(char.area_id, undefined, night), night, state: await stateFor(req.userId) });
  });

  const bossCooldown = new Map();
  app.post('/api/boss/attack', auth, async (req, res) => {
    const char = await getChar(req.userId);
    if (!char) return bad(res, 'No character.');
    const night = G.nightForChar(char);
    const nightMult = night.active ? night.mult : 1;
    const boss = await bossFor(char.area_id, undefined, night);
    if (!boss) return bad(res, 'No boss here right now.');
    const last = bossCooldown.get(req.userId) || 0;
    if (now() - last < 1500) return bad(res, 'Wait a moment before striking again.');
    bossCooldown.set(req.userId, now());
    const stats = await G.statsFor(char);
    const hits = G.playerHits(stats, {
      defence: Math.round(boss.level * 4.4 * nightMult),
      evasion: Math.round(boss.level * nightMult),
    }, CL.classInfo(char.class).magic);
    const dmg = Math.max(1, Math.round(hits.reduce((sum, h) => sum + (h.hit ? h.dmg : 0), 0) * 12 * (0.9 + Math.random() * 0.2) * (1 + (Number(stats.bossSlayer) || 0) / 100)));
    const baseHp = Math.max(0, Number(boss.baseHp) - dmg / nightMult);
    const hp = Math.round(baseHp * nightMult);
    await run('UPDATE bosses SET hp = $1 WHERE id = $2', [baseHp, boss.id]);
    await run(`INSERT INTO boss_hits (boss_id,user_id,damage) VALUES ($1,$2,$3)
      ON CONFLICT(boss_id,user_id) DO UPDATE SET damage = boss_hits.damage + excluded.damage`, [boss.id, req.userId, dmg]);
    let reward = null;
    if (baseHp <= 0) {
      await run('UPDATE bosses SET dead = 1, hp = 0 WHERE id = $1', [boss.id]);
      const rows = await all('SELECT user_id, damage FROM boss_hits WHERE boss_id = $1', [boss.id]);
      const total = rows.reduce((a, h) => a + Number(h.damage), 0) || 1;
      for (const h of rows) {
        const share = Number(h.damage) / total;
        const c = await getChar(h.user_id);
        const abMult = c ? 1 + B.pct(c, 'areaboss') / 100 : 1;
        const hNight = c ? G.nightForChar(c) : null;
        const rMult = hNight && hNight.active ? hNight.mult : 1;
        const gold = Math.round(boss.level * 900 * share * abMult * rMult);
        const exp = Math.round(boss.level * 120 * share * abMult * rMult);
        const jade = Math.max(1, Math.round(10 * share * abMult));
        const gems = Math.max(1, Math.round(3 * share * abMult));
        await run('UPDATE chars SET gold = gold + $1, jade = jade + $2, dp = dp + 15, lb = lb + $3 WHERE user_id = $4',
          [gold, jade, LBM.AREA_BOSS_POINTS, h.user_id]);
        await G.addGems(h.user_id, gems);
        if (c) await G.addExp(c, exp);
        const abAether = await RL.onAreaBoss(h.user_id);
        const petCharm = await PETS.bossReward(h.user_id, char.area_id, rMult);
        const bossMat = PROF.bossMaterialForArea(char.area_id);
        const bossMatQty = Math.max(1, Math.min(3, Math.round(3 * share)));
        if (bossMat) await addItem(h.user_id, bossMat.id, bossMatQty);
        await log(h.user_id, `${boss.name} has fallen. Your share: ${G.fmt(gold)}c Crowns, ${exp} exp, gems, Spiritstone and ${LBM.AREA_BOSS_POINTS} Limit Break points${bossMat ? `, plus ${bossMatQty} x ${bossMat.name}` : ''}${abAether ? `, plus ${abAether} Aethercite` : ''}${petCharm ? `, plus a ${petCharm}` : ''}.`);
        if (h.user_id === req.userId) reward = { gold, exp, mult: rMult, bossMaterial: bossMat ? { id: bossMat.id, name: bossMat.name, qty: bossMatQty } : null };
        await TITLES.bump(h.user_id, 'bosses_killed', 1);
        try { await CARDS.onBossKill(h.user_id, char.area_id); } catch (e) { console.error('Card drop hook failed:', e); }
      }
    }
    await STORY.onEvent(req.userId, 'boss', { areaId: char.area_id });
    res.json({ damage: dmg, hp: Math.max(0, hp), maxHp: boss.maxHp, nightMult, reward, state: await stateFor(req.userId) });
  });

  // ---------- dungeons ----------------------------------------------------
  const DUNGEON_DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  app.post('/api/dungeon/start', auth, async (req, res) => {
    const r = await DUNGEONS.enter(req.userId, Number(req.body.map));
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, lines: r.lines, state: await stateFor(req.userId) });
  });

  app.post('/api/dungeon/move', auth, async (req, res) => {
    let to = req.body.to;
    if (!Array.isArray(to) && DUNGEON_DIRS[req.body.dir]) {
      const char = await getChar(req.userId);
      const d = char ? G.parse(char.dungeon, null) : null;
      if (!d) return bad(res, 'You are not in a dungeon.');
      const dir = DUNGEON_DIRS[req.body.dir];
      to = [d.x + dir[0], d.y + dir[1]];
    }
    const r = await DUNGEONS.move(req.userId, to);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, lines: r.lines, state: await stateFor(req.userId) });
  });

  app.post('/api/dungeon/fight', auth, async (req, res) => {
    const r = await DUNGEONS.fightRoom(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, lines: r.lines, defeated: !!r.defeated, state: await stateFor(req.userId) });
  });

  app.post('/api/dungeon/chest', auth, async (req, res) => {
    const r = await DUNGEONS.openChest(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, lines: r.lines, state: await stateFor(req.userId) });
  });

  app.post('/api/dungeon/boss', auth, async (req, res) => {
    const r = await DUNGEONS.fightBoss(req.userId);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, lines: r.lines, won: !!r.won, finished: !!r.finished, rewards: r.rewards || null, state: await stateFor(req.userId) });
  });

  app.post('/api/dungeon/abandon', auth, async (req, res) => {
    const r = await DUNGEONS.abandon(req.userId);
    res.json({ ok: true, lines: r.lines, state: await stateFor(req.userId) });
  });

  // ---------- FATEs and relic --------------------------------------------
  app.get('/api/fates', auth, async (req, res) => {
    const char = await getChar(req.userId);
    res.json(await FATES.view(req.userId, char));
  });

  app.post('/api/fates/attack', auth, async (req, res) => {
    const char = await getChar(req.userId);
    const r = await FATES.attack(req.userId, char);
    if (r && r.error) return bad(res, r.error);
    res.json({ ...r, state: await stateFor(req.userId) });
  });

  app.get('/api/relic', auth, async (req, res) => {
    const char = await getChar(req.userId);
    res.json(await RL.view(req.userId, char));
  });

  app.post('/api/relic/start', auth, async (req, res) => {
    const char = await getChar(req.userId);
    const r = await RL.start(req.userId, char);
    if (r && r.error) return bad(res, r.error);
    res.json({ ...r, state: await stateFor(req.userId) });
  });

  app.post('/api/relic/complete', auth, async (req, res) => {
    const char = await getChar(req.userId);
    const r = await RL.complete(req.userId, char);
    if (r && r.error) return bad(res, r.error);
    res.json({ ...r, state: await stateFor(req.userId) });
  });

  // ---------- Courier Station mail ---------------------------------------
  app.get('/api/mail', auth, async (req, res) => {
    const char = await getChar(req.userId);
    res.json({
      inbox: await COURIER.listInbox(req.userId),
      sent: await COURIER.listSent(req.userId),
      unread: await COURIER.unreadCount(req.userId),
      crowns: char ? char.gold : 0,
    });
  });

  app.post('/api/mail/send', auth, async (req, res) => {
    const r = await COURIER.sendMail(req.userId, req.body || {});
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, id: r.id, state: await stateFor(req.userId) });
  });

  app.post('/api/mail/read', auth, async (req, res) => {
    const r = await COURIER.markRead(req.userId, req.body?.id);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });

  app.post('/api/mail/claim', auth, async (req, res) => {
    const r = await COURIER.claimMail(req.userId, req.body?.id);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, claimed: r.claimed, state: await stateFor(req.userId) });
  });

  app.post('/api/mail/delete', auth, async (req, res) => {
    const r = await COURIER.deleteMail(req.userId, req.body?.id);
    if (r && r.error) return bad(res, r.error);
    res.json({ ok: true, state: await stateFor(req.userId) });
  });

  app.get('/api/notices', auth, async (req, res) => {
    res.json({
      mailUnread: await COURIER.unreadCount(req.userId),
      supportTickets: await TICKETS.activeCount(req.userId),
      mailNotice: await COURIER.latestNotice(req.userId),
      supportNotice: await TICKETS.latestSupportReply(req.userId),
    });
  });
}

module.exports = { register, bossFor, gilQuote, gilOrderView, staffLog };
