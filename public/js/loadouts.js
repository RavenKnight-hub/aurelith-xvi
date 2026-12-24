// Gear loadouts and glamour plates: save and restore full gear sets, and
// save or apply outfit looks without changing combat stats.
import { api } from './api.js';
import { h, clear, fmtNum, toast } from './ui.js';

let busy = false;
let loadoutName = '';
let plateName = '';

async function doAction(btn, path, body, ctx, fallback = 'Done.') {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    const r = await api(path, body);
    toast(r.text || fallback, 'good');
    await ctx.refresh();
  } catch (err) {
    toast(err.message, 'error');
    if (btn) btn.disabled = false;
  } finally {
    busy = false;
  }
}

export async function renderLoadouts(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading loadouts…'));
  let d;
  try { d = await api('/api/loadouts'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);
  draw(root, d, ctx);
}

function draw(root, d, ctx) {
  const nameInput = h('input', {
    type: 'text', placeholder: 'Loadout name', maxlength: '40', value: loadoutName,
    oninput: (e) => { loadoutName = e.target.value; },
  });
  const plateInput = h('input', {
    type: 'text', placeholder: 'Glamour plate name', maxlength: '40', value: plateName,
    oninput: (e) => { plateName = e.target.value; },
  });

  root.append(h('div', { class: 'loadout-page' },
    h('div', { class: 'loadout-head' },
      h('div', {},
        h('h2', {}, 'Loadouts and Glamour Plates'),
        h('p', { class: 'small muted' }, 'Save full gear sets to swap quickly. Glamour plates save your outfit looks and apply them without changing stats.'),
      ),
      h('div', { class: 'loadout-progress' },
        h('div', { class: 'loadout-stat' }, h('b', {}, `${d.loadouts.length} / ${d.maxLoadouts}`), h('span', {}, 'Gear loadouts')),
        h('div', { class: 'loadout-stat' }, h('b', {}, `${d.plates.length} / ${d.maxPlates}`), h('span', {}, 'Glamour plates')),
      ),
    ),
    h('div', { class: 'card loadout-current' },
      h('h3', {}, 'Current outfit'),
      h('div', { class: 'table-wrap' },
        h('table', { class: 'table' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), h('th', {}, 'Equipped gear'), h('th', {}, 'Visible look'))),
          h('tbody', {}, ...d.outfit.map((o) => h('tr', {},
            h('td', {}, o.slotLabel),
            h('td', {}, o.equipped ? o.equipped.name : h('span', { class: 'muted' }, '—')),
            h('td', {}, o.look ? o.look.name : h('span', { class: 'muted' }, o.equipped ? 'Base gear look' : '—')),
          ))),
        ),
      ),
    ),
    h('div', { class: 'loadout-section' },
      h('div', { class: 'kv' }, h('h3', { style: { margin: 0 } }, 'Gear loadouts'), h('span', { class: 'small muted' }, `${d.loadouts.length} / ${d.maxLoadouts} saved`)),
      h('div', { class: 'loadout-save-row' },
        nameInput,
        h('button', {
          class: 'btn gold', disabled: busy,
          onclick: (e) => doAction(e.currentTarget, '/api/loadouts/save', { name: nameInput.value }, ctx, 'Loadout saved.'),
        }, 'Save current gear'),
      ),
      d.loadouts.length
        ? h('div', { class: 'loadout-grid' }, ...d.loadouts.map((l) => h('div', { class: 'card loadout-card' },
          h('div', { class: 'kv' }, h('b', {}, l.name), h('span', { class: 'small muted' }, `${l.slots} pieces · Power ${fmtNum(l.totalPower)}`)),
          h('div', { class: 'loadout-items' }, ...l.items.map((it) => h('div', { class: `loadout-item ${it.available ? '' : 'missing'}` },
            h('span', { class: 'loadout-slot' }, it.slotLabel),
            h('span', { class: 'loadout-item-name' }, it.name),
            h('span', { class: 'small muted' }, `iLvl ${fmtNum(it.power)}`),
          ))),
          h('div', { class: 'btn-row', style: { marginTop: '8px' } },
            h('button', {
              class: 'btn gold sm', disabled: busy,
              onclick: (e) => doAction(e.currentTarget, '/api/loadouts/equip', { id: l.id }, ctx, `Equipped ${l.name}.`),
            }, 'Equip'),
            h('button', {
              class: 'btn danger sm', disabled: busy,
              onclick: async (e) => {
                if (!(await ctx.ask('Delete loadout?', `Delete "${l.name}"? Your gear is not changed.`))) return;
                doAction(e.currentTarget, '/api/loadouts/delete', { id: l.id }, ctx, 'Deleted loadout.');
              },
            }, 'Delete'),
          ),
        )))
        : h('p', { class: 'small muted' }, 'No loadouts saved yet. Equip a gear set, type a name, and save it here.'),
    ),
    h('div', { class: 'loadout-section' },
      h('div', { class: 'kv' }, h('h3', { style: { margin: 0 } }, 'Glamour plates'), h('span', { class: 'small muted' }, `${d.plates.length} / ${d.maxPlates} saved`)),
      h('p', { class: 'small muted', style: { margin: '6px 0' } },
        `Saves the visible look on every slot. Applying a plate changes only looks; stats and equipped gear stay the same. Owned looks: ${fmtNum(d.ownedLooks.length)}.`),
      h('div', { class: 'loadout-save-row' },
        plateInput,
        h('button', {
          class: 'btn gold', disabled: busy,
          onclick: (e) => doAction(e.currentTarget, '/api/loadouts/plate/save', { name: plateInput.value }, ctx, 'Glamour plate saved.'),
        }, 'Save current outfit'),
      ),
      d.plates.length
        ? h('div', { class: 'loadout-grid' }, ...d.plates.map((p) => h('div', { class: `card loadout-card ${p.active ? 'active' : ''}` },
          h('div', { class: 'kv' }, h('b', {}, p.name), h('span', { class: p.active ? 'small green' : 'small muted' }, p.active ? 'Active plate' : `${p.slots} looks`)),
          h('div', { class: 'loadout-items' }, ...p.looks.map((look) => h('div', { class: 'loadout-item' },
            h('span', { class: 'loadout-slot' }, look.slotLabel),
            h('span', { class: 'loadout-item-name' }, look.name),
          ))),
          h('div', { class: 'btn-row', style: { marginTop: '8px' } },
            h('button', {
              class: 'btn gold sm', disabled: busy,
              onclick: (e) => doAction(e.currentTarget, '/api/loadouts/plate/apply', { id: p.id }, ctx, `Applied ${p.name}.`),
            }, p.active ? 'Reapply' : 'Apply'),
            h('button', {
              class: 'btn danger sm', disabled: busy,
              onclick: async (e) => {
                if (!(await ctx.ask('Delete glamour plate?', `Delete "${p.name}"? Your current looks stay as they are.`))) return;
                doAction(e.currentTarget, '/api/loadouts/plate/delete', { id: p.id }, ctx, 'Deleted glamour plate.');
              },
            }, 'Delete'),
          ),
        )))
        : h('p', { class: 'small muted' }, 'No glamour plates saved yet. Set your outfit, name it, and save it here.'),
    ),
  ));
}
