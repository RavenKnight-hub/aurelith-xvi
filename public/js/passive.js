// Passive tree page. Sixty thousand nodes per class, drawn on a canvas with
// panning and zooming, like the Path of Exile tree.
import { api } from './api.js';
import { h, clear, fmtNum, toast, ask } from './ui.js';

const SMALL = 0, TRAVEL = 1, NOTABLE = 2, KEYSTONE = 3, START = 4, ANCIENT = 5;
const ATTR_COLOR = ['#e2685f', '#7fc46a', '#6fa8e8']; // Strength, Dexterity, Intelligence
const READY = '#58ff9d'; // you can take this node now
const SOON = '#55aaff';  // opens after you take a ready node
const TAKEN = '#f6e7bd';
const PREVIEW = '#9ff3ff'; // nodes in a shared build preview
const ANCIENT_COLOR = '#ff9f43';
const countLabel = (n, word) => `${fmtNum(n)} ${word}${n === 1 ? '' : 's'}`;

// Mix a #rrggbb colour toward white. amount 0..1.
function mixHex(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const m = (c) => Math.round(c + (255 - c) * amount);
  return `rgb(${m(r)}, ${m(g)}, ${m(b)})`;
}

// Turn one tree payload into nodes with colours and tier data ready to draw.
function prepTree(raw) {
  const nodes = raw.nodes.map((n, i) => ({ i, x: n[0], y: n[1], t: n[2], s: n[3], v: n[4] }));
  let maxR = 1;
  for (const n of nodes) {
    const r = Math.hypot(n.x, n.y);
    if (r > maxR) maxR = r;
  }
  for (const n of nodes) {
    const depth = Math.min(1, Math.hypot(n.x, n.y) / maxR);
    const tier = (n.t === NOTABLE || n.t === KEYSTONE || n.t === ANCIENT)
      ? Math.max(1, n.v || 1)
      : Math.max(1, Math.min(10, 1 + Math.floor(depth * 10)));
    n.tier = tier;
    let color = '#7d7362';
    if (n.t === TRAVEL) color = ATTR_COLOR[n.s] || ATTR_COLOR[0];
    else if (n.t === NOTABLE) color = '#c9a961';
    else if (n.t === KEYSTONE) color = '#c07be0';
    else if (n.t === ANCIENT) color = ANCIENT_COLOR;
    else if (n.t === START) color = '#e8dcc2';
    n.color = color;
    n.bright = mixHex(color, 0.12 + 0.5 * (tier - 1) / 9);
  }
  const adj = new Map();
  for (let e = 0; e < raw.edges.length; e += 2) {
    const a = raw.edges[e], b = raw.edges[e + 1];
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
    adj.get(b).push(a);
  }
  return {
    className: raw.className, nodes, edges: raw.edges, named: raw.named,
    statPool: raw.statPool, travel: raw.travel, adj,
  };
}

export async function renderPassive(root, ctx) {
  clear(root);
  const panel = h('div', { class: 'panel' },
    h('h2', {}, 'Passive Tree'),
    h('p', { class: 'muted small' }, 'Building your tree of 120,000 nodes…'));
  root.append(panel);

  let data;
  try {
    data = await api('/api/passive');
  } catch (e) {
    clear(panel);
    panel.append(h('h2', {}, 'Passive Tree'), h('p', { class: 'red' }, e.message));
    return;
  }
  if (!root.isConnected) return;

  const own = prepTree(data);
  let shown = own;
  const allocated = new Set(data.allocated);
  let preview = null; // shared build being viewed
  let avail = layers();

  // first: nodes you can take now. second: nodes that open after one of those.
  function layers() {
    const first = new Set(), second = new Set();
    const owned = (id) => id === 0 || allocated.has(id);
    for (const id of [0, ...allocated]) {
      for (const nb of own.adj.get(id) || []) if (!owned(nb)) first.add(nb);
    }
    for (const id of first) {
      for (const nb of own.adj.get(id) || []) if (!owned(nb) && !first.has(nb)) second.add(nb);
    }
    return { first, second };
  }

  const label = (n) => {
    if (n.t === START) return { title: `${shown.className} start`, text: 'Your journey begins here.' };
    if (n.t === NOTABLE || n.t === KEYSTONE || n.t === ANCIENT) {
      const z = shown.named[n.s] || { n: 'Passive', e: '' };
      return { title: z.n, text: z.e };
    }
    if (n.t === TRAVEL) {
      const tr = shown.travel[n.s] || shown.travel[0];
      return { title: 'Attribute travel node', text: `+${n.v || tr.value} ${tr.label}` };
    }
    const st = shown.statPool[n.s] || { label: 'Passive' };
    return { title: 'Small passive', text: `+${n.v}${st.pct ? '%' : ''} ${st.label}` };
  };
  const typeName = (n) => {
    const base = { 0: 'Small passive', 1: 'Attribute travel node', 2: 'Notable passive', 3: 'Keystone', 4: 'Start', 5: 'Ancient node' }[n.t];
    if ((n.t === NOTABLE || n.t === KEYSTONE || n.t === ANCIENT) && n.v > 1) return `${base} · Tier ${n.v}`;
    return base;
  };

  const canvas = h('canvas', { class: 'pt-canvas' });
  const tip = h('div', { class: 'pt-tip hidden' });
  const stage = h('div', { class: 'pt-stage' }, canvas, tip,
    h('div', { class: 'pt-zoom' },
      h('button', { class: 'btn sm', onclick: () => zoomBy(1.25) }, '+'),
      h('button', { class: 'btn sm', onclick: () => zoomBy(0.8) }, '−'),
      h('button', { class: 'btn sm', onclick: () => homeView() }, 'Start'),
      h('button', { class: 'btn sm', onclick: () => fit() }, 'Fit all'),
    ));

  const pointsBox = h('div', { class: 'pt-points' });
  const takenBox = h('div', { class: 'pt-taken' });
  const loadoutBox = h('div', { class: 'pt-loadouts' });
  const shareBox = h('div', { class: 'pt-share' });
  const previewBox = h('div', { class: 'pt-preview hidden' });
  const codeInput = h('input', { class: 'pt-code', type: 'text', readonly: true, value: data.shareCode || '' });
  const importInput = h('input', { class: 'pt-code', type: 'text', placeholder: 'Paste a build code' });
  shareBox.append(
    h('label', { class: 'pt-label' }, 'Your build code'),
    h('div', { class: 'pt-row' }, codeInput, h('button', { class: 'btn sm', onclick: copyCode }, 'Copy')),
    h('label', { class: 'pt-label' }, 'View a shared build'),
    h('div', { class: 'pt-row' }, importInput, h('button', { class: 'btn sm', onclick: () => viewCode(importInput.value) }, 'View')),
  );

  const side = h('div', { class: 'pt-side' },
    h('div', { class: 'pt-card' },
      h('h4', {}, `${data.className} tree`),
      h('p', { class: 'small muted' }, `Every class gets its own tree of ${fmtNum(own.nodes.length)} nodes. Nodes farther from the centre give bigger rewards.`),
      pointsBox,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn ghost sm', onclick: respec }, 'Refund all points'),
      ),
    ),
    h('div', { class: 'pt-card' }, h('h4', {}, 'Keystones & ancients taken'), takenBox),
    h('div', { class: 'pt-card' }, h('h4', {}, 'Build loadouts'), loadoutBox),
    h('div', { class: 'pt-card' }, h('h4', {}, 'Share build'), shareBox),
    previewBox,
    h('div', { class: 'pt-legend' },
      legend('Can take now', READY),
      legend('Next after that', SOON),
      legend('Taken', TAKEN),
      legend('Shared build', PREVIEW),
      legend('Small passive', '#7d7362'),
      legend('Travel node', ATTR_COLOR[1]),
      legend('Notable', '#c9a961'),
      legend('Keystone', '#c07be0'),
      legend('Ancient node', ANCIENT_COLOR),
      h('p', { class: 'progress-note' }, 'Green nodes are ready to take. Blue nodes open after you take a green node. Deeper tiers are bigger and glow brighter. Click a green node to take it. Zoom with the wheel and drag to move.'),
    ),
  );

  const layout = h('div', { class: 'pt-layout' }, stage, side);
  clear(panel);
  panel.append(h('div', { class: 'pt-head' },
    h('h2', {}, 'Passive Tree'),
    h('span', { class: 'muted small' }, `${fmtNum(own.nodes.length)} nodes · ${data.className} · level ${data.level}`),
  ), layout);

  function legend(text, color) {
    return h('div', { class: 'pt-leg' }, h('span', { class: 'pt-dot', style: { background: color } }), text);
  }

  const view = { scale: 1, ox: 0, oy: 0 };
  let box = null;
  let centred = false;

  function bounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of shown.nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    return { minX, minY, maxX, maxY };
  }

  function fit() {
    const r = canvas.getBoundingClientRect();
    box = box || bounds();
    const w = box.maxX - box.minX, hh = box.maxY - box.minY;
    view.scale = Math.min(r.width / (w + 80), r.height / (hh + 80));
    view.ox = r.width / 2 - ((box.minX + box.maxX) / 2) * view.scale;
    view.oy = r.height / 2 - ((box.minY + box.maxY) / 2) * view.scale;
    draw();
  }

  // Open on the start node at a scale where each node is easy to see.
  function homeView() {
    const r = canvas.getBoundingClientRect();
    view.scale = 0.8;
    view.ox = r.width / 2;
    view.oy = r.height / 2;
    draw();
  }

  function resize() {
    if (!canvas.isConnected) { stop(); return; }
    const r = stage.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(320, Math.floor(r.width * dpr));
    canvas.height = Math.max(320, Math.floor(r.height * dpr));
    canvas.style.width = `${r.width}px`;
    canvas.style.height = `${r.height}px`;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!centred) { centred = true; homeView(); } else draw();
  }

  function draw() {
    if (!canvas.isConnected) return;
    const g = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.width / dpr, ht = canvas.height / dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, ht);
    g.fillStyle = '#0b0d10';
    g.fillRect(0, 0, w, ht);

    const nodes = shown.nodes, edges = shown.edges;
    const s = view.scale, ox = view.ox, oy = view.oy;
    const pad = 20;
    const inView = (x, y) => {
      const sx = ox + x * s, sy = oy + y * s;
      return sx > -pad && sx < w + pad && sy > -pad && sy < ht + pad;
    };

    // Links.
    g.strokeStyle = 'rgba(160, 140, 96, 0.34)';
    g.lineWidth = s > 0.6 ? 1.4 : 1;
    g.beginPath();
    for (let e = 0; e < edges.length; e += 2) {
      const a = nodes[edges[e]], b = nodes[edges[e + 1]];
      if (!inView(a.x, a.y) && !inView(b.x, b.y)) continue;
      g.moveTo(ox + a.x * s, oy + a.y * s);
      g.lineTo(ox + b.x * s, oy + b.y * s);
    }
    g.stroke();

    // Nodes. Radius follows the zoom, so nodes stay apart when zoomed out.
    // Deeper tiers are bigger, brighter and glow more.
    const small = Math.max(0.32, 3.1 * s);
    const big = Math.max(0.2, s);
    const showGlow = s >= 0.06; // skip big halos on the far view, so the tree stays clear
    for (const n of nodes) {
      if (!inView(n.x, n.y)) continue;
      const sx = ox + n.x * s, sy = oy + n.y * s;
      const owned = !preview && allocated.has(n.i);
      const inPreview = !!preview && preview.nodes.has(n.i);
      const taken = owned || inPreview;
      const ready = !preview && !taken && avail.first.has(n.i);
      const soon = !preview && !taken && !ready && avail.second.has(n.i);
      const tier = n.tier;
      const grow = 1 + 0.55 * (tier - 1) / 9;

      // Glow for deeper tiers.
      if (showGlow && tier >= 5 && !ready && !soon) {
        g.beginPath();
        g.arc(sx, sy, Math.max(2.5, small * (1.5 + 0.35 * tier) * grow), 0, Math.PI * 2);
        g.fillStyle = inPreview ? PREVIEW : n.color;
        g.globalAlpha = 0.08 + 0.24 * (tier - 5) / 5;
        g.fill();
        g.globalAlpha = 1;
      }

      if (n.t === SMALL || n.t === TRAVEL) {
        const r = (n.t === TRAVEL ? small * 1.15 : small) * grow;
        if (showGlow && (ready || soon || inPreview)) {
          g.beginPath();
          g.arc(sx, sy, Math.max(2.4, r * (ready ? 2.6 : soon ? 2.1 : 2.4)), 0, Math.PI * 2);
          g.fillStyle = ready ? 'rgba(88, 255, 157, 0.22)'
            : soon ? 'rgba(85, 170, 255, 0.18)' : 'rgba(159, 243, 255, 0.22)';
          g.fill();
        }
        g.beginPath();
        g.arc(sx, sy, r, 0, Math.PI * 2);
        g.fillStyle = inPreview ? PREVIEW : owned ? TAKEN : ready ? READY : soon ? SOON : n.bright;
        g.globalAlpha = taken || ready || soon ? 1 : (s < 0.2 ? 0.45 : 0.72);
        g.fill();
        g.globalAlpha = 1;
      } else {
        const base = n.t === START ? 15 : n.t === ANCIENT ? 11 : n.t === KEYSTONE ? 9 : 7;
        const r = base * big * (n.t === START ? 1 : grow);
        if (showGlow && (ready || soon || inPreview)) {
          g.beginPath();
          g.arc(sx, sy, r * (ready ? 2.2 : soon ? 1.8 : 2.1), 0, Math.PI * 2);
          g.fillStyle = ready ? 'rgba(88, 255, 157, 0.22)'
            : soon ? 'rgba(85, 170, 255, 0.18)' : 'rgba(159, 243, 255, 0.22)';
          g.fill();
        }
        const fill = inPreview ? '#0f2a33' : owned ? TAKEN : ready ? READY : soon ? '#102237' : '#14161a';
        const stroke = inPreview ? '#e6fdff' : owned ? '#fff3d0' : ready ? '#d6ffe6' : soon ? SOON : n.bright;
        g.lineWidth = Math.max(0.8, 2.2 * Math.max(0.35, s));
        if (n.t === ANCIENT) {
          // Ancient nodes are diamonds, so they stand out from the round nodes.
          g.save();
          g.translate(sx, sy);
          g.rotate(Math.PI / 4);
          g.beginPath();
          g.rect(-r * 0.78, -r * 0.78, r * 1.56, r * 1.56);
          g.fillStyle = fill;
          g.fill();
          g.strokeStyle = stroke;
          g.stroke();
          g.restore();
        } else {
          g.beginPath();
          g.arc(sx, sy, r, 0, Math.PI * 2);
          g.fillStyle = fill;
          g.fill();
          g.strokeStyle = stroke;
          g.stroke();
        }
      }
      if (owned) {
        g.beginPath();
        g.arc(sx, sy, Math.max(1.2, small * 0.45), 0, Math.PI * 2);
        g.fillStyle = '#3a2f18';
        g.fill();
      }
    }

    // Class name below the start node.
    if (s > 0.35) {
      g.fillStyle = '#e8dcc2';
      g.font = `600 ${Math.max(10, Math.min(15, 11 * s))}px Georgia, serif`;
      g.textAlign = 'center';
      g.fillText(shown.className.toUpperCase(), ox, oy + 15 * big + 20);
    }
  }

  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    let best = null, bestD = 12;
    for (const n of shown.nodes) {
      const dx = view.ox + n.x * view.scale - mx;
      const dy = view.oy + n.y * view.scale - my;
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best;
  }

  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      view.ox = drag.ox + dx;
      view.oy = drag.oy + dy;
      tip.classList.add('hidden');
      draw();
      return;
    }
    const n = pick(e);
    if (!n) { tip.classList.add('hidden'); return; }
    const info = label(n);
    let hint;
    if (preview) {
      hint = preview.nodes.has(n.i) ? 'In shared build' : 'Not in shared build';
    } else {
      const taken = allocated.has(n.i);
      hint = taken ? 'Taken'
        : avail.first.has(n.i) ? (allocated.size < data.points ? 'Click to take' : 'No points left')
        : avail.second.has(n.i) ? 'Take a green node first'
        : 'Take a node next to it first';
    }
    tip.innerHTML = `<b>${info.title}</b><span class="pt-type">${typeName(n)}</span><span>${info.text}</span>`
      + `<span class="pt-hint">${hint}</span>`;
    const r = stage.getBoundingClientRect();
    tip.style.left = `${Math.min(r.width - 230, e.clientX - r.left + 14)}px`;
    tip.style.top = `${Math.min(r.height - 110, e.clientY - r.top + 14)}px`;
    tip.classList.remove('hidden');
  });
  canvas.addEventListener('pointerleave', () => tip.classList.add('hidden'));
  canvas.addEventListener('pointerup', async (e) => {
    const moved = drag && drag.moved;
    const target = drag ? { x: drag.x, y: drag.y } : null;
    drag = null;
    if (moved || preview) return;
    const n = pick(e);
    if (!n || !avail.first.has(n.i)) return;
    await take(n, target);
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.12 : 0.89, e);
  }, { passive: false });

  function zoomBy(f, ev) {
    const r = canvas.getBoundingClientRect();
    const mx = ev ? ev.clientX - r.left : r.width / 2;
    const my = ev ? ev.clientY - r.top : r.height / 2;
    const before = { x: (mx - view.ox) / view.scale, y: (my - view.oy) / view.scale };
    view.scale = Math.max(0.06, Math.min(3, view.scale * f));
    view.ox = mx - before.x * view.scale;
    view.oy = my - before.y * view.scale;
    draw();
  }

  async function take(n, at) {
    try {
      const res = await api('/api/passive/alloc', { node: n.i });
      clearSets(res);
      const big = n.t === NOTABLE || n.t === KEYSTONE || n.t === ANCIENT;
      toast(`Took ${label(n).title}${big ? '' : `: ${label(n).text}`}`, 'good');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function clearSets(res) {
    data = { ...data, ...res, edges: data.edges, nodes: data.nodes, named: data.named };
    preview = null;
    shown = own;
    box = null;
    allocated.clear();
    for (const id of res.allocated) allocated.add(id);
    avail = layers();
    if (res.state) ctx.setState(res.state);
    paintSide();
    draw();
  }

  async function respec() {
    if (!allocated.size) return toast('You have no points to refund.', 'error');
    if (!(await ask('Refund all points', `This clears ${countLabel(allocated.size, 'node')} and gives all ${countLabel(data.points, 'point')} back.`))) return;
    try {
      const res = await api('/api/passive/respec', {});
      clearSets(res);
      toast('All points refunded.', 'good');
    } catch (err) { toast(err.message, 'error'); }
  }

  // --- Build loadouts ------------------------------------------------------
  async function loadoutAction(slot, action, saved) {
    if (action === 'save') {
      if (!allocated.size) return toast('Take at least one node before you save a build.', 'error');
      if (saved && !(await ask('Save build', `Overwrite Build ${slot} with your current tree?`))) return;
    } else if (allocated.size && !(await ask('Load build', `Load Build ${slot}? This replaces your current tree.`))) return;
    try {
      const res = await api('/api/passive/loadout', { slot, action });
      clearSets(res);
      toast(action === 'save' ? `Saved to Build ${slot}.` : `Loaded Build ${slot}.`, 'good');
    } catch (err) { toast(err.message, 'error'); }
  }

  // --- Share build ---------------------------------------------------------
  async function copyCode() {
    const code = data.shareCode || '';
    if (!code) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(code);
      else { codeInput.select(); document.execCommand('copy'); }
      toast('Build code copied.', 'good');
    } catch {
      codeInput.select();
      toast('Press Ctrl+C to copy the code.', 'info');
    }
  }

  async function viewCode(code) {
    code = String(code || '').trim();
    if (!code) return toast('Paste a build code first.', 'error');
    try {
      const res = await api('/api/passive/import', { code });
      const pv = res.preview;
      let tree = own;
      if (pv.className !== data.className) {
        const raw = await api('/api/passive/tree?class=' + encodeURIComponent(pv.className));
        tree = prepTree(raw);
      }
      shown = tree;
      box = null;
      preview = {
        code, className: pv.className, count: pv.count, nodes: new Set(pv.nodes),
        keystones: pv.keystones || [], ancients: pv.ancients || [], canLoad: pv.canLoad, reason: pv.reason || '',
      };
      tip.classList.add('hidden');
      paintSide();
      homeView();
      toast(`Showing ${pv.className} build with ${countLabel(pv.count, 'node')}.`, 'good');
    } catch (err) { toast(err.message, 'error'); }
  }

  function closePreview() {
    preview = null;
    shown = own;
    box = null;
    tip.classList.add('hidden');
    paintSide();
    homeView();
  }

  async function loadPreview() {
    if (!preview || !preview.canLoad) return;
    if (allocated.size && !(await ask('Load shared build', `This replaces your current tree with ${countLabel(preview.count, 'node')}.`))) return;
    try {
      const res = await api('/api/passive/import', { code: preview.code, load: true });
      clearSets(res);
      homeView();
      toast('Shared build loaded.', 'good');
    } catch (err) { toast(err.message, 'error'); }
  }

  function paintSide() {
    clear(pointsBox);
    pointsBox.append(
      h('div', { class: 'pt-num' }, h('b', {}, fmtNum(Math.max(0, data.points - allocated.size))), h('span', {}, 'points left')),
      h('div', { class: 'pt-sub' }, `${allocated.size} spent · ${data.points} total · level ${data.level}`),
      h('div', { class: 'pt-bar' }, h('span', { style: { width: `${Math.min(100, (allocated.size / Math.max(1, data.points)) * 100)}%` } })),
    );

    clear(takenBox);
    const takenNodes = [...allocated].map(id => own.nodes[id]).filter(Boolean);
    const keys = takenNodes.filter(n => n.t === KEYSTONE);
    const ancients = takenNodes.filter(n => n.t === ANCIENT);
    if (!keys.length && !ancients.length) {
      takenBox.append(h('p', { class: 'muted small' }, 'No keystones or ancient nodes yet. Keystones sit at the centre of a cluster. Ancient nodes sit far out and add a unique effect.'));
    }
    for (const n of keys) {
      const z = own.named[n.s] || { n: 'Keystone', e: '' };
      takenBox.append(h('div', { class: 'pt-key' }, h('b', {}, z.n), h('span', {}, z.e)));
    }
    for (const n of ancients) {
      const z = own.named[n.s] || { n: 'Ancient', e: '' };
      takenBox.append(h('div', { class: 'pt-key pt-ancient' }, h('b', {}, z.n), h('span', {}, z.e)));
    }

    clear(loadoutBox);
    for (const lo of data.loadouts || []) {
      const title = lo.saved ? `Build ${lo.slot} · ${countLabel(lo.count, 'node')}` : `Build ${lo.slot} · empty`;
      const names = lo.saved
        ? [...(lo.keystones || []).map(k => k.name), ...(lo.ancients || []).map(a => a.name)].join(', ')
        : '';
      loadoutBox.append(h('div', { class: 'pt-loadout' },
        h('div', { class: 'pt-lo-info' }, h('b', {}, title), names ? h('span', {}, names) : null),
        h('div', { class: 'pt-row' },
          h('button', { class: 'btn sm', onclick: () => loadoutAction(lo.slot, 'save', lo.saved) }, 'Save'),
          h('button', { class: 'btn sm', disabled: !lo.saved, onclick: () => loadoutAction(lo.slot, 'load', lo.saved) }, 'Load'),
        ),
      ));
    }

    codeInput.value = data.shareCode || '';

    clear(previewBox);
    if (!preview) {
      previewBox.classList.add('hidden');
    } else {
      previewBox.classList.remove('hidden');
      const names = [...preview.keystones.map(k => k.name), ...preview.ancients.map(a => a.name)];
      previewBox.append(
        h('h4', {}, `Shared build · ${preview.className}`),
        h('p', { class: 'small' }, `${countLabel(preview.count, 'node')}${names.length ? ` · ${names.join(', ')}` : ''}`),
        preview.canLoad
          ? h('p', { class: 'small muted' }, 'You can load this build into your tree.')
          : h('p', { class: 'small red' }, preview.reason || 'You cannot load this build.'),
        h('div', { class: 'btn-row' },
          preview.canLoad ? h('button', { class: 'btn sm', onclick: loadPreview }, 'Load into my tree') : null,
          h('button', { class: 'btn ghost sm', onclick: closePreview }, 'Close preview'),
        ),
      );
    }
  }

  function stop() {
    window.removeEventListener('resize', resize);
    observer.disconnect();
  }
  const observer = new MutationObserver(() => {
    if (!root.isConnected) stop();
  });
  if (root.parentNode) observer.observe(root.parentNode, { childList: true });

  paintSide();
  requestAnimationFrame(() => { resize(); });
  window.addEventListener('resize', resize);
}
