// Cooking: turn gathered fish and herbs into food that gives a short battle bonus.
import { api } from './api.js';
import { h, clear, bar, fmtNum, toast, timeLeft } from './ui.js';

let tab = 'recipes';
let busy = false;
let buffTimer = null;

function stopTimer() {
  if (buffTimer) { clearInterval(buffTimer); buffTimer = null; }
}

async function act(btn, path, body, ctx, fallback) {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    const res = await api(path, body);
    if (res.state) ctx.setState(res.state);
    else await ctx.refresh();
    toast(res.text || fallback, 'good');
  } catch (err) {
    toast(err.message, 'error');
    if (btn) btn.disabled = false;
  } finally {
    busy = false;
  }
}

export async function renderCooking(root, ctx) {
  stopTimer();
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading cooking…'));
  let d;
  try { d = await api('/api/cooking'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);

  const tabs = h('div', { class: 'tabs' },
    h('button', { class: tab === 'recipes' ? 'on' : '', onclick: () => { tab = 'recipes'; renderCooking(root, ctx); } }, 'Recipes'),
    h('button', { class: tab === 'bag' ? 'on' : '', onclick: () => { tab = 'bag'; renderCooking(root, ctx); } }, `Food Bag (${d.foods.reduce((n, f) => n + f.qty, 0)})`),
  );

  const buffEnds = d.buff ? d.buff.ends : 0;
  const buffLeft = h('span', { id: 'cookBuffLeft' }, d.buff ? timeLeft(Math.max(0, buffEnds - Date.now())) : '');
  if (d.buff) {
    buffTimer = setInterval(() => {
      if (!buffLeft.isConnected) { stopTimer(); return; }
      const left = buffEnds - Date.now();
      if (left <= 0) { buffLeft.textContent = 'expired'; stopTimer(); return; }
      buffLeft.textContent = timeLeft(left);
    }, 1000);
  }

  const buffCard = h('div', { class: 'card cook-buff' },
    h('div', { class: 'kv' }, h('b', {}, 'Active food buff'),
      d.buff ? h('span', {}, h('b', {}, d.buff.name), ' · ', buffLeft) : h('span', { class: 'muted' }, 'None')),
    d.buff
      ? h('div', { class: 'small muted' }, d.buffText || '')
      : h('div', { class: 'small muted' }, 'Eat a food item from the Food Bag to get a bonus in battle. Only one food buff can be active.'),
  );

  root.append(h('div', {},
    h('h2', {}, 'Cooking'),
    h('p', { class: 'small muted' }, 'Cooking is a side profession. Any character can train it. Use fish and herbs from gathering, fishing or other players. Cooked food gives a short battle bonus.'),
    h('div', { class: 'card', style: { maxWidth: '700px' } },
      h('div', { class: 'kv' }, h('b', {}, 'Culinary level'), h('span', {}, `${d.level}${d.level >= d.maxLevel ? ' (max)' : ''}`)),
      bar(d.exp, d.need, 'exp'),
      h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, d.level >= d.maxLevel ? 'Maximum level.' : `${fmtNum(d.exp)} / ${fmtNum(d.need)} exp`),
    ),
    buffCard,
    tabs,
    tab === 'recipes' ? recipesPanel(d, root, ctx) : bagPanel(d, root, ctx),
  ));
}

function recipesPanel(d, root, ctx) {
  return h('div', { class: 'cook-grid' }, ...d.recipes.map(r => {
    const rows = r.ingredients.map(i => h('div', { class: 'kv cook-ing' },
      h('span', { class: i.enough ? '' : 'red' }, i.name),
      h('span', {}, `${fmtNum(i.have)} / ${fmtNum(i.need)}`),
    ));
    return h('div', { class: `card cook-card${r.locked ? ' locked' : ''}` },
      h('div', { class: 'cook-head' },
        h('b', {}, r.name),
        h('span', { class: 'tag gold' }, r.tierName),
      ),
      h('p', { class: 'small muted' }, r.desc),
      h('div', { class: 'small' }, 'Effect: ', h('b', {}, r.output.buffText), h('span', { class: 'muted' }, ` for ${r.output.durationText}`)),
      h('div', { class: 'small muted' }, `Makes ${r.qty} · +${r.exp} culinary exp`),
      h('div', { class: 'cook-needs' }, rows),
      r.locked
        ? h('div', { class: 'small red' }, r.lockText)
        : h('button', {
          class: 'btn gold', disabled: busy || !r.canCook,
          onclick: (e) => act(e.currentTarget, '/api/cooking/cook', { recipe: r.id }, ctx, 'Cooked.'),
        }, r.canCook ? 'Cook' : 'Missing materials'),
    );
  }));
}

function bagPanel(d, root, ctx) {
  if (!d.foods.length) {
    return h('div', { class: 'empty' }, 'Your food bag is empty. Cook a recipe first.');
  }
  return h('div', { class: 'cook-grid' }, ...d.foods.map(f => h('div', { class: 'card cook-card' },
    h('div', { class: 'cook-head' },
      h('b', {}, f.name),
      h('span', { class: 'tag' }, `x${fmtNum(f.qty)}`),
    ),
    h('div', { class: 'small' }, 'Effect: ', h('b', {}, f.buffText), h('span', { class: 'muted' }, ` for ${f.durationText}`)),
    h('p', { class: 'tiny muted' }, f.desc),
    h('button', {
      class: 'btn gold', disabled: busy,
      onclick: (e) => act(e.currentTarget, '/api/cooking/eat', { invId: f.invId }, ctx, 'You eat the food.'),
    }, 'Eat'),
  )));
}
