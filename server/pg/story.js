'use strict';
// Async Postgres port of server/story.js. Story saga state, hooks and titles.
const { get, all, run, getChar, log, now } = require('./db');
const G = require('./game');
const SD = require('../storydata');
const TITLES = require('./titles');

const TOTAL = SD.TOTAL;

function unlockTime(started, chapterNumber) {
  return Number(started || 0) + (Math.max(1, chapterNumber) - 1) * SD.RELEASE_MS;
}

async function view(userId) {
  const char = await getChar(userId);
  if (!char) return null;
  const started = (char.story_started || 0) > 0;
  const done = Math.min(TOTAL, char.story_done || 0);
  const earnedRows = await all('SELECT title, chapter, earned FROM story_titles WHERE user_id = $1 ORDER BY chapter, id', [userId]);
  const titles = earnedRows.map(r => ({
    title: r.title, chapter: r.chapter, earned: r.earned, equipped: char.title === r.title,
    info: TITLES.infoByTitle(r.title),
  }));
  const arcs = SD.ARCS.map(a => ({
    id: a.id, name: a.name, first: a.first, last: a.last,
    done: Math.max(0, Math.min(done, a.last) - a.first + 1),
    complete: done >= a.last,
  }));
  const base = {
    started, total: TOTAL, done, complete: false, releaseMs: SD.RELEASE_MS,
    titles, equippedTitle: char.title || null, arcs, completed: [],
    current: null, next: null,
  };
  if (!started) return base;
  base.completed = SD.CHAPTERS.slice(0, done).map(c => ({
    number: c.number, title: c.title, arc: c.arc, summary: c.summary, titleReward: c.titleReward,
  }));
  const chNum = char.story_chapter || 1;
  const chapter = SD.chapterAt(chNum);
  if (done >= TOTAL || !chapter) {
    base.complete = true;
    return base;
  }
  const t = now();
  const unlockAt = unlockTime(char.story_started, chNum);
  const unlocked = t >= unlockAt;
  const stepIndex = Math.max(0, Math.min(chapter.steps.length - 1, char.story_step || 0));
  const rawStep = chapter.steps[stepIndex];
  const progress = Math.min(rawStep.count, char.story_progress || 0);
  const ready = unlocked && progress >= rawStep.count;
  const steps = chapter.steps.map((s, idx) => ({
    ...s,
    state: idx < stepIndex ? 'done' : idx === stepIndex ? (ready ? 'ready' : 'current') : 'locked',
    progress: idx < stepIndex ? s.count : idx === stepIndex ? progress : 0,
  }));
  base.current = {
    number: chapter.number, arcId: chapter.arcId, arc: chapter.arc, title: chapter.title,
    summary: chapter.summary, areaId: chapter.areaId, areaName: chapter.areaName,
    isArcFinale: chapter.isArcFinale, chapterReward: chapter.chapterReward,
    titleReward: chapter.titleReward, steps, stepIndex,
    step: steps[stepIndex], progress, count: rawStep.count,
    unlocked, ready, unlockAt, lockRemainingMs: Math.max(0, unlockAt - t),
    isLastStep: stepIndex === chapter.steps.length - 1,
  };
  const nextNum = chNum + 1;
  if (nextNum <= TOTAL) {
    const nc = SD.chapterAt(nextNum);
    const nAt = unlockTime(char.story_started, nextNum);
    base.next = { number: nextNum, title: nc.title, unlockAt: nAt, lockRemainingMs: Math.max(0, nAt - t) };
  }
  base.now = t;
  return base;
}

async function begin(userId) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  if ((char.story_started || 0) > 0) return { error: 'You have already started the story.' };
  const t = now();
  await run('UPDATE chars SET story_started = $1, story_chapter = 1, story_step = 0, story_progress = 0, story_done = 0 WHERE user_id = $2', [t, userId]);
  const ch = SD.chapterAt(1);
  await log(userId, `Story begun: Chapter 1 - ${ch.title}. New chapters unlock each week for one year.`);
  return { ok: true, view: await view(userId) };
}

async function addReward(userId, reward) {
  if (!reward) return;
  await run('UPDATE chars SET gold = gold + $1, jade = jade + $2 WHERE user_id = $3',
    [reward.gold || 0, reward.jade || 0, userId]);
  if (reward.exp) {
    const char = await getChar(userId);
    if (char) await G.addExp(char, reward.exp);
  }
  if (reward.gems) await G.addGems(userId, reward.gems);
}

async function advance(userId) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  if (!(char.story_started > 0)) return { error: 'Begin the story first.' };
  const chNum = char.story_chapter || 0;
  const chapter = SD.chapterAt(chNum);
  if (!chapter || (char.story_done || 0) >= TOTAL) return { error: 'You have finished the story.' };
  const unlockAt = unlockTime(char.story_started, chNum);
  if (now() < unlockAt) return { error: `Chapter ${chNum} is not unlocked yet.` };
  const stepIndex = Math.max(0, Math.min(chapter.steps.length - 1, char.story_step || 0));
  const step = chapter.steps[stepIndex];
  if (!step) return { error: 'No story step found.' };
  const progress = Math.min(step.count, char.story_progress || 0);
  if (progress < step.count) {
    const left = step.count - progress;
    return { error: `You still need ${left} more for this story step.` };
  }

  await addReward(userId, step.reward);
  let chapterComplete = false;
  let chapterReward = null;
  let titleEarned = null;

  if (stepIndex + 1 >= chapter.steps.length) {
    chapterComplete = true;
    chapterReward = chapter.chapterReward;
    await addReward(userId, chapterReward);
    if (chapter.titleReward) {
      titleEarned = chapter.titleReward;
      await run('INSERT INTO story_titles (user_id, title, chapter, earned) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, title) DO NOTHING',
        [userId, titleEarned, chNum, now()]);
      await TITLES.grantByName(userId, titleEarned);
      const fresh = await getChar(userId);
      if (fresh && !fresh.title) await run('UPDATE chars SET title = $1 WHERE user_id = $2', [titleEarned, userId]);
    }
    const newDone = Math.min(TOTAL, Math.max(char.story_done || 0, chNum));
    const nextChapterNum = chNum >= TOTAL ? TOTAL + 1 : chNum + 1;
    await run('UPDATE chars SET story_done = $1, story_chapter = $2, story_step = 0, story_progress = 0 WHERE user_id = $3',
      [newDone, nextChapterNum, userId]);
    await log(userId, `Story chapter ${chNum} complete: ${chapter.title}.${titleEarned ? ` Title earned: ${titleEarned}.` : ''}`);
  } else {
    await run('UPDATE chars SET story_step = $1, story_progress = 0 WHERE user_id = $2', [stepIndex + 1, userId]);
  }

  const nextChapter = chapterComplete && chNum + 1 <= TOTAL ? {
    number: chNum + 1, title: SD.chapterAt(chNum + 1).title,
    unlockAt: unlockTime(char.story_started, chNum + 1),
  } : null;

  return {
    ok: true, chapterNumber: chNum, chapterTitle: chapter.title,
    stepReward: step.reward, chapterReward, titleEarned, chapterComplete, nextChapter,
    view: await view(userId),
  };
}

async function onEvent(userId, type, data = {}) {
  const char = await getChar(userId);
  if (!char || !(char.story_started > 0)) return null;
  const chNum = char.story_chapter || 0;
  const chapter = SD.chapterAt(chNum);
  if (!chapter || (char.story_done || 0) >= TOTAL) return null;
  if (now() < unlockTime(char.story_started, chNum)) return null;
  const stepIndex = Math.max(0, Math.min(chapter.steps.length - 1, char.story_step || 0));
  const step = chapter.steps[stepIndex];
  if (!step || step.type !== type) return null;
  if (step.areaId && Number(data.areaId) !== Number(step.areaId)) return null;
  const before = char.story_progress || 0;
  if (before >= step.count) return null;
  const amount = Math.max(1, Number(data.amount) || 1);
  const after = Math.min(step.count, before + amount);
  await run('UPDATE chars SET story_progress = $1 WHERE user_id = $2', [after, userId]);
  const out = {
    chapter: chNum, title: chapter.title, stepIndex,
    objective: step.objective, progress: after, count: step.count,
    ready: after >= step.count,
  };
  if (out.ready) await log(userId, `Story ready: Chapter ${chNum} - ${chapter.title}. ${step.objective} Open the Story page.`);
  return out;
}

async function setTitle(userId, title) {
  title = String(title || '').trim();
  if (!title) return { error: 'Choose a title.' };
  const row = await get('SELECT 1 AS x FROM story_titles WHERE user_id = $1 AND title = $2', [userId, title]);
  if (!row) return { error: 'You have not earned that story title.' };
  const r = await TITLES.equip(userId, title);
  return r.error ? { error: r.error } : { ok: true };
}

module.exports = { TOTAL, RELEASE_MS: SD.RELEASE_MS, view, begin, advance, onEvent, setTitle, unlockTime };
