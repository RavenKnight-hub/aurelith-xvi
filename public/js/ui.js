// Small DOM + formatting helpers shared by every panel.

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(9)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

export function fmtNum(n) { return Number(n || 0).toLocaleString('en-GB'); }

// Copper is the base unit: 100 copper = 1 silver, 10,000 = 1 gold, 1,000,000 = 1 platinum.
export function fmtMoney(copper) {
  let c = Math.max(0, Math.round(Number(copper) || 0));
  const platinum = Math.floor(c / 1000000); c -= platinum * 1000000;
  const gold = Math.floor(c / 10000); c -= gold * 10000;
  const silver = Math.floor(c / 100); c -= silver * 100;
  const parts = [];
  if (platinum) parts.push(`${fmtNum(platinum)}p`);
  if (gold || platinum) parts.push(`${fmtNum(gold)}g`);
  if (silver || gold || platinum) parts.push(`${fmtNum(silver)}s`);
  if (c || !parts.length) parts.push(`${fmtNum(c)}c`);
  return parts.join(' ');
}

export function timeLeft(ms) {
  if (ms <= 0) return 'now';
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (hh) return `${hh}h ${mm}m`;
  if (mm) return `${mm}m ${ss}s`;
  return `${ss}s`;
}

export function untilText(mins) {
  const m = Math.max(0, Math.round(Number(mins) || 0));
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return hh > 0 ? `${hh}h ${mm}m` : `${mm}m`;
}

// The same Day/Night explanation box used on each battle page.
export function nightNotice(night, opts = {}) {
  if (!night) return null;
  const {
    dayTitle = 'Day: enemies are normal',
    nightTitle = `Night: enemies are ${night.mult}× stronger`,
    dayText = '',
    nightText = '',
  } = opts;
  const text = night.active ? nightText : dayText;
  return h('div', { class: `night-box ${night.active ? 'is-night' : 'is-day'}` },
    h('div', { class: 'night-head' },
      h('span', { class: 'night-pill' }, night.active ? 'Night' : 'Day'),
      h('span', { class: 'night-title' }, night.active ? nightTitle : dayTitle),
      h('span', { class: 'muted small' }, `Your local time ${night.localTime} · ${night.active
        ? `night ends in ${untilText(night.nextChangeInMinutes)} (${night.nightEnd})`
        : `night starts in ${untilText(night.nextChangeInMinutes)} (${night.nightStart})`}`),
    ),
    text ? h('div', { class: 'small muted' }, text) : null,
  );
}

export function toast(message, kind = 'info') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = h('div', { class: `toast ${kind}` }, message);
  box.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3600);
}

export function ask(title, text, confirmLabel = 'Yes') {
  return new Promise((resolve) => {
    const close = (v) => { wrap.remove(); resolve(v); };
    const wrap = h('div', { class: 'modal-wrap', onclick: (e) => { if (e.target === wrap) close(false); } },
      h('div', { class: 'modal panel' },
        h('h3', {}, title),
        h('p', { class: 'muted' }, text),
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn ghost', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: 'btn gold', onclick: () => close(true) }, confirmLabel),
        ),
      ),
    );
    document.body.append(wrap);
  });
}

export function bar(value, max, cls = '') {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return h('div', { class: `bar ${cls}` }, h('span', { style: { width: `${pct}%` } }));
}
