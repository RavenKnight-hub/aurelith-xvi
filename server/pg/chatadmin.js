'use strict';
// Async Postgres routes ported from server/index.js: online list, rankings,
// chat, casino, profile sheet, avatar, staff commands and reports.
const PDB = require('./db');
const { get, all, run, getChar, log, recentLogs, onlineCount, now } = PDB;
const G = require('./game');
const GC = require('./gc');
const TITLES = require('./titles');
const WORLD = require('./world');
const SOCIAL = require('./socialworld');
const GUILD = require('./guild');
const CL = require('../classes');

const ONLINE_STAFF = { owner: 'Owner', admin: 'Admin', community: 'Community', moderator: 'Mod', support: 'Support' };

async function onlineList() {
    const rows = await all(`SELECT u.id, u.username, u.role, c.level, c.class AS cls, c.title,
      c.guild_id, g.name AS guild_name, g.tag AS guild_tag, COALESCE(qv.vip, 0) AS vip
    FROM users u JOIN chars c ON c.user_id = u.id
    LEFT JOIN guilds g ON g.id = c.guild_id
    LEFT JOIN qol_vip qv ON qv.user_id = u.id
    WHERE u.last_seen > $1 AND u.banned = 0
    ORDER BY LOWER(u.username)`, [now() - 5 * 60000]);
  return rows.map(r => {
    const staff = r.role && r.role !== 'player' ? (ONLINE_STAFF[r.role] || r.role) : null;
    return {
      id: r.id, username: r.username, level: r.level, className: CL.classInfo(r.cls).name,
      vip: !!Number(r.vip),
      role: staff ? r.role : null, roleName: staff,
      title: r.title || null, titleInfo: TITLES.infoByTitle(r.title || null),
      guild: r.guild_id ? { id: r.guild_id, name: r.guild_name, tag: r.guild_tag } : null,
    };
  });
}

// Chat channels follow FFXIV: each one reaches a different group.
const CHAT_CHANNELS = ['say', 'staff', 'shout', 'tell', 'party', 'alliance', 'guild', 'company', 'novice'];

const CHAT_BASE = `SELECT c.id, c.user_id, c.username, c.message, c.created, c.channel, c.mount, c.target, c.system, c.milestone,
      tu.username AS target_name, COALESCE(u.role, 'player') AS role, cu.title AS equipped_title, COALESCE(qv.vip, 0) AS vip
    FROM chat c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN users tu ON tu.id = c.target
    LEFT JOIN chars cu ON cu.user_id = c.user_id LEFT JOIN qol_vip qv ON qv.user_id = c.user_id`;

async function announcements() {
  const rows = await all(`${CHAT_BASE} WHERE c.channel = 'announce' ORDER BY c.id DESC LIMIT 5`);
  return rows.reverse();
}

async function notices(userId) {
  // Welcome notices last 10 seconds. Remove any that outlived that window.
  await run("DELETE FROM chat WHERE channel = 'notice' AND target = $1 AND message LIKE 'Welcome to Aurelith XVI%' AND created < $2", [userId, now() - 10000]);
  const rows = await all(`${CHAT_BASE} WHERE c.channel = 'notice' AND c.target = $1 ORDER BY c.id DESC LIMIT 10`, [userId]);
  return rows.reverse();
}

async function chatRows(userId, channel) {
  const char = await getChar(userId);
  const tail = ' ORDER BY c.id DESC LIMIT 60';
  let sql = ''; let args = [];
  if (channel === 'say') { sql = `${CHAT_BASE} WHERE c.channel = 'say' AND c.area_id = $1`; args = [char.area_id]; }
  else if (channel === 'staff') {
    const me = await myRole(userId);
    if (me.rank < 1) return [...(await announcements()), ...(await notices(userId))];
    sql = `${CHAT_BASE} WHERE c.channel = 'staff'`;
  } else if (channel === 'tell') { sql = `${CHAT_BASE} WHERE c.channel = 'tell' AND (c.user_id = $1 OR c.target = $1)`; args = [userId]; }
  else if (channel === 'party' || channel === 'alliance') {
    const party = await get('SELECT party_id FROM party_members WHERE user_id = $1', [userId]);
    if (!party) return [...(await announcements()), ...(await notices(userId))];
    sql = `${CHAT_BASE} WHERE c.channel = $1 AND c.user_id IN (SELECT user_id FROM party_members WHERE party_id = $2)`;
    args = [channel, party.party_id];
  } else if (channel === 'guild') {
    if (!char.guild_id) return [...(await announcements()), ...(await notices(userId))];
    sql = `${CHAT_BASE} WHERE c.channel = 'guild' AND (c.guild_id = $1 OR c.user_id IN (SELECT user_id FROM chars WHERE guild_id = $1))`;
    args = [char.guild_id];
  } else if (channel === 'company') {
    if (!char.gc) return [...(await announcements()), ...(await notices(userId))];
    sql = `${CHAT_BASE} WHERE c.channel = 'company' AND c.gc_company = $1`;
    args = [char.gc];
  } else if (channel === 'novice') {
    sql = `${CHAT_BASE} WHERE c.channel IN ('novice','new') AND (c.user_id = $1 OR c.user_id IN (SELECT user_id FROM chars WHERE level < 30))`;
    args = [userId];
  } else { sql = `${CHAT_BASE} WHERE c.channel IN ('shout','global')`; }
  const rows = await all(sql + tail, args);
  return [...(await announcements()), ...(await notices(userId)), ...rows.reverse()];
}

// Staff titles sit below the owner. Staff use chat commands to act.
const STAFF_ROLES = ['support', 'moderator', 'community', 'admin'];
const STAFF_RANK = { player: 0, support: 1, moderator: 2, community: 3, admin: 4, owner: 5 };
const STAFF_LABEL = { support: 'Player Support', moderator: 'Moderator', community: 'Community Manager', admin: 'Administrator' };
const MUTE_MAX = 1440;

async function staffLog(actorId, actorName, action, targetId, targetName, detail) {
  await run('INSERT INTO staff_log (actor,actor_name,action,target,target_name,detail,created) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [actorId, actorName, action, targetId || null, targetName || '', detail || '', now()]);
}

async function myRole(userId) {
  const u = await get('SELECT role FROM users WHERE id = $1', [userId]);
  return { role: (u && u.role) || 'player', rank: STAFF_RANK[(u && u.role) || 'player'] || 0 };
}

// One list of commands per position. A player sees only the tabs at or below
// their own position.
const COMMAND_TABS = [
  {
    key: 'user', label: 'Users', rank: 0, commands: [
      { cmd: '/commands', desc: 'List the commands you can use.' },
      { cmd: '/whoami', desc: 'Show your level, class, guild, company and title.' },
      { cmd: '/roll <number>', desc: 'Roll a random number from 1 to 100, or to the number you give.' },
      { cmd: '/time', desc: 'Show the server date and time.' },
    ],
  },
  {
    key: 'support', label: 'Player Support', rank: 1, commands: [
      { cmd: '/who <name>', desc: 'Level, class, guild, company, title and last login of a player.' },
      { cmd: '/welcome <name>', desc: 'Send a welcome message to a player.' },
    ],
  },
  {
    key: 'moderator', label: 'Moderator', rank: 2, commands: [
      { cmd: '/mute <name> [minutes]', desc: 'Stop a player from chatting. 30 minutes by default, 1440 at most.' },
      { cmd: '/unmute <name>', desc: 'Let a muted player chat again.' },
      { cmd: '/warn <name> <reason>', desc: 'Send a private warning to a player. It is saved to their log.' },
      { cmd: '/clear', desc: 'Delete all chat messages for every player.' },
    ],
  },
  {
    key: 'community', label: 'Community Manager', rank: 3, commands: [
      { cmd: '/announce <text>', desc: 'Post a message at the top of every chat channel.' },
      { cmd: '/notice <name> <text>', desc: 'Send a private notice to one player.' },
    ],
  },
  {
    key: 'admin', label: 'Administrator', rank: 4, commands: [
      { cmd: '/stafflist', desc: 'List every staff member and their title.' },
      { cmd: '/kick <name>', desc: 'End a player session. They return to the login page.' },
      { cmd: '/promote <name> <title>', desc: 'Promote a player up to Community Manager.' },
      { cmd: '/demote <name>', desc: 'Remove a title from a player below your position.' },
          ],
  },
  {
    key: 'owner', label: 'Lead Game Master', rank: 5, commands: [
      { cmd: '/promote <name> <title>', desc: 'Give any staff title, including Administrator.' },
      { cmd: '/demote <name>', desc: 'Remove any staff title.' },
      { cmd: '/title <name> <text>', desc: 'Set the title shown under a player name.' },
      { cmd: '/ban <name> [reason]', desc: 'Ban an account and end its sessions.' },
      { cmd: '/unban <name>', desc: 'Lift a ban.' },
      { cmd: '/banlist', desc: 'List every banned account and the reason.' },
    ],
  },
];

function visibleTabs(rank) {
  return COMMAND_TABS.filter(t => t.rank <= rank);
}

function commandHelp(rank) {
  return visibleTabs(rank).map(t => `${t.label}:\n${t.commands.map(c => `${c.cmd} — ${c.desc}`).join('\n')}`).join('\n\n');
}

function register(app, helpers) {
  const { auth, bad, stateFor, clean } = helpers;

  app.get('/api/online', auth, async (req, res) => {
    const players = await onlineList();
    res.json({ players, online: players.length });
  });

  app.get('/api/rankings', auth, async (req, res) => {
    const byLevel = await all(`SELECT u.username, c.level, c.exp, c.kills, g.tag FROM chars c JOIN users u ON u.id = c.user_id LEFT JOIN guilds g ON g.id = c.guild_id WHERE u.npc = 0 ORDER BY c.level DESC, c.exp DESC LIMIT 50`);
    const byGold = await all(`SELECT u.username, c.gold FROM chars c JOIN users u ON u.id = c.user_id WHERE u.npc = 0 ORDER BY c.gold DESC LIMIT 50`);
    const byKills = await all(`SELECT u.username, c.kills FROM chars c JOIN users u ON u.id = c.user_id WHERE u.npc = 0 ORDER BY c.kills DESC LIMIT 50`);
    const guilds = await all(`SELECT g.name, g.tag, g.level, g.crest, (SELECT COUNT(*)::int FROM chars c WHERE c.guild_id = g.id) members FROM guilds g ORDER BY g.level DESC, g.exp DESC LIMIT 50`);
    res.json({ byLevel, byGold, byKills, guilds, ...(await SOCIAL.rankingsExtra()) });
  });

  app.get('/api/chat', auth, async (req, res) => {
    const channel = CHAT_CHANNELS.includes(req.query.channel) ? req.query.channel : 'shout';
    const rows = await chatRows(req.userId, channel);
    const messages = rows.map(m => ({
      ...m, titleInfo: TITLES.infoByTitle(m.equipped_title || null),
    }));
    res.json({ messages, online: await onlineCount(), channel });
  });

  app.post('/api/chat', auth, async (req, res) => {
    const channel = CHAT_CHANNELS.includes(req.body.channel) ? req.body.channel : 'shout';
    const message = clean(req.body.message, 240);
    if (!message) return bad(res, 'Say something first.');
    const me = await get('SELECT verified FROM users WHERE id = $1', [req.userId]);
    if (!me || !me.verified) return bad(res, 'Confirm your email before you chat.');
    const muted = await get('SELECT muted_until FROM users WHERE id = $1', [req.userId]);
    if (muted && muted.muted_until > now()) {
      return bad(res, `You are muted for ${Math.ceil((muted.muted_until - now()) / 60000)} more minutes.`);
    }
    const char = await getChar(req.userId);
    let target = null;
    if (channel === 'tell') {
      const name = clean(req.body.target, 25).toLowerCase();
      const to = name ? await get('SELECT id, username FROM users WHERE username_lc = $1', [name]) : null;
      if (!to) return bad(res, 'No player has that name.');
      if (to.id === req.userId) return bad(res, 'You cannot send a tell to yourself.');
      target = to.id;
    }
    if (channel === 'party' || channel === 'alliance') {
      const party = await get('SELECT party_id FROM party_members WHERE user_id = $1', [req.userId]);
      if (!party) return bad(res, `You need a party to use ${channel === 'party' ? 'Party' : 'Alliance'} chat.`);
      if (channel === 'alliance') {
        const size = (await get('SELECT COUNT(*)::int AS c FROM party_members WHERE party_id = $1', [party.party_id])).c;
        if (size < 9) return bad(res, 'Alliance chat is for parties of nine or more players.');
      }
    }
    if (channel === 'guild' && !char.guild_id) return bad(res, 'You need a guild to use Guild chat.');
    if (channel === 'company' && !char.gc) return bad(res, 'You need a Grand Company to use Company chat.');
    if (channel === 'staff' && (await myRole(req.userId)).rank < 1) return bad(res, 'Staff chat is only for staff members.');
    if (channel === 'novice') {
      const roleRow = await get('SELECT role FROM users WHERE id = $1', [req.userId]);
      if (char.level >= 30 && roleRow.role !== 'owner') return bad(res, 'Novice chat is for players under level 30 and mentors.');
    }
    const user = await get('SELECT username FROM users WHERE id = $1', [req.userId]);
    const last = await get('SELECT created FROM chat WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [req.userId]);
    if (last && now() - last.created < 1200) return bad(res, 'You are talking too fast.');
    const mount = G.mountOf(char);
    const gcCompany = channel === 'company' ? char.gc : '';
    await run('INSERT INTO chat (user_id,username,channel,message,created,mount,area_id,target,gc_company) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [req.userId, user.username, channel, message, now(), mount ? mount.name : '', char.area_id, target, gcCompany]);
    await run('DELETE FROM chat WHERE id < (SELECT COALESCE(MAX(id), 0) - 400 FROM chat)');
    res.json({ ok: true });
  });

  app.post('/api/casino', auth, async (req, res) => {
    const game = clean(req.body.game, 12);
    const bet = G.clamp(parseInt(req.body.bet, 10) || 0, 10, 5_000_000);
    const char = await getChar(req.userId);
    if (char.gold < bet) return bad(res, 'You cannot afford that bet.');
    let win = 0;
    let text = '';
    if (game === 'coin') {
      const pick = req.body.pick === 'tails' ? 'tails' : 'heads';
      const flip = Math.random() < 0.49 ? 'heads' : 'tails';
      win = flip === pick ? bet : 0;
      text = `The coin lands on ${flip}. ${win ? `You win ${G.fmt(win)}c Crowns.` : 'You lose your bet.'}`;
    } else if (game === 'slots') {
      const symbols = ['Spiritstone', 'Gem', 'Crown', 'Skull', 'Tome'];
      const reels = [0, 1, 2].map(() => symbols[Math.floor(Math.random() * symbols.length)]);
      const three = reels[0] === reels[1] && reels[1] === reels[2];
      const two = !three && (reels[0] === reels[1] || reels[1] === reels[2] || reels[0] === reels[2]);
      win = three ? bet * 8 : two ? bet * 2 : 0;
      text = `[ ${reels.join(' | ')} ] ${win ? `You win ${G.fmt(win)}c Crowns.` : 'No payout.'}`;
    } else return bad(res, 'Unknown game.');
    win = Math.round(win * (1 + (await GUILD.effect(req.userId, 'casino')) / 100));
    await run('UPDATE chars SET gold = gold - $1 + $2 WHERE user_id = $3', [bet, win, req.userId]);
    if (win > 0) await TITLES.bump(req.userId, 'casino_wins', 1);
    res.json({ ok: true, text, win, bet, state: await stateFor(req.userId) });
  });

  // Public character sheet. Anyone logged in can look at another player.
  app.get('/api/profile', auth, async (req, res) => {
    const name = clean(req.query.name, 25).toLowerCase();
    const u = await get('SELECT id, username, role, created, avatar FROM users WHERE username_lc = $1', [name]);
    if (!u) return bad(res, 'No player has that name.');
    const s = await stateFor(u.id);
    const gcm = await GC.mine(u.id);
    const c = s.user.character || {};
    const ci = CL.classInfo(s.user.className);
    const portrait = ci.role === 'Tank' ? 'tank' : ci.role === 'Healer' ? 'healer' : ci.magic ? 'caster' : 'melee';
    const profileCard = await SOCIAL.profileCard(u.id);
    res.json({
      profile: {
        username: u.username, created: u.created, staff: u.role || 'player',
        isSelf: u.id === req.userId, avatar: u.avatar || null,
        title: s.user.title, titleInfo: s.user.titleInfo, className: s.user.className, classRole: s.user.role, portrait,
        level: s.user.level, exp: s.user.exp, expNeeded: s.user.expNeeded, itemLevel: s.user.itemLevel,
        healthNow: s.user.healthNow, healthMax: (await G.statsFor(await getChar(u.id))).health,
        character: c,
        ancients: s.user.ancients || [],
        guild: s.user.guild ? { name: s.user.guild.name, tag: s.user.guild.tag, level: s.user.guild.level } : null,
        company: gcm ? { name: gcm.def.name, rankName: GC.RANKS[gcm.rank], seals: gcm.seals } : null,
        gear: (s.inventory || []).filter(i => i.equipped).map(i => ({
          slot: i.slot, name: i.name, itemId: i.itemId, iLvl: i.iLvl || i.power, reqLevel: i.reqLevel, power: i.power, rarity: i.rarityName, upgrade: i.upgrade,
        })),
        resources: { gold: s.user.gold, jade: s.user.jade, dp: s.user.dp, tokens: s.user.tokens, rtokens: s.user.rtokens, gems: s.user.gemsBy },
        kills: s.user.kills, questsDone: s.user.questsDone,
        storyDone: s.user.story ? s.user.story.done : 0, storyTotal: s.user.story ? s.user.story.total : 0,
        storyTitles: s.user.story ? s.user.story.titles.map(t => t.title) : [],
        adventure: { ...(await WORLD.profileCard(u.id)), ...profileCard },
        classes: [...(u.role === 'owner' ? [{ name: 'Necromancer', role: 'DPS' }] : []), ...CL.CLASSES]
          .map(k => ({ name: k.name, role: k.role })),
      },
    });
  });

  // Players can upload a profile picture (a small image data URL) or remove it.
  app.post('/api/avatar', auth, async (req, res) => {
    const raw = typeof req.body?.avatar === 'string' ? req.body.avatar : '';
    if (raw === '') {
      await run('UPDATE users SET avatar = NULL WHERE id = $1', [req.userId]);
      return res.json({ ok: true, avatar: null });
    }
    const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
    if (!m) return bad(res, 'Please upload a PNG, JPEG or WebP image.');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 300 * 1024) return bad(res, 'That image is too large.');
    await run('UPDATE users SET avatar = $1 WHERE id = $2', [raw, req.userId]);
    res.json({ ok: true, avatar: raw });
  });

  app.get('/api/stafflog', auth, async (req, res) => {
    const me = await myRole(req.userId);
    if (me.rank < 5) return bad(res, 'Only the Lead Game Master can see staff history.', 403);
    const rows = await all('SELECT * FROM staff_log ORDER BY id DESC LIMIT 200');
    res.json({ rows });
  });

  app.get('/api/commands', async (req, res) => {
    const t = req.cookies?.aurelith_session;
    const row = t ? await get('SELECT role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = $1', [t]) : null;
    const role = (row && row.role) || 'player';
    const rank = STAFF_RANK[role] || 0;
    res.json({ role, rank, tabs: visibleTabs(rank) });
  });

  app.post('/api/command', auth, async (req, res) => {
    const text = clean(req.body.text, 240);
    if (!text.startsWith('/')) return bad(res, 'That is not a command.');
    const parts = text.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() || '').toLowerCase();
    const arg = parts.join(' ').trim();
    const me = await myRole(req.userId);
    const reply = (t) => res.json({ ok: true, text: t });

    if (cmd === 'commands' || cmd === 'help') return reply(commandHelp(me.rank));

    if (cmd === 'whoami') {
      const char = await getChar(req.userId);
      const cls = CL.classInfo(char.class);
      const meUser = await get('SELECT username FROM users WHERE id = $1', [req.userId]);
      const guild = char.guild_id ? await get('SELECT name FROM guilds WHERE id = $1', [char.guild_id]) : null;
      const gc = await GC.mine(req.userId);
      const gcRank = gc ? GC.RANKS[gc.rank] : null;
      return reply([
        `${meUser.username} — level ${char.level} ${cls.name}`,
        `Guild: ${guild ? guild.name : 'none'}`,
        `Company: ${gc ? `${gc.def.name} ${gcRank}` : 'none'}`,
        `Title: ${me.role === 'owner' ? 'Lead Game Master' : STAFF_LABEL[me.role] || 'player'}`,
      ].join('\n'));
    }

    if (cmd === 'roll') {
      const max = Math.max(2, Math.min(1000, parseInt(arg, 10) || 100));
      return reply(`You roll ${1 + Math.floor(Math.random() * max)} of ${max}.`);
    }

    if (cmd === 'time') return reply(`Server time: ${new Date().toLocaleString('en-GB')}.`);

    if (cmd === 'stafflist') {
      if (me.rank < 4) return bad(res, 'Only Administrators and above can see the staff list.');
      const rows = await all(`SELECT username, role FROM users WHERE role IN ('support','moderator','community','admin','owner')
        ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'community' THEN 2 WHEN 'moderator' THEN 3 ELSE 4 END, username`);
      return reply(rows.map(r => `${r.username} — ${r.role === 'owner' ? 'Lead Game Master' : STAFF_LABEL[r.role]}`).join('\n'));
    }

    if (cmd === 'who') {
      if (me.rank < 1) return bad(res, 'Only staff can use /who.');
      const name = arg.split(/\s+/)[0] || '';
      const row = await get(`SELECT u.id, u.username, COALESCE(u.role,'player') role, c.level, c.class, c.guild_id, g.name guild
        FROM users u LEFT JOIN chars c ON c.user_id = u.id LEFT JOIN guilds g ON g.id = c.guild_id
        WHERE u.username_lc = $1`, [name.toLowerCase()]);
      if (!row) return bad(res, 'No player has that name.');
      const gc = await get('SELECT company, rank FROM gc_members WHERE user_id = $1', [row.id]);
      const last = await get('SELECT last_seen FROM users WHERE id = $1', [row.id]);
      return reply([
        `${row.username} — level ${row.level || 1} ${row.class || 'Gladiator'}`,
        `Guild: ${row.guild || 'none'} · Company: ${gc ? `${gc.company} rank ${gc.rank + 1}` : 'none'}`,
        `Title: ${STAFF_LABEL[row.role] || 'player'}`,
        `Last seen: ${last && last.last_seen ? new Date(last.last_seen).toLocaleString('en-GB') : 'unknown'}`,
      ].join('\n'));
    }

    let cachedSender = null;
    const senderName = async () => {
      if (!cachedSender) cachedSender = (await get('SELECT username FROM users WHERE id = $1', [req.userId])).username;
      return cachedSender;
    };
       const notify = async (targetId, text) => {
      const r = await run('INSERT INTO chat (user_id,username,channel,message,created,mount,area_id,target) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
        [req.userId, await senderName(), 'notice', text.slice(0, 200), now(), '', 0, targetId]);
      return r.lastInsertRowid || null;
    };
    const findPlayer = async (name) => get('SELECT id, username, COALESCE(role,\'player\') role FROM users WHERE username_lc = $1',
      [String(name || '').toLowerCase()]);
        if (cmd === 'clear') {
      if (me.rank < 2) return bad(res, 'Only Moderators and above can clear the chat.');
      const deleted = await run('DELETE FROM chat');
      const count = deleted.rowCount || 0;
      await staffLog(req.userId, await senderName(), 'clear', null, '', `${count} messages`);
      return reply(`Cleared ${count} chat messages for all players.`);
    }

    if (cmd === 'welcome') {
      if (me.rank < 1) return bad(res, 'Only staff can welcome players.');
      const target = await findPlayer(arg.split(/\s+/)[0]);
      if (!target) return bad(res, 'No player has that name.');
            const noticeId = await notify(target.id, `Welcome to Aurelith XVI: Echoes of the Astral Tide, ${target.username}! Ask any question in Novice chat. Have fun.`);
      if (noticeId) {
        const timer = setTimeout(() => { run('DELETE FROM chat WHERE id = $1', [noticeId]).catch(() => {}); }, 10000);
        if (timer.unref) timer.unref();
      }
      await run('INSERT INTO logs (user_id,line,created) VALUES ($1,$2,$3)',
        [target.id, `${await senderName()} welcomed you to Aurelith XVI: Echoes of the Astral Tide.`, now()]);
      await staffLog(req.userId, await senderName(), 'welcome', target.id, target.username, '');
      return reply(`Welcome sent to ${target.username}.`);
    }

    if (cmd === 'warn') {
      if (me.rank < 2) return bad(res, 'Only Moderators and above can warn players.');
      const bits = arg.split(/\s+/);
      const target = await findPlayer(bits.shift());
      const reason = bits.join(' ').trim();
      if (!reason) return bad(res, 'Write the name and the reason.');
      if (!target) return bad(res, 'No player has that name.');
      if (STAFF_RANK[target.role] >= me.rank) return bad(res, 'You cannot warn a player of your rank or higher.');
      const from = await senderName();
      await notify(target.id, `Warning: ${reason}`);
      await run('INSERT INTO logs (user_id,line,created) VALUES ($1,$2,$3)',
        [target.id, `Warning from ${from}: ${reason}`, now()]);
      await staffLog(req.userId, from, 'warn', target.id, target.username, reason);
      return reply(`Warning sent to ${target.username}.`);
    }

    if (cmd === 'notice') {
      if (me.rank < 3) return bad(res, 'Only Community Managers and above can send notices.');
      const bits = arg.split(/\s+/);
      const target = await findPlayer(bits.shift());
      const noticeText = bits.join(' ').trim();
      if (!noticeText) return bad(res, 'Write the name and the notice.');
      if (!target) return bad(res, 'No player has that name.');
      await notify(target.id, noticeText);
      await staffLog(req.userId, await senderName(), 'notice', target.id, target.username, noticeText);
      return reply(`Notice sent to ${target.username}.`);
    }

    if (cmd === 'ban' || cmd === 'unban' || cmd === 'banlist' || cmd === 'kick') {
      if (cmd === 'kick') {
        if (me.rank < 4) return bad(res, 'Only Administrators and the Lead Game Master can kick players.');
      } else if (me.rank < 5) return bad(res, 'Only the Lead Game Master can ban or unban players.');
      if (cmd === 'banlist') {
        const rows = await all('SELECT username, ban_reason FROM users WHERE banned = 1 ORDER BY username');
        return reply(rows.length ? rows.map(r => `${r.username} — ${r.ban_reason || 'no reason given'}`).join('\n') : 'No player is banned.');
      }
      const bits = arg.split(/\s+/);
      const target = await findPlayer(bits.shift());
      if (!target) return bad(res, 'No player has that name.');
      if (target.role === 'owner') return bad(res, 'You cannot ban or kick the owner.');
      if (STAFF_RANK[target.role] >= me.rank) return bad(res, 'You cannot act on a player of your rank or higher.');
      if (cmd === 'unban') {
        await run('UPDATE users SET banned = 0, ban_reason = NULL WHERE id = $1', [target.id]);
        await staffLog(req.userId, await senderName(), 'unban', target.id, target.username, '');
        return reply(`${target.username} is unbanned.`);
      }
      if (cmd === 'kick') {
        await run('DELETE FROM sessions WHERE user_id = $1', [target.id]);
        await staffLog(req.userId, await senderName(), 'kick', target.id, target.username, '');
        return reply(`${target.username} was sent back to the login page.`);
      }
      const reason = bits.join(' ').trim() || 'No reason given.';
      await run('UPDATE users SET banned = 1, ban_reason = $1 WHERE id = $2', [reason.slice(0, 120), target.id]);
      await run('DELETE FROM sessions WHERE user_id = $1', [target.id]);
      await run('INSERT INTO logs (user_id,line,created) VALUES ($1,$2,$3)',
        [target.id, `You are banned: ${reason}`, now()]);
      await staffLog(req.userId, await senderName(), 'ban', target.id, target.username, reason);
      return reply(`${target.username} is banned.`);
    }

    if (cmd === 'title') {
      if (me.rank < 5) return bad(res, 'Only the Lead Game Master can set titles.');
      const bits = arg.split(/\s+/);
      const target = await findPlayer(bits.shift());
      const titleText = bits.join(' ').trim().slice(0, 30);
      if (!titleText) return bad(res, 'Write the name and the title.');
      if (!target) return bad(res, 'No player has that name.');
      await run('UPDATE chars SET title = $1 WHERE user_id = $2', [titleText, target.id]);
      await staffLog(req.userId, await senderName(), 'title', target.id, target.username, titleText);
      return reply(`${target.username}'s title is now "${titleText}".`);
    }

    if (cmd === 'mute' || cmd === 'unmute') {
      if (me.rank < 2) return bad(res, 'Only Moderators and above can do that.');
      const bits = arg.split(/\s+/);
      const name = bits[0] || '';
      const target = await get(`SELECT u.id, u.username, COALESCE(u.role,'player') role FROM users u WHERE u.username_lc = $1`, [name.toLowerCase()]);
      if (!target) return bad(res, 'No player has that name.');
      if (STAFF_RANK[target.role] >= me.rank) return bad(res, 'You cannot mute a player of your rank or higher.');
      if (cmd === 'unmute') {
        await run('UPDATE users SET muted_until = 0 WHERE id = $1', [target.id]);
        await staffLog(req.userId, await senderName(), 'unmute', target.id, target.username, '');
        return reply(`${target.username} can chat again.`);
      }
      const minutes = Math.max(1, Math.min(MUTE_MAX, parseInt(bits[1], 10) || 30));
      await run('UPDATE users SET muted_until = $1 WHERE id = $2', [now() + minutes * 60000, target.id]);
      await run('INSERT INTO logs (user_id,line,created) VALUES ($1,$2,$3)',
        [target.id, `Staff muted your chat for ${minutes} minutes.`, now()]);
      await staffLog(req.userId, await senderName(), 'mute', target.id, target.username, `${minutes} minutes`);
      return reply(`${target.username} is muted for ${minutes} minutes.`);
    }

    if (cmd === 'announce') {
      if (me.rank < 3) return bad(res, 'Only Community Managers and above can announce.');
      if (!arg) return bad(res, 'Write the message after /announce.');
      const user = await get('SELECT username FROM users WHERE id = $1', [req.userId]);
      await run('INSERT INTO chat (user_id,username,channel,message,created,mount,area_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [req.userId, user.username, 'announce', arg.slice(0, 200), now(), '', 0]);
      await staffLog(req.userId, user.username, 'announce', null, '', arg.slice(0, 120));
      return reply('Announcement posted in every channel.');
    }

    if (cmd === 'promote') {
      if (me.rank < 4) return bad(res, 'Only Administrators and the Lead Game Master can promote staff.');
      const bits = arg.split(/\s+/);
      const name = bits.shift() || '';
      const title = (bits.shift() || '').toLowerCase();
      const allowed = me.rank >= 5 ? STAFF_ROLES : ['support', 'moderator', 'community'];
      if (!allowed.includes(title)) return bad(res, me.rank >= 5 ? 'Use support, moderator, community or admin.' : 'Administrators can promote up to Community Manager.');
      const target = await findPlayer(name);
      if (!target) return bad(res, 'No player has that name.');
      if (target.role === 'owner') return bad(res, 'The owner title cannot be changed.');
      if (STAFF_RANK[target.role] >= me.rank) return bad(res, 'You cannot change a player of your rank or higher.');
      await run('UPDATE users SET role = $1 WHERE id = $2', [title, target.id]);
      await run('INSERT INTO logs (user_id,line,created) VALUES ($1,$2,$3)',
        [target.id, `You are now ${STAFF_LABEL[title]}.`, now()]);
      await staffLog(req.userId, await senderName(), 'promote', target.id, target.username, STAFF_LABEL[title]);
      return reply(`${target.username} is now ${STAFF_LABEL[title]}.`);
    }

    if (cmd === 'demote') {
      if (me.rank < 4) return bad(res, 'Only Administrators and the Lead Game Master can remove titles.');
      const target = await findPlayer(arg.split(/\s+/)[0]);
      if (!target) return bad(res, 'No player has that name.');
      if (target.role === 'owner') return bad(res, 'The owner title cannot be changed.');
      if (target.role === 'player') return bad(res, `${target.username} has no staff title.`);
      if (STAFF_RANK[target.role] >= me.rank) return bad(res, 'You cannot change a player of your rank or higher.');
      await run("UPDATE users SET role = 'player' WHERE id = $1", [target.id]);
      await run('INSERT INTO logs (user_id,line,created) VALUES ($1,$2,$3)',
        [target.id, 'Your staff title was removed.', now()]);
      await staffLog(req.userId, await senderName(), 'demote', target.id, target.username, '');
      return reply(`${target.username} is a player again.`);
    }

    return bad(res, 'No such command. Type /commands.');
  });

  app.post('/api/report', auth, async (req, res) => {
    const id = parseInt(req.body.messageId, 10) || 0;
    const reason = clean(req.body.reason, 120) || 'Chat message';
    const me = await get('SELECT verified FROM users WHERE id = $1', [req.userId]);
    if (!me || !me.verified) return bad(res, 'Confirm your email before you report.');
    const msg = await get('SELECT id, user_id, username, message, channel FROM chat WHERE id = $1', [id]);
    if (!msg) return bad(res, 'That message is gone.');
    if (msg.channel === 'notice' || msg.channel === 'announce') return bad(res, 'Staff messages cannot be reported.');
    if (msg.user_id === req.userId) return bad(res, 'You cannot report your own message.');
    const last = await get('SELECT created FROM reports WHERE reporter = $1 ORDER BY id DESC LIMIT 1', [req.userId]);
    if (last && now() - last.created < 60000) return bad(res, 'You can report once a minute.');
    await run('INSERT INTO reports (reporter,target,target_name,message,reason,created,done) VALUES ($1,$2,$3,$4,$5,$6,0)',
      [req.userId, msg.user_id, msg.username, msg.message, reason, now()]);
    res.json({ ok: true });
  });

  app.get('/api/log', auth, async (req, res) => res.json({ lines: await recentLogs(req.userId, 100) }));
}

module.exports = { register, onlineList, myRole, staffLog };
