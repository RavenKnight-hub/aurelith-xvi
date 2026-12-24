// Exploration Zone: a large elemental zone with temporary lost actions,
// elemental levels and boss trains. Runs never hurt real character health.
import { api } from './api.js';
import { h, clear, bar, fmtNum, toast } from './ui.js';

let busy = false;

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

function elementBadge(label, element) {
  return h('span', { class: `explore-el explore-el-${element || 'earth'}` }, label);
}

function resultLines(lines) {
  if (!lines || !lines.length) return null;
  return h('div', { class: 'explore-result' }, ...lines.map((line) => h('p', {}, line)));
}

export async function renderExploration(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading the Deep Zone…'));
  let d;
  try { d = await api('/api/exploration'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);
  draw(root, d, ctx);
}

function draw(root, d, ctx) {
  const run = d.run;
  const canEnter = ctx.user.level >= d.zone.minLevel && !run;

  root.append(h('div', { class: 'explore-page' },
    h('div', { class: 'explore-head' },
      h('div', {},
        h('h2', {}, d.zone.name),
        h('p', { class: 'small muted' }, d.zone.desc),
      ),
      h('div', { class: 'explore-progress' },
        h('div', { class: 'explore-stat' }, h('b', {}, fmtNum(d.progress.bestStage)), h('span', {}, 'Best stage')),
        h('div', { class: 'explore-stat' }, h('b', {}, fmtNum(d.progress.bestBosses)), h('span', {}, 'Bosses beaten')),
        h('div', { class: 'explore-stat' }, h('b', {}, fmtNum(d.progress.clears)), h('span', {}, 'Zone clears')),
      ),
    ),
    h('div', { class: 'explore-zone-card card' },
      h('div', { class: 'kv' }, h('b', {}, 'Zone rules'), h('span', { class: 'small muted' }, `Minimum level ${d.zone.minLevel} · ${d.maxActions} lost action slots`)),
      h('ul', { class: 'explore-rules' }, ...d.zone.rules.map((rule) => h('li', {}, rule))),
    ),
    run ? activeRunView(d, run, ctx) : idleView(d, ctx, canEnter),
    h('h3', { class: 'explore-section-title' }, 'Zone stages'),
    h('div', { class: 'explore-stages' }, ...d.stages.map((stage) => {
      const active = run && run.status === 'active' && run.stageIndex === stage.index;
      return h('div', { class: `explore-stage-card card ${active ? 'active' : ''}` },
        h('div', { class: 'explore-stage-top' },
          h('b', {}, `${stage.index + 1}. ${stage.name}`),
          elementBadge(stage.elementLabel, stage.element),
        ),
        h('div', { class: 'tiny muted', style: { margin: '3px 0 6px' } }, `Level ${stage.minLevel}+ · ${stage.desc}`),
        h('div', { class: 'explore-train' }, ...stage.bosses.map((b, i) => h('span', { class: 'explore-train-node', title: `${b.name} (${b.elementLabel})` }, `${i + 1}. ${b.name}`))),
      );
    })),
    h('h3', { class: 'explore-section-title' }, 'Lost actions'),
    actionsView(d, run, ctx),
    run && run.log && run.log.length
      ? h('div', { class: 'card explore-log-card' },
        h('div', { class: 'explore-section-title', style: { marginTop: 0 } }, 'Run log'),
        h('div', { class: 'explore-log' }, ...run.log.slice().reverse().map((line) => h('p', {}, line))),
      )
      : null,
  ));
}

function idleView(d, ctx, canEnter) {
  return h('div', { class: 'card explore-idle' },
    h('div', { class: 'kv' },
      h('b', {}, 'Ready to enter?'),
      h('span', { class: 'small muted' }, `Character level ${ctx.user.level} / ${d.zone.minLevel} needed`),
    ),
    h('p', { class: 'small muted', style: { marginTop: '6px' } },
      'Enter to start a run. Choose temporary lost actions, raise elemental levels by defeating bosses, and break each three-boss train. A failed run ends safely.'),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } },
      h('button', {
        class: 'btn gold', disabled: busy || !canEnter,
        onclick: (e) => doAction(e.currentTarget, '/api/exploration/enter', {}, ctx, 'Entered the Deep Zone.'),
      }, canEnter ? 'Enter the Deep Zone' : (ctx.user.level < d.zone.minLevel ? `Needs level ${d.zone.minLevel}` : 'Run in progress')),
    ),
  );
}

function activeRunView(d, run, ctx) {
  const boss = run.boss;
  const stage = run.stage;
  const active = run.status === 'active';
  return h('div', { class: 'explore-run' },
    h('div', { class: 'card explore-run-card' },
      h('div', { class: 'kv' },
        h('div', {}, h('b', {}, stage ? `${stage.index + 1}. ${stage.name}` : 'Deep Zone'),
          ' ', stage ? elementBadge(stage.elementLabel, stage.element) : null),
        h('span', { class: 'small muted' }, `Stage ${run.stageIndex + 1} / ${run.stageCount} · Boss ${run.bossIndex + 1} / ${stage ? stage.bossCount : '?'} · ${run.bossesDefeated} defeated`),
      ),
      h('div', { class: 'bar-label', style: { marginTop: '8px' } }, h('span', {}, 'Run health'), h('span', {}, `${fmtNum(run.hp)} / ${fmtNum(run.maxHp)}`)),
      bar(run.hp, run.maxHp, 'hp'),
      h('div', { class: 'explore-train' }, ...(stage ? stage.bosses.map((b, i) => {
        const state = i < run.bossIndex ? 'done' : i === run.bossIndex ? 'now' : 'next';
        return h('span', { class: `explore-train-node ${state}` }, `${i + 1}. ${b.name}`);
      }) : [])),
      active && boss ? h('div', { class: 'explore-boss' },
        h('div', { class: 'kv' },
          h('div', {}, h('b', { class: 'explore-boss-name' }, boss.name), ' ', elementBadge(boss.elementLabel, boss.element)),
          h('span', { class: 'small muted' }, `Level ${boss.level} · ${fmtNum(boss.hp)} / ${fmtNum(boss.maxHp)} HP`),
        ),
        bar(boss.hp, boss.maxHp, 'boss'),
        h('div', { class: 'tiny muted', style: { marginTop: '5px' } },
          `Reward: ${fmtNum(boss.rewardGold)} Crowns, ${fmtNum(boss.rewardExp)} exp${boss.rewardGems ? `, ${boss.rewardGems} gem${boss.rewardGems === 1 ? '' : 's'}` : ''}.`,
          run.nextBoss ? ` Next: ${run.nextBoss.name}.` : run.nextStage ? ` Next stage: ${run.nextStage.name}.` : ' Final boss of the zone!'),
        h('div', { class: 'btn-row', style: { marginTop: '8px' } },
          h('button', {
            class: 'btn gold', disabled: busy,
            onclick: (e) => doAction(e.currentTarget, '/api/exploration/advance', {}, ctx, 'You strike the boss.'),
          }, 'Fight boss'),
          h('button', {
            class: 'btn', disabled: busy,
            onclick: async (e) => {
              if (!(await ctx.ask('Leave the Deep Zone?', 'Your run health and temporary lost actions will end. You keep rewards already won.'))) return;
              doAction(e.currentTarget, '/api/exploration/leave', {}, ctx, 'You leave the Deep Zone.');
            },
          }, 'Leave zone'),
        ),
      ) : h('div', { class: 'explore-ended' },
        h('p', {}, run.status === 'cleared'
          ? 'You cleared every stage of the Deep Zone! Enter again for a fresh run.'
          : run.status === 'abandoned'
            ? 'You left the Deep Zone. Enter again for a fresh run.'
            : 'Your run ended safely. Enter again for a fresh run.'),
        h('div', { class: 'btn-row' },
          h('button', {
            class: 'btn gold', disabled: busy || ctx.user.level < d.zone.minLevel,
            onclick: (e) => doAction(e.currentTarget, '/api/exploration/enter', {}, ctx, 'Entered the Deep Zone.'),
          }, 'Enter again'),
        ),
      ),
    ),
    h('div', { class: 'explore-levels card' },
      h('div', { class: 'explore-section-title', style: { marginTop: 0 } }, 'Elemental levels'),
      h('p', { class: 'tiny muted' }, 'Each boss victory raises its element level by 1. Higher levels add damage against zone bosses.'),
      h('div', { class: 'explore-level-grid' }, ...run.levels.map((l) => (
        h('div', { class: `explore-level explore-el-${l.element}` },
          h('span', {}, l.label), h('b', {}, `Lv ${l.level}`),
        )
      ))),
    ),
  );
}

function actionsView(d, run, ctx) {
  const equipped = new Set((run && run.equipped) || []);
  const learned = new Set((run && run.learned) || []);
  return h('div', { class: 'explore-actions' },
    run && run.status === 'active'
      ? h('div', { class: 'card explore-equipped-card' },
        h('div', { class: 'small muted' }, `Equipped lost actions (${equipped.size} / ${d.maxActions})`),
        h('div', { class: 'explore-slots' },
          ...Array.from({ length: d.maxActions }, (_, i) => {
            const act = run.equippedActions[i];
            return h('div', { class: `explore-slot ${act ? '' : 'empty'}` },
              act ? h('span', {}, act.name) : h('span', { class: 'muted' }, `Slot ${i + 1} empty`),
            );
          }),
        ),
      )
      : null,
    h('div', { class: 'explore-action-grid' }, ...d.actions.map((a) => {
      const isLearned = learned.has(a.id);
      const isEquipped = equipped.has(a.id);
      return h('div', { class: `card explore-action-card ${isEquipped ? 'equipped' : ''} ${!a.unlocked ? 'locked' : ''}` },
        h('div', { class: 'kv' },
          h('b', {}, a.name),
          elementBadge(a.elementLabel, a.element),
        ),
        h('p', { class: 'small muted', style: { margin: '5px 0 6px' } }, a.desc),
        h('div', { class: 'tiny muted', style: { marginBottom: '6px' } },
          `Needs ${a.elementLabel} level ${a.req}`, isLearned ? ' · Learned this run' : '', isEquipped ? ' · Equipped' : ''),
        h('div', { class: 'btn-row' },
          !isLearned
            ? h('button', {
              class: 'btn gold sm', disabled: busy || !run || run.status !== 'active' || !a.unlocked,
              onclick: (e) => doAction(e.currentTarget, '/api/exploration/action', { actionId: a.id }, ctx, `Learned ${a.name}.`),
            }, !a.unlocked ? 'Locked' : 'Learn')
            : h('button', {
              class: 'btn sm', disabled: busy || !run || run.status !== 'active',
              onclick: (e) => doAction(e.currentTarget, '/api/exploration/equip', { actionId: a.id }, ctx, isEquipped ? 'Unequipped.' : 'Equipped.'),
            }, isEquipped ? 'Unequip' : 'Equip'),
        ),
      );
    })),
  );
}
