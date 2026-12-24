'use strict';
/**
 * The dungeon system. Each map is a large grid of rooms joined by passages.
 * A room can hold a pack of monsters, a chest, the boss or nothing at all.
 */
const { db, getChar, addItem, removeItem, countItem, log, now } = require('./db');
const G = require('./game');
const M = require('./maps');
const CL = require('./classes');
const B = require('./boosts');
const PETS = require('./pets');

const { ITEMS, fmt, clamp, rand } = G;
const KEY = (x, y) => `${x},${y}`;
const DIRS = [[0, -1], [0, 1], [-1, 0], [1, 0]];
const ROOM = { EMPTY: 0, MOB: 1, CHEST: 2, BOSS: 3, START: 4 };

/* ----------------------------- Map layout ------------------------------ */
// The layout of a map never changes. It is built from the map number.
const layoutCache = new Map();

function layoutFor(n) {
  if (layoutCache.has(n)) return layoutCache.get(n);
  const def = M.mapDef(n);
  const rng = M.mulberry32(0x51ed270b ^ Math.imul(n, 2246822519));
  const target = def.rooms;
  const ratio = 0.7 + rng() * 0.65;
  const w = Math.max(3, Math.ceil(Math.sqrt(target * 1.3 * ratio)));
  const h = Math.max(3, Math.ceil((target * 1.3) / w));
  const idx = (x, y) => y * w + x;
  const chosen = new Set();
  const cells = [];
  const links = [];
  const linkKeys = new Set();

  const linkKey = (ax, ay, bx, by) => {
    const a = idx(ax, ay), b = idx(bx, by);
    return a < b ? `${a}:${b}` : `${b}:${a}`;
  };
  const addCell = (x, y, from) => {
    const k = idx(x, y);
    if (chosen.has(k)) return false;
    chosen.add(k);
    cells.push([x, y]);
    if (from) {
      const lk = linkKey(from[0], from[1], x, y);
      if (!linkKeys.has(lk)) { linkKeys.add(lk); links.push([from[0], from[1], x, y]); }
    }
    return true;
  };

  // The entrance sits on a random edge, so every map opens differently.
  let sx, sy;
  if (rng() < 0.5) { sx = Math.floor(rng() * w); sy = rng() < 0.5 ? 0 : h - 1; }
  else { sx = rng() < 0.5 ? 0 : w - 1; sy = Math.floor(rng() * h); }
  addCell(sx, sy, null);

  while (cells.length < target) {
    const frontier = new Map();
    for (const [x, y] of cells) {
      for (const [dx, dy] of DIRS) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = idx(nx, ny);
        if (chosen.has(k)) continue;
        let e = frontier.get(k);
        if (!e) { e = { x: nx, y: ny, px: x, py: y, cnt: 0 }; frontier.set(k, e); }
        e.cnt++;
      }
    }
    const arr = [...frontier.values()];
    if (!arr.length) break;
    // Prefer open ground with one neighbour. This builds long winding passages.
    let total = 0;
    for (const e of arr) { e.w = e.cnt === 1 ? 1 : e.cnt === 2 ? 0.4 : 0.06; total += e.w; }
    let roll = rng() * total;
    let pick = arr[arr.length - 1];
    for (const e of arr) { roll -= e.w; if (roll <= 0) { pick = e; break; } }
    addCell(pick.x, pick.y, [pick.px, pick.py]);
    // Some rooms grow a straight spur. This makes corridors and dead ends.
    if (rng() < 0.24) {
      const dir = DIRS[Math.floor(rng() * DIRS.length)];
      const len = 1 + Math.floor(rng() * 3);
      let px = pick.x, py = pick.y;
      for (let i = 0; i < len && cells.length < target; i++) {
        const nx = px + dir[0], ny = py + dir[1];
        if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx >= w || ny >= h) break;
        if (chosen.has(idx(nx, ny))) break;
        addCell(nx, ny, [px, py]);
        px = nx; py = ny;
      }
    }
  }

  // Extra links between touching rooms make loops.
  for (const [x, y] of cells) {
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      if (!chosen.has(idx(nx, ny))) continue;
      const lk = linkKey(x, y, nx, ny);
      if (linkKeys.has(lk)) continue;
      if (rng() < 0.16) { linkKeys.add(lk); links.push([x, y, nx, ny]); }
    }
  }

  const adj = new Map();
  for (const [ax, ay, bx, by] of links) {
    const a = KEY(ax, ay), b = KEY(bx, by);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b); adj.get(b).push(a);
  }
  const startKey = KEY(sx, sy);
  const dist = new Map([[startKey, 0]]);
  const queue = [startKey];
  while (queue.length) {
    const cur = queue.shift();
    const cd = dist.get(cur);
    for (const nb of adj.get(cur) || []) {
      if (!dist.has(nb)) { dist.set(nb, cd + 1); queue.push(nb); }
    }
  }

  // The boss sits in the room farthest from the entrance.
  let bossKey = startKey, bossDist = -1;
  for (const [x, y] of cells) {
    const k = KEY(x, y);
    if (k === startKey) continue;
    const d = dist.get(k) || 0;
    if (d > bossDist || (d === bossDist && rng() < 0.3)) { bossDist = d; bossKey = k; }
  }
  const [bx, by] = bossKey.split(',').map(Number);

  // Chest rooms.
  const chestCount = [1, 1, 2, 2, 3, 3, 4, 4][def.rarity.index];
  const candidates = cells.filter(([x, y]) => {
    const k = KEY(x, y);
    return k !== startKey && k !== bossKey;
  });
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const chestKeys = new Set(candidates.slice(0, Math.min(chestCount, candidates.length)).map(([x, y]) => KEY(x, y)));

  const mobChance = 0.46 + rng() * 0.16;
  const dominantShape = Math.floor(rng() * 5);
  const rooms = cells.map(([x, y]) => {
    const k = KEY(x, y);
    let kind = ROOM.EMPTY, mobs = 0, shape;
    if (k === startKey) { kind = ROOM.START; shape = rng() < 0.6 ? 0 : 1; }
    else if (k === bossKey) { kind = ROOM.BOSS; shape = rng() < 0.5 ? 2 : 4; }
    else if (chestKeys.has(k)) { kind = ROOM.CHEST; shape = rng() < 0.5 ? 0 : 1; }
    else {
      shape = rng() < 0.5 ? dominantShape : Math.floor(rng() * 5);
      if (rng() < mobChance) {
        kind = ROOM.MOB;
        mobs = 5 + Math.floor(rng() * (def.maxMobs - 4));
      }
    }
    return [x, y, shape, kind, mobs];
  });

  const layout = { n, w, h, r: rooms, l: links, start: [sx, sy], boss: [bx, by] };
  layoutCache.set(n, layout);
  return layout;
}

function roomAt(layout, x, y) {
  return layout.r.find(r => r[0] === x && r[1] === y) || null;
}

function neighborsOf(layout, x, y) {
  const out = [];
  for (const [ax, ay, bx, by] of layout.l) {
    if (ax === x && ay === y) out.push([bx, by]);
    else if (bx === x && by === y) out.push([ax, ay]);
  }
  return out;
}

/* ------------------------------ Monster stats --------------------------- */
function baseStats(level, stat, name, element) {
  return {
    name, level, element, magic: true,
    health: Math.round((18 + level * 17) * 1.2 * stat),
    attack: Math.round((5 + level * 3.1) * 1.1 * stat),
    defence: Math.round((1 + level * 2.1) * 1.05 * stat),
    accuracy: Math.round((4 + level * 1.4) * (0.9 + 0.1 * stat)),
    evasion: Math.round((2 + level * 1.1) * (0.9 + 0.1 * stat)),
  };
}

function mobStats(def, mult = 1) {
  const m = Math.max(1, Number(mult) || 1);
  const base = baseStats(def.level, def.rarity.stat, def.mobName, def.element);
  base.health = Math.round(base.health * m);
  base.attack = Math.round(base.attack * m);
  base.defence = Math.round(base.defence * m);
  base.accuracy = Math.round(base.accuracy * m);
  base.evasion = Math.round(base.evasion * m);
  base.magic = def.n % 3 === 0;
  base.exp = Math.floor(def.level * 5 * 1.3 * def.rarity.reward * m);
  base.gold = Math.floor(def.level * 2 * 1.3 * def.rarity.reward * m);
  return base;
}

// The boss is far harder than the monsters in the same map.
function bossStats(def, mult = 1) {
  const r = def.rarity;
  const m = Math.max(1, Number(mult) || 1);
  const base = baseStats(def.bossLevel, r.stat, def.bossName, def.element);
  base.health = Math.round(base.health * r.bossHp * m);
  base.attack = Math.round(base.attack * r.bossAtk * m);
  base.defence = Math.round(base.defence * 1.2 * m);
  base.accuracy = Math.round(base.accuracy * 1.12 * m);
  base.evasion = Math.round(base.evasion * 1.05 * m);
  base.exp = Math.floor(def.bossLevel * 5 * 1.3 * r.reward * 14 * m);
  base.gold = Math.floor(def.bossLevel * 2 * 1.3 * r.reward * 700 * m);
  return base;
}

/* ------------------------------ Run helpers ------------------------------ */
function loadRun(char) {
  return char ? G.parse(char.dungeon, null) : null;
}

function saveRun(userId, run) {
  db.prepare('UPDATE chars SET dungeon = ? WHERE user_id = ?').run(run ? JSON.stringify(run) : null, userId);
}

function enrich(run, char) {
  if (!run) return null;
  const def = M.mapDef(run.map);
  if (!def) return null;
  const layout = layoutFor(def.n);
  const night = G.nightForChar(char);
  const mult = night.active ? night.mult : 1;
  const mob = mobStats(def, mult);
  const boss = bossStats(def, mult);
  return {
    ...run,
    name: def.name, itemName: def.itemName,
    rarity: { key: def.rarity.key, name: def.rarity.name, index: def.rarity.index },
    theme: { key: def.rarity.key, decor: def.rarity.decor, palette: def.rarity.palette, seed: def.n },
    w: layout.w, h: layout.h, r: layout.r, l: layout.l, start: layout.start, bossRoom: layout.boss,
    roomsTotal: layout.r.length,
    nightMult: mult, nightActive: mult > 1,
    mobInfo: { name: mob.name, level: mob.level, health: mob.health, attack: mob.attack },
    bossInfo: { name: boss.name, level: boss.level, health: boss.health },
  };
}

function enter(userId, mapN) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  if (char.dungeon) return { error: 'You are already in a dungeon.' };
  const def = M.mapDef(mapN);
  if (!def) return { error: 'No such map.' };
  if (countItem(userId, def.itemId) < 1) {
    return { error: `You need ${ITEMS[def.itemId].name} to open this map.` };
  }
  removeItem(userId, def.itemId, 1);
  const layout = layoutFor(def.n);
  const [sx, sy] = layout.start;
  const seen = new Set([KEY(sx, sy)]);
  for (const [nx, ny] of neighborsOf(layout, sx, sy)) seen.add(KEY(nx, ny));
  const run = { map: def.n, x: sx, y: sy, seen: [...seen], visited: [KEY(sx, sy)], rooms: {}, cleared: 0, kills: 0, bossDead: false };
  saveRun(userId, run);
  const lines = [
    `You use ${ITEMS[def.itemId].name}. The door shuts behind you.`,
    `Map ${def.n}: ${def.name} (${def.rarity.name}). ${layout.r.length} rooms. Find the boss, ${def.bossName}.`,
  ];
  log(userId, lines[0]);
  return { lines };
}

function move(userId, to) {
  const run = loadRun(getChar(userId));
  if (!run) return { error: 'You are not in a dungeon.' };
  if (!Array.isArray(to)) return { error: 'Unknown direction.' };
  const tx = Number(to[0]), ty = Number(to[1]);
  const layout = layoutFor(run.map);
  const ok = neighborsOf(layout, run.x, run.y).some(([nx, ny]) => nx === tx && ny === ty);
  if (!ok) return { error: 'There is no passage that way.' };
  const def = M.mapDef(run.map);
  const room = roomAt(layout, tx, ty);
  run.x = tx; run.y = ty;
  const seen = new Set(run.seen || []);
  const visited = new Set(run.visited || []);
  const k = KEY(tx, ty);
  seen.add(k); visited.add(k);
  for (const [nx, ny] of neighborsOf(layout, tx, ty)) seen.add(KEY(nx, ny));
  run.seen = [...seen];
  run.visited = [...visited];
  saveRun(userId, run);

  const st = run.rooms[k] || {};
  const lines = [];
  if (!room) lines.push('The room is empty.');
  else if (room[3] === ROOM.MOB) {
    const left = st.left == null ? room[4] : st.left;
    lines.push(left > 0
      ? `You enter a room crawling with ${left} ${def.mobName}${left === 1 ? '' : 's'}.`
      : 'You enter a cleared room.');
  } else if (room[3] === ROOM.CHEST) {
    lines.push(st.opened ? 'An opened chest sits in the corner.' : 'A locked chest waits in this room.');
  } else if (room[3] === ROOM.BOSS) {
    lines.push(run.bossDead ? 'The boss room is silent now.' : `${def.bossName} watches you from the dark. This fight is deadly.`);
  } else if (room[3] === ROOM.START) {
    lines.push('You stand at the entrance.');
  } else {
    lines.push('The room is empty.');
  }
  return { lines };
}

/* ------------------------------- Room fight ------------------------------ */
function fightRoom(userId) {
  const char = getChar(userId);
  const run = loadRun(char);
  if (!run) return { error: 'You are not in a dungeon.' };
  const def = M.mapDef(run.map);
  const layout = layoutFor(run.map);
  const room = roomAt(layout, run.x, run.y);
  const rk = KEY(run.x, run.y);
  const st = run.rooms[rk] || {};
  if (!room || room[3] !== ROOM.MOB) return { error: 'There are no monsters here.' };
  const left = st.left == null ? room[4] : st.left;
  if (left <= 0) return { error: 'The room is already cleared.' };

  const stats = G.statsFor(char);
  const boosts = B.boostsOf(char);
  const night = G.nightForChar(char);
  const nightMult = night.active ? night.mult : 1;
  const dropMult = (1 + ((boosts.globalDrop || 0) + PETS.bonus(char, 'drop')) / 100) * nightMult;
  const statMult = (1 + ((boosts.statDrop || 0) + PETS.bonus(char, 'jade')) / 100) * nightMult;
  const gemMult = (1 + ((boosts.jewelers || 0) + PETS.bonus(char, 'gem')) / 100) * nightMult;
  const dungeonMult = 1 + (boosts.dungeon || 0) / 100;
  const magic = CL.classInfo(char.class).magic;
  const mob = mobStats(def, nightMult);
  const target = { defence: mob.defence, evasion: mob.evasion };
  const maxHp = stats.health;
  let hp = Math.max(1, Math.min(maxHp, char.health_now || maxHp));
  const hpStart = hp;
  let killed = 0, dead = false, expGain = 0, goldGain = 0;

  const fx = stats.fx || {};
  while (killed < left && hp > 0) {
    let mhp = mob.health;
    let r = 0;
    let undyingUsed = false;
    while (r < 200 && mhp > 0 && hp > 0) {
      r++;
      let dealt = 0;
      for (const p of G.playerHits(stats, target, magic, hp / maxHp)) if (p.hit) { mhp -= p.dmg; dealt += p.dmg; }
      if (dealt > 0 && fx.vampire && hp < maxHp) hp = Math.min(maxHp, hp + Math.round(dealt * fx.vampire / 100));
      if (mhp <= 0) break;
      const m = G.incomingHit(stats, mob.attack, mob.accuracy, stats.evasion, mob.magic ? 'magic' : 'physical', mob.element);
      if (m.hit) {
        hp -= m.dmg;
        if (fx.thorns && mhp > 0) mhp -= Math.max(1, Math.round(m.dmg * fx.thorns / 100));
      }
      if (hp <= 0 && fx.undying && !undyingUsed) { undyingUsed = true; hp = 1; }
      if (hp > 0 && hp < maxHp && stats.regen > 0) hp = Math.min(maxHp, hp + stats.regen);
    }
    if (mhp <= 0 && hp > 0) {
      killed++;
      expGain += mob.exp;
      goldGain += mob.gold;
    } else if (hp <= 0) {
      dead = true;
      break;
    } else break;
  }

  const r = def.rarity;
  let gems = 0, splinters = 0, jade = 0;
  for (let i = 0; i < killed; i++) {
    if (Math.random() < Math.min(0.95, (0.16 + r.index * 0.025) * gemMult * dropMult)) gems++;
    if (Math.random() < Math.min(1, 0.2 * dropMult)) splinters += rand(1, 2);
    if (Math.random() < Math.min(1, 0.05 * statMult * dropMult)) jade++;
  }
  const dpGain = Math.round(killed * (1 + r.index) * dungeonMult);
  goldGain = Math.round(goldGain * dungeonMult);
  expGain = Math.round(expGain * dungeonMult);
  const drops = [];
  if (killed > 0) {
    // Very low orb chances. Higher-quality orbs are rare random drops.
    const orbScale = 1 + r.index * 0.1;
    const orbBoost = 1 + B.pct(char, 'eyeglass') / 100;
    if (Math.random() < Math.min(1, 0.004 * killed * orbScale * dropMult * orbBoost)) { addItem(userId, 'orb_basic'); drops.push("Craftsman's Orb"); }
    if (Math.random() < Math.min(1, 0.0006 * killed * orbScale * dropMult * orbBoost)) { addItem(userId, 'orb_greater'); drops.push("Great Craftsman's Orb"); }
    if (Math.random() < Math.min(1, 0.00015 * killed * orbScale * dropMult * orbBoost)) { addItem(userId, 'orb_master'); drops.push("Master Craftsman's Orb"); }
    if (Math.random() < Math.min(1, 0.00004 * killed * orbScale * dropMult * orbBoost)) { addItem(userId, 'orb_legendary'); drops.push("Grand Craftsman's Orb"); }
    // Tokens are rare monster drops for the monthly Token Chest.
    if (Math.random() < Math.min(0.01, 0.0025 * killed * dropMult)) {
      require('./tokens').awardToken(userId);
      drops.push('Token');
    }
    if (Math.random() < Math.min(1, 0.008 * killed * dropMult)) {
      const mapDrop = 1 + Math.floor(Math.pow(Math.random(), 2.2) * Math.min(100, def.n + 10));
      addItem(userId, M.itemId(mapDrop));
      drops.push(ITEMS[M.itemId(mapDrop)].name);
    }
    // Class gear. Better tiers and rarities are rarer.
    if (Math.random() < Math.min(1, 0.10 * dropMult)) {
      const g = G.randomGearDrop(char, def.level);
      if (g) {
        addItem(userId, g.itemId, 1, { rarity: g.rarity });
        drops.push(g.name);
      }
    }
  }

  if (killed > 0) {
    db.prepare('UPDATE chars SET gold = gold + ?, kills = kills + ?, dp = dp + ?, frags = frags + ?, jade = jade + ? WHERE user_id = ?')
      .run(goldGain, killed, dpGain, splinters, jade, userId);
    if (gems > 0) G.addGems(userId, gems);
    G.addExp(char, Math.round(expGain));
    const GA = require('./gauges');
    GA.gain(userId, 6);
    GA.consumeFight(userId);
  }
  const hpLeft = dead ? 1 : Math.max(1, Math.min(maxHp, Math.round(hp)));
  db.prepare('UPDATE chars SET health_now = ?, hp_at = ? WHERE user_id = ?').run(hpLeft, now(), userId);
  run.kills = (run.kills || 0) + killed;

  const lines = [];
  if (killed > 0) {
    lines.push(`You fight through the room. ${killed} ${def.mobName}${killed === 1 ? ' falls' : 's fall'}.`);
    lines.push(`You gain ${fmt(Math.round(expGain))} exp, ${fmt(goldGain)}c Crowns${gems ? `, gems x${gems}` : ''}${jade ? `, Spiritstone x${jade}` : ''} and ${dpGain} dungeon points.`);
    if (drops.length) lines.push(`Drops: ${drops.join(', ')}.`);
  } else if (!dead) {
    lines.push('You cannot land a blow on the monsters. You back away.');
  }

  if (dead) {
    saveRun(userId, null);
    lines.push(`The monsters overwhelm you. The map closes and you wake outside with 1 health.`);
  } else {
    const remaining = left - killed;
    run.rooms[rk] = { ...st, left: remaining, cleared: remaining === 0 };
    if (remaining === 0 && !st.cleared) run.cleared = (run.cleared || 0) + 1;
    saveRun(userId, run);
    if (remaining > 0) lines.push(`${remaining} monsters remain in this room.`);
    else lines.push('The room is clear.');
    if (hpLeft <= maxHp * 0.25) lines.push('Your health is low. Rest before you push on.');
  }
  for (const l of lines) log(userId, l);
  return { lines, defeated: dead };
}

/* --------------------------------- Chest --------------------------------- */
function openChest(userId) {
  const char = getChar(userId);
  const run = loadRun(char);
  if (!run) return { error: 'You are not in a dungeon.' };
  const def = M.mapDef(run.map);
  const layout = layoutFor(run.map);
  const room = roomAt(layout, run.x, run.y);
  const rk = KEY(run.x, run.y);
  const st = run.rooms[rk] || {};
  if (!room || room[3] !== ROOM.CHEST) return { error: 'There is no chest here.' };
  if (st.opened) return { error: 'The chest is already empty.' };

  const r = def.rarity;
  const dungeonMult = 1 + B.pct(char, 'dungeon') / 100;
  const gold = Math.round(def.level * 420 * r.reward * (0.75 + Math.random() * 0.5) * dungeonMult);
  const gems = Math.round((rand(2, 4) + r.index) * dungeonMult);
  const jade = Math.round((rand(4, 9) + r.index * 2) * dungeonMult);
  const dp = Math.round((10 + r.index * 8) * dungeonMult);
  const lines = [`You open the chest. ${fmt(gold)}c Crowns, ${gems} gems, ${jade} Spiritstone and ${dp} dungeon points.`];
  const petCharm = PETS.dungeonReward(userId, 'chest');
  if (petCharm) lines.push(`You also find a ${petCharm}.`);

  db.prepare('UPDATE chars SET gold = gold + ?, jade = jade + ?, dp = dp + ? WHERE user_id = ?').run(gold, jade, dp, userId);
  G.addGems(userId, gems);
  run.rooms[rk] = { ...st, opened: true };
  run.cleared = (run.cleared || 0) + 1;
  saveRun(userId, run);
  for (const l of lines) log(userId, l);
  return { lines };
}

/* --------------------------------- Boss ---------------------------------- */
function fightBoss(userId) {
  const char = getChar(userId);
  const run = loadRun(char);
  if (!run) return { error: 'You are not in a dungeon.' };
  const def = M.mapDef(run.map);
  const layout = layoutFor(run.map);
  const room = roomAt(layout, run.x, run.y);
  if (!room || room[3] !== ROOM.BOSS) return { error: 'The boss is not in this room.' };
  if (run.bossDead) return { error: 'The boss is already dead.' };

  const night = G.nightForChar(char);
  const nightMult = night.active ? night.mult : 1;
  const boss = bossStats(def, nightMult);
  const stats = G.statsFor(char);
  const dungeonMult = 1 + B.pct(char, 'dungeon') / 100;
  const slayerMult = 1 + (Number(stats.bossSlayer) || 0) / 100;
  const magic = CL.classInfo(char.class).magic;
  const target = { defence: boss.defence, evasion: boss.evasion };
  const maxHp = stats.health;
  let hp = Math.max(1, Math.min(maxHp, char.health_now || maxHp));
  let bhp = boss.health;
  let rounds = 0;
  const fx = stats.fx || {};
  let undyingUsed = false;

  while (rounds < 500 && hp > 0 && bhp > 0) {
    rounds++;
    let dealt = 0;
    for (const p of G.playerHits(stats, target, magic, hp / maxHp)) if (p.hit) { const d = Math.round(p.dmg * slayerMult); bhp -= d; dealt += d; }
    if (dealt > 0 && fx.vampire && hp < maxHp) hp = Math.min(maxHp, hp + Math.round(dealt * fx.vampire / 100));
    if (bhp <= 0) break;
    const enraged = bhp < boss.health * 0.3;
    const special = rounds % 4 === 0;
    const raw = Math.round(boss.attack * (special ? 1.6 : 1) * (enraged ? 1.2 : 1));
    const m = G.incomingHit(stats, raw, boss.accuracy, stats.evasion, 'magic', boss.element);
    if (m.hit) {
      hp -= m.dmg;
      if (fx.thorns && bhp > 0) bhp -= Math.max(1, Math.round(m.dmg * fx.thorns / 100));
    }
    if (hp <= 0 && fx.undying && !undyingUsed) { undyingUsed = true; hp = 1; }
    if (hp > 0 && hp < maxHp && stats.regen > 0) hp = Math.min(maxHp, hp + stats.regen);
  }

  const lines = [];
  if (!(bhp <= 0 && hp > 0)) {
    db.prepare('UPDATE chars SET health_now = 1, hp_at = ? WHERE user_id = ?').run(now(), userId);
    saveRun(userId, null);
    lines.push(`${boss.name} strikes you down after ${rounds} rounds. The map closes and you wake outside with 1 health.`);
    log(userId, lines[0]);
    return { lines, defeated: true, finished: true };
  }

  const r = def.rarity;
  const gold = Math.round(boss.gold * (0.9 + Math.random() * 0.2) * dungeonMult);
  const expGain = Math.round(boss.exp * (0.9 + Math.random() * 0.2) * dungeonMult);
  const gems = Math.round((4 + r.index * 2 + rand(0, 3)) * dungeonMult);
  const jade = Math.round((8 + r.index * 4) * dungeonMult);
  const dp = Math.round((40 + r.index * 30) * dungeonMult);
  const hpLeft = Math.max(1, Math.min(maxHp, Math.round(hp)));

  db.prepare('UPDATE chars SET gold = gold + ?, jade = jade + ?, dp = dp + ?, kills = kills + 1, health_now = ?, hp_at = ? WHERE user_id = ?')
    .run(gold, jade, dp, hpLeft, now(), userId);
  G.addGems(userId, gems);
  G.addExp(char, expGain);

  const GA = require('./gauges');
  const LB = require('./limitbreak');
  const RL = require('./relic');
  GA.gain(userId, 12);
  GA.consumeFight(userId);
  db.prepare('UPDATE chars SET lb = lb + ? WHERE user_id = ?').run(LB.DUNGEON_BOSS_POINTS, userId);
  const aether = RL.onDungeonBoss(userId);
  require('./titles').bump(userId, 'dungeons_cleared', 1);
  lines.push(`${boss.name} falls after ${rounds} rounds!`);
  lines.push(`Rewards: ${fmt(gold)}c Crowns, ${fmt(expGain)} exp, ${gems} gems, ${jade} Spiritstone and ${dp} dungeon points.`);
  lines.push(`You also gain ${LB.DUNGEON_BOSS_POINTS} Limit Break points${aether ? ` and ${aether} Aethercite` : ''}.`);
  const petCharm = PETS.dungeonReward(userId, 'boss', nightMult);
  if (petCharm) lines.push(`You also find a ${petCharm}.`);
  run.bossDead = true;
  saveRun(userId, null);
  lines.push(`Map ${def.n} is complete. You leave the dungeon with your loot.`);
  for (const l of lines) log(userId, l);
  return { lines, won: true, finished: true, rewards: { gold, exp: expGain, dp, gems, jade, lb: LB.DUNGEON_BOSS_POINTS, aether } };
}

function abandon(userId) {
  saveRun(userId, null);
  return { lines: ['You leave the map. The rooms you did not clear are lost.'] };
}

module.exports = {
  ROOM, layoutFor, roomAt, neighborsOf, mobStats, bossStats, enrich, enter, move,
  fightRoom, openChest, fightBoss, abandon,
};
