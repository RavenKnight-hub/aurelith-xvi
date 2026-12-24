'use strict';
// Checks for the async Postgres ports of server/pg/titles.js and the helper
// layer in server/pg/game.js. Runs on migration-test inside one transaction
// and rolls everything back.
const assert = require('node:assert/strict');
const db = require('../server/pg/db');
const TD = require('../server/titledata');
const MD = require('../server/mountdata');
const { PETS: PET_DEFS } = require('../server/petdata');
const TITLES = require('../server/pg/titles');
const G = require('../server/pg/game');

const ROLLBACK = new Error('ROLLBACK_TITLES_GAME_TEST');
const TABLES = [
  'users', 'chars', 'items', 'mail', 'logs', 'everwatch_changes', 'everwatch_progress',
  'user_titles', 'title_counters', 'story_titles', 'professions', 'user_pets',
  'gc_members', 'relic', 'gil_orders', 'guilds',
];

(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('pg-titles-game: SKIP - DATABASE_URL is not set');
    return;
  }
  await db.init();

  const baseline = {};
  for (const table of TABLES) baseline[table] = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;

  // The copied database has a few test rows whose user ids are gone from users.
  // Start new test users above every user id in the database so they cannot
  // inherit those old rows. The transaction rollback removes them afterward.
  const maxRef = await db.get(`SELECT GREATEST(
    (SELECT COALESCE(MAX(id), 0) FROM users),
    (SELECT COALESCE(MAX(user_id), 0) FROM chars),
    (SELECT COALESCE(MAX(owner), 0) FROM items),
    (SELECT COALESCE(MAX(recipient_id), 0) FROM mail),
    (SELECT COALESCE(MAX(user_id), 0) FROM logs),
    (SELECT COALESCE(MAX(user_id), 0) FROM everwatch_changes),
    (SELECT COALESCE(MAX(user_id), 0) FROM everwatch_progress),
    (SELECT COALESCE(MAX(user_id), 0) FROM user_titles),
    (SELECT COALESCE(MAX(user_id), 0) FROM title_counters),
    (SELECT COALESCE(MAX(user_id), 0) FROM story_titles),
    (SELECT COALESCE(MAX(user_id), 0) FROM professions),
    (SELECT COALESCE(MAX(user_id), 0) FROM user_pets),
    (SELECT COALESCE(MAX(user_id), 0) FROM gc_members),
    (SELECT COALESCE(MAX(user_id), 0) FROM relic),
    (SELECT COALESCE(MAX(user_id), 0) FROM gil_orders),
    (SELECT COALESCE(MAX(leader), 0) FROM guilds)
  )::bigint AS m`);
  let nextUserId = Math.max(900000, Number(maxRef.m) + 1000);
  const stamp = Date.now();
  const tag = String(stamp).slice(-8);
  const createdUsers = [];
  const createdGuilds = [];

  const makePlainUser = async (label, role = 'player') => {
    const username = `${label}${tag}`;
    const id = nextUserId++;
    await db.run(
      'INSERT INTO users (id, username, username_lc, email, pass, role, created, last_seen) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, username, username.toLowerCase(), `${username.toLowerCase()}@example.test`, 'x', role, stamp, stamp],
    );
    createdUsers.push(id);
    return { id, username };
  };

  const makeCharUser = async (label, className = 'Gladiator', role = 'player') => {
    const user = await makePlainUser(label, role);
    await db.createChar(user.id, null, className);
    return { ...user, char: await db.getChar(user.id) };
  };

  try {
    await db.transaction(async () => {
      await db.setLedgerContext({ source: 'ModuleTest' });

      // ---- titles.js --------------------------------------------------------
      assert.equal(TITLES.TOTAL, TD.TOTAL);
      assert.equal(TITLES.NEW_COUNT, TD.NEW_COUNT);
      assert.equal(TITLES.EXISTING_COUNT, TD.EXISTING_COUNT);
      assert.deepEqual(TITLES.RARITIES, TD.RARITIES);
      assert.deepEqual(TITLES.SECTIONS, TD.SECTIONS);
      assert.equal(TITLES.TITLES.length, TD.TOTAL);

      const star = TD.BY_NAME['Star-Touched'];
      const fateTitle = TD.BY_NAME['FATE Walker'];
      const legendTitle = TD.BY_NAME.Legend;
      const adminTitle = TD.TITLES.find((t) => t.req.type === 'role' && t.req.roles.includes('admin'));
      assert.ok(star && fateTitle && legendTitle && adminTitle);

      assert.equal(TITLES.infoByTitle(''), null);
      assert.equal(TITLES.infoByTitle(null), null);
      assert.deepEqual(TITLES.infoByTitle('Star-Touched'), TITLES.titleInfo(star));
      assert.equal(TITLES.infoByTitle('Star-Touched').name, 'Star-Touched');
      const custom = TITLES.infoByTitle('My Custom Title');
      assert.deepEqual(
        { id: custom.id, name: custom.name, section: custom.section, rarity: custom.rarity, rarityLabel: custom.rarityLabel,
          rarityOrder: custom.rarityOrder, color2: custom.color2, effect: custom.effect, secret: custom.secret, existing: custom.existing },
        { id: null, name: 'My Custom Title', section: 'custom', rarity: 'common', rarityLabel: 'Title',
          rarityOrder: 0, color2: '#ffffff', effect: null, secret: false, existing: false },
      );
      assert.match(custom.color, /^#[0-9a-f]{6}$/);

      const user = await makeCharUser('TiUser');
      assert.equal((await TITLES.view(user.id)).ok, true);
      assert.equal(await TITLES.view(-1), null);
      assert.deepEqual(await TITLES.sync(user.id), []);
      assert.equal(await TITLES.countEarned(-1), 0);
      assert.deepEqual(await TITLES.sync(-1), []);

      // FATE Walker needs one cleared FATE.
      await TITLES.addStat(user.id, 'fates_cleared', 2);
      await TITLES.addStat(user.id, 'fates_cleared', -5);
      let counter = await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'fates_cleared'", [user.id]);
      assert.equal(counter.value, 2);
      await TITLES.addStat(user.id, 'fates_cleared', 1);
      counter = await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'fates_cleared'", [user.id]);
      assert.equal(counter.value, 3);

      const granted = await TITLES.check(user.id);
      assert.deepEqual(granted.map((t) => t.name), ['FATE Walker']);
      const fateRow = await db.get('SELECT * FROM user_titles WHERE user_id = $1 AND title_id = $2', [user.id, fateTitle.id]);
      assert.equal(typeof fateRow.earned, 'number');
      assert.ok((await db.recentLogs(user.id, 10)).includes(`Title earned: FATE Walker (${fateTitle.rarityLabel}). Equip it on the Titles page.`));
      const areaRow = await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'area_seen_1'", [user.id]);
      assert.equal(areaRow.value, 1);
      assert.deepEqual(await TITLES.sync(user.id), []);

      let v = await TITLES.view(user.id);
      assert.equal(v.ok, true);
      assert.equal(v.total, TD.TOTAL);
      assert.equal(v.newCount, TD.NEW_COUNT);
      assert.equal(v.existingCount, TD.EXISTING_COUNT);
      assert.deepEqual(v.rarities, TD.RARITIES);
      assert.equal(v.sections.length, TD.SECTIONS.length);
      assert.equal(v.titles.length, TD.TOTAL);
      assert.equal(v.equippedTitle, null);
      assert.equal(v.equippedId, null);
      assert.equal(v.equippedInfo, null);
      assert.equal(v.spend, 0);
      assert.equal(v.spendCap, 2000);
      const fateView = v.titles.find((t) => t.name === 'FATE Walker');
      assert.equal(fateView.earned, true);
      assert.equal(fateView.equipped, false);
      assert.equal(fateView.source, 'Clear 1 FATE.');
      assert.equal(fateView.progress, 1);
      assert.equal(fateView.target, 1);
      assert.equal(v.earnedCount, 1);
      assert.equal(await TITLES.countEarned(user.id), 1);
      const secret = v.titles.find((t) => t.secret);
      assert.ok(secret);
      assert.equal(secret.source, 'Hidden');
      assert.equal(secret.progress, null);
      assert.equal(secret.target, null);
      const fateSection = v.sections.find((s) => s.key === 'fate');
      assert.ok(fateSection.earned >= 1);
      assert.ok(fateSection.total >= fateSection.earned);
      const peerage = v.sections.find((s) => s.key === 'peerage');
      assert.match(peerage.note, /You have spent \$0 in total\./);
      console.log('ok: titles view(), sync(), addStat() and countEarned() grant FATE Walker and build the catalog');

      assert.deepEqual(await TITLES.equip(user.id, 'Not A Title'), { error: 'No such title.' });
      const noChar = await makePlainUser('TiNC');
      assert.deepEqual(await TITLES.equip(noChar.id, fateTitle.id), { error: 'No character.' });
      assert.deepEqual(await TITLES.equip(user.id, star.id), { error: 'You have not earned that title.' });
      assert.deepEqual(await TITLES.equip(user.id, adminTitle.id), { error: 'That title is for a different staff role.' });
      let eq = await TITLES.equip(user.id, fateTitle.id);
      assert.deepEqual(eq, { ok: true, title: TITLES.titleInfo(fateTitle) });
      assert.equal((await db.getChar(user.id)).title, 'FATE Walker');
      assert.ok((await db.recentLogs(user.id, 10)).includes('Title equipped: FATE Walker.'));
      assert.deepEqual(await TITLES.unequip(user.id), { ok: true });
      assert.equal((await db.getChar(user.id)).title, null);
      assert.ok((await db.recentLogs(user.id, 10)).includes('Title removed.'));
      assert.deepEqual(await TITLES.unequip(user.id), { error: 'You have no title equipped.' });
      assert.deepEqual(await TITLES.unequip(noChar.id), { error: 'No character.' });
      eq = await TITLES.equip(user.id, 'FATE Walker');
      assert.equal(eq.ok, true);
      assert.equal(eq.title.id, fateTitle.id);

      const admin = await makeCharUser('TiAdmin', 'Gladiator', 'admin');
      const adminRoleTitles = TD.TITLES.filter((t) => t.req.type === 'role' && t.req.roles.includes('admin'));
      assert.ok(adminRoleTitles.length >= 1);
      const adminView = await TITLES.view(admin.id);
      for (const rt of adminRoleTitles) {
        const tv = adminView.titles.find((t) => t.id === rt.id);
        assert.ok(tv, rt.name);
        assert.equal(tv.earned, true, rt.name);
      }
      assert.equal(adminView.earnedCount, adminRoleTitles.length);
      const adminEq = await TITLES.equip(admin.id, adminTitle.id);
      assert.equal(adminEq.ok, true);
      assert.equal((await db.getChar(admin.id)).title, adminTitle.name);
      console.log('ok: titles equip()/unequip() check ownership, role titles and write the character title');

      const storyUser = await makeCharUser('TiStory');
      await db.run('UPDATE chars SET story_done = 3 WHERE user_id = $1', [storyUser.id]);
      const storyNew = await TITLES.sync(storyUser.id);
      assert.deepEqual(storyNew.map((t) => t.name), ['Star-Touched']);
      let storyRow = await db.get('SELECT * FROM story_titles WHERE user_id = $1 AND title = $2', [storyUser.id, 'Star-Touched']);
      assert.equal(storyRow.chapter, 3);
      assert.equal(typeof storyRow.earned, 'number');
      assert.ok((await db.recentLogs(storyUser.id, 10)).includes(`Title earned: Star-Touched (${star.rarityLabel}). Equip it on the Titles page.`));
      assert.deepEqual(await TITLES.sync(storyUser.id), []);

      await db.run("UPDATE chars SET title = 'Legend' WHERE user_id = $1", [storyUser.id]);
      const legendNew = await TITLES.sync(storyUser.id);
      assert.deepEqual(legendNew.map((t) => t.name), ['Legend']);
      assert.ok(await db.get('SELECT 1 AS x FROM user_titles WHERE user_id = $1 AND title_id = $2', [storyUser.id, legendTitle.id]));
      const storyView = await TITLES.view(storyUser.id);
      assert.equal(storyView.equippedTitle, 'Legend');
      assert.equal(storyView.equippedId, legendTitle.id);
      assert.equal(storyView.equippedInfo.name, 'Legend');
      const starView = storyView.titles.find((t) => t.name === 'Star-Touched');
      assert.equal(starView.earned, true);
      assert.equal(starView.source, 'Finish Story Chapter 3.');
      assert.equal(starView.progress, 3);
      assert.equal(starView.target, 3);

      const retro = await makeCharUser('TiRetro');
      await db.run(
        'INSERT INTO story_titles (user_id, title, chapter, earned) VALUES ($1, $2, $3, $4)',
        [retro.id, 'Starfall Witness', 7, stamp],
      );
      const retroNew = await TITLES.sync(retro.id);
      assert.deepEqual(retroNew.map((t) => t.name), ['Starfall Witness']);
      assert.equal((await db.get('SELECT COUNT(*)::int AS c FROM story_titles WHERE user_id = $1', [retro.id])).c, 1);
      assert.ok(await db.get('SELECT 1 AS x FROM user_titles WHERE user_id = $1 AND title_id = $2', [retro.id, TD.BY_NAME['Starfall Witness'].id]));
      console.log('ok: titles sync() grants story titles, keeps old story_titles rows and grants Legend for an old Legend title');

      assert.equal(await TITLES.grantByName(user.id, 'Not A Title'), null);
      const freshContract = await TITLES.grantByName(user.id, 'Fresh Contract');
      assert.equal(freshContract.name, 'Fresh Contract');
      const freshLine = `Title earned: Fresh Contract (${freshContract.rarityLabel}). Equip it on the Titles page.`;
      assert.ok((await db.recentLogs(user.id, 20)).includes(freshLine));
      const logCount = async (uid, line) => (await db.get('SELECT COUNT(*)::int AS c FROM logs WHERE user_id = $1 AND line = $2', [uid, line])).c;
      assert.equal(await logCount(user.id, freshLine), 1);
      await TITLES.grantByName(user.id, 'Fresh Contract');
      assert.equal(await logCount(user.id, freshLine), 1);
      assert.equal((await db.getChar(user.id)).title, 'FATE Walker');

      const auto = await makeCharUser('TiAuto');
      const autoTitle = await TITLES.grantByName(auto.id, 'Starfall Witness', { autoEquip: true });
      assert.equal(autoTitle.name, 'Starfall Witness');
      assert.equal((await db.getChar(auto.id)).title, 'Starfall Witness');
      assert.ok(await db.get('SELECT 1 AS x FROM story_titles WHERE user_id = $1 AND title = $2', [auto.id, 'Starfall Witness']));
      await TITLES.grantByName(auto.id, 'Star-Touched', { autoEquip: true });
      assert.equal((await db.getChar(auto.id)).title, 'Starfall Witness');
      console.log('ok: titles grantByName() logs once, adds story rows and auto-equips only an empty title slot');

      const counterUser = await makeCharUser('TiCount');
      assert.deepEqual(await TITLES.seeArea(counterUser.id, 7), []);
      let seen7 = await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'area_seen_7'", [counterUser.id]);
      assert.equal(seen7.value, 1);
      await TITLES.seeArea(counterUser.id, 7);
      seen7 = await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'area_seen_7'", [counterUser.id]);
      assert.equal(seen7.value, 1);
      await TITLES.onDutyClear(counterUser.id, 'normal', 5);
      await TITLES.onDutyClear(counterUser.id, 'normal', 5);
      assert.equal((await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'duty_mode_normal'", [counterUser.id])).value, 2);
      assert.equal((await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'duty_area_5'", [counterUser.id])).value, 1);
      const casinoNew = await TITLES.bump(counterUser.id, 'casino_wins', 10);
      assert.ok(casinoNew.map((t) => t.name).includes('Lucky Streak'));
      assert.equal((await db.get("SELECT value FROM title_counters WHERE user_id = $1 AND stat = 'casino_wins'", [counterUser.id])).value, 10);
      assert.ok((await db.recentLogs(counterUser.id, 20)).some((line) => line.startsWith('Title earned: Lucky Streak')));
      console.log('ok: titles seeArea(), onDutyClear() and bump() update counters and run a title check');

      // Build a rich context through real tables.
      const ctxUser = await makeCharUser('TiCtx');
      const profLevels = { miner: 30, botanist: 20, fisher: 10, blacksmith: 50, armorer: 50, goldsmith: 50, alchemist: 50 };
      for (const [prof, level] of Object.entries(profLevels)) {
        await db.run(
          'INSERT INTO professions (user_id, prof, level, exp, updated) VALUES ($1, $2, $3, 0, $4)',
          [ctxUser.id, prof, level, stamp],
        );
      }
      await db.run(
        "INSERT INTO gc_members (user_id, company, rank, seals, joined) VALUES ($1, 'tidewatch', 1, 250, $2)",
        [ctxUser.id, stamp],
      );
      await db.run("UPDATE chars SET gc = 'tidewatch' WHERE user_id = $1", [ctxUser.id]);
      await db.run('INSERT INTO relic (user_id, stage) VALUES ($1, 1)', [ctxUser.id]);
      for (const pet of PET_DEFS.slice(0, 5)) {
        await db.run(
          'INSERT INTO user_pets (user_id, pet_key, level, exp, acquired, source) VALUES ($1, $2, 1, 0, $3, $4)',
          [ctxUser.id, pet.key, stamp, 'test'],
        );
      }
      const mountKeys = Object.keys(MD.BY_KEY).filter((k) => G.ITEMS[k]).slice(0, 4);
      assert.ok(mountKeys.length >= 4);
      for (const key of ['mount_bahamut', ...mountKeys]) await db.addItem(ctxUser.id, key, 1);
      for (const [amount, status] of [[1, 'paid'], [4, 'paid'], [500, 'pending']]) {
        await db.run(
          `INSERT INTO gil_orders (user_id, username, recipient, gift_to, amount, currency, gil, credits, reference, status, created, updated)
           VALUES ($1, $2, $1, '', $3, 'USD', 0, 0, '', $4, $5, $5)`,
          [ctxUser.id, ctxUser.username, amount, status, stamp],
        );
      }
      const cv = await TITLES.view(ctxUser.id);
      const earned = (name) => cv.titles.find((t) => t.name === name).earned;
      for (const name of ['Deep Miner', 'Apprentice Gatherer', 'Journeyman Crafter', 'Order Recruit',
        "Warden's Bond", 'Pet Keeper', 'Stable Hand', 'Celestial Bond', 'Squire', 'Ser']) {
        assert.equal(earned(name), true, `${name} should be earned`);
      }
      assert.equal(earned('Grand Artisan'), false);
      const grand = cv.titles.find((t) => t.name === 'Grand Artisan');
      assert.equal(grand.progress, 10);
      assert.equal(grand.target, 50);
      assert.equal(cv.spend, 5);
      assert.match(cv.sections.find((s) => s.key === 'peerage').note, /You have spent \$5 in total\./);
      assert.equal(cv.earnedCount, await TITLES.countEarned(ctxUser.id));
      console.log('ok: titles buildContext() reads professions, Grand Company, relic, pets, mounts and paid Gil orders');

      const profileUser = await makePlainUser('TiEval');
      const ctx = {
        userId: profileUser.id,
        char: { story_done: 3, quests_done: 1200, kills: 1234, level: 50, class: 'Gladiator' },
        role: 'admin',
        gc: { company: 'tidewatch', rank: 10, seals: 50000 },
        guild: { id: 1, level: 5, leader: profileUser.id },
        prof: { miner: 30, botanist: 20, fisher: 10, blacksmith: 50, armorer: 50, goldsmith: 50, alchemist: 50 },
        relicStage: 2,
        pets: 5,
        ownedMounts: new Set(['mount_bahamut']),
        mountCount: 5,
        spend: 2000,
        counters: {
          duty_mode_normal: 10, fates_cleared: 1, hard_fates_cleared: 25, dungeons_cleared: 5,
          bosses_killed: 10, casino_wins: 10,
        },
        seenAreas: 5,
        dutyAreas: 18,
      };
      const EV = TITLES.evaluate;
      assert.deepEqual(EV({ type: 'story', chapter: 3 }, ctx), { earned: true, progress: 3, target: 3, text: 'Finish Story Chapter 3.' });
      assert.deepEqual(EV({ type: 'quests', count: 1000 }, ctx), { earned: true, progress: 1000, target: 1000, text: 'Complete 1,000 normal quests.' });
      assert.deepEqual(EV({ type: 'kills', count: 1000 }, ctx), { earned: true, progress: 1000, target: 1000, text: 'Defeat 1,000 monsters.' });
      assert.deepEqual(EV({ type: 'level', level: 50 }, ctx), { earned: true, progress: 50, target: 50, text: 'Reach character level 50.' });
      assert.deepEqual(EV({ type: 'class', cls: 'Gladiator', level: 300 }, ctx), { earned: false, progress: 50, target: 300, text: 'Reach level 300 as a Gladiator.' });
      assert.deepEqual(EV({ type: 'class', cls: 'Sage', level: 300 }, ctx), { earned: false, progress: 0, target: 300, text: 'Reach level 300 as a Sage.' });
      assert.deepEqual(EV({ type: 'duty', mode: 'normal', count: 10 }, ctx), { earned: true, progress: 10, target: 10, text: 'Clear 10 Normal duty missions.' });
      assert.deepEqual(EV({ type: 'dutyAreas', count: 18 }, ctx), { earned: true, progress: 18, target: 18, text: 'Clear a duty in all 18 areas.' });
      assert.deepEqual(EV({ type: 'fate', count: 1 }, ctx), { earned: true, progress: 1, target: 1, text: 'Clear 1 FATE.' });
      assert.deepEqual(EV({ type: 'fateHard', count: 25 }, ctx), { earned: true, progress: 25, target: 25, text: 'Clear 25 Hard or Extreme FATEs.' });
      assert.deepEqual(EV({ type: 'dungeon', count: 1 }, ctx), { earned: true, progress: 1, target: 1, text: 'Defeat 1 dungeon boss.' });
      assert.deepEqual(EV({ type: 'gcRank', rank: 10 }, ctx), { earned: true, progress: 10, target: 10, text: 'Reach Grand Company rank Captain.' });
      assert.deepEqual(EV({ type: 'gcCompanyRank', company: 'tidewatch', rank: 10 }, ctx), { earned: true, progress: 10, target: 10, text: 'Serve the Tidewatch Concord and reach Captain.' });
      assert.deepEqual(EV({ type: 'gcCompanyRank', company: 'ashfall', rank: 10 }, ctx), { earned: false, progress: 0, target: 10, text: 'Serve the Ashfall Legion and reach Captain.' });
      assert.deepEqual(EV({ type: 'gcSeals', seals: 50000 }, ctx), { earned: true, progress: 50000, target: 50000, text: 'Earn 50,000 Company Seals in your Grand Company.' });
      assert.deepEqual(EV({ type: 'guildLevel', level: 5 }, ctx), { earned: true, progress: 5, target: 5, text: 'Reach guild level 5.' });
      assert.deepEqual(EV({ type: 'guildLeader', level: 5 }, ctx), { earned: true, progress: 5, target: 5, text: 'Lead a guild to level 5.' });
      assert.deepEqual(EV({ type: 'guildLeader', level: 5 }, { ...ctx, userId: profileUser.id + 999 }), { earned: false, progress: 0, target: 5, text: 'Lead a guild to level 5.' });
      assert.deepEqual(EV({ type: 'profLevel', prof: 'miner', level: 30 }, ctx), { earned: true, progress: 30, target: 30, text: 'Reach level 30 as a Miner.' });
      assert.deepEqual(EV({ type: 'profAnyGather', level: 10 }, ctx), { earned: true, progress: 10, target: 10, text: 'Reach level 10 in Miner, Botanist or Fisher.' });
      assert.deepEqual(EV({ type: 'profAnyCraft', level: 30 }, ctx), { earned: true, progress: 30, target: 30, text: 'Reach level 30 in Blacksmith, Armorer, Goldsmith or Alchemist.' });
      assert.deepEqual(EV({ type: 'profAll', level: 50 }, ctx), { earned: false, progress: 10, target: 50, text: 'Reach level 50 in all seven professions.' });
      assert.deepEqual(EV({ type: 'relicStage', stage: 2 }, ctx), { earned: true, progress: 2, target: 2, text: 'Complete relic stage 2: Zenith Relic.' });
      assert.deepEqual(EV({ type: 'mounts', count: 5 }, ctx), { earned: true, progress: 5, target: 5, text: 'Own 5 mounts.' });
      assert.deepEqual(EV({ type: 'pets', count: 5 }, ctx), { earned: true, progress: 5, target: 5, text: 'Own 5 pets.' });
      assert.deepEqual(EV({ type: 'hasItem', itemId: 'mount_bahamut' }, ctx), { earned: true, progress: 1, target: 1, text: 'Own a certain rare mount.' });
      assert.deepEqual(EV({ type: 'hasItem', itemId: 'mount_1' }, ctx), { earned: false, progress: 0, target: 1, text: 'Own a certain rare mount.' });
      assert.deepEqual(EV({ type: 'bosses', count: 10 }, ctx), { earned: true, progress: 10, target: 10, text: 'Defeat 10 area bosses.' });
      assert.deepEqual(EV({ type: 'areas', count: 5 }, ctx), { earned: true, progress: 5, target: 5, text: 'Visit 5 of the 18 areas of Aurelith XVI: Echoes of the Astral Tide.' });
      assert.deepEqual(EV({ type: 'casinoWins', count: 10 }, ctx), { earned: true, progress: 10, target: 10, text: 'Win 10 Casino games.' });
      assert.deepEqual(EV({ type: 'spend', amount: 2000 }, ctx), { earned: true, progress: 2000, target: 2000, text: 'Give $2,000 in total through approved Gil Shop payments.' });
      assert.deepEqual(EV({ type: 'role', roles: ['admin'] }, ctx), { earned: true, progress: 1, target: 1, text: 'Staff role: Administrator.' });
      assert.deepEqual(EV({ type: 'role', roles: ['owner'] }, ctx), { earned: false, progress: 0, target: 1, text: 'Staff role: Lead Game Master.' });
      assert.deepEqual(EV({ type: 'combo', all: [{ type: 'level', level: 50 }, { type: 'story', chapter: 3 }] }, ctx),
        { earned: true, progress: 2, target: 2, text: 'Complete several rare deeds.' });
      assert.deepEqual(EV({ type: 'combo', all: [{ type: 'level', level: 50 }, { type: 'story', chapter: 7 }] }, ctx),
        { earned: false, progress: 1, target: 2, text: 'Complete several rare deeds.' });
      assert.deepEqual(EV({ type: 'mystery' }, ctx), { earned: false, progress: 0, target: null, text: 'Unknown requirement.' });
      console.log('ok: titles evaluate() matches the SQLite result for every requirement type');

      // ---- game helpers -----------------------------------------------------
      assert.equal(G.ITEMS, db.seed.ITEMS);
      assert.equal(G.MOBS, db.seed.MOBS);
      assert.equal(G.AREAS, db.seed.AREAS);
      assert.equal(G.SLOTS, db.seed.SLOTS);
      assert.equal(G.SHOP_STOCK, db.seed.SHOP_STOCK);
      assert.equal(G.ITEM_LIST, db.seed.ITEMS);
      assert.equal(G.MOB_BY_ID[G.MOBS[0].id], G.MOBS[0]);
      assert.equal(G.AREA_BY_ID[G.AREAS[0].id], G.AREAS[0]);
      assert.deepEqual(G.RARITY, ['Common', 'Fine', 'Superior', 'Radiant', 'Legendary']);
      assert.equal(G.NIGHT_MULT, 2.5);
      assert.deepEqual(G.ELEMENTS, ['fire', 'ice', 'wind', 'earth', 'lightning', 'water']);
      assert.equal(G.GUILD_EXP(2), 2000);
      assert.equal(G.fmt(1234567), '1,234,567');
      assert.equal(G.expNeeded(5), 125);
      assert.equal(G.totalGold({ gold: 100 }, 50), 150);
      assert.equal(G.clamp(5, 1, 3), 3);
      assert.equal(G.clamp(-2, 1, 3), 1);
      assert.deepEqual(G.parse('{"a":1}', {}), { a: 1 });
      assert.deepEqual(G.parse('not json', { fallback: true }), { fallback: true });
      assert.equal(G.parse(null, 7), 7);

      const origRandom = Math.random;
      try {
        Math.random = () => 0.5;
        assert.equal(G.rand(1, 5), 3);
        assert.equal(G.chance(0.5), false);
        assert.equal(G.chance(0.6), true);
      } finally {
        Math.random = origRandom;
      }

      assert.equal(G.clampTzOffset(null), null);
      assert.equal(G.clampTzOffset(undefined), null);
      assert.equal(G.clampTzOffset(''), null);
      assert.equal(G.clampTzOffset('abc'), null);
      assert.equal(G.clampTzOffset(900), null);
      assert.equal(G.clampTzOffset(-841), null);
      assert.equal(G.clampTzOffset(840), 840);
      assert.equal(G.clampTzOffset(-840), -840);
      assert.equal(G.clampTzOffset('90.6'), 91);
      assert.equal(G.clampTzOffset(120), 120);
      assert.equal(G.tzOffsetForChar({ settings: '{"tzOffset":120}' }), 120);
      assert.equal(G.tzOffsetForChar({ settings: '{"tzOffset":9999}' }), 0);
      assert.equal(G.tzOffsetForChar({ settings: 'bad' }), 0);
      assert.equal(G.tzOffsetForChar(null), 0);

      const noonUtc = Date.UTC(2026, 0, 1, 12, 0, 0);
      assert.deepEqual(G.nightInfo(0, noonUtc), {
        active: false, mult: 1, nightMult: 2.5, nightStart: '20:00', nightEnd: '06:00',
        localTime: '12:00', nextChange: '20:00', nextChangeInMinutes: 480,
      });
      assert.deepEqual(G.nightInfo(360, Date.UTC(2026, 0, 1, 15, 0, 0)), {
        active: true, mult: 2.5, nightMult: 2.5, nightStart: '20:00', nightEnd: '06:00',
        localTime: '21:00', nextChange: '06:00', nextChangeInMinutes: 540,
      });
      assert.deepEqual(G.nightInfo(0, Date.UTC(2026, 0, 1, 3, 0, 0)), {
        active: true, mult: 2.5, nightMult: 2.5, nightStart: '20:00', nightEnd: '06:00',
        localTime: '03:00', nextChange: '06:00', nextChangeInMinutes: 180,
      });
      assert.deepEqual(G.nightForChar({ settings: '{"tzOffset":360}' }, Date.UTC(2026, 0, 1, 15, 0, 0)), G.nightInfo(360, Date.UTC(2026, 0, 1, 15, 0, 0)));
      console.log('ok: game constants, formatting, time helpers and nightInfo() match the SQLite helpers');

      const weaponId = db.seed.gearId('weapon', 0, 'Gladiator');
      const weaponDef = G.ITEMS[weaponId];
      assert.ok(weaponDef);
      const plain = { item_id: weaponId, rarity: 0, upgrade: 0, augment: 0 };
      assert.equal(G.gearPower(plain), Math.round(weaponDef.power));
      assert.equal(G.itemName(plain), weaponDef.name);
      const fancy = { item_id: weaponId, rarity: 1, upgrade: 2, augment: 3 };
      assert.equal(G.gearPower(fancy), Math.round(weaponDef.power * 1.25 + 3 + weaponDef.power * 0.24));
      assert.equal(G.itemName(fancy), `Fine ${weaponDef.name} +2 (Augment 3)`);
      const radiant = { item_id: weaponId, rarity: 3, upgrade: 1, augment: 0 };
      assert.equal(G.itemName(radiant), `Radiant ${weaponDef.name} +1`);
      assert.equal(G.gearPower({ item_id: 'missing_item', rarity: 0, upgrade: 0 }), 0);
      assert.equal(G.itemName({ item_id: 'missing_item', rarity: 0, upgrade: 0 }), 'Unknown item');

      assert.equal(G.mountOf(null), null);
      assert.equal(G.mountOf({ mount: null }), null);
      assert.equal(G.mountOf({ mount: 'not_a_mount' }), null);
      const mountDef = MD.BY_KEY.mount_bahamut;
      assert.ok(mountDef);
      assert.deepEqual(G.mountOf({ mount: 'mount_bahamut' }), {
        itemId: 'mount_bahamut',
        name: mountDef.displayName,
        rarity: mountDef.rarity,
        rarityName: mountDef.rarityName,
        rarityColor: mountDef.rarityColor,
        effectText: mountDef.effectText,
        celestial: mountDef.rarity === 'celestial',
      });

      try {
        Math.random = () => 0;
        const drop = G.randomGearDrop({ class: 'Gladiator' }, 1);
        const slot = db.seed.SLOTS[0];
        const itemId = db.seed.gearId(slot.key, 0, 'Gladiator');
        assert.deepEqual(drop, {
          itemId, rarity: 0, tier: 0, slot: slot.key, name: `Common ${G.ITEMS[itemId].name}`,
        });
      } finally {
        Math.random = origRandom;
      }
      console.log('ok: game gearPower(), itemName(), mountOf() and randomGearDrop() match the SQLite formulas');

      const inventoryUser = await makeCharUser('GaInv');
      const equippedRows = await db.all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [inventoryUser.id]);
      const expectedIlvl = Math.round(equippedRows.reduce((sum, r) => sum + G.gearPower(r), 0) / equippedRows.length);
      assert.equal(await G.itemLevel(inventoryUser.id), expectedIlvl);
      assert.equal(await G.itemLevel(-1), 0);
      const inv = await G.inventoryFor(inventoryUser.id);
      assert.equal(inv.length, 13);
      assert.equal(inv.filter((i) => i.equipped).length, 12);
      const heal = inv.find((i) => i.itemId === 'small_heal');
      assert.ok(heal);
      assert.equal(heal.qty, 5);
      assert.equal(heal.kind, G.ITEMS.small_heal.kind);
      assert.equal(heal.name, G.ITEMS.small_heal.name);
      assert.equal(heal.equipped, false);
      assert.equal(heal.iLvl, 0);
      // The SQLite helper also returns NaN for a non-gear item with no power field.
      assert.ok(Number.isNaN(heal.power));
      assert.equal(heal.look, null);
      assert.equal(heal.mount, null);
      const weapon = inv.find((i) => i.slot === 'weapon');
      assert.ok(weapon);
      assert.equal(weapon.equipped, true);
      assert.equal(weapon.kind, 'gear');
      assert.equal(weapon.rarityName, 'Common');
      assert.equal(weapon.iLvl, G.gearPower({ item_id: weapon.itemId, rarity: weapon.rarity, upgrade: weapon.upgrade, augment: weapon.augment }));
      assert.equal(weapon.look, null);
      console.log('ok: game itemLevel() and inventoryFor() read worn gear and items from Postgres');

      const gemUser = await makeCharUser('GaGem');
      try {
        Math.random = () => 0;
        assert.deepEqual(await G.addGems(gemUser.id, 3), { diamond: 3 });
        let row = await db.getChar(gemUser.id);
        assert.equal(row.gems, 3);
        assert.deepEqual(G.parse(row.gems_json, {}), { diamond: 3 });
        Math.random = () => 0.99;
        assert.deepEqual(await G.addGems(gemUser.id, 1), { opal: 1 });
        row = await db.getChar(gemUser.id);
        assert.equal(row.gems, 4);
        assert.deepEqual(G.parse(row.gems_json, {}), { diamond: 3, opal: 1 });
      } finally {
        Math.random = origRandom;
      }
      console.log('ok: game addGems() rolls gem types, adds totals and stores JSON');

      const expUser = await makeCharUser('GaExp');
      let expChar = await db.getChar(expUser.id);
      assert.deepEqual(await G.addExp(expChar, 30), { exp: 5, level: 2, gained: 1 });
      let row = await db.getChar(expUser.id);
      assert.equal(row.exp, 5);
      assert.equal(row.level, 2);
      expChar = await db.getChar(expUser.id);
      assert.deepEqual(await G.addExp(expChar, 25), { exp: 30, level: 2, gained: 0 });
      const multiUser = await makeCharUser('GaExp2');
      const multiChar = await db.getChar(multiUser.id);
      assert.deepEqual(await G.addExp(multiChar, 100), { exp: 25, level: 3, gained: 2 });
      row = await db.getChar(multiUser.id);
      assert.equal(row.exp, 25);
      assert.equal(row.level, 3);
      const levelRow = await db.get(
        'SELECT * FROM everwatch_progress WHERE user_id = $1 ORDER BY id DESC LIMIT 1',
        [multiUser.id],
      );
      assert.equal(levelRow.delta, 2);
      assert.equal(levelRow.before_level, 1);
      assert.equal(levelRow.after_level, 3);
      assert.equal(levelRow.source, 'ModuleTest');
      console.log('ok: game addExp() levels up, stores exp and level and the level ledger trigger runs');

      assert.equal(G.article('apple'), 'an');
      assert.equal(G.article('Sword'), 'a');
      const areaWithElement = Object.keys(db.seed.AREA_ELEMENT)[0];
      assert.equal(G.elementForArea(areaWithElement), db.seed.AREA_ELEMENT[areaWithElement]);
      assert.equal(G.elementForArea(-999), 'earth');
      assert.equal(G.ELEMENT_LABEL.fire, 'Fire');
      assert.equal(G.applyResist(100, { resistances: { fire: 300 }, takenMult: 1, role: 'Tank', fx: { iron: 10 } }, 'fire'), 38);
      assert.equal(G.healPower({ healing: 50, healMult: 1.2 }, 0.5), 30);
      const hitStats = { defence: 100, magicDefense: 120, evasion: 10, resistances: { fire: 0 }, takenMult: 1, role: 'DPS', fx: {} };
      try {
        Math.random = () => 0.99;
        assert.deepEqual(G.incomingHit(hitStats, 100, 50, 10, 'physical', 'fire'), { hit: false, dmg: 0, crit: false, direct: false });
        Math.random = () => 0.5;
        assert.deepEqual(G.incomingHit(hitStats, 100, 50, 10, 'physical', 'fire'), { hit: true, dmg: 54, crit: false, direct: false });
        const playerStats = { power: 100, accuracy: 100, critChance: 0, directChance: 0, damageMult: 1, speedChance: 0, spellChance: 0, fx: {} };
        Math.random = () => 0;
        assert.deepEqual(G.playerHits(playerStats, { defence: 100, evasion: 0 }, false, 1), [{ hit: true, dmg: 41, crit: false, direct: false }]);
      } finally {
        Math.random = origRandom;
      }
      console.log('ok: game playerHits(), incomingHit(), applyResist() and healPower() match the SQLite formulas');

      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }

  for (const table of TABLES) {
    const after = (await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`)).c;
    assert.equal(after, baseline[table], `${table} count changed after rollback`);
  }
  for (const id of createdUsers) {
    assert.equal(await db.get('SELECT 1 FROM users WHERE id = $1', [id]), undefined);
  }
  for (const id of createdGuilds) {
    assert.equal(await db.get('SELECT 1 FROM guilds WHERE id = $1', [id]), undefined);
  }
  console.log('ok: rolled back; all table counts are unchanged');
  console.log('pg-titles-game: all checks passed');
  await db.close();
})().catch(async (error) => {
  console.error('pg-titles-game: FAILED');
  console.error(error);
  try { await db.close(); } catch { /* ignore */ }
  process.exit(1);
});
