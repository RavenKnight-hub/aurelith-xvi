// Story page: The Sundered Oath, a year-long weekly story saga.
import { api } from './api.js';
import { h, clear, bar, fmtNum, fmtMoney, toast } from './ui.js';

let storyFlash = '';

function rewardParts(r) {
  if (!r) return '';
  const parts = [];
  if (r.exp) parts.push(`${fmtNum(r.exp)} exp`);
  if (r.gold) parts.push(`${fmtMoney(r.gold)} Crowns`);
  if (r.jade) parts.push(`${fmtNum(r.jade)} Spiritstone`);
  if (r.gems) parts.push(`${fmtNum(r.gems)} gem${r.gems > 1 ? 's' : ''}`);
  return parts.join(', ');
}

function leftText(ms) {
  if (!(ms > 0)) return 'now';
  const totalMin = Math.ceil(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function arcRoadmap(st) {
  return h('div', { class: 'story-arcs' },
    ...(st.arcs || []).map(a => h('div', { class: `story-arc ${a.complete ? 'done' : a.done > 0 ? 'now' : ''}` },
      h('span', { class: 'story-arc-name' }, a.name),
      h('span', { class: 'story-arc-meta' }, `Chapters ${a.first}–${a.last}${a.done > 0 ? ` · ${Math.min(a.done, a.last - a.first + 1)} done` : ''}`),
    )),
  );
}

function titleList(st, ctx) {
  const setTitle = async (title) => {
    try {
      const r = await api('/api/titles/equip', { title });
      ctx.setState(r.state);
      toast(`Title set: ${title}.`, 'good');
    } catch (e) { toast(e.message, 'error'); }
  };
  return h('div', { class: 'card story-titles' },
    h('h3', {}, 'Story Titles'),
    h('div', { class: 'small muted', style: { marginBottom: '6px' } },
      st.equippedTitle ? `Current title: ${st.equippedTitle}` : 'You have no title equipped.'),
    st.titles && st.titles.length
      ? h('div', { class: 'story-title-list' }, ...st.titles.map(t => {
        const info = t.info;
        return h('div', { class: 'story-title-row' },
          h('div', {}, h('b', {
            class: `story-title-name title-name title-r-${info ? info.rarity : 'rare'}${info && info.effect ? ' title-mythic' : ''}`,
            style: info ? `--tc:${info.color};--tc2:${info.color2};color:${info.color}` : null,
          }, t.title),
          h('span', { class: 'tiny muted' }, ` · Chapter ${t.chapter}`)),
          t.equipped
            ? h('span', { class: 'tag gold' }, 'Equipped')
            : h('button', { class: 'btn sm', onclick: () => setTitle(t.title) }, 'Equip'),
        );
      }))
      : h('div', { class: 'small muted' }, 'Earn your first title by finishing Chapter 3.'),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } },
      h('button', { class: 'btn sm gold', onclick: () => ctx.go('titles') }, 'Open Titles page')),
  );
}

function chronicle(st) {
  if (!st.completed || !st.completed.length) return null;
  const items = [...st.completed].reverse().map(c => h('div', { class: 'story-history-item' },
    h('div', { class: 'story-history-head' },
      h('b', {}, `Chapter ${c.number}: ${c.title}`),
      c.titleReward ? h('span', { class: 'tag gold' }, c.titleReward) : null),
    h('div', { class: 'tiny muted' }, c.arc),
    h('div', { class: 'small', style: { marginTop: '3px' } }, c.summary),
  ));
  return h('details', { class: 'card story-chronicle' },
    h('summary', {}, `Story so far (${fmtNum(st.completed.length)} chapter${st.completed.length === 1 ? '' : 's'})`),
    h('div', { class: 'story-history-list' }, ...items),
  );
}

export function renderStory(root, ctx) {
  clear(root);
  const st = ctx.user.story || {};
  const page = h('div', { class: 'story-page' });
  const head = h('div', { class: 'story-head' },
    h('h2', {}, 'Story'),
    h('span', { class: 'tag gold' }, 'The Sundered Oath'),
    st.started ? h('span', { class: 'tag' }, `${fmtNum(st.done)} / ${fmtNum(st.total)} chapters`) : null,
  );
  page.append(head);
  if (storyFlash) page.append(h('div', { class: 'story-flash' }, storyFlash));

  const start = async () => {
    try {
      const r = await api('/api/story/start', {});
      ctx.setState(r.state);
      toast('The story begins. Chapter 1 is open.', 'good');
    } catch (e) { toast(e.message, 'error'); }
  };

  if (!st.started) {
    page.append(
      h('div', { class: 'card story-hero' },
        h('div', { class: 'story-kicker' }, 'A year-long original saga'),
        h('h3', { class: 'story-title' }, 'The Sundered Oath'),
        h('p', { class: 'story-summary' },
          'A burning star falls on Green Meadows and chooses you to carry the Dawnheart. Far away, the Iron Dominion marches under a hollow emperor, and a masked choir called the Duskbound hunts the shards of the fallen star.'),
        h('p', { class: 'story-summary' },
          'Travel across all 18 lands of Aurelith XVI: Echoes of the Astral Tide with Mirelle, Corin, Sylas and Ysolde. Forge the Dawnblade, storm Shadowed Keep, cross the Astral Gate, and face Nihrym, the Unmaking Star.'),
        h('div', { class: 'story-facts' },
          h('div', {}, h('b', {}, `${fmtNum(st.total)} chapters`), ' · 4 story steps each'),
          h('div', {}, h('b', {}, 'One chapter every week'), ' · the finale unlocks after 52 weeks'),
          h('div', {}, h('b', {}, '10 titles'), ' · Crowns, experience, Spiritstone and gems'),
        ),
        h('div', { class: 'btn-row', style: { marginTop: '10px' } },
          h('button', { class: 'btn gold', onclick: start }, 'Begin Story')),
      ),
      h('div', { class: 'card story-arcs-card' }, h('h3', {}, 'The Nine Arcs'), arcRoadmap(st)),
    );
    root.append(page);
    return;
  }

  if (st.complete) {
    page.append(
      h('div', { class: 'card story-hero' },
        h('div', { class: 'story-kicker' }, 'Story complete'),
        h('h3', { class: 'story-title' }, 'A new dawn over Aurelith XVI: Echoes of the Astral Tide'),
        h('p', { class: 'story-summary' },
          'Nihrym is sealed, the Dawnheart shines, and the friends who walked beside you return home as heroes. You are the Starward Legend.'),
        h('div', { class: 'small muted' }, `Chapters completed: ${fmtNum(st.done)} of ${fmtNum(st.total)}. You can still equip any story title you earned.`),
      ),
    );
  } else if (st.current) {
    const c = st.current;
    const adv = async () => {
      try {
        const r = await api('/api/story/advance', {});
        const bits = [rewardParts(r.stepReward)];
        if (r.chapterReward) bits.push(rewardParts(r.chapterReward));
        const rewardText = bits.filter(Boolean).join(', ');
        if (r.chapterComplete) {
          storyFlash = `Chapter ${r.chapterNumber} complete: ${r.chapterTitle}.${r.titleEarned ? ` Title earned: ${r.titleEarned}.` : ''}${rewardText ? ` Rewards: ${rewardText}.` : ''}`;
          toast(`Chapter ${r.chapterNumber} complete.${r.titleEarned ? ` You earned the title ${r.titleEarned}.` : ''}`, 'good');
        } else {
          storyFlash = `Step complete. You receive ${rewardText}.`;
          toast('Story step complete.', 'good');
        }
        ctx.setState(r.state);
        storyFlash = '';
      } catch (e) { toast(e.message, 'error'); }
    };

    const chapterCard = h('div', { class: 'card story-chapter' },
      h('div', { class: 'story-kicker' }, `Chapter ${fmtNum(c.number)} of ${fmtNum(st.total)} · ${c.arc}`),
      h('h3', { class: 'story-title' }, c.title),
      h('div', { class: 'story-meta' },
        h('span', { class: 'tag' }, c.areaName),
        c.isArcFinale ? h('span', { class: 'tag gold' }, 'Arc Finale') : null,
        c.titleReward ? h('span', { class: 'tag gold' }, `Title: ${c.titleReward}`) : null,
      ),
      h('p', { class: 'story-summary' }, c.summary),
      h('div', { class: 'small muted', style: { marginTop: '4px' } },
        `Chapter reward: ${rewardParts(c.chapterReward)}${c.titleReward ? ` · Title: ${c.titleReward}` : ''}`),
    );

    if (!c.unlocked) {
      chapterCard.append(
        h('div', { class: 'story-lock' },
          h('b', {}, 'This chapter is not open yet.'),
          h('div', { class: 'small' }, `Unlocks in ${leftText(c.lockRemainingMs)}. One chapter opens each week.`),
          st.next ? h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, `Later: Chapter ${st.next.number} — ${st.next.title}`) : null,
        ),
      );
      page.append(chapterCard);
    } else {
      page.append(chapterCard);
      const stepsBox = h('div', { class: 'story-steps' });
      for (const s of c.steps) {
        const isNow = s.index === c.stepIndex;
        const status = s.state === 'done' ? 'Done' : s.state === 'ready' ? 'Ready' : s.state === 'current' ? 'In progress' : 'Later';
        const step = h('div', { class: `card story-step ${s.state}` },
          h('div', { class: 'story-step-head' },
            h('span', { class: 'story-step-n' }, `Step ${s.index + 1}`),
            h('span', { class: `tag ${s.state === 'done' ? 'green' : s.state === 'ready' ? 'gold' : ''}` }, status),
          ),
          h('div', { class: 'story-beat' }, s.beat),
          h('div', { class: 'story-objective' }, s.objective),
          h('div', { class: 'tiny muted' }, `Reward: ${rewardParts(s.reward)}`),
          isNow ? h('div', { style: { marginTop: '8px' } },
            h('div', { class: 'bar-label' }, h('span', {}, `Progress`), h('span', {}, `${fmtNum(s.progress)} / ${fmtNum(s.count)}`)),
            bar(s.progress, s.count, 'exp'),
            s.state === 'ready'
              ? h('div', { class: 'btn-row', style: { marginTop: '8px' } },
                h('button', { class: 'btn gold', onclick: adv }, c.isLastStep ? 'Complete Chapter' : 'Complete Step'))
              : null,
          ) : null,
        );
        stepsBox.append(step);
      }
      page.append(stepsBox);
    }
  }

  if (st.titles || st.equippedTitle) page.append(titleList(st, ctx));
  const chron = chronicle(st);
  if (chron) page.append(chron);
  root.append(page);
}
