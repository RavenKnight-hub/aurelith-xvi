// Fishing: a timed cast-and-strike mini-game that yields fish materials.
import { api } from './api.js';
import { h, clear, bar, fmtNum, toast } from './ui.js';

let ticker = null;
let busy = false;
let selectedSpot = 'pond';
let resultText = '';

function stopTicker() {
  if (ticker) { clearInterval(ticker); ticker = null; }
}

async function run(btn, path, body, ctx) {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  stopTicker();
  try {
    const r = await api(path, body);
    resultText = r.text || '';
    if (r.text) toast(r.text, 'good');
    busy = false;
    await ctx.refresh();
  } catch (err) {
    toast(err.message, 'error');
    if (btn) btn.disabled = false;
    busy = false;
  }
}

export async function renderFishing(root, ctx) {
  stopTicker();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading fishing spots…'));
  let d;
  try {
    d = await api('/api/fishing');
  } catch (e) {
    clear(root);
    root.append(h('p', { class: 'red' }, e.message));
    return;
  }
  clear(root);
  draw(root, d, ctx);
}

function statusLine(cast) {
  if (!cast) return 'Your line is out of the water. Pick a spot and cast.';
  const t = Date.now();
  if (t < cast.biteAt) return `Waiting for a bite… ${((cast.biteAt - t) / 1000).toFixed(1)}s`;
  if (t <= cast.expiresAt) return `Bite! Strike now! ${((cast.expiresAt - t) / 1000).toFixed(1)}s`;
  return 'The fish got away. Reel in and cast again.';
}

function draw(root, d, ctx) {
  const s = d.stats;
  const cast = d.cast;
  const t = Date.now();
  const biting = !!cast && t >= cast.biteAt && t <= cast.expiresAt;

  const statusEl = h('div', { class: 'fish-status' }, statusLine(cast));
  const strikeBtn = h('button', {
    class: 'btn gold',
    disabled: !cast || !biting || busy,
    onclick: (e) => run(e.currentTarget, '/api/fishing/strike', {}, ctx),
  }, 'Strike');
  const reelBtn = h('button', {
    class: 'btn',
    disabled: !cast || busy,
    onclick: (e) => run(e.currentTarget, '/api/fishing/reel', {}, ctx),
  }, 'Reel in');

  if (cast) {
    ticker = setInterval(() => {
      if (!root.isConnected) { stopTicker(); return; }
      const now = Date.now();
      statusEl.textContent = statusLine(cast);
      const canStrike = now >= cast.biteAt && now <= cast.expiresAt;
      strikeBtn.disabled = !canStrike || busy;
      if (now > cast.expiresAt) {
        reelBtn.disabled = busy;
        stopTicker();
      }
    }, 100);
  }

  const spotButtons = d.spots.map((sp) => h('button', {
    class: `fish-spot ${selectedSpot === sp.key ? 'on' : ''}`,
    disabled: !!cast || busy,
    title: sp.desc,
    onclick: () => { selectedSpot = sp.key; ctx.refresh(); },
  },
    h('b', {}, sp.name),
    h('span', { class: 'tiny muted' }, `High quality ${sp.hqChance}% · Rare ${sp.rareChance}%`),
  ));
  const spot = d.spots.find((sp) => sp.key === selectedSpot) || d.spots[0];

  root.append(h('div', { class: 'fish-page' },
    h('div', { class: 'fish-head' },
      h('div', {},
        h('h2', {}, 'Fishing'),
        h('p', { class: 'small muted' }, 'Cast a line, wait for the float to dip, then strike inside the window. Fish are used by Cooking and Alchemy.'),
      ),
      h('div', { class: 'fish-stats' },
        h('div', { class: 'fish-stat' }, h('b', {}, fmtNum(s.catches)), h('span', {}, 'Fish caught')),
        h('div', { class: 'fish-stat' }, h('b', {}, fmtNum(s.casts)), h('span', {}, 'Casts')),
        h('div', { class: 'fish-stat' }, h('b', {}, `${s.level}${s.max ? ' (max)' : ''}`), h('span', {}, 'Fishing level')),
      ),
    ),
    h('div', { class: 'card fish-card' },
      h('div', { class: 'kv' }, h('b', {}, `Your tier: ${d.fish.tierLabel}`), h('span', { class: 'small muted' }, `Catch: ${d.fish.name}`)),
      h('div', { class: 'small', style: { margin: '4px 0 6px' } },
        h('span', { class: 'muted' }, 'High-Quality catch: '), h('b', {}, d.fish.hqName),
        h('span', { class: 'muted' }, ' · Rare catch: '), h('b', {}, d.fish.rareName),
      ),
      s.max ? h('div', { class: 'tiny muted', style: { marginBottom: '6px' } }, 'Maximum fishing level.')
        : h('div', { style: { marginBottom: '6px' } },
          bar(s.exp, s.need, 'exp'),
          h('div', { class: 'tiny muted' }, `${fmtNum(s.exp)} / ${fmtNum(s.need)} fishing exp`),
        ),
      h('div', { class: 'small muted' }, `Best catch: ${s.best || 'None yet'}`),
    ),
    h('div', { class: 'fish-spots' }, ...spotButtons),
    h('p', { class: 'small muted fish-spot-desc' }, spot.desc),
    h('div', { class: 'card fish-water' },
      h('div', { class: 'fish-water-line' }, cast ? `Line in the water at ${cast.spotName}` : 'Line out of the water'),
      statusEl,
      resultText ? h('div', { class: 'fish-result' }, resultText) : null,
      h('div', { class: 'btn-row', style: { marginTop: '10px' } },
        h('button', {
          class: 'btn gold',
          disabled: !!cast || busy,
          onclick: (e) => { resultText = ''; run(e.currentTarget, '/api/fishing/cast', { spot: selectedSpot }, ctx); },
        }, 'Cast line'),
        strikeBtn,
        reelBtn,
      ),
    ),
  ));
}
