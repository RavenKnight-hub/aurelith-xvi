// Professions: gathering and crafting side jobs. These are not classes.
import { api } from './api.js';
import { h, clear, bar, fmtNum, toast, timeLeft } from './ui.js';

let tab = 'gather';
let busy = false;
const picks = {}; // per crafter: { slot, tier }

const TIER_LABEL = (t) => `Tier ${t + 1}`;

async function action(btn, path, body, ctx, fallback = 'Done.') {
  if (busy) return;
  busy = true;
  btn.disabled = true;
  try {
    const r = await api(path, body);
    toast(r.text || fallback, 'good');
    await ctx.refresh();
  } catch (err) {
    toast(err.message, 'error');
    btn.disabled = false;
  }
  busy = false;
}

export async function renderProfessions(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading professions…'));
  let d;
  try { d = await api('/api/professions'); } catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);

  const tabs = h('div', { class: 'tabs' },
    h('button', { class: tab === 'gather' ? 'on' : '', onclick: () => { tab = 'gather'; ctx.refresh(); } }, 'Gathering'),
    h('button', { class: tab === 'craft' ? 'on' : '', onclick: () => { tab = 'craft'; ctx.refresh(); } }, 'Crafting'),
  );

  root.append(h('div', {},
    h('h2', {}, 'Professions'),
    h('p', { class: 'small muted' }, 'Gathering and crafting are side professions. Any character can train all of them. They are not classes and do not appear at registration.'),
    tabs,
    tab === 'gather' ? gatherTab(d, ctx) : craftTab(d, ctx),
  ));
}

function gatherTab(d, ctx) {
  const gpLeft = d.gp;
  return h('div', {},
    h('div', { class: 'card', style: { maxWidth: '700px' } },
      h('div', { class: 'kv' }, h('b', {}, 'Gathering points'), h('span', {}, `${fmtNum(d.gp)} / ${fmtNum(d.gpMax)} · +1 every second`)),
      bar(d.gp, d.gpMax, 'exp'),
      h('p', { class: 'small muted', style: { marginTop: '6px' } },
        `At character level ${fmtNum(d.charLevel)} you gather Tier ${d.tier + 1} materials. Higher character levels unlock a new tier every 30 levels (up to Tier 10). Each gather costs ${d.gpCost} GP.`),
      h('p', { class: 'small muted' },
        'High-quality gathers give a High-Quality material. Use one High-Quality material in a craft to force a high-quality result. Timed nodes open for 10 minutes in each 20-minute cycle and always give a High-Quality material.'),
    ),
    h('div', { class: 'prof-grid' }, ...d.gatherers.map(g => {
      const timed = g.timed || {};
      const timedLeft = timed.active
        ? `Open · closes in ${timeLeft(Math.max(0, (timed.endsAt || 0) - Date.now()))}`
        : `Closed · opens in ${timeLeft(Math.max(0, (timed.startsAt || 0) - Date.now()))}`;
      const timedDisabled = busy || !timed.active || timed.claimed || gpLeft < (d.timedGpCost || 20);
      return h('div', { class: 'card prof-card' },
        h('h3', {}, g.name),
        h('p', { class: 'small muted' }, g.desc),
        h('div', { class: 'kv' }, h('span', {}, 'Profession level'), h('b', {}, `${g.level}${g.level >= g.max ? ' (max)' : ''}`)),
        bar(g.exp, g.need, 'exp'),
        h('div', { class: 'tiny muted', style: { marginBottom: '6px' } }, g.level >= g.max ? 'Maximum level.' : `${fmtNum(g.exp)} / ${fmtNum(g.need)} exp`),
        h('div', { class: 'small' }, 'Current material: ', h('b', {}, g.matName), h('span', { class: 'muted' }, ` (you hold ${fmtNum(g.have)})`)),
        h('div', { class: 'tiny muted' }, `High-quality gather chance: ${Math.round((g.hqChance || 0) * 100)}% · High-Quality held: ${fmtNum(g.hqHave)} / ${fmtNum(g.have + g.hqHave)}`),
        h('div', { class: 'small' }, 'High-Quality material: ', h('b', {}, g.hqMatName), h('span', { class: 'muted' }, ` (you hold ${fmtNum(g.hqHave)})`)),
        h('div', { class: 'btn-row', style: { marginTop: '8px' } },
          h('button', {
            class: 'btn gold', disabled: busy || gpLeft < d.gpCost,
            onclick: (e) => action(e.currentTarget, '/api/professions/gather', { prof: g.key }, ctx, 'Gathered.'),
          }, `Gather (${d.gpCost} GP)`),
          gpLeft < d.gpCost ? h('span', { class: 'small red' }, 'Not enough GP. Wait a few seconds.') : null,
        ),
        h('div', { class: 'card', style: { marginTop: '10px', borderColor: timed.active ? '#c8a44a' : '#2a2a2a' } },
          h('div', { class: 'kv' }, h('b', {}, `Timed node: ${timed.name || 'Timed node'}`),
            h('span', { class: timed.active ? 'small green' : 'small muted' }, timedLeft)),
          h('div', { class: 'tiny muted', style: { marginTop: '4px' } },
            `Gather once per window for 3 x ${g.matName} and 1 x ${timed.hqName || g.hqMatName}. Costs ${d.timedGpCost || 20} GP.`),
          h('div', { class: 'btn-row', style: { marginTop: '6px' } },
            h('button', {
              class: 'btn gold sm', disabled: timedDisabled,
              onclick: (e) => action(e.currentTarget, '/api/professions/timed', { prof: g.key }, ctx, 'Gathered from the timed node.'),
            }, timed.claimed ? 'Gathered this window' : `Gather timed node (${d.timedGpCost || 20} GP)`),
            !timed.active ? h('span', { class: 'small muted' }, 'Not open now.') : null,
            timed.active && timed.claimed ? h('span', { class: 'small muted' }, 'Next window opens after reset.') : null,
            timed.active && !timed.claimed && gpLeft < (d.timedGpCost || 20) ? h('span', { class: 'small red' }, 'Not enough GP.') : null,
          ),
        ),
      );
    })),
  );
}

function needsRow(needs) {
  return h('div', { class: 'small', style: { margin: '4px 0' } }, 'Needs: ',
    needs.map((n, i) => h('span', {},
      i ? ', ' : '',
      h('span', { class: n.have >= n.need ? 'green' : 'red' }, `${fmtNum(n.have)} / ${fmtNum(n.need)} ${n.name}`),
    )),
  );
}

function hqHave(hqNeeds) {
  return (hqNeeds || []).reduce((sum, option) => sum + Math.max(0, Number(option.have) || 0), 0);
}

function hqRow(hqNeeds, label = 'HQ material') {
  if (!hqNeeds || !hqNeeds.length) return null;
  return h('div', { class: 'small', style: { margin: '4px 0' } }, `${label}: `,
    hqNeeds.map((option, i) => h('span', {},
      i ? ' or ' : '',
      h('span', { class: option.have >= 1 ? 'green' : 'red' }, `${fmtNum(option.have)} ${option.name}`),
    )),
    h('span', { class: 'muted' }, ' (use 1 to force high quality)'),
  );
}

function craftTab(d, ctx) {
  return h('div', {},
    h('p', { class: 'small muted' }, `Crafting makes gear for your class (${d.className}) or healing draughts. Higher profession levels unlock higher tiers. High-quality results are Fine gear or stronger potions. Boss-forged recipes use area boss materials and High-Quality materials to make Legendary gear.`),
    ...d.crafters.map(c => {
      const isAlch = c.key === 'alchemist';
      const head = h('div', {},
        h('h3', {}, c.name),
        h('p', { class: 'small muted' }, c.desc),
        h('div', { class: 'kv' }, h('span', {}, 'Profession level'), h('b', {}, `${c.level}${c.level >= c.max ? ' (max)' : ''}`)),
        bar(c.exp, c.need, 'exp'),
        h('div', { class: 'tiny muted', style: { marginBottom: '8px' } }, c.level >= c.max ? 'Maximum level.' : `${fmtNum(c.exp)} / ${fmtNum(c.need)} exp`),
      );
      if (isAlch) {
        return h('div', { class: 'card', style: { maxWidth: '700px', marginBottom: '10px' } },
          head,
          ...c.recipes.map(r => {
            const locked = c.level < r.req;
            const short = r.needs.some(n => n.have < n.need);
            const hqOk = hqHave(r.hqNeeds) >= 1;
            return h('div', { class: 'df-row' },
              h('div', {},
                h('b', {}, r.name),
                h('div', { class: 'tiny muted' }, `Needs Alchemist level ${r.req} · High-quality chance ${Math.round((r.hqChance || 0) * 100)}% · HQ result: ${r.hqName || 'stronger draught'}`),
                needsRow(r.needs),
                hqRow(r.hqNeeds, 'HQ herb or fish'),
              ),
              h('div', {},
                h('div', { class: 'btn-row' },
                  h('button', {
                    class: 'btn gold sm', disabled: busy || locked || short,
                    onclick: (e) => action(e.currentTarget, '/api/professions/craft', { prof: 'alchemist', potion: r.potion }, ctx, 'Crafted.'),
                  }, 'Craft'),
                  h('button', {
                    class: 'btn sm', disabled: busy || locked || short || !hqOk, title: hqOk ? '' : 'No High-Quality herb or fish of this tier.',
                    onclick: (e) => action(e.currentTarget, '/api/professions/craft', { prof: 'alchemist', potion: r.potion, hq: true }, ctx, 'Crafted.'),
                  }, 'Craft HQ'),
                ),
                locked ? h('div', { class: 'tiny red' }, `Needs level ${r.req}`)
                  : !hqOk ? h('div', { class: 'tiny muted' }, 'Gather a High-Quality herb or fish to force HQ.') : null,
              ),
            );
          }),
        );
      }
      // Gear crafter: pick a slot and a tier.
      const slots = c.slots;
      if (!picks[c.key] || !slots.includes(picks[c.key].slot)) {
        const maxTier = Math.min(9, Math.floor((c.level - 1) / 10));
        picks[c.key] = { slot: slots[0], tier: Math.max(0, maxTier) };
      }
      const pick = picks[c.key];
      const slotRecipes = c.recipes.filter(r => r.slot === pick.slot);
      const tiers = [...new Set(slotRecipes.map(r => r.tier))].sort((a, b) => a - b);
      const recipe = slotRecipes.find(r => r.tier === pick.tier) || slotRecipes[0];
      pick.tier = recipe.tier;
      const locked = c.level < recipe.req;
      const levelShort = d.charLevel < recipe.levelReq;
      const matShort = recipe.needs.some(n => n.have < n.need);
      const hqOk = hqHave(recipe.hqNeeds) >= 1;
      const bossRecipe = (c.bossRecipes || []).find(r => r.slot === recipe.slot && r.tier === recipe.tier);
      const bossLocked = bossRecipe ? c.level < bossRecipe.req : false;
      const bossLevelShort = bossRecipe ? d.charLevel < bossRecipe.levelReq : false;
      const bossMatShort = bossRecipe ? bossRecipe.needs.some(n => n.have < n.need) : false;
      const bossHqOk = bossRecipe ? hqHave(bossRecipe.hqNeeds) >= 1 : false;
      const slotSel = h('select', {
        onchange: (e) => { picks[c.key].slot = e.target.value; ctx.refresh(); },
      }, ...slots.map(s => h('option', { value: s, selected: s === pick.slot }, c.recipes.find(r => r.slot === s)?.name.replace(/^.*? ([A-Za-z]+) \(.*$/, '$1') || s)));
      const tierSel = h('select', {
        onchange: (e) => { picks[c.key].tier = Number(e.target.value); ctx.refresh(); },
      }, ...tiers.map(t => {
        const r = slotRecipes.find(x => x.tier === t);
        const tName = r.name.split(' ')[0];
        return h('option', { value: String(t), selected: t === pick.tier }, `${TIER_LABEL(t)} · ${tName} (prof lvl ${r.req}, char lvl ${r.levelReq})`);
      }));
      return h('div', { class: 'card', style: { maxWidth: '700px', marginBottom: '10px' } },
        head,
        h('div', { class: 'btn-row', style: { marginBottom: '8px' } }, slotSel, tierSel),
        h('div', { class: 'df-row' },
          h('div', {},
            h('b', {}, recipe.name),
            h('div', { class: 'tiny muted' }, `Needs ${c.name} level ${recipe.req} and character level ${recipe.levelReq} · High-quality chance ${Math.round((recipe.hqChance || 0) * 100)}%`),
            needsRow(recipe.needs),
            hqRow(recipe.hqNeeds, 'HQ material'),
          ),
          h('div', {},
            h('div', { class: 'btn-row' },
              h('button', {
                class: 'btn gold sm', disabled: busy || locked || levelShort || matShort,
                onclick: (e) => action(e.currentTarget, '/api/professions/craft', { prof: c.key, slot: recipe.slot, tier: recipe.tier }, ctx, 'Crafted.'),
              }, 'Craft'),
              h('button', {
                class: 'btn sm', disabled: busy || locked || levelShort || matShort || !hqOk, title: hqOk ? '' : 'No High-Quality material of this tier.',
                onclick: (e) => action(e.currentTarget, '/api/professions/craft', { prof: c.key, slot: recipe.slot, tier: recipe.tier, hq: true }, ctx, 'Crafted.'),
              }, 'Craft HQ'),
            ),
            locked ? h('div', { class: 'tiny red' }, `Needs ${c.name} level ${recipe.req}`)
              : levelShort ? h('div', { class: 'tiny red' }, `Needs character level ${recipe.levelReq}`)
                : !hqOk ? h('div', { class: 'tiny muted' }, 'Gather a High-Quality material or use a timed node to force HQ.') : null,
          ),
        ),
        bossRecipe ? h('div', { class: 'df-row', style: { borderTop: '1px solid #2a2a2a', paddingTop: '8px' } },
          h('div', {},
            h('b', { class: 'gold' }, bossRecipe.name),
            h('span', { class: 'wp-badge gold', style: { marginLeft: '6px' } }, 'Legendary'),
            h('div', { class: 'tiny muted' }, `Needs ${c.name} level ${bossRecipe.req} and character level ${bossRecipe.levelReq} · Always Legendary rarity (2x base power) · Uses 1 High-Quality material`),
            needsRow(bossRecipe.needs),
            hqRow(bossRecipe.hqNeeds, 'HQ material'),
          ),
          h('div', {},
            h('button', {
              class: 'btn gold sm', disabled: busy || bossLocked || bossLevelShort || bossMatShort || !bossHqOk,
              onclick: (e) => action(e.currentTarget, '/api/professions/craft', { prof: c.key, slot: bossRecipe.slot, tier: bossRecipe.tier, boss: true }, ctx, 'Boss-forged gear created.'),
            }, 'Forge Legendary'),
            bossLocked ? h('div', { class: 'tiny red' }, `Needs ${c.name} level ${bossRecipe.req}`)
              : bossLevelShort ? h('div', { class: 'tiny red' }, `Needs character level ${bossRecipe.levelReq}`)
                : !bossHqOk ? h('div', { class: 'tiny muted' }, 'Needs 1 High-Quality material of this tier.')
                  : bossMatShort ? h('div', { class: 'tiny red' }, 'Needs the area boss material and standard materials.') : null,
          ),
        ) : null,
      );
    }),
  );
}
