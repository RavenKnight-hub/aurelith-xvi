// Pet Battles: solo turn-based duels against wild NPC pets using collected pets.
import { api } from './api.js';
import { h, clear, toast, fmtNum, bar, timeLeft } from './ui.js';

let busy = false;
let lastResult = null;

async function act(root, ctx, path, body, opts = {}) {
  if (busy) return;
  busy = true;
  try {
    const res = await api(path, body);
    if (opts.clearResult) lastResult = null;
    if (res.finished && res.result) lastResult = res.result;
    const tone = res.finished ? (res.won ? 'good' : 'info') : 'info';
    toast(res.text || 'Done.', tone);
    if (res.view) draw(root, res.view, ctx);
    if (res.state) ctx.setState(res.state);
  } catch (err) {
    toast(err.message, 'error');
    try { draw(root, await api('/api/petbattles'), ctx); } catch { /* ignore */ }
  } finally {
    busy = false;
  }
}

export async function renderPetBattles(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading pet battles…'));
  let data;
  try { data = await api('/api/petbattles'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  draw(root, data, ctx);
}

function resultBanner(result) {
  if (!result) return null;
  return h('div', { class: `panel pb-result ${result.won ? 'won' : 'lost'}` },
    h('h3', {}, result.won ? 'Duel won' : 'Duel lost'),
    h('div', { class: 'small' },
      `${result.won ? 'You beat' : 'You lost to'} the wild ${result.opponent} in ${fmtNum(result.rounds)} round${result.rounds === 1 ? '' : 's'}. ${result.rewardText || ''}`),
  );
}

function drawDuel(root, data, ctx) {
  const d = data.duel;
  const canSpecial = !busy && d.specialCd <= 0;
  const logRows = (d.log || []).map((l) => h('div', { class: `pb-log-row ${l.kind}` }, l.text));
  const logBox = h('div', { class: 'pb-log' }, ...logRows);
  requestAnimationFrame(() => { logBox.scrollTop = logBox.scrollHeight; });

  return h('div', { class: 'panel pb-duel' },
    h('div', { class: 'pb-versus' },
      h('div', { class: 'pb-side' },
        h('div', { class: 'pb-side-head' },
          h('b', {}, d.pet.name),
          h('span', { class: 'tag gold' }, `Level ${fmtNum(d.pet.level)}`),
        ),
        h('div', { class: 'small muted' }, `Your pet · Attack ${fmtNum(d.pet.atk)}`),
        h('div', { class: 'pb-hp-label' }, h('span', {}, 'Health'), h('b', {}, `${fmtNum(d.pet.hp)} / ${fmtNum(d.pet.maxHp)}`)),
        bar(d.pet.hp, d.pet.maxHp, 'hp'),
        h('div', { class: 'tiny muted' }, d.guard ? 'Guarding: the next hit will be halved.' : 'Not guarding.'),
      ),
      h('div', { class: 'pb-side' },
        h('div', { class: 'pb-side-head' },
          h('b', {}, `Wild ${d.enemy.name}`),
          h('span', { class: 'tag' }, `Level ${fmtNum(d.enemy.level)}`),
        ),
        h('div', { class: 'small muted' }, `Wild NPC pet · Attack ${fmtNum(d.enemy.atk)}`),
        h('div', { class: 'pb-hp-label' }, h('span', {}, 'Health'), h('b', {}, `${fmtNum(d.enemy.hp)} / ${fmtNum(d.enemy.maxHp)}`)),
        bar(d.enemy.hp, d.enemy.maxHp, 'hp'),
        h('div', { class: 'tiny muted' }, d.enemy.effectText || 'A wild pet with no special trick.'),
      ),
    ),
    h('div', { class: 'pb-round-line' }, h('span', { class: 'muted small' }, `Round ${fmtNum(d.rounds + 1)}`)),
    logBox,
    h('div', { class: 'pb-actions' },
      h('button', { class: 'btn gold', disabled: busy, onclick: () => act(root, ctx, '/api/petbattles/move', { move: 'attack' }) },
        busy ? 'Working…' : 'Attack'),
      h('button', { class: 'btn', disabled: busy, title: 'Halve the next hit and recover a little health.', onclick: () => act(root, ctx, '/api/petbattles/move', { move: 'guard' }) },
        'Guard'),
      h('button', {
        class: 'btn', disabled: !canSpecial,
        title: d.pet.special.desc,
        onclick: () => act(root, ctx, '/api/petbattles/move', { move: 'special' }),
      }, d.specialCd > 0 ? `Special: ${d.pet.special.name} (${d.specialCd})` : `Special: ${d.pet.special.name}`),
      h('button', { class: 'btn danger', disabled: busy, onclick: async () => {
        lastResult = null;
        await act(root, ctx, '/api/petbattles/forfeit', {});
      } }, 'Forfeit'),
    ),
    h('p', { class: 'small muted', style: { marginTop: '6px' } },
      `${d.pet.special.name}: ${d.pet.special.desc} Cooldown: ${d.specialCdMax} turns.`),
  );
}

function draw(root, data, ctx) {
  clear(root);
  const s = data.stats;
  const header = h('div', { class: 'pb-head' },
    h('div', {},
      h('h2', {}, 'Pet Battles'),
      h('p', { class: 'small muted' }, 'Duel wild NPC pets with the pets you collected. These fights are solo only. Wins train your active pet and pay Crowns up to a daily limit.'),
    ),
    h('div', { class: 'pb-summary' },
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Wins'), h('b', {}, fmtNum(s.wins))),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Losses'), h('b', {}, fmtNum(s.losses))),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Streak'), h('b', {}, fmtNum(s.streak))),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Best streak'), h('b', {}, fmtNum(s.bestStreak))),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Crown wins today'), h('b', {}, `${fmtNum(s.rewardedToday)} / ${fmtNum(s.dailyCap)}`)),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Daily reset'), h('b', {}, timeLeft(data.resetsAt - Date.now()))),
    ),
  );

  const duelBox = data.duel
    ? drawDuel(root, data, ctx)
    : h('div', { class: 'panel' },
      h('h3', {}, 'Pick a pet for a duel'),
      data.pets.length
        ? h('div', { class: 'pb-pets' }, ...data.pets.map((p) => h('div', { class: `pb-pet ${p.active ? 'is-active' : ''}` },
          h('div', { class: 'pb-pet-head' },
            h('b', {}, p.name),
            h('span', { class: 'tag' }, `Level ${fmtNum(p.level)}`),
          ),
          h('div', { class: 'small muted' }, p.effectText || ''),
          h('div', { class: 'tiny muted' }, p.active ? 'Active pet · gains the duel exp' : 'Not your active pet · no pet exp from duels'),
          h('div', { class: 'pb-pet-bar' }, bar(p.exp, p.need, 'exp')),
          h('div', { class: 'btn-row', style: { marginTop: '6px' } },
            h('button', { class: 'btn gold sm', disabled: busy, onclick: () => act(root, ctx, '/api/petbattles/start', { petKey: p.key }, { clearResult: true }) },
              busy ? 'Starting…' : 'Start duel'),
          ),
        )))
        : h('p', { class: 'small muted' }, 'You have no pets yet. Open the Pets page to buy or collect one first.'),
    );

  const rules = h('p', { class: 'small muted' },
    `Attack deals normal damage. Guard halves the next hit and recovers ${data.rules.guardHealPct}% health. Special deals big damage and has a ${data.rules.specialCooldown}-turn cooldown. `
    + `Every third round the wild pet surges for extra damage. A win pays Crowns for your first ${data.rules.dailyWinCap} rewarded wins each day, and your active pet gains exp. A loss or forfeit gives no reward; a forfeit counts as a loss on your record only.`);

  const history = data.history.length
    ? h('div', { class: 'panel', style: { marginTop: '10px' } },
      h('h3', {}, 'Recent duels'),
      h('div', { class: 'pb-history' }, ...data.history.map((r) => h('div', { class: 'pb-history-row' },
        h('span', { class: r.won ? 'pb-win' : 'pb-loss' }, r.result === 'win' ? 'Win' : (r.result === 'forfeit' ? 'Forfeit' : 'Loss')),
        h('span', { class: 'muted small' }, `vs wild ${r.opponent} · ${fmtNum(r.rounds)} round${r.rounds === 1 ? '' : 's'}${r.rewardGold ? ` · +${fmtNum(r.rewardGold)} Crowns` : ''}`),
      ))),
    )
    : null;

  root.append(h('div', { class: 'pb-page' },
    header,
    resultBanner(lastResult),
    duelBox,
    rules,
    history,
  ));
}
