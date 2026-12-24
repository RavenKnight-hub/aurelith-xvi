'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const seed = require('./seed');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Tests can point at their own database file so a running server does not race them.
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'aurelith-xvi.db');
if (process.env.DB_FILE) fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  username_lc TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  pass TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT 'Male',
  ref_code TEXT,
  ip TEXT,
  created INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  class TEXT NOT NULL DEFAULT 'Gladiator',
  level INTEGER NOT NULL DEFAULT 1,
  exp INTEGER NOT NULL DEFAULT 0,
  gold INTEGER NOT NULL DEFAULT 1500,
  jade INTEGER NOT NULL DEFAULT 10,
  gems INTEGER NOT NULL DEFAULT 0,
  gems_json TEXT NOT NULL DEFAULT '{}',
  frags INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  credits INTEGER NOT NULL DEFAULT 0,
  dp INTEGER NOT NULL DEFAULT 0,
  base_health INTEGER NOT NULL DEFAULT 60,
  base_attack INTEGER NOT NULL DEFAULT 8,
  base_defence INTEGER NOT NULL DEFAULT 4,
  base_accuracy INTEGER NOT NULL DEFAULT 10,
  base_evasion INTEGER NOT NULL DEFAULT 5,
  health_now INTEGER NOT NULL DEFAULT 60,
  hp_at INTEGER NOT NULL DEFAULT 0,
  area_id INTEGER NOT NULL DEFAULT 1,
  quest_id INTEGER NOT NULL DEFAULT 0,
  quest_progress INTEGER NOT NULL DEFAULT 0,
  quests_done INTEGER NOT NULL DEFAULT 0,
  story_started INTEGER NOT NULL DEFAULT 0,
  story_chapter INTEGER NOT NULL DEFAULT 0,
  story_step INTEGER NOT NULL DEFAULT 0,
  story_progress INTEGER NOT NULL DEFAULT 0,
  story_done INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  guild_id INTEGER,
  guild_rank TEXT,
  pet_key TEXT,
  pet_level INTEGER NOT NULL DEFAULT 1,
  pet_exp INTEGER NOT NULL DEFAULT 0,
  temple TEXT NOT NULL DEFAULT '{}',
  stat_drops TEXT NOT NULL DEFAULT '{}',
  dungeon TEXT,
  settings TEXT NOT NULL DEFAULT '{"theme":"ember","wide":false}',
  boosts TEXT NOT NULL DEFAULT '{}',
  boost_meta TEXT NOT NULL DEFAULT '{}',
  last_seen INTEGER NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  upgrade INTEGER NOT NULL DEFAULT 0,
  rarity INTEGER NOT NULL DEFAULT 0,
  equipped INTEGER NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS market (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  price INTEGER NOT NULL,
  side TEXT NOT NULL DEFAULT 'sell',
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS guilds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  tag TEXT NOT NULL,
  leader INTEGER NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  exp INTEGER NOT NULL DEFAULT 0,
  dp INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bosses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  area_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  level INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  hp INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  dead INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS boss_hits (
  boss_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  damage INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (boss_id, user_id)
);

CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  leader INTEGER NOT NULL,
  finder INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS party_members (
  party_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  joined INTEGER NOT NULL,
  PRIMARY KEY (party_id, user_id)
);

CREATE TABLE IF NOT EXISTS raid_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party_id INTEGER NOT NULL,
  area_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  level INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  hp INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS raid_hits (
  run_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  damage INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, user_id)
);

CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'global',
  message TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  author TEXT NOT NULL,
  date TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  line TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter INTEGER NOT NULL,
  target INTEGER NOT NULL,
  target_name TEXT NOT NULL,
  message TEXT NOT NULL,
  reason TEXT NOT NULL,
  created INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS gil_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  recipient INTEGER NOT NULL,
  gift_to TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  gil INTEGER NOT NULL,
  credits INTEGER NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
`);

// --- Small migrations -----------------------------------------------------
try { db.exec('ALTER TABLE chars ADD COLUMN hp_at INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec("ALTER TABLE chars ADD COLUMN gems_json TEXT NOT NULL DEFAULT '{}'"); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chars ADD COLUMN frags INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec("ALTER TABLE chars ADD COLUMN stat_drops TEXT NOT NULL DEFAULT '{}'"); } catch { /* column exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'player'"); } catch { /* column exists */ }
try { db.exec("ALTER TABLE chars ADD COLUMN class TEXT NOT NULL DEFAULT 'Gladiator'"); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chars ADD COLUMN rtokens INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chars ADD COLUMN title TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chars ADD COLUMN mount TEXT'); } catch { /* column exists */ }
for (const col of [
  'story_started INTEGER NOT NULL DEFAULT 0',
  'story_chapter INTEGER NOT NULL DEFAULT 0',
  'story_step INTEGER NOT NULL DEFAULT 0',
  'story_progress INTEGER NOT NULL DEFAULT 0',
  'story_done INTEGER NOT NULL DEFAULT 0',
]) {
  try { db.exec(`ALTER TABLE chars ADD COLUMN ${col}`); } catch { /* column exists */ }
}
db.exec(`CREATE TABLE IF NOT EXISTS story_titles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  earned INTEGER NOT NULL,
  UNIQUE(user_id, title)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS user_titles (
  user_id INTEGER NOT NULL,
  title_id TEXT NOT NULL,
  earned INTEGER NOT NULL,
  PRIMARY KEY (user_id, title_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS title_counters (
  user_id INTEGER NOT NULL,
  stat TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, stat)
)`);
try { db.exec('ALTER TABLE items ADD COLUMN augment INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec("ALTER TABLE chat ADD COLUMN mount TEXT NOT NULL DEFAULT ''"); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chat ADD COLUMN area_id INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chat ADD COLUMN target INTEGER'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN verify_token TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE guilds ADD COLUMN credits INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec("ALTER TABLE guilds ADD COLUMN actions TEXT NOT NULL DEFAULT '[]'"); } catch { /* column exists */ }
try { db.exec("ALTER TABLE guilds ADD COLUMN wheels TEXT NOT NULL DEFAULT '{}'"); } catch { /* column exists */ }
try { db.exec("ALTER TABLE guilds ADD COLUMN chest TEXT NOT NULL DEFAULT '{}'"); } catch { /* column exists */ }
try { db.exec('ALTER TABLE guilds ADD COLUMN voyage TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE guilds ADD COLUMN crest TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE market ADD COLUMN rarity INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE market ADD COLUMN upgrade INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE guilds ADD COLUMN land INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
db.exec(`CREATE TABLE IF NOT EXISTS guild_donations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'crowns',
  item_id TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS guild_donations_guild ON guild_donations (guild_id, id DESC)');
db.exec(`CREATE TABLE IF NOT EXISTS guild_boss_fights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id INTEGER NOT NULL,
  day_key TEXT NOT NULL,
  name TEXT NOT NULL,
  level INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  hp INTEGER NOT NULL,
  started INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  ended INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  summoned_by INTEGER NOT NULL,
  rewards TEXT,
  created INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS guild_boss_fights_guild_day ON guild_boss_fights (guild_id, day_key)');
db.exec(`CREATE TABLE IF NOT EXISTS guild_boss_participants (
  fight_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  damage INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'fighting',
  joined INTEGER NOT NULL,
  next_tick INTEGER NOT NULL,
  died INTEGER,
  PRIMARY KEY (fight_id, user_id)
)`);
db.exec('CREATE INDEX IF NOT EXISTS guild_boss_participants_fight ON guild_boss_participants (fight_id)');
try { db.exec('ALTER TABLE chat ADD COLUMN guild_id INTEGER'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chat ADD COLUMN system INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chat ADD COLUMN milestone INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec("ALTER TABLE chat ADD COLUMN gc_company TEXT NOT NULL DEFAULT ''"); } catch { /* column exists */ }
db.exec(`CREATE TABLE IF NOT EXISTS user_pets (
  user_id INTEGER NOT NULL,
  pet_key TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  exp INTEGER NOT NULL DEFAULT 0,
  acquired INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, pet_key)
)`);
try { db.exec("ALTER TABLE chars ADD COLUMN boost_meta TEXT NOT NULL DEFAULT '{}'"); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chars ADD COLUMN gc TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE chars ADD COLUMN gc_changes INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN muted_until INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec("ALTER TABLE users ADD COLUMN totp_recovery TEXT NOT NULL DEFAULT '[]'"); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
try { db.exec('ALTER TABLE users ADD COLUMN ban_reason TEXT'); } catch { /* column exists */ }
db.exec(`CREATE TABLE IF NOT EXISTS passive_alloc (
  user_id INTEGER NOT NULL,
  node INTEGER NOT NULL,
  PRIMARY KEY (user_id, node)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS passive_loadouts (
  user_id INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  class TEXT NOT NULL,
  nodes TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user_id, slot)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS staff_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor INTEGER NOT NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  target INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS gc_members (
  user_id INTEGER NOT NULL,
  company TEXT NOT NULL,
  rank INTEGER NOT NULL DEFAULT 0,
  seals INTEGER NOT NULL DEFAULT 0,
  joined INTEGER NOT NULL,
  PRIMARY KEY (user_id, company)
)`);
for (const col of [
  "mode TEXT NOT NULL DEFAULT 'normal'", 'floor INTEGER NOT NULL DEFAULT 1',
  'phase INTEGER NOT NULL DEFAULT 1', "mech TEXT NOT NULL DEFAULT ''",
  'next_mech INTEGER NOT NULL DEFAULT 0', 'enrage INTEGER NOT NULL DEFAULT 0',
  'stage INTEGER NOT NULL DEFAULT 0', "stage_kind TEXT NOT NULL DEFAULT 'boss'",
  "stage_name TEXT NOT NULL DEFAULT ''",
]) {
  try { db.exec(`ALTER TABLE raid_runs ADD COLUMN ${col}`); } catch { /* column exists */ }
}
try { db.exec('ALTER TABLE users ADD COLUMN avatar TEXT'); } catch { /* column exists */ }
// --- Class meters, Limit Break, professions, FATEs, Duty Finder and relic ---
for (const col of [
  'gauge INTEGER NOT NULL DEFAULT 0',
  "gauge_buff TEXT NOT NULL DEFAULT '{}'",
  'lb INTEGER NOT NULL DEFAULT 0',
  'gp INTEGER NOT NULL DEFAULT 200',
  'gp_at INTEGER NOT NULL DEFAULT 0',
]) {
  try { db.exec(`ALTER TABLE chars ADD COLUMN ${col}`); } catch { /* column exists */ }
}
try { db.exec('ALTER TABLE users ADD COLUMN npc INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
for (const col of ['lb INTEGER NOT NULL DEFAULT 0', 'lb_guard INTEGER NOT NULL DEFAULT 0', 'night_mult REAL NOT NULL DEFAULT 1', "roulette TEXT NOT NULL DEFAULT ''", 'turns INTEGER NOT NULL DEFAULT 0']) {
  try { db.exec(`ALTER TABLE raid_runs ADD COLUMN ${col}`); } catch { /* column exists */ }
}
try { db.exec('ALTER TABLE parties ADD COLUMN finder INTEGER NOT NULL DEFAULT 0'); } catch { /* column exists */ }
db.exec(`CREATE TABLE IF NOT EXISTS duty_queue (
  user_id INTEGER PRIMARY KEY,
  area_id INTEGER NOT NULL,
  mode TEXT NOT NULL,
  floor INTEGER NOT NULL DEFAULT 1,
  fill INTEGER NOT NULL DEFAULT 1,
  roulette TEXT NOT NULL DEFAULT '',
  joined INTEGER NOT NULL
)`);
try { db.exec("ALTER TABLE duty_queue ADD COLUMN roulette TEXT NOT NULL DEFAULT ''"); } catch { /* column exists */ }
db.exec(`CREATE TABLE IF NOT EXISTS duty_daily_rewards (
  user_id INTEGER NOT NULL,
  day_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, day_key, kind)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS fates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  area_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  rank INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL,
  max_hp INTEGER NOT NULL,
  hp INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  created INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
)`);
db.exec(`CREATE TABLE IF NOT EXISTS fate_hits (
  fate_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  damage INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (fate_id, user_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS relic (
  user_id INTEGER PRIMARY KEY,
  stage INTEGER NOT NULL DEFAULT 0,
  aether INTEGER NOT NULL DEFAULT 0,
  ward INTEGER NOT NULL DEFAULT 0,
  week TEXT NOT NULL DEFAULT '',
  week_aether INTEGER NOT NULL DEFAULT 0,
  week_ward INTEGER NOT NULL DEFAULT 0,
  wait_until INTEGER NOT NULL DEFAULT 0,
  prog TEXT NOT NULL DEFAULT '{}',
  started INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0
)`);
db.exec(`CREATE TABLE IF NOT EXISTS professions (
  user_id INTEGER NOT NULL,
  prof TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  exp INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, prof)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER,
  sender_name TEXT NOT NULL,
  recipient_id INTEGER NOT NULL,
  recipient_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  crowns INTEGER NOT NULL DEFAULT 0,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_claimed INTEGER NOT NULL DEFAULT 0,
  deleted_sender INTEGER NOT NULL DEFAULT 0,
  deleted_recipient INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS mail_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mail_id INTEGER NOT NULL REFERENCES mail(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  upgrade INTEGER NOT NULL DEFAULT 0,
  rarity INTEGER NOT NULL DEFAULT 0
)`);
db.exec(`CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0
)`);
db.exec(`CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_id INTEGER,
  author_name TEXT NOT NULL,
  is_staff INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  created INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS mail_recipient ON mail (recipient_id, deleted_recipient, is_read)');
db.exec('CREATE INDEX IF NOT EXISTS mail_sender ON mail (sender_id, deleted_sender)');
db.exec('CREATE INDEX IF NOT EXISTS support_tickets_user ON support_tickets (user_id, updated DESC)');
db.exec('CREATE INDEX IF NOT EXISTS support_ticket_messages_ticket ON support_ticket_messages (ticket_id, id)');
// The owner has a class of his own.
db.prepare("UPDATE chars SET class = 'Necromancer' WHERE user_id IN (SELECT id FROM users WHERE username_lc = 'ravenknight')").run();
// The game owner has a title and a special colour in chat.
db.prepare("UPDATE users SET role = 'owner' WHERE username_lc = 'ravenknight'").run();

// Quests are now accepted by hand. Old characters start again at their next quest.
if (db.pragma('user_version', { simple: true }) < 1) {
  db.exec('UPDATE chars SET quest_id = 0 WHERE quest_progress = 0');
  db.pragma('user_version = 1');
}

// --- Seed static tables once ---------------------------------------------
if (db.prepare('SELECT COUNT(*) c FROM news').get().c === 0) {
  const ins = db.prepare('INSERT INTO news (kind,title,body,author,date,created) VALUES (?,?,?,?,?,?)');
  const now = Date.now();
  seed.NEWS.forEach((n, i) => ins.run(n.kind, n.title, n.body, 'RavenKnight', n.date, now - i * 86400000));
}

// Login page news and updates now carry the current notes and one author.
if (db.pragma('user_version', { simple: true }) < 6) {
  db.exec('DELETE FROM news');
  const ins = db.prepare('INSERT INTO news (kind,title,body,author,date,created) VALUES (?,?,?,?,?,?)');
  const t = Date.now();
  seed.NEWS.forEach((n, i) => ins.run(n.kind, n.title, n.body, 'RavenKnight', n.date, t - i * 86400000));
  db.pragma('user_version = 6');
}

// Existing databases get the new Latest Updates entry for the side systems.
if (db.pragma('user_version', { simple: true }) < 7) {
  const title = 'Cooking, Fishing and new side systems';
  const seen = db.prepare('SELECT 1 FROM news WHERE kind = ? AND title = ?').get('update', title);
  if (!seen) {
    const item = seed.NEWS.find(n => n.kind === 'update' && n.title === title);
    db.prepare('INSERT INTO news (kind,title,body,author,date,created) VALUES (?,?,?,?,?,?)')
      .run(item.kind, item.title, item.body, 'RavenKnight', item.date, Date.now());
  }
  db.pragma('user_version = 7');
}

// --- Helpers --------------------------------------------------------------
const now = () => Date.now();

const getChar = (userId) => db.prepare('SELECT * FROM chars WHERE user_id = ?').get(userId);

// Every character starts with a full set of level 1 gear, one piece per slot.
const START_SLOTS = ['weapon', 'shield', 'helmet', 'body', 'gauntlets', 'legs', 'boots', 'cape', 'earring', 'amulet', 'bracelet', 'ring'];

function createChar(userId, refCode, className = 'Gladiator') {
  const t = now();
  db.prepare(`INSERT INTO chars (user_id, class, last_seen, created, quest_id) VALUES (?,?,?,?,0)`).run(userId, className, t, t);
  // starting kit: gear for this class only
  for (const slot of START_SLOTS) {
    db.prepare('INSERT INTO items (owner,item_id,equipped) VALUES (?,?,1)').run(userId, seed.gearId(slot, 0, className));
  }
  db.prepare('INSERT INTO items (owner,item_id,qty) VALUES (?,?,5)').run(userId, 'small_heal');
  if (refCode) {
    const ref = db.prepare('SELECT user_id FROM users WHERE id = ?').get(Number(refCode));
    if (ref) {
      db.prepare('UPDATE chars SET tokens = tokens + 5, jade = jade + 50 WHERE user_id = ?').run(ref.user_id);
      db.prepare('UPDATE chars SET jade = jade + 25, gold = gold + 5000 WHERE user_id = ?').run(userId);
    }
  }
  sendWelcomeMail(userId);
}

// One welcome letter from the Courier Station for each real player.
function sendWelcomeMail(userId) {
  const user = db.prepare('SELECT username, npc FROM users WHERE id = ?').get(userId);
  if (!user || user.npc) return;
  if (!getChar(userId)) return;
  const exists = db.prepare("SELECT 1 FROM mail WHERE recipient_id = ? AND sender_name = 'Courier Station' AND subject = 'Welcome to Courier Station'").get(userId);
  if (exists) return;
  db.prepare(`INSERT INTO mail (sender_id,sender_name,recipient_id,recipient_name,subject,body,crowns,is_read,is_claimed,created)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    null, 'Courier Station', userId, user.username, 'Welcome to Courier Station',
    'Welcome to Aurelith XVI: Echoes of the Astral Tide.\n\nThe Courier Station is open. Use this desk to send letters to other adventurers and claim gifts. Letters wait here until you read them.\n\nYou can attach Crowns or an item to a letter. Open a letter and press Claim Attachments to take what is inside.',
    0, 0, 1, now(),
  );
}

// Older characters get the same full set in any slot that is still empty.
if (db.pragma('user_version', { simple: true }) < 2) {
  const equippedQ = db.prepare('SELECT item_id FROM items WHERE owner = ? AND equipped = 1');
  const ins = db.prepare('INSERT INTO items (owner,item_id,equipped) VALUES (?,?,1)');
  for (const c of db.prepare('SELECT user_id, class FROM chars').all()) {
    const have = equippedQ.all(c.user_id).map(r => r.item_id);
    for (const slot of START_SLOTS) {
      if (!have.some(id => id.startsWith(`${slot}_`))) ins.run(c.user_id, seed.gearId(slot, 0, c.class));
    }
  }
  db.pragma('user_version = 2');
}

// Older accounts are already trusted. New ones confirm their email first.
if (db.pragma('user_version', { simple: true }) < 3) {
  db.exec('UPDATE users SET verified = 1');
  db.pragma('user_version = 3');
}

// Old gear had no class. Move each piece to the owner's class set.
if (db.pragma('user_version', { simple: true }) < 4) {
  const oldGear = /^(weapon|shield|helmet|body|legs|boots|gauntlets|cape|ring|amulet|bracelet|earring)_(\d)$/;
  const classOf = db.prepare('SELECT class FROM chars WHERE user_id = ?');
  for (const row of db.prepare('SELECT id, owner, item_id FROM items').all()) {
    const m = oldGear.exec(row.item_id);
    if (!m) continue;
    const cls = classOf.get(row.owner)?.class || 'Gladiator';
    const id = seed.gearId(m[1], Number(m[2]), cls);
    if (seed.ITEMS[id]) db.prepare('UPDATE items SET item_id = ? WHERE id = ?').run(id, row.id);
  }
  for (const row of db.prepare('SELECT id, seller, item_id FROM market').all()) {
    const m = oldGear.exec(row.item_id);
    if (!m) continue;
    if (!row.seller) { db.prepare('DELETE FROM market WHERE id = ?').run(row.id); continue; }
    const cls = classOf.get(row.seller)?.class || 'Gladiator';
    const id = seed.gearId(m[1], Number(m[2]), cls);
    if (seed.ITEMS[id]) db.prepare('UPDATE market SET item_id = ? WHERE id = ?').run(id, row.id);
  }
  db.pragma('user_version = 4');
}

// In-game mail and support tickets arrive with a welcome letter for old players.
// New characters get their welcome letter in createChar.
if (db.pragma('user_version', { simple: true }) < 5) {
  for (const row of db.prepare('SELECT u.id FROM users u JOIN chars c ON c.user_id = u.id WHERE u.npc = 0').all()) {
    sendWelcomeMail(row.id);
  }
  db.pragma('user_version = 5');
}

function addItem(userId, itemId, qty = 1, opts = {}) {
  const def = seed.ITEMS[itemId];
  if (!def) return null;
  if (def.kind === 'gear') {
    const info = db.prepare('INSERT INTO items (owner,item_id,upgrade,rarity,equipped) VALUES (?,?,?,?,?)')
      .run(userId, itemId, opts.upgrade || 0, opts.rarity || 0, opts.equipped ? 1 : 0);
    return info.lastInsertRowid;
  }
  const row = db.prepare('SELECT id,qty FROM items WHERE owner = ? AND item_id = ? AND upgrade = 0 AND rarity = 0 AND equipped = 0').get(userId, itemId);
  if (row) {
    db.prepare('UPDATE items SET qty = qty + ? WHERE id = ?').run(qty, row.id);
    return row.id;
  }
  const info = db.prepare('INSERT INTO items (owner,item_id,qty) VALUES (?,?,?)').run(userId, itemId, qty);
  return info.lastInsertRowid;
}

function removeItem(userId, itemId, qty = 1) {
  let left = qty;
  const rows = db.prepare('SELECT id,qty FROM items WHERE owner = ? AND item_id = ? AND equipped = 0 ORDER BY qty DESC').all(userId, itemId);
  for (const r of rows) {
    if (left <= 0) break;
    const take = Math.min(left, r.qty);
    left -= take;
    if (take === r.qty) db.prepare('DELETE FROM items WHERE id = ?').run(r.id);
    else db.prepare('UPDATE items SET qty = qty - ? WHERE id = ?').run(take, r.id);
  }
  return left === 0;
}

function countItem(userId, itemId) {
  const r = db.prepare('SELECT COALESCE(SUM(qty),0) c FROM items WHERE owner = ? AND item_id = ?').get(userId, itemId);
  return r.c;
}

function removeInvId(userId, id, qty = 1) {
  const row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(id, userId);
  if (!row) return null;
  if (row.qty <= qty) {
    db.prepare('DELETE FROM items WHERE id = ?').run(id);
    return { ...row, qty: row.qty };
  }
  db.prepare('UPDATE items SET qty = qty - ? WHERE id = ?').run(qty, id);
  return { ...row, qty };
}

function onlineCount() {
  return db.prepare('SELECT COUNT(*) c FROM users WHERE last_seen > ? AND banned = 0').get(now() - 5 * 60000).c;
}

function log(userId, line) {
  db.prepare('INSERT INTO logs (user_id,line,created) VALUES (?,?,?)').run(userId, line, now());
}

function recentLogs(userId, limit = 40) {
  return db.prepare('SELECT line FROM logs WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit).map(r => r.line).reverse();
}

// RavenKnight gets the special Celestial mount Bahamut once. If he later
// dismisses it, the item stays in his collection and it is not re-equipped.
(function ensureOwnerMount() {
  const owner = db.prepare("SELECT id FROM users WHERE username_lc = 'ravenknight'").get();
  if (!owner || !seed.ITEMS.mount_bahamut) return;
  const has = db.prepare('SELECT id FROM items WHERE owner = ? AND item_id = ?').get(owner.id, 'mount_bahamut');
  if (has) return;
  db.prepare('INSERT INTO items (owner, item_id, qty) VALUES (?,?,1)').run(owner.id, 'mount_bahamut');
  const c = getChar(owner.id);
  if (c && !c.mount) db.prepare('UPDATE chars SET mount = ? WHERE user_id = ?').run('mount_bahamut', owner.id);
})();

// --- Everwatch change ledger ------------------------------------------------
// Every currency and item change is recorded by database triggers. The request
// context table gives each row a source, a target and a short note.
db.exec(`CREATE TABLE IF NOT EXISTS everwatch_ctx (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  source TEXT NOT NULL DEFAULT 'Game',
  actor_id INTEGER,
  actor_name TEXT NOT NULL DEFAULT '',
  target_id INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
)`);
db.exec('INSERT OR IGNORE INTO everwatch_ctx (id) VALUES (1)');
db.exec(`CREATE TABLE IF NOT EXISTS everwatch_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT '',
  item_id TEXT NOT NULL DEFAULT '',
  delta INTEGER NOT NULL,
  before_qty INTEGER NOT NULL,
  after_qty INTEGER NOT NULL,
  rarity INTEGER NOT NULL DEFAULT 0,
  upgrade INTEGER NOT NULL DEFAULT 0,
  equipped INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'Game',
  actor_id INTEGER,
  actor_name TEXT NOT NULL DEFAULT '',
  target_id INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS everwatch_changes_user ON everwatch_changes (user_id, id DESC)');

const LEDGER_CURRENCIES = ['gold', 'jade', 'tokens', 'rtokens', 'credits', 'dp', 'frags', 'gems'];
const LEDGER_TIME = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
const LEDGER_CTX_COLS = "COALESCE(source, 'Game'), actor_id, COALESCE(actor_name, ''), target_id, COALESCE(target_name, ''), COALESCE(note, '')";
for (const col of LEDGER_CURRENCIES) {
  db.exec(`CREATE TRIGGER IF NOT EXISTS everwatch_currency_${col}
    AFTER UPDATE OF ${col} ON chars WHEN OLD.${col} != NEW.${col}
    BEGIN
      INSERT INTO everwatch_changes
        (user_id, kind, currency, item_id, delta, before_qty, after_qty, rarity, upgrade, equipped, source, actor_id, actor_name, target_id, target_name, note, created)
      SELECT NEW.user_id, 'currency', '${col}', '', NEW.${col} - OLD.${col}, OLD.${col}, NEW.${col}, 0, 0, 0, ${LEDGER_CTX_COLS}, ${LEDGER_TIME}
      FROM everwatch_ctx WHERE id = 1;
    END`);
}
db.exec(`CREATE TRIGGER IF NOT EXISTS everwatch_item_insert AFTER INSERT ON items
  BEGIN
    INSERT INTO everwatch_changes
      (user_id, kind, currency, item_id, delta, before_qty, after_qty, rarity, upgrade, equipped, source, actor_id, actor_name, target_id, target_name, note, created)
    SELECT NEW.owner, 'item', '', NEW.item_id, NEW.qty, 0, NEW.qty, COALESCE(NEW.rarity, 0), COALESCE(NEW.upgrade, 0), COALESCE(NEW.equipped, 0), ${LEDGER_CTX_COLS}, ${LEDGER_TIME}
    FROM everwatch_ctx WHERE id = 1;
  END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS everwatch_item_delete AFTER DELETE ON items
  BEGIN
    INSERT INTO everwatch_changes
      (user_id, kind, currency, item_id, delta, before_qty, after_qty, rarity, upgrade, equipped, source, actor_id, actor_name, target_id, target_name, note, created)
    SELECT OLD.owner, 'item', '', OLD.item_id, -OLD.qty, OLD.qty, 0, COALESCE(OLD.rarity, 0), COALESCE(OLD.upgrade, 0), COALESCE(OLD.equipped, 0), ${LEDGER_CTX_COLS}, ${LEDGER_TIME}
    FROM everwatch_ctx WHERE id = 1;
  END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS everwatch_item_qty AFTER UPDATE OF qty ON items WHEN OLD.qty != NEW.qty
  BEGIN
    INSERT INTO everwatch_changes
      (user_id, kind, currency, item_id, delta, before_qty, after_qty, rarity, upgrade, equipped, source, actor_id, actor_name, target_id, target_name, note, created)
    SELECT NEW.owner, 'item', '', NEW.item_id, NEW.qty - OLD.qty, OLD.qty, NEW.qty, COALESCE(NEW.rarity, 0), COALESCE(NEW.upgrade, 0), COALESCE(NEW.equipped, 0), ${LEDGER_CTX_COLS}, ${LEDGER_TIME}
    FROM everwatch_ctx WHERE id = 1;
  END`);
db.exec(`CREATE TRIGGER IF NOT EXISTS everwatch_item_meta AFTER UPDATE OF item_id, rarity, upgrade ON items
  WHEN OLD.item_id != NEW.item_id OR OLD.rarity != NEW.rarity OR OLD.upgrade != NEW.upgrade
  BEGIN
    INSERT INTO everwatch_changes
      (user_id, kind, currency, item_id, delta, before_qty, after_qty, rarity, upgrade, equipped, source, actor_id, actor_name, target_id, target_name, note, created)
    SELECT NEW.owner, 'item_update', '', NEW.item_id, 0, NEW.qty, NEW.qty, COALESCE(NEW.rarity, 0), COALESCE(NEW.upgrade, 0), COALESCE(NEW.equipped, 0), ${LEDGER_CTX_COLS}, ${LEDGER_TIME}
    FROM everwatch_ctx WHERE id = 1;
  END`);

db.exec(`CREATE TABLE IF NOT EXISTS everwatch_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  before_level INTEGER NOT NULL,
  after_level INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'Game',
  created INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS everwatch_progress_user ON everwatch_progress (user_id, id DESC)');
db.exec(`CREATE TRIGGER IF NOT EXISTS everwatch_level AFTER UPDATE OF level ON chars WHEN OLD.level != NEW.level
  BEGIN
    INSERT INTO everwatch_progress (user_id, delta, before_level, after_level, source, created)
    SELECT NEW.user_id, NEW.level - OLD.level, OLD.level, NEW.level, COALESCE((SELECT source FROM everwatch_ctx WHERE id = 1), 'Game'), ${LEDGER_TIME}
    FROM everwatch_ctx WHERE id = 1;
  END`);

function setLedgerContext(ctx = {}) {
  const actorId = ctx.actorId ?? null;
  let actorName = ctx.actorName;
  if (actorName === undefined || actorName === null) {
    actorName = '';
    if (actorId != null) {
      const row = db.prepare('SELECT username FROM users WHERE id = ?').get(actorId);
      actorName = row ? row.username : '';
    }
  }
  db.prepare(`UPDATE everwatch_ctx SET source = ?, actor_id = ?, actor_name = ?, target_id = ?, target_name = ?, note = ? WHERE id = 1`).run(
    String(ctx.source || 'Game').slice(0, 80), actorId, String(actorName || '').slice(0, 60),
    ctx.targetId ?? null, String(ctx.targetName || '').slice(0, 60), String(ctx.note || '').slice(0, 160),
  );
}

function resetLedgerContext() {
  db.prepare("UPDATE everwatch_ctx SET source = 'Game', actor_id = NULL, actor_name = '', target_id = NULL, target_name = '', note = '' WHERE id = 1").run();
}

function ledgerSourceFor(method, pathname) {
  const p = String(pathname || '');
  const rules = [
    [/^\/api\/mail\/send/, 'Mail sent'], [/^\/api\/mail\/claim/, 'Mail claim'],
    [/^\/api\/market\/buy/, 'Market purchase'], [/^\/api\/market\/list/, 'Market listing'], [/^\/api\/market\/cancel/, 'Market cancel'],
    [/^\/api\/shop\/buy/, 'Shop purchase'], [/^\/api\/shop\/sell/, 'Shop sale'],
    [/commissions/, 'Commission'], [/\/shops\/buy/, 'Player shop purchase'], [/\/shops\//, 'Player shop'],
    [/marketdesk\/buyorder/, 'Market buy order'], [/marketdesk\/fill/, 'Market trade'], [/marketdesk\/cancel/, 'Market order cancel'],
    [/\/api\/market\//, 'Market'], [/\/api\/quest\/handin/, 'Quest reward'], [/\/api\/quest/, 'Quest'],
    [/\/api\/story/, 'Story'], [/\/api\/fight|\/api\/auto/, 'Combat'], [/\/dungeon/, 'Dungeon'], [/\/raid/, 'Raid'],
    [/\/boss/, 'Boss'], [/\/fates/, 'FATE'], [/\/professions/, 'Profession'], [/\/guild/, 'Guild'], [/\/company/, 'Grand Company'],
    [/\/casino/, 'Casino'], [/\/racing/, 'Racing'], [/\/cards/, 'Cards'], [/\/hunts/, 'Hunt'], [/\/stickers/, 'Sticker book'],
    [/\/exploration/, 'Deep zone'], [/\/extraction/, 'Extraction'], [/\/endgame/, 'Endgame'], [/\/workshop/, 'Workshop'],
    [/\/retainers/, 'Retainer'], [/\/relic/, 'Relic'], [/\/pvp/, 'PvP'], [/\/vanguard/, 'Crystal Vanguard'], [/\/triad/, 'Triad Warfront'],
    [/\/temple/, 'Spiritstone Temple'], [/\/boosts/, 'Boost purchase'], [/\/pet/, 'Pet'], [/\/upgrade/, 'Gear upgrade'],
    [/\/orb/, 'Orb upgrade'], [/\/item\/use/, 'Item use'], [/\/heal/, 'Potion use'], [/\/gather/, 'Gathering'],
    [/\/events?/, 'Live event'], [/\/world\//, 'World'], [/\/travel/, 'Travel'],
  ];
  for (const [re, label] of rules) if (re.test(p)) return label;
  const words = p.replace(/^\/api\//, '').split('/').filter(Boolean).map((s) => s.replace(/[-_]/g, ' ')).join(' ');
  if (!words) return 'Game';
  return words.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 80);
}

module.exports = {
  db, seed, getChar, createChar, addItem, removeItem, countItem, removeInvId,
  onlineCount, log, recentLogs, now,
  setLedgerContext, resetLedgerContext, ledgerSourceFor,
};
