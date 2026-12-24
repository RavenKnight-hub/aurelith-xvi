'use strict';
/**
 * The quest ladder is generated, not stored. Each number from 1 to 700,000
 * gives the same quest every time, so the database only keeps the player's
 * accepted quest, its progress and the number of quests done.
 */
const { MOBS } = require('./seed');

const TOTAL = 700000;
const COLLECT_CHANCE = 0.6;

const MATERIALS = ['Golem', 'Spiritstone', 'Crimson', 'Iron', 'Frost', 'Ember', 'Shadow', 'Silver', 'Bone', 'Rune'];
const NOUNS = ['Scrolls', 'Shards', 'Fangs', 'Tomes', 'Sigils', 'Feathers', 'Ore', 'Pelts', 'Crystals', 'Runes'];

// The target grows by one every five quests. Quest 831 needs 171 of its task.
const countFor = (n) => 5 + Math.floor(n / 5);

function itemFor(n) {
  const material = MATERIALS[n % MATERIALS.length];
  const noun = NOUNS[(n * 7 + Math.floor(n / 10)) % NOUNS.length];
  return `${material} ${noun}`;
}

function rewardFor(n, count, mob) {
  const scale = 1 + n / 5000;
  return {
    gold: Math.round((150 + count * 45) * (1 + mob.level / 9) * scale),
    exp: Math.round((70 + count * 30) * (1 + mob.level / 8) * scale),
    jade: Math.min(400, 2 + Math.floor(n / 40)),
    gems: Math.min(30, Math.floor(n / 500)),
  };
}

function questAt(n) {
  n = Math.floor(Number(n) || 0);
  if (n < 1 || n > TOTAL) return null;
  const mob = MOBS[(n - 1) % MOBS.length];
  const type = n % 2 === 0 ? 'collect' : 'battle';
  const count = countFor(n);
  const item = type === 'collect' ? itemFor(n) : null;
  const quest = {
    id: n, type, mob: mob.id, mobName: mob.name, mobLevel: mob.level,
    count, item, reward: rewardFor(n, count, mob),
  };
  quest.text = type === 'collect'
    ? `Collect ${count.toLocaleString('en-GB')} ${item} from ${mob.name}`
    : `Win ${count.toLocaleString('en-GB')} battles against ${mob.name}`;
  return quest;
}

module.exports = { TOTAL, COLLECT_CHANCE, countFor, questAt };
