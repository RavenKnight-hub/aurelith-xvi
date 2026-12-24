// Draws a dungeon map on a canvas: ink lines, hatched rock, grid rooms and passages.

export const CELL = 64;
export const PAD = 24;

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

function hash(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 144665)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function roomPath(ctx, cx, cy, half, shape) {
  ctx.beginPath();
  if (shape === 1) {
    const r = half * 0.28;
    ctx.moveTo(cx - half + r, cy - half);
    ctx.arcTo(cx + half, cy - half, cx + half, cy + half, r);
    ctx.arcTo(cx + half, cy + half, cx - half, cy + half, r);
    ctx.arcTo(cx - half, cy + half, cx - half, cy - half, r);
    ctx.arcTo(cx - half, cy - half, cx + half, cy - half, r);
    ctx.closePath();
  } else if (shape === 2) {
    const c = half * 0.42;
    ctx.moveTo(cx - c, cy - half); ctx.lineTo(cx + c, cy - half);
    ctx.lineTo(cx + half, cy - c); ctx.lineTo(cx + half, cy + c);
    ctx.lineTo(cx + c, cy + half); ctx.lineTo(cx - c, cy + half);
    ctx.lineTo(cx - half, cy + c); ctx.lineTo(cx - half, cy - c);
    ctx.closePath();
  } else if (shape === 3) {
    const a = half * 0.62;
    ctx.moveTo(cx - a, cy - half); ctx.lineTo(cx + a, cy - half);
    ctx.lineTo(cx + a, cy - a); ctx.lineTo(cx + half, cy - a);
    ctx.lineTo(cx + half, cy + a); ctx.lineTo(cx + a, cy + a);
    ctx.lineTo(cx + a, cy + half); ctx.lineTo(cx - a, cy + half);
    ctx.lineTo(cx - a, cy + a); ctx.lineTo(cx - half, cy + a);
    ctx.lineTo(cx - half, cy - a); ctx.lineTo(cx - a, cy - a);
    ctx.closePath();
  } else if (shape === 4) {
    ctx.arc(cx, cy, half, 0, Math.PI * 2);
    ctx.closePath();
  } else {
    ctx.rect(cx - half, cy - half, half * 2, half * 2);
  }
}

function drawDecor(ctx, decor, cx, cy, half, seed, x, y, P) {
  const rnd = (i) => hash(x * 7 + i, y * 13 + i * 3, seed);
  ctx.save();
  ctx.strokeStyle = hexA(P.ink, 0.4);
  ctx.fillStyle = hexA(P.ink, 0.35);
  ctx.lineWidth = 1;
  if (decor === 'cracks') {
    for (let i = 0; i < 2; i++) {
      let px = cx + (rnd(i) - 0.5) * half;
      let py = cy + (rnd(i + 5) - 0.5) * half;
      ctx.beginPath(); ctx.moveTo(px, py);
      for (let j = 0; j < 3; j++) {
        px += (rnd(i * 3 + j) - 0.5) * 10;
        py += (rnd(i * 5 + j + 1) - 0.5) * 10;
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  } else if (decor === 'moss') {
    ctx.fillStyle = hexA(P.accent, 0.35);
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(cx + (rnd(i) - 0.5) * half * 1.5, cy + (rnd(i + 4) - 0.5) * half * 1.5, 2 + rnd(i + 8) * 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (decor === 'water') {
    ctx.strokeStyle = hexA(P.accent, 0.45);
    for (let i = 0; i < 3; i++) {
      const py = cy - half * 0.5 + i * 7 + rnd(i) * 3;
      ctx.beginPath();
      for (let k = 0; k <= 4; k++) {
        const px = cx - half * 0.65 + k * (half * 0.32);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.quadraticCurveTo(px - half * 0.16, py + (k % 2 ? -3 : 3), px, py);
      }
      ctx.stroke();
    }
  } else if (decor === 'runes') {
    const px = cx + (rnd(1) - 0.5) * half * 0.9;
    const py = cy + (rnd(2) - 0.5) * half * 0.9;
    ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(px - 3, py); ctx.lineTo(px + 3, py);
    ctx.moveTo(px, py - 3); ctx.lineTo(px, py + 3);
    ctx.stroke();
  } else if (decor === 'embers') {
    ctx.fillStyle = hexA(P.accent, 0.6);
    for (let i = 0; i < 4; i++) {
      const px = cx + (rnd(i) - 0.5) * half * 1.4;
      const py = cy + (rnd(i + 6) - 0.5) * half * 1.4;
      ctx.beginPath();
      ctx.moveTo(px, py - 3); ctx.lineTo(px + 2.5, py); ctx.lineTo(px, py + 3); ctx.lineTo(px - 2.5, py);
      ctx.closePath(); ctx.fill();
    }
  } else if (decor === 'bones') {
    for (let i = 0; i < 2; i++) {
      const px = cx + (rnd(i) - 0.5) * half * 1.1;
      const py = cy + (rnd(i + 5) - 0.5) * half * 1.1;
      const a = rnd(i + 9) * Math.PI;
      const dx = Math.cos(a) * 6, dy = Math.sin(a) * 6;
      ctx.beginPath(); ctx.moveTo(px - dx, py - dy); ctx.lineTo(px + dx, py + dy); ctx.stroke();
    }
  } else if (decor === 'gears') {
    const px = cx + (rnd(1) - 0.5) * half;
    const py = cy + (rnd(2) - 0.5) * half;
    ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(a) * 5, py + Math.sin(a) * 5);
      ctx.lineTo(px + Math.cos(a) * 8, py + Math.sin(a) * 8);
      ctx.stroke();
    }
  } else if (decor === 'stars') {
    ctx.fillStyle = hexA(P.accent, 0.6);
    const pts = [];
    for (let i = 0; i < 4; i++) {
      const px = cx + (rnd(i) - 0.5) * half * 1.5;
      const py = cy + (rnd(i + 7) - 0.5) * half * 1.5;
      pts.push([px, py]);
      ctx.beginPath(); ctx.arc(px, py, 1.4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = hexA(P.ink, 0.22);
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
  }
  ctx.restore();
}

function drawMobIcon(ctx, cx, cy, count, P, cleared) {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (cleared) {
    ctx.font = 'bold 15px Georgia, serif';
    ctx.fillStyle = hexA(P.ink, 0.45);
    ctx.fillText('✓', cx, cy + 1);
  } else {
    ctx.strokeStyle = P.alert;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 6, cy - 14); ctx.lineTo(cx + 6, cy - 7);
    ctx.moveTo(cx + 6, cy - 14); ctx.lineTo(cx - 6, cy - 7);
    ctx.stroke();
    ctx.font = 'bold 14px Georgia, serif';
    ctx.lineWidth = 3;
    ctx.strokeStyle = P.floor;
    ctx.strokeText(String(count), cx, cy + 5);
    ctx.fillStyle = P.alert;
    ctx.fillText(String(count), cx, cy + 5);
  }
  ctx.restore();
}

function drawChestIcon(ctx, cx, cy, P, opened) {
  ctx.save();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = P.ink;
  ctx.fillStyle = opened ? hexA(P.ink, 0.2) : P.accent;
  ctx.beginPath(); ctx.rect(cx - 9, cy - 1, 18, 10); ctx.fill(); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 9, cy - 1);
  ctx.quadraticCurveTo(cx, cy - (opened ? 13 : 9), cx + 9, cy - 1);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = P.ink;
  ctx.fillRect(cx - 1.5, cy + 2, 3, 4);
  ctx.restore();
}

function drawBossIcon(ctx, cx, cy, P, dead) {
  ctx.save();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = P.ink;
  ctx.fillStyle = dead ? hexA(P.ink, 0.35) : P.ink;
  ctx.beginPath();
  ctx.arc(cx, cy - 5, 7, Math.PI, 0);
  ctx.lineTo(cx + 6, cy + 1); ctx.lineTo(cx + 3, cy + 4);
  ctx.lineTo(cx - 3, cy + 4); ctx.lineTo(cx - 6, cy + 1);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = P.floor;
  ctx.beginPath();
  ctx.arc(cx - 2.6, cy - 5, 1.8, 0, Math.PI * 2);
  ctx.arc(cx + 2.6, cy - 5, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = 'bold 9px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = P.floor;
  ctx.strokeText(dead ? 'CLEAR' : 'BOSS', cx, cy + 13);
  ctx.fillStyle = dead ? hexA(P.ink, 0.55) : P.alert;
  ctx.fillText(dead ? 'CLEAR' : 'BOSS', cx, cy + 13);
  ctx.restore();
}

function drawStartIcon(ctx, cx, cy, P) {
  ctx.save();
  ctx.strokeStyle = P.ink;
  ctx.lineWidth = 1.6;
  ctx.strokeRect(cx - 8, cy - 8, 16, 13);
  ctx.beginPath();
  ctx.moveTo(cx - 5, cy + 2); ctx.lineTo(cx - 5, cy - 3);
  ctx.moveTo(cx, cy + 2); ctx.lineTo(cx, cy - 3);
  ctx.moveTo(cx + 5, cy + 2); ctx.lineTo(cx + 5, cy - 3);
  ctx.stroke();
  ctx.font = 'bold 9px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = P.ink;
  ctx.fillText('IN', cx, cy + 13);
  ctx.restore();
}

function drawPlayer(ctx, cx, cy, P) {
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, 9, 0, Math.PI * 2);
  ctx.fillStyle = hexA(P.floor, 0.92); ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = P.accent; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fillStyle = P.accent; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = P.ink; ctx.stroke();
  ctx.restore();
}

export function drawDungeon(canvas, d, opts = {}) {
  const zoom = opts.zoom || 1;
  const W = PAD * 2 + d.w * CELL;
  const H = PAD * 2 + d.h * CELL;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(W * zoom * dpr);
  canvas.height = Math.round(H * zoom * dpr);
  canvas.style.width = `${Math.round(W * zoom)}px`;
  canvas.style.height = `${Math.round(H * zoom)}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, 0, 0);

  const P = d.theme.palette;
  const seed = d.theme.seed;
  ctx.fillStyle = P.paper;
  ctx.fillRect(0, 0, W, H);

  // Rock hatching across the paper. Floors cover it later.
  ctx.save();
  ctx.strokeStyle = hexA(P.rock, 0.5);
  ctx.lineWidth = 1;
  for (let x = -H; x < W; x += 7) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + H, H); ctx.stroke();
  }
  ctx.strokeStyle = hexA(P.rock, 0.24);
  for (let x = 0; x < W + H; x += 10) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x - H, H); ctx.stroke();
  }
  ctx.restore();

  const center = (x, y) => [PAD + (x + 0.5) * CELL, PAD + (y + 0.5) * CELL];
  const visited = new Set(d.visited || []);
  const seen = new Set(d.seen || []);
  const pKey = `${d.x},${d.y}`;
  const pState = (d.rooms && d.rooms[pKey]) || {};

  // Passage floors. Passages to unexplored rooms show as faded ink.
  for (const [ax, ay, bx, by] of d.l) {
    const bothSeen = seen.has(`${ax},${ay}`) && seen.has(`${bx},${by}`);
    const [x1, y1] = center(ax, ay);
    const [x2, y2] = center(bx, by);
    ctx.save();
    ctx.globalAlpha = bothSeen ? 1 : 0.28;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = P.ink;
    ctx.lineWidth = 20;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.strokeStyle = P.floor;
    ctx.lineWidth = 12;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.strokeStyle = hexA(P.ink, 0.28);
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.restore();
  }

  const half = CELL * 0.35;
  for (const [x, y, shape, kind, mobs] of d.r) {
    const k = `${x},${y}`;
    const isVisited = visited.has(k);
    const isSeen = seen.has(k);
    const real = (d.rooms && d.rooms[k]) || {};
    const [cx, cy] = center(x, y);

    ctx.save();
    ctx.globalAlpha = isVisited ? 1 : isSeen ? 0.62 : 0.3;

    // Floor and inner grid.
    roomPath(ctx, cx, cy, half, shape);
    ctx.fillStyle = P.floor;
    ctx.fill();
    ctx.save();
    roomPath(ctx, cx, cy, half, shape);
    ctx.clip();
    ctx.strokeStyle = hexA(P.ink, 0.22);
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const off = -half + (half * 2 * i) / 4;
      ctx.beginPath(); ctx.moveTo(cx + off, cy - half); ctx.lineTo(cx + off, cy + half); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - half, cy + off); ctx.lineTo(cx + half, cy + off); ctx.stroke();
    }
    ctx.restore();

    if (isVisited) drawDecor(ctx, d.theme.decor, cx, cy, half, seed, x, y, P);

    // Walls: a thick ink line and a thin inner line, like a drawn blueprint.
    roomPath(ctx, cx, cy, half, shape);
    ctx.strokeStyle = P.ink;
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.stroke();
    roomPath(ctx, cx, cy, half - 3.4, shape);
    ctx.strokeStyle = hexA(P.ink, 0.75);
    ctx.lineWidth = 1.2;
    ctx.stroke();

    if (isVisited) {
      const left = real.left == null ? mobs : real.left;
      if (kind === 1) drawMobIcon(ctx, cx, cy, left, P, left <= 0);
      else if (kind === 2) drawChestIcon(ctx, cx, cy, P, !!real.opened);
      else if (kind === 3) drawBossIcon(ctx, cx, cy, P, !!d.bossDead);
      else if (kind === 4) drawStartIcon(ctx, cx, cy, P);
    } else if (isSeen) {
      ctx.fillStyle = hexA(P.ink, 0.55);
      ctx.font = 'bold 15px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', cx, cy + 1);
    }
    ctx.restore();

    if (k === pKey) {
      ctx.save();
      roomPath(ctx, cx, cy, half + 2, shape);
      ctx.strokeStyle = P.accent;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  // "You" marker on top. It sits in the corner when the room has an icon.
  const [px, py] = center(d.x, d.y);
  const hereRoom = d.r.find(r => r[0] === d.x && r[1] === d.y);
  const hasIcon = hereRoom && [1, 2, 3, 4].includes(hereRoom[3]);
  if (hasIcon) drawPlayer(ctx, px + half * 0.62, py + half * 0.62, P);
  else drawPlayer(ctx, px, py, P);

  return { w: W, h: H };
}

export function roomAtPoint(canvas, d, clientX, clientY, zoom) {
  const rect = canvas.getBoundingClientRect();
  const x = (clientX - rect.left) / zoom;
  const y = (clientY - rect.top) / zoom;
  const rx = Math.floor((x - PAD) / CELL);
  const ry = Math.floor((y - PAD) / CELL);
  if (rx < 0 || ry < 0 || rx >= d.w || ry >= d.h) return null;
  return [rx, ry];
}

export function centerOfRoom(x, y) {
  return [PAD + (x + 0.5) * CELL, PAD + (y + 0.5) * CELL];
}
