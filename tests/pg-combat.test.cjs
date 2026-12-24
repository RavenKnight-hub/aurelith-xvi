'use strict';
// Checks for the async Postgres combat port in server/pg/game.js and the
// healer gauge instant heal that now uses statsFor. Runs on migration-test in
// one transaction and rolls everything back.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const G = require('../server/pg/game');
const PETS = require('../server/pg/pets');
const PASSIVE = require('../server/pg/passive');
const GAUGES = require('../server/pg/gauges');
const CL = require('../server/classes');

const ROLLBACK = new Error('ROLLBACK_COMBAT_TEST');
const TABLES = [
  'users', 'chars', 'items', 'logs', 'user_titles', 'title_counters', 'story_titles',
  'user_pets', 'passive_alloc', 'passive_loadouts', 'item_sockets', 'cooking_buffs',
  'guilds', 'guild_upgrades', 'gc_members', 'world_stats', 'area_kills', 'market_history',
];

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-combat: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();
  const baseline = {};
  for (const table of TABLES) baseline[table] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;

  const maxRef = await db.get(`SELECT GREATEST(
    (SELECT COALESCE(MAX(id), 0) FROM users),
    (SELECT COALESCE(MAX(user_id), 0) FROM chars),
    (SELECT COALESCE(MAX(owner), 0) FROM items),
    (SELECT COALESCE(MAX(user_id), 0) FROM logs),
    (SELECT COALESCE(MAX(user_id), 0) FROM user_titles),
    (SELECT COALESCE(MAX(user_id), 0) FROM user_pets),
    (SELECT COALESCE(MAX(user_id), 0) FROM passive_alloc),
    (SELECT COALESCE(MAX(user_id), 0) FROM item_sockets),
    (SELECT COALESCE(MAX(user_id), 0) FROM cooking_buffs),
    (SELECT COALESCE(MAX(user_id), 0) FROM gc_members),
    (SELECT COALESCE(MAX(leader), 0) FROM guilds)
  )::bigint AS m`);
  let nextUserId = Math.max(3000000, Number(maxRef.m) + 1000);
  const stamp = Date.now();
  const tag = String(stamp).slice(-8);
  const origRandom = Math.random;

  const makeUser = async (label, className = 'Gladiator') => {
    const id = nextUserId++;
    const username = `${label}${tag}`;
    await db.run(
      'INSERT INTO users (id, username, username_lc, email, pass, role, created, last_seen) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', 'player', stamp, stamp],
    );
    await db.createChar(id, null, className);
    return { id, username, char: await db.getChar(id) };
  };

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'CombatTest' });

      // ---- statsFor --------------------------------------------------------
      const u1 = await makeUser('CombatStats');
      await db.run('UPDATE chars SET level = 10 WHERE user_id = $1', [u1.id]);
      let c1 = await db.getChar(u1.id);
      const base = await G.statsFor(c1);
      assert.equal(base.equipped.length, 12);
      assert.equal(base.level, 10);
      assert.equal(base.role, CL.classInfo('Gladiator').role);
      assert.ok(base.health > 0 && base.attack > 0 && base.magic > 0 && base.healing > 0);
      assert.equal(base.power, base.attack);
      assert.equal(base.resistances.fire, base.resistances.water);
      assert.equal(base.food, null);
      assert.equal(base.gaugeBuff, null);
      assert.equal(base.health, base.healthMax ?? base.health);

      const weaponRow = await db.get('SELECT * FROM items WHERE owner = $1 AND item_id LIKE $2 AND equipped = 1 LIMIT 1', [u1.id, 'weapon%']);
      assert.ok(weaponRow);
      await db.run('INSERT INTO item_sockets (inv_id, user_id, gems, updated) VALUES ($1,$2,$3,$4)',
        [weaponRow.id, u1.id, JSON.stringify(['diamond']), stamp]);
      let s = await G.statsFor(c1);
      assert.equal(s.strength, base.strength + 4);
      assert.equal(s.equipped.length, 12);

      await db.run("INSERT INTO cooking_buffs (user_id, buff_json, ends) VALUES ($1,$2,$3)",
        [u1.id, JSON.stringify({ name: 'Test Meal', desc: 'Test', attackPct: 10, healthPct: 10, expPct: 0, goldPct: 0 }), stamp + 3600000]);
      s = await G.statsFor(c1);
      assert.ok(s.attack > base.attack);
      assert.ok(s.health > base.health);
      assert.equal(s.food.name, 'Test Meal');

      const guildId = Number((await db.run(
        'INSERT INTO guilds (name, tag, leader, level, created) VALUES ($1,$2,$3,1,$4) RETURNING id',
        [`CGuild${tag}`, `C${tag.slice(-4)}`, u1.id, stamp],
      )).lastInsertRowid);
      await db.run('UPDATE chars SET guild_id = $1 WHERE user_id = $2', [guildId, u1.id]);
      await db.run("INSERT INTO guild_upgrades (guild_id, project_key, points, level, updated) VALUES ($1,'shrine',0,1,$2)", [guildId, stamp]);
      await db.run("INSERT INTO guild_upgrades (guild_id, project_key, points, level, updated) VALUES ($1,'ward',0,1,$2)", [guildId, stamp]);
      c1 = await db.getChar(u1.id);
      const withGuild = await G.statsFor(c1);
      assert.ok(withGuild.attack > s.attack);
      assert.ok(withGuild.health > s.health);

      await db.run("UPDATE guilds SET actions = $1 WHERE id = $2",
        [JSON.stringify([{ key: 'battle1', ends: stamp + 3600000 }]), guildId]);
      // Guild battle action is used in fight rewards, and battle potion effect is not read by statsFor.
      const tree = PASSIVE.treeFor('Gladiator');
      let firstNode = null;
      for (let i = 0; i < tree.edges.length; i += 2) {
        if (tree.edges[i] === 0) firstNode = tree.edges[i + 1];
        else if (tree.edges[i + 1] === 0) firstNode = tree.edges[i];
        if (firstNode != null) break;
      }
      assert.ok(firstNode != null);
      assert.equal((await PASSIVE.alloc(u1.id, 'Gladiator', 10, firstNode)).ok, true);
      const withPassive = await G.statsFor(c1);
      const statKeys = (x) => [x.health, x.attack, x.magic, x.defence, x.accuracy, x.evasion, x.str, x.dex, x.vit, x.int, x.mnd];
      assert.notDeepEqual(statKeys(withPassive), statKeys(withGuild));

      // Pet attack bonus adds after the attack formula.
      c1 = await db.getChar(u1.id);
      const beforePet = (await G.statsFor(c1)).attack;
      assert.equal((await PETS.grant(u1.id, 'wolf', 'Test')).ok, true);
      await db.run("UPDATE user_pets SET level = 10 WHERE user_id = $1 AND pet_key = 'wolf'", [u1.id]);
      c1 = await db.getChar(u1.id);
      assert.equal(await G.petBonus(c1, 'attack'), 5);
      assert.equal(await G.petBonus(c1, 'gold'), 0);
      assert.equal((await G.statsFor(c1)).attack, beforePet + 5);

      // Gauge buff changes crit, damage, taken and heal multipliers.
      await db.run("UPDATE chars SET gauge_buff = $1 WHERE user_id = $2",
        [JSON.stringify({ key: 'melee', release: 'Overdrive', desc: 'Test', fights: 3, dmg: 30, taken: 0, crit: 0, healPct: 0 }), u1.id]);
      c1 = await db.getChar(u1.id);
      const buffed = await G.statsFor(c1);
      assert.equal(buffed.gaugeBuff.release, 'Overdrive');
      assert.ok(Math.abs(buffed.damageMult - (await G.statsFor({ ...c1, gauge_buff: '{}' })).damageMult * 1.3) < 1e-9);
      console.log('ok: statsFor() includes gear, sockets, food, guild projects, passives, pets and gauge buffs');

      // ---- mechanicDamage, bossHit, raidPlayerHits --------------------------
      const c2 = await db.getChar(u1.id);
      const stats2 = await G.statsFor(c2);
      await db.run("UPDATE chars SET gauge_buff = '{}' WHERE user_id = $1", [u1.id]);
      const clean = await G.statsFor(await db.getChar(u1.id));
      const run = { area_id: 1, level: 5, phase: 1, night_mult: 1, lb_guard: false };
      const elem = G.elementForArea(1);
      const raw = Math.max(1, Math.round(clean.health * 0.25));
      assert.equal(await G.mechanicDamage(await db.getChar(u1.id), run), G.applyResist(raw, clean, elem));
      const guardedMech = await G.mechanicDamage(await db.getChar(u1.id), { ...run, lb_guard: true });
      assert.equal(guardedMech, Math.max(1, Math.round(G.applyResist(raw, clean, elem) * 0.65)));
      assert.equal(await G.mechanicDamage(await db.getChar(u1.id), { ...run, area_id: -1 }), G.applyResist(raw, clean, 'earth'));
      assert.ok(stats2.health > 0);

      try {
        Math.random = () => 0.5;
        const hit = await G.bossHit(run, await db.getChar(u1.id), { mult: 6 });
        assert.equal(hit.element, elem);
        assert.equal(hit.magic, false);
        const hitGuard = await G.bossHit({ ...run, lb_guard: true }, await db.getChar(u1.id), { mult: 6 });
        assert.equal(hitGuard.dmg, Math.max(1, Math.round(hit.dmg * 0.65)));
        const hits = G.raidPlayerHits({ ...clean, bossSlayer: 0 }, run, false, 1);
        assert.ok(Array.isArray(hits) && hits.length >= 1);
        const slayer = G.raidPlayerHits({ ...clean, bossSlayer: 100 }, run, false, 1);
        if (hits[0].hit) assert.equal(slayer[0].dmg, Math.round(hits[0].dmg * 2));
      } finally {
        Math.random = origRandom;
      }
      console.log('ok: mechanicDamage(), bossHit() and raidPlayerHits() match the combat formulas');

      // ---- healer gauge instant heal ---------------------------------------
      const healer = await makeUser('CombatHealer', 'Conjurer');
      const hchar = await db.getChar(healer.id);
      const hstats = await G.statsFor(hchar);
      await db.run('UPDATE chars SET gauge = 100, health_now = 10 WHERE user_id = $1', [healer.id]);
      const rel = await GAUGES.release(healer.id);
      const want = Math.round(hstats.health * 0.30);
      const expectedHeal = Math.max(0, Math.min(hstats.health, 10 + want) - 10);
      assert.equal(rel.ok, true);
      assert.equal(rel.release, 'Benediction');
      assert.equal(rel.healed, expectedHeal);
      assert.ok(rel.healed > 0);
      assert.match(rel.text, /You recover/);
      const healedChar = await db.getChar(healer.id);
      assert.equal(healedChar.health_now, 10 + expectedHeal);
      assert.equal(healedChar.gauge, 0);
      assert.equal(GAUGES.buffOf(healedChar).fights, 5);
      assert.equal(GAUGES.buffOf(healedChar).healPct, 25);
      console.log('ok: gauges.release() healer instant heal calls statsFor() and restores health');

      // ---- fightOnce and autoFight -----------------------------------------
      const fighter = await makeUser('CombatFight');
      const mob = db.seed.MOBS[0];
      assert.equal((await G.fightOnce(fighter.id, 999999, [])).error, 'No such monster.');
      const otherArea = mob.areaId === 1 ? 2 : 1;
      await db.run('UPDATE chars SET area_id = $1 WHERE user_id = $2', [otherArea, fighter.id]);
      assert.equal((await G.fightOnce(fighter.id, mob.id, [])).error, `You must travel to ${db.seed.AREAS.find(a => a.id === mob.areaId).name} to fight that.`);
      await db.run('UPDATE chars SET area_id = $1, base_attack = 100000, base_health = 100000 WHERE user_id = $2', [mob.areaId, fighter.id]);
      await db.run('UPDATE chars SET settings = $1 WHERE user_id = $2', [JSON.stringify({ tzOffset: 0 }), fighter.id]);
      // Force a quiet win with no random drops.
      const oldTz = process.env.TZ;
      try {
        Math.random = () => 0.5;
        const r = await G.fightOnce(fighter.id, mob.id, []);
        assert.equal(r.error, undefined);
        assert.equal(r.won, true);
        assert.ok(r.rounds >= 1);
        assert.ok(r.expGain > 0 && r.goldGain > 0);
        assert.equal(r.mob.name, mob.name);
        assert.equal(r.mob.level, mob.level);
        assert.ok(Array.isArray(r.drops));
        assert.ok(r.lines.some((l) => l.startsWith('You have slain')));
        assert.equal(r.stats.pDealt > 0, true);
        const afterFight = await db.getChar(fighter.id);
        assert.equal(afterFight.kills, 1);
        assert.equal(afterFight.area_id, mob.areaId);
        assert.ok(afterFight.gold > 0);
        assert.ok(afterFight.gauge >= 10 || afterFight.gauge_buff !== '{}');
        assert.equal(afterFight.health_now, r.healthNow);
        assert.ok((await db.recentLogs(fighter.id, 80)).some((l) => l.startsWith('You have slain')));
        const winsRow = await db.get("SELECT value FROM world_stats WHERE user_id = $1 AND stat = 'wins'", [fighter.id]);
        assert.equal(winsRow.value, 1);
        const areaKill = await db.get('SELECT kills FROM area_kills WHERE user_id = $1 AND area_id = $2', [fighter.id, mob.areaId]);
        assert.equal(areaKill.kills, 1);

        const auto = await G.autoFight(fighter.id, mob.id, 2);
        assert.equal(auto.fights, 2);
        assert.equal(auto.wins, 2);
        assert.ok(auto.exp > 0 && auto.gold > 0);
        assert.ok(auto.stats.pDealt > 0);
        assert.ok(auto.lines.length > 0);

        // High kill count and strong foe exercise the defeat path.
        const loser = await makeUser('CombatLose');
        await db.run('UPDATE chars SET area_id = $1, base_attack = 1, base_health = 1, health_now = 1 WHERE user_id = $2', [mob.areaId, loser.id]);
        const loss = await G.fightOnce(loser.id, mob.id, []);
        assert.equal(loss.won, false);
        assert.ok(loss.lines.some((l) => l.startsWith('You were defeated by')));
        assert.ok((await db.getChar(loser.id)).gold > 0);
      } finally {
        Math.random = origRandom;
        if (oldTz === undefined) delete process.env.TZ;
        else process.env.TZ = oldTz;
      }
      console.log('ok: fightOnce() resolves wins, drops, rewards, logs, gauges and defeat; autoFight() sums fights');

      // ---- playerSnapshot --------------------------------------------------
      const snapUser = await makeUser('CombatSnap', 'Conjurer');
      await db.run("UPDATE chars SET level = 7, gold = 12345, title = 'FATE Walker' WHERE user_id = $1", [snapUser.id]);
      await db.run("INSERT INTO gc_members (user_id, company, rank, seals, joined) VALUES ($1,'tidewatch',2,300,$2)", [snapUser.id, stamp]);
      await db.run("UPDATE chars SET gc = 'tidewatch' WHERE user_id = $1", [snapUser.id]);
      await db.run("UPDATE user_pets SET level = 1 WHERE user_id = $1", [snapUser.id]).catch(() => {});
      const sc = await db.getChar(snapUser.id);
      const snapshot = await G.playerSnapshot(snapUser.id);
      assert.equal(await G.playerSnapshot(-1), null);
      assert.equal(snapshot.id, snapUser.id);
      assert.equal(snapshot.username, snapUser.username);
      assert.equal(snapshot.className, 'Conjurer');
      assert.equal(snapshot.level, 7);
      assert.equal(snapshot.gold, 12345);
      assert.equal(snapshot.character.role, CL.classInfo('Conjurer').role);
      assert.equal(snapshot.stats.healthMax, sc ? (await G.statsFor(sc)).health : snapshot.stats.health);
      assert.equal(snapshot.company.key, 'tidewatch');
      assert.equal(snapshot.company.rankName, 'Scout');
      assert.equal(snapshot.company.seals, 300);
      assert.equal(snapshot.title, 'FATE Walker');
      assert.equal(snapshot.titleInfo.name, 'FATE Walker');
      assert.equal(snapshot.story.started, false);
      assert.equal(snapshot.story.total > 0, true);
      assert.equal(snapshot.questTotal, 700000);
      assert.equal(snapshot.gauge.gaugeName, 'Lilies');
      assert.ok(Array.isArray(snapshot.ancients));
      assert.equal(snapshot.dungeon, null);
      console.log('ok: playerSnapshot() returns the character sheet, company, title, story and gauge data');

      throw ROLLBACK;
    });
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }

  for (const table of TABLES) {
    const now = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;
    assert.equal(now, baseline[table], `${table} row count changed after rollback`);
  }
  console.log('pg-combat: all checks passed');
  await db.close();
})().catch(async (err) => {
  console.error('pg-combat: FAILED');
  console.error(err);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
