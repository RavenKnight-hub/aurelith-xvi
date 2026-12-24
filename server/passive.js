// Passive tree: every class gets its own tree of 120,000 nodes.
// Nodes come in five kinds: small passives, attribute travel nodes,
// notables, keystones and ancient nodes. Allocations live in the
// passive_alloc table. Rewards grow in ten tiers as the tree moves outward.
// Players can save three build loadouts and share builds with a code.
const { db } = require('./db');
const CL = require('./classes');

const TARGET = 120000;
const RING = 8;
const RING_R = 32;    // distance from the hub to each ring node
const ARM_START = 200; // distance from the start node to the first cluster
const MIN_HUB = 140;  // closest two hubs from different arms may sit
const CLUSTER = 1 + RING + 6; // hub, ring, two spokes of three
const TOTAL_CLUSTERS = Math.floor((TARGET - 1) / CLUSTER);
const TIERS = 10;
const cache = new Map();

// Nodes farther from the start give bigger rewards: 1x at the core up to 10x at the rim.
function tierAt(ci) {
  const p = Math.min(1, ci / TOTAL_CLUSTERS);
  return { tier: Math.min(TIERS, 1 + Math.floor(p * TIERS)), mult: 1 + (TIERS - 1) * Math.pow(p, 1.35) };
}
const TIER_NAMES = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const scaled = (v, mult) => Math.max(1, Math.round(v * mult));

function mulberry32(a) {
  return function rng() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length) % arr.length];
const between = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

const ADJ = ['Iron', 'Grim', 'Silent', 'Radiant', 'Void', 'Storm', 'Ember', 'Frost', 'Ancient', 'Crimson',
  'Ashen', 'Verdant', 'Shaded', 'Gilded', 'Wandering', 'Steadfast', 'Howling', 'Broken', 'Sunless', 'Swift',
  'Hollow', 'Dread', 'Lucent', 'Savage', 'Pale', 'Thunder', 'Cinder', 'Moonlit', 'Starless', 'Wolfish',
  'Elder', 'Runed'];
const NOUN = ['Bulwark', 'Strike', 'Oath', 'Ward', 'Grasp', 'Tempo', 'Covenant', 'Edge', 'Mantle', 'Veil',
  'Path', 'Signal', 'Crest', 'Tide', 'Flame', 'Vigil', 'Bastion', 'Mark', 'Chorus', 'Root',
  'Crown', 'Song', 'Spire', 'Thorn', 'Chain', 'Echo', 'Star', 'Gate', 'Cage', 'Heart',
  'Brand', 'Rune'];

function statPool(info) {
  const pct = (label, key) => ({ label, key, pct: true });
  if (info.role === 'Tank') {
    return [
      { label: 'Strength', key: 'str' }, { label: 'Vitality', key: 'vit' },
      pct('Armour', 'defencePct'), pct('Maximum Health', 'healthPct'),
      pct('Physical Damage', 'attackPct'), pct('Defence', 'defencePct'),
    ];
  }
  if (info.role === 'Healer') {
    return [
      { label: 'Mind', key: 'mnd' }, { label: 'Intelligence', key: 'int' },
      pct('Healing', 'attackPct'), pct('Maximum Health', 'healthPct'),
      pct('Magic Damage', 'attackPct'), { label: 'Vitality', key: 'vit' },
    ];
  }
  if (info.magic) {
    return [
      { label: 'Intelligence', key: 'int' }, { label: 'Mind', key: 'mnd' },
      pct('Magic Damage', 'attackPct'), pct('Maximum Health', 'healthPct'),
      pct('Defence', 'defencePct'), { label: 'Dexterity', key: 'dex' },
    ];
  }
  return [
    { label: 'Strength', key: 'str' }, { label: 'Dexterity', key: 'dex' },
    pct('Attack', 'attackPct'), pct('Maximum Health', 'healthPct'),
    pct('Critical Damage', 'attackPct'), { label: 'Vitality', key: 'vit' },
  ];
}

const TRAVEL = [
  { label: 'Strength', key: 'str', value: 5 },
  { label: 'Dexterity', key: 'dex', value: 5 },
  { label: 'Intelligence', key: 'int', value: 5 },
];

const STAT_LABEL = {
  str: 'Strength', dex: 'Dexterity', int: 'Intelligence', vit: 'Vitality', mnd: 'Mind',
  attackPct: 'Attack', healthPct: 'Maximum Health', defencePct: 'Defence',
};
const PCT_KEYS = ['attackPct', 'healthPct', 'defencePct'];

// Keystones change how a build works. Each one gives a big gain and a clear cost.
const KEYSTONES = [
  { name: 'Blood Oath', text: '+35% damage, -25% maximum health', bonus: { attackPct: 35, healthPct: -25 } },
  { name: 'Iron Vow', text: '+40% armour, -15% attack', bonus: { defencePct: 40, attackPct: -15 } },
  { name: 'Hollow Focus', text: '+45% magic damage, -20% maximum health', bonus: { attackPct: 45, healthPct: -20 } },
  { name: 'Second Wind', text: '+25% maximum health, -10% damage', bonus: { healthPct: 25, attackPct: -10 } },
  { name: 'Twin Blade', text: '+30% attack, -20% defence', bonus: { attackPct: 30, defencePct: -20 } },
  { name: 'Stone Heart', text: '+30% defence, -10% attack', bonus: { defencePct: 30, attackPct: -10 } },
  { name: 'Giant Blood', text: '+40 Strength, -15 Dexterity', bonus: { str: 40, dex: -15 } },
  { name: 'Swift Thought', text: '+40 Intelligence, -15 Vitality', bonus: { int: 40, vit: -15 } },
  { name: 'Grave Calm', text: '+30% damage, -20% armour', bonus: { attackPct: 30, defencePct: -20 } },
  { name: 'Warden Pact', text: '+20% health, +20% defence, -20% attack', bonus: { healthPct: 20, defencePct: 20, attackPct: -20 } },
  { name: 'Deep Resolve', text: '+50 Vitality, -20% attack', bonus: { vit: 50, attackPct: -20 } },
  { name: 'Broken Chain', text: '+25% damage, -10% maximum health', bonus: { attackPct: 25, healthPct: -10 } },
  { name: 'Sunless Path', text: '+60 Mind, -20% armour', bonus: { mnd: 60, defencePct: -20 } },
  { name: 'Red Hunger', text: '+35% attack, -25% defence', bonus: { attackPct: 35, defencePct: -25 } },
  { name: 'Quiet Oath', text: '+30% healing, -10% maximum health', bonus: { attackPct: 30, healthPct: -10 } },
  { name: 'Old Iron', text: '+45% armour, -10% damage', bonus: { defencePct: 45, attackPct: -10 } },
];

// Ancient nodes sit far out on the tree. Each one gives a unique effect that
// changes how fights work, so two trees can play very differently.
const ANCIENTS = [
  { key: 'vampire', name: 'Bloodthirst', base: 10, step: 1, text: (v) => `Heal ${v}% of the damage you deal.` },
  { key: 'berserk', name: "Berserker's Rage", base: 15, step: 2, text: (v) => `+${v}% damage while below half health.` },
  { key: 'thorns', name: 'Thorned Hide', base: 10, step: 1, text: (v) => `Reflect ${v}% of damage taken back to the attacker.` },
  { key: 'undying', name: 'Undying Will', base: 0, step: 0, text: () => 'Once per fight, survive a killing blow with 1 health.' },
  { key: 'pierce', name: 'Piercing Gaze', base: 15, step: 2, text: (v) => `Ignore ${v}% of enemy defence.` },
  { key: 'keen', name: 'Keen Edge', base: 30, step: 3, text: (v) => `Critical hits deal +${v}% more damage.` },
  { key: 'trance', name: 'Battle Trance', base: 4, step: 0.5, text: (v) => `+${v}% chance for an extra strike.` },
  { key: 'iron', name: 'Iron Skin', base: 8, step: 1, text: (v) => `Take ${v}% less damage.` },
];
const ANCIENT_FROM = Math.floor(TOTAL_CLUSTERS * 0.68);
const ANCIENT_EVERY = 200;

function build(clsName) {
  const info = CL.classInfo(clsName);
  const rnd = mulberry32(hash(clsName));
  const stats = statPool(info);
  const nodes = [{ i: 0, x: 0, y: 0, k: 'start' }];
  const edges = [];
  const hubs = [];
  const link = (a, b) => { edges.push(a, b); };

  const K = (k, extra) => ({ ...extra, k });

  // Shuffle the ancient effects so each class gets its own set.
  const ancientOrder = ANCIENTS.map((_, i) => i);
  for (let i = ancientOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [ancientOrder[i], ancientOrder[j]] = [ancientOrder[j], ancientOrder[i]];
  }
  let ancientN = 0;

  // Eight arms run out from the middle, and side arms fork off them.
  // Arms are kept sorted by angle. A fork splits a gap only when both new
  // arms still have room for their clusters at that radius, so clusters
  // from different arms never sit on top of each other.
  const arms = [];
  const insertArm = (arm) => {
    let idx = arms.findIndex(x => x.a > arm.a);
    if (idx < 0) idx = arms.length;
    arms.splice(idx, 0, arm);
  };
  for (let b = 0; b < 8; b++) insertArm({ a: (b * Math.PI * 2) / 8, r: ARM_START, last: 0 });
  let ci = 0;
  const usedNames = new Set();
  while (nodes.length < TARGET) {
    const left = TARGET - nodes.length;
    const { tier, mult } = tierAt(ci);
    const arm = arms[ci % arms.length];
    const angle = arm.a + (rnd() - 0.5) * (6 / Math.max(80, arm.r));
    const radius = arm.r;
    const cx = Math.cos(angle) * radius;
    const cy = Math.sin(angle) * radius;
    const tilt = angle + Math.PI / 2 + (rnd() - 0.5) * 0.2;

    if (left < CLUSTER) {
      // Last stretch: a short chain that keeps the total at exactly 120,000.
      let prev = arm.last;
      let r = arm.r;
      for (let j = 0; j < left; j++) {
        const x = Math.cos(angle) * r, y = Math.sin(angle) * r;
        const id = nodes.length;
        const st = pick(rnd, stats);
        nodes.push({ i: id, x: Math.round(x), y: Math.round(y), k: 's', s: stats.indexOf(st), v: scaled(st.pct ? between(rnd, 2, 4) : between(rnd, 8, 16), mult) });
        link(prev, id);
        prev = id;
        r += 14;
      }
      break;
    }

    const ids = [];
    const push = (x, y, kind, extra) => {
      const id = nodes.length;
      nodes.push(extra ? { i: id, x: Math.round(x), y: Math.round(y), ...extra } : { i: id, x: Math.round(x), y: Math.round(y), ...K(kind) });
      ids.push(id);
      return id;
    };

    // Hub: ancient nodes far out, keystone now and then, notable every other cluster.
    let hub;
    if (ci >= ANCIENT_FROM && ci % ANCIENT_EVERY === 0) {
      const fx = ANCIENTS[ancientOrder[ancientN++ % ancientOrder.length]];
      const v = Math.round(fx.base + (tier - 1) * fx.step);
      hub = push(cx, cy, 'x', { k: 'x', n: `Ancient: ${fx.name}`, e: fx.text(v), b: {}, tier, fx: { k: fx.key, v } });
    } else if (ci % 26 === 0) {
      const ks = KEYSTONES[Math.floor(rnd() * KEYSTONES.length)];
      // Gains grow with the tier. Costs stay the same, so deeper keystones are better.
      const b = {};
      for (const k in ks.bonus) b[k] = ks.bonus[k] > 0 ? scaled(ks.bonus[k], mult) : ks.bonus[k];
      const parts = Object.keys(b).map(k => {
        const label = STAT_LABEL[k] || k;
        return `${b[k] > 0 ? '+' : ''}${b[k]}${PCT_KEYS.includes(k) ? '%' : ''} ${label}`;
      });
      const suffix = tier > 1 ? ` ${TIER_NAMES[tier]}` : '';
      hub = push(cx, cy, 'k', { k: 'k', n: `${ks.name}${suffix}`, e: parts.join(', '), b, tier });
    } else if (ci % 2 === 0) {
      const i1 = Math.floor(rnd() * stats.length);
      const st1 = stats[i1];
      const st2 = stats[(i1 + 1 + Math.floor(rnd() * (stats.length - 1))) % stats.length];
      const v1 = scaled(st1.pct ? between(rnd, 6, 12) : between(rnd, 16, 30), mult);
      const v2 = scaled(st2.pct ? between(rnd, 3, 6) : between(rnd, 8, 14), mult);
      let name = `${pick(rnd, ADJ)} ${pick(rnd, NOUN)}${suffixName(tier)}`;
      for (let tries = 0; usedNames.has(name) && tries < 8; tries++) name = `${pick(rnd, ADJ)} ${pick(rnd, NOUN)}${suffixName(tier)}`;
      usedNames.add(name);
      hub = push(cx, cy, 'n', {
        k: 'n', n: name, e: `+${v1}${st1.pct ? '%' : ''} ${st1.label}, +${v2}${st2.pct ? '%' : ''} ${st2.label}`,
        b: { [st1.key]: v1, [st2.key]: v2 }, tier,
      });
    } else {
      const st = pick(rnd, stats);
      hub = push(cx, cy, 's', { k: 's', s: stats.indexOf(st), v: scaled(st.pct ? between(rnd, 3, 6) : between(rnd, 10, 20), mult) });
    }

    // Ring of eight small nodes, with travel nodes on the ring.
    const ring = [];
    for (let r = 0; r < RING; r++) {
      const a = tilt + (r * Math.PI * 2) / RING;
      const x = cx + Math.cos(a) * RING_R;
      const y = cy + Math.sin(a) * RING_R;
      if (r === 3 || r === 6) {
        ring.push(push(x, y, 'a', { k: 'a', s: (ci + r) % 3, v: 5 * tier, tier }));
      } else {
        const st = pick(rnd, stats);
        ring.push(push(x, y, 's', { k: 's', s: stats.indexOf(st), v: scaled(st.pct ? between(rnd, 2, 4) : between(rnd, 8, 16), mult) }));
      }
    }
    link(hub, ring[0]);
    for (let r = 0; r < RING; r++) link(ring[r], ring[(r + 1) % RING]);

    // Two spokes of three nodes that reach out of the cluster.
    for (const base of [1, 5]) {
      let prev = ring[base];
      for (let s = 1; s <= 3; s++) {
        const a = tilt + (base * Math.PI * 2) / RING + (s - 2) * 0.16;
        const dist = RING_R + s * 15;
        const st = pick(rnd, stats);
        const id = push(cx + Math.cos(a) * dist, cy + Math.sin(a) * dist, 's',
          { k: 's', s: stats.indexOf(st), v: scaled(st.pct ? between(rnd, 2, 5) : between(rnd, 8, 18), mult) });
        link(prev, id);
        prev = id;
      }
    }

    // Join this cluster to the arm it sits on, then move the arm outward.
    link(arm.last, hub);
    arm.last = hub;
    arm.r += 112 + rnd() * 18;
    if (arm.r > 380 && rnd() < 0.22 && arms.length < 110) {
      const ai = arms.indexOf(arm);
      const side = rnd() < 0.5 ? 1 : -1;
      const next = arms[(ai + side + arms.length) % arms.length];
      let gap = side > 0 ? next.a - arm.a : arm.a - next.a;
      if (gap <= 0) gap += Math.PI * 2;
      const half = gap / 2;
      if (half * arm.r >= MIN_HUB) {
        insertArm({ a: (arm.a + side * half + Math.PI * 2) % (Math.PI * 2), r: arm.r, last: hub });
      }
    }
    hubs.push(hub);
    ci++;
  }

  return { className: clsName, role: info.role, statPool: stats, nodes, edges, hubs };
}

function suffixName(tier) {
  return tier > 1 ? ` ${TIER_NAMES[tier]}` : '';
}

function treeFor(clsName) {
  let t = cache.get(clsName);
  if (!t) {
    t = build(clsName);
    cache.set(clsName, t);
    if (cache.size > 3) cache.delete(cache.keys().next().value);
  }
  return t;
}

function nodeMap(clsName) {
  const p = `${clsName}:map`;
  let m = cache.get(p);
  if (!m) {
    const t = treeFor(clsName);
    m = new Map(t.nodes.map(n => [n.i, n]));
    cache.set(p, m);
  }
  return m;
}

function allocated(userId) {
  return db.prepare('SELECT node FROM passive_alloc WHERE user_id = ? ORDER BY node').all(userId).map(r => r.node);
}

function pointsFor(level) {
  return Math.max(0, level);
}

function neighbours(tree) {
  const map = new Map();
  for (let i = 0; i < tree.edges.length; i += 2) {
    const a = tree.edges[i], b = tree.edges[i + 1];
    if (!map.has(a)) map.set(a, []);
    if (!map.has(b)) map.set(b, []);
    map.get(a).push(b);
    map.get(b).push(a);
  }
  return map;
}

const adjCache = new Map();
function adjacency(clsName) {
  let a = adjCache.get(clsName);
  if (!a) {
    a = neighbours(treeFor(clsName));
    adjCache.set(clsName, a);
    if (adjCache.size > 3) adjCache.delete(adjCache.keys().next().value);
  }
  return a;
}

// Compact form for the browser: [x, y, type, index, value].
// type: 0 small, 1 travel, 2 notable, 3 keystone, 4 start, 5 ancient.
// For notables, keystones and ancient nodes the value is the tier (1 to 10).
function packNodes(tree, named) {
  return tree.nodes.map(n => {
    if (n.k === 'n' || n.k === 'k' || n.k === 'x') {
      return [n.x, n.y, n.k === 'k' ? 3 : n.k === 'x' ? 5 : 2, n.nx, n.tier || 1];
    }
    return [n.x, n.y, n.k === 'start' ? 4 : n.k === 'a' ? 1 : 0, n.s || 0, n.v || 0];
  });
}

function namedOf(tree) {
  const list = [];
  for (const n of tree.nodes) {
    if (n.k === 'n' || n.k === 'k' || n.k === 'x') {
      n.nx = list.length;
      list.push({ n: n.n, e: n.e, b: n.b, t: n.k, tier: n.tier || 1, fx: n.fx || null });
    }
  }
  return list;
}

// Tree data for any class, without a player's allocations. Used to view a
// shared build from another class.
function treeView(clsName) {
  const known = clsName === 'Necromancer' || CL.CLASSES.some(c => c.name === clsName);
  if (!known) return { error: 'No class has that name.' };
  const info = CL.classInfo(clsName);
  const tree = treeFor(clsName);
  const named = namedOf(tree);
  return {
    className: clsName,
    role: info.role,
    statPool: tree.statPool,
    travel: TRAVEL,
    nodes: packNodes(tree, named),
    named,
    edges: tree.edges,
  };
}

function view(userId, clsName, level) {
  const tree = treeFor(clsName);
  const alloc = allocated(userId);
  const used = alloc.length;
  const points = pointsFor(level);
  const named = namedOf(tree);
  return {
    className: clsName,
    role: tree.role,
    level,
    points,
    spent: used,
    left: Math.max(0, points - used),
    allocated: alloc,
    statPool: tree.statPool,
    travel: TRAVEL,
    nodes: packNodes(tree, named),
    named,
    edges: tree.edges,
    shareCode: encodeBuild(clsName, alloc),
    loadouts: loadoutsFor(userId, clsName, level),
  };
}

function alloc(userId, clsName, level, nodeId) {
  const tree = treeFor(clsName);
  const map = nodeMap(clsName);
  const n = map.get(Number(nodeId));
  if (!n) return { error: 'That node is not on your tree.' };
  if (n.k === 'start') return { error: 'Your start node is always active.' };
  const allocs = allocated(userId);
  if (allocs.includes(n.i)) return { error: 'You already have that node.' };
  if (allocs.length >= pointsFor(level)) return { error: 'You have no passive points left. Level up to gain more.' };
  const adj = adjacency(clsName);
  const near = (adj.get(n.i) || []).some(x => x === 0 || allocs.includes(x));
  if (!near) return { error: 'Take a node next to one you already have.' };
  db.prepare('INSERT OR IGNORE INTO passive_alloc (user_id, node) VALUES (?, ?)').run(userId, n.i);
  return { ok: true };
}

function respec(userId) {
  db.prepare('DELETE FROM passive_alloc WHERE user_id = ?').run(userId);
  return { ok: true };
}

function replaceAlloc(userId, ids) {
  const tx = db.transaction((list) => {
    db.prepare('DELETE FROM passive_alloc WHERE user_id = ?').run(userId);
    const ins = db.prepare('INSERT OR IGNORE INTO passive_alloc (user_id, node) VALUES (?, ?)');
    for (const id of list) ins.run(userId, id);
  });
  tx(ids);
}

// --- Build codes ----------------------------------------------------------
// A code is LYR1-<class>-<base64url>. Node ids are sorted and stored as
// delta varints, so a normal build code stays short.
function classCode(clsName) {
  if (clsName === 'Necromancer') return 30;
  const i = CL.CLASSES.findIndex(c => c.name === clsName);
  return i < 0 ? 0 : i;
}

function classNameFor(code) {
  const i = parseInt(code, 36);
  if (i === 30) return 'Necromancer';
  return CL.CLASSES[i] ? CL.CLASSES[i].name : null;
}

function encodeBuild(clsName, ids) {
  const list = [...new Set(ids)].filter(n => n > 0).sort((a, b) => a - b);
  const bytes = [];
  let prev = 0;
  for (const id of list) {
    let d = id - prev;
    prev = id;
    while (d >= 0x80) { bytes.push((d & 0x7f) | 0x80); d = Math.floor(d / 128); }
    bytes.push(d);
  }
  return `LYR1-${classCode(clsName).toString(36)}-${Buffer.from(bytes).toString('base64url')}`;
}

function decodeBuild(code) {
  const m = /^LYR1-([0-9a-z])-([A-Za-z0-9_-]*)$/.exec(String(code || '').trim());
  if (!m) return { error: 'That is not a valid build code.' };
  const clsName = classNameFor(m[1]);
  if (!clsName) return { error: 'That build code has an unknown class.' };
  const buf = Buffer.from(m[2], 'base64url');
  const ids = [];
  let prev = 0, val = 0, shift = 0;
  for (const b of buf) {
    val += (b & 0x7f) * Math.pow(2, shift);
    if (b & 0x80) {
      shift += 7;
      if (shift > 21) return { error: 'That build code is damaged.' };
      continue;
    }
    prev += val;
    val = 0; shift = 0;
    if (prev < 1 || prev >= TARGET) return { error: 'That build code has a node that is not on the tree.' };
    ids.push(prev);
  }
  if (val !== 0 || shift !== 0) return { error: 'That build code is damaged.' };
  if (!ids.length) return { error: 'That build code has no nodes.' };
  return { clsName, nodes: ids };
}

function connected(clsName, ids) {
  const set = new Set(ids);
  const adj = adjacency(clsName);
  const seen = new Set([0]);
  const queue = [0];
  while (queue.length) {
    const id = queue.pop();
    for (const nb of adj.get(id) || []) {
      if (nb === 0 || !set.has(nb) || seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return seen.size - 1 === set.size;
}

function buildSummary(clsName, ids) {
  const map = nodeMap(clsName);
  const keystones = [], ancients = [];
  for (const id of ids) {
    const n = map.get(id);
    if (!n) continue;
    if (n.k === 'k') keystones.push({ name: n.n, text: n.e });
    else if (n.k === 'x') ancients.push({ name: n.n, text: n.e, fx: n.fx });
  }
  return { keystones, ancients };
}

function importBuild(userId, clsName, level, code, load) {
  const dec = decodeBuild(code);
  if (dec.error) return { error: dec.error };
  const map = nodeMap(dec.clsName);
  for (const id of dec.nodes) if (!map.has(id)) return { error: 'That build code has a node that is not on the tree.' };
  if (!connected(dec.clsName, dec.nodes)) return { error: 'That build is not connected to the start node.' };
  const points = pointsFor(level);
  const sameClass = dec.clsName === clsName;
  const canLoad = sameClass && dec.nodes.length <= points;
  const need = (n) => `${n} point${n === 1 ? '' : 's'}`;
  const reason = !sameClass ? `This build is for ${dec.clsName}. Your class is ${clsName}.`
    : dec.nodes.length > points ? `This build needs ${need(dec.nodes.length)}. You have ${points}.` : '';
  if (load) {
    if (!canLoad) return { error: reason || 'You cannot load this build.' };
    replaceAlloc(userId, dec.nodes);
    return { ok: true, loaded: true };
  }
  const summary = buildSummary(dec.clsName, dec.nodes);
  return {
    ok: true,
    preview: {
      className: dec.clsName, count: dec.nodes.length, nodes: dec.nodes,
      keystones: summary.keystones, ancients: summary.ancients, canLoad, reason,
    },
  };
}

// --- Build loadouts -------------------------------------------------------
const LOADOUT_SLOTS = 3;

function loadoutRow(userId, slot) {
  return db.prepare('SELECT * FROM passive_loadouts WHERE user_id = ? AND slot = ?').get(userId, slot);
}

function loadoutsFor(userId, clsName, level) {
  const out = [];
  const points = pointsFor(level);
  for (let slot = 1; slot <= LOADOUT_SLOTS; slot++) {
    const row = loadoutRow(userId, slot);
    if (!row || row.class !== clsName) {
      out.push({ slot, saved: false, count: 0, keystones: [], ancients: [], canLoad: false });
      continue;
    }
    let ids = [];
    try { ids = JSON.parse(row.nodes); } catch { ids = []; }
    const summary = buildSummary(clsName, ids);
    out.push({
      slot, saved: true, count: ids.length, keystones: summary.keystones, ancients: summary.ancients,
      updated: row.updated, canLoad: ids.length <= points,
    });
  }
  return out;
}

function saveLoadout(userId, clsName, level, slot) {
  slot = Number(slot);
  if (!(slot >= 1 && slot <= LOADOUT_SLOTS)) return { error: 'Pick a build slot from 1 to 3.' };
  const ids = allocated(userId);
  if (!ids.length) return { error: 'Take at least one node before you save a build.' };
  db.prepare(`INSERT INTO passive_loadouts (user_id, slot, class, nodes, updated) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id, slot) DO UPDATE SET class = excluded.class, nodes = excluded.nodes, updated = excluded.updated`)
    .run(userId, slot, clsName, JSON.stringify(ids), Date.now());
  return { ok: true };
}

function loadLoadout(userId, clsName, level, slot) {
  slot = Number(slot);
  if (!(slot >= 1 && slot <= LOADOUT_SLOTS)) return { error: 'Pick a build slot from 1 to 3.' };
  const row = loadoutRow(userId, slot);
  if (!row) return { error: `Build ${slot} is empty.` };
  if (row.class !== clsName) return { error: `Build ${slot} is for ${row.class}. Your class is ${clsName}.` };
  let ids = [];
  try { ids = JSON.parse(row.nodes); } catch { ids = []; }
  if (!ids.length) return { error: `Build ${slot} is empty.` };
  if (ids.length > pointsFor(level)) return { error: `Build ${slot} needs ${ids.length} point${ids.length === 1 ? '' : 's'}. You have ${pointsFor(level)}.` };
  const map = nodeMap(clsName);
  for (const id of ids) if (!map.has(id)) return { error: `Build ${slot} has a node that is not on your tree.` };
  if (!connected(clsName, ids)) return { error: `Build ${slot} is not connected to the start node.` };
  replaceAlloc(userId, ids);
  return { ok: true };
}

const BONUS_KEYS = ['str', 'dex', 'vit', 'int', 'mnd', 'healthPct', 'attackPct', 'defencePct'];

function emptyBonus() {
  return { str: 0, dex: 0, vit: 0, int: 0, mnd: 0, healthPct: 0, attackPct: 0, defencePct: 0, fx: {} };
}

function bonusFor(userId, clsName) {
  const out = emptyBonus();
  if (!clsName) return out;
  const map = nodeMap(clsName);
  for (const id of allocated(userId)) {
    const n = map.get(id);
    if (!n) continue;
    if (n.k === 'a') {
      const tr = TRAVEL[n.s] || TRAVEL[0];
      if (BONUS_KEYS.includes(tr.key)) out[tr.key] += n.v || tr.value;
      continue;
    }
    if (n.k === 's') {
      const st = treeFor(clsName).statPool[n.s];
      if (!st || !BONUS_KEYS.includes(st.key)) continue;
      out[st.key] += n.v;
      continue;
    }
    if (n.k === 'x' && n.fx) {
      out.fx[n.fx.k] = Math.max(out.fx[n.fx.k] || 0, n.fx.v);
      continue;
    }
    if (n.b) for (const k in n.b) if (BONUS_KEYS.includes(k)) out[k] += n.b[k];
  }
  return out;
}

// Active ancient effects from a player's tree, one entry per effect (highest value wins).
function ancientEffects(userId, clsName) {
  if (!clsName) return [];
  const byKey = new Map();
  const map = nodeMap(clsName);
  for (const id of allocated(userId)) {
    const n = map.get(id);
    if (!n || n.k !== 'x' || !n.fx) continue;
    const cur = byKey.get(n.fx.k);
    if (!cur || n.fx.v > cur.value) {
      byKey.set(n.fx.k, {
        key: n.fx.k, name: n.n.replace(/^Ancient: /, ''), value: n.fx.v, text: n.e,
      });
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = {
  treeFor, treeView, view, alloc, respec, bonusFor, ancientEffects, pointsFor, TARGET,
  encodeBuild, decodeBuild, importBuild, saveLoadout, loadLoadout, loadoutsFor, LOADOUT_SLOTS,
};
