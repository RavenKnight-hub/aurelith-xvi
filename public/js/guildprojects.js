// Guild Upgrades: shared guild projects that every member helps fund.
import { api } from './api.js';
import { h, clear, bar, fmtNum, toast } from './ui.js';

let busy = false;
const crownsInput = {}; // per project key: typed Crowns

async function load(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading guild upgrades…'));
  let d;
  try { d = await api('/api/guildprojects'); }
  catch (e) { clear(root); root.append(h('p', { class: 'red' }, e.message)); return; }
  clear(root);
  draw(root, d, ctx);
}

async function act(btn, path, body, ctx, fallback) {
  if (busy) return;
  busy = true;
  if (btn) btn.disabled = true;
  try {
    const res = await api(path, body);
    toast(res.text || fallback, 'good');
    if (res.state) ctx.setState(res.state);
    else await load(ctx._root || document.getElementById('panel'), ctx);
  } catch (err) {
    toast(err.message, 'error');
    if (btn) btn.disabled = false;
  } finally {
    busy = false;
  }
}

export async function renderGuildProjects(root, ctx) {
  ctx._root = root;
  await load(root, ctx);
}

function projectCard(p, d, ctx) {
  const maxed = p.maxed;
  const typed = crownsInput[p.key] ?? '';
  const contributeGold = () => {
    const gold = Math.floor(Number(crownsInput[p.key]) || 0);
    if (gold < 1) { toast('Enter how many Crowns to give.', 'error'); return; }
    act(null, '/api/guildprojects/contribute', { key: p.key, gold }, ctx, 'Given.');
  };
  return h('div', { class: 'card gp-card' },
    h('div', { class: 'gp-card-head' },
      h('div', {},
        h('h3', {}, p.name),
        h('span', { class: 'gp-level' }, `Level ${p.level} / ${p.maxLevel}`),
      ),
      p.ready ? h('span', { class: 'gp-badge ready' }, 'Ready to finish')
        : (maxed ? h('span', { class: 'gp-badge max' }, 'Maximum') : null),
    ),
    h('p', { class: 'small muted' }, p.desc),
    h('div', { class: 'gp-bonus' },
      h('span', {}, 'Now: ', h('b', {}, p.bonusText)),
      h('span', { class: 'muted' }, 'Next: ', h('b', {}, p.nextBonusText)),
    ),
    maxed
      ? h('p', { class: 'small gp-done' }, 'This project is complete. All members keep its bonus.')
      : h('div', {},
        h('div', { class: 'gp-progress-row' },
          h('span', { class: 'small' }, 'Project points'),
          h('span', { class: 'small muted' }, `${fmtNum(p.points)} / ${fmtNum(p.need)}`),
        ),
        bar(p.points, p.need, p.ready ? 'exp' : ''),
        h('div', { class: 'small muted gp-remain' }, p.ready
          ? 'All points are in. Press Finish project to raise the level.'
          : `${fmtNum(p.remaining)} points still needed for level ${p.level + 1}.`),
        h('div', { class: 'gp-give' },
          h('label', { class: 'gp-label' }, 'Give Crowns'),
          h('div', { class: 'gp-give-row' },
            h('input', {
              type: 'number', min: '1', max: String(p.remaining), placeholder: 'Crowns',
              value: typed === '' ? '' : String(typed),
              oninput: (e) => { crownsInput[p.key] = e.target.value; },
            }),
            h('button', { class: 'btn gold sm', onclick: contributeGold }, 'Give Crowns'),
          ),
          h('div', { class: 'gp-quick' },
            [100, 500, 1000, p.remaining].filter((v, i, a) => v > 0 && v <= p.remaining && a.indexOf(v) === i).map((v) =>
              h('button', {
                class: 'btn sm', onclick: () => {
                  const amount = Math.min(v, p.remaining);
                  act(null, '/api/guildprojects/contribute', { key: p.key, gold: amount }, ctx, 'Given.');
                },
              }, v === p.remaining ? `Give ${fmtNum(v)} (finish points)` : `Give ${fmtNum(v)}`)),
          ),
        ),
        d.ownedMaterials && d.ownedMaterials.length
          ? h('div', { class: 'gp-give' },
            h('div', { class: 'gp-label' }, 'Give materials'),
            h('div', { class: 'gp-mats' }, ...d.ownedMaterials.slice(0, 12).map((m) =>
              h('div', { class: 'gp-mat' },
                h('span', {}, `${m.name} ×${fmtNum(m.qty)} `, h('span', { class: 'muted' }, `(${fmtNum(m.points)} pts each)`)),
                h('div', { class: 'gp-mat-btns' },
                  h('button', {
                    class: 'btn sm', onclick: (e) => act(e.currentTarget, '/api/guildprojects/contribute', { key: p.key, itemId: m.itemId, qty: 1 }, ctx, 'Given.'),
                  }, 'Give 1'),
                  m.qty >= 5 ? h('button', {
                    class: 'btn sm', onclick: (e) => act(e.currentTarget, '/api/guildprojects/contribute', { key: p.key, itemId: m.itemId, qty: 5 }, ctx, 'Given.'),
                  }, 'Give 5') : null,
                ),
              ))),
          )
          : h('p', { class: 'small muted' }, 'You have no materials to give. Gather materials with the Professions page.'),
        p.ready ? h('div', { class: 'gp-finish' },
          h('button', {
            class: 'btn gold', onclick: (e) => act(e.currentTarget, '/api/guildprojects/complete', { key: p.key }, ctx, 'Project finished.'),
          }, `Finish project: level ${p.level + 1}`),
        ) : null,
      ),
  );
}

function draw(root, d, ctx) {
  if (!d || !d.guild) {
    root.append(h('div', { class: 'gp-page' },
      h('h2', {}, 'Guild Upgrades'),
      h('p', { class: 'small muted' }, 'Guild projects are shared upgrades. Every guild member can give Crowns and materials. Each level gives a small bonus to all members.'),
      h('div', { class: 'card gp-empty' },
        h('h3', {}, 'You are not in a guild'),
        h('p', { class: 'small muted' }, (d && d.message) || 'Join a guild to help with guild projects.'),
        h('button', { class: 'btn gold', onclick: () => ctx.go('guild') }, 'Open Guild page'),
      ),
    ));
    return;
  }
  root.append(h('div', { class: 'gp-page' },
    h('div', { class: 'gp-head' },
      h('div', {},
        h('h2', {}, 'Guild Upgrades'),
        h('p', { class: 'small muted' }, `Guild: ${d.guild.name} [${d.guild.tag}] · Every member gets the bonus from each finished project.`),
      ),
      h('span', { class: 'gp-crowns' }, `Your Crowns: ${fmtNum(d.crowns)}`),
    ),
    h('p', { class: 'small muted' }, 'Give Crowns or materials to fill a project. When the bar is full, any member can press Finish project to raise its level. Each level adds +2%.'),
    h('div', { class: 'gp-grid' }, ...d.projects.map((p) => projectCard(p, d, ctx))),
    d.log && d.log.length ? h('div', { class: 'card gp-log' },
      h('h3', {}, 'Recent project work'),
      ...d.log.map((l) => h('div', { class: 'gp-log-row small' },
        h('span', { class: 'gp-log-who' }, l.username),
        h('span', {}, l.kind === 'finish'
          ? `finished ${l.projectName} (level ${l.amount})`
          : `gave ${l.detail} to ${l.projectName}`),
      )),
    ) : null,
  ));
}
