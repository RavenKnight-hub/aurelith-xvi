'use strict';
// Class meters (job gauges). Each class has its own named meter. It charges
// from wins, dungeon rooms, FATE attacks and raid attacks. At 100 the player
// can release it for a short class-specific effect.
const { db, getChar, now } = require('./db');

const MAX = 100;
const FIGHTS = 5;

const ARCH = {
  tank: { key: 'tank', release: 'Bulwark', desc: 'Take 25% less damage for 5 fights.', dmg: 0, taken: 25, crit: 0, healPct: 0, instantHeal: 0 },
  healer: { key: 'healer', release: 'Benediction', desc: 'Restore 30% health now, then heal 25% more for 5 fights.', dmg: 0, taken: 0, crit: 0, healPct: 25, instantHeal: 30 },
  melee: { key: 'melee', release: 'Overdrive', desc: 'Deal 30% more damage for 5 fights.', dmg: 30, taken: 0, crit: 0, healPct: 0, instantHeal: 0 },
  ranged: { key: 'ranged', release: 'Barrage', desc: 'Deal 25% more damage and gain 15% critical hit rate for 5 fights.', dmg: 25, taken: 0, crit: 15, healPct: 0, instantHeal: 0 },
  caster: { key: 'caster', release: 'Flare', desc: 'Deal 35% more damage for 5 fights.', dmg: 35, taken: 0, crit: 0, healPct: 0, instantHeal: 0 },
};

const CLASS_GAUGE = {
  Gladiator: ['Oath', 'tank'], Marauder: ['Beast', 'tank'], Paladin: ['Oath', 'tank'],
  Warrior: ['Beast', 'tank'], 'Dark Knight': ['Blood', 'tank'], Gunbreaker: ['Powder', 'tank'],
  Conjurer: ['Lilies', 'healer'], 'White Mage': ['Lilies', 'healer'], Scholar: ['Aetherflow', 'healer'],
  Astrologian: ['Cards', 'healer'], Sage: ['Addersgall', 'healer'],
  Pugilist: ['Chakra', 'melee'], Monk: ['Chakra', 'melee'], Lancer: ['Firstmind', 'melee'],
  Dragoon: ['Firstmind', 'melee'], Rogue: ['Ninki', 'melee'], Ninja: ['Ninki', 'melee'],
  Samurai: ['Kenki', 'melee'], Reaper: ['Soul', 'melee'], Viper: ['Serpent', 'melee'],
  Archer: ['Repertoire', 'ranged'], Bard: ['Repertoire', 'ranged'], Machinist: ['Heat', 'ranged'], Dancer: ['Esprit', 'ranged'],
  Thaumaturge: ['Umbral', 'caster'], Arcanist: ['Aether', 'caster'], 'Black Mage': ['Polyglot', 'caster'],
  Summoner: ['Trance', 'caster'], 'Red Mage': ['Balance', 'caster'], Pictomancer: ['Palette', 'caster'],
  Necromancer: ['Soul', 'caster'],
};

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function forClass(clsName) {
  const [gaugeName, archKey] = CLASS_GAUGE[clsName] || ['Focus', 'melee'];
  const arch = ARCH[archKey];
  return { gaugeName, arch: archKey, release: arch.release, desc: arch.desc };
}

function buffOf(char) {
  if (!char) return null;
  const b = parse(char.gauge_buff, null);
  return b && b.fights > 0 ? b : null;
}

function info(clsName, char) {
  const d = forClass(clsName);
  const buff = buffOf(char);
  return {
    ...d,
    value: Math.max(0, Math.min(MAX, Number(char && char.gauge) || 0)),
    max: MAX,
    ready: (Number(char && char.gauge) || 0) >= MAX,
    active: buff ? { key: buff.key, release: buff.release, fights: buff.fights, desc: buff.desc } : null,
  };
}

function gain(userId, amount) {
  if (!userId || !(amount > 0)) return 0;
  const chr = getChar(userId);
  if (!chr) return 0;
  const next = Math.min(MAX, (Number(chr.gauge) || 0) + amount);
  if (next !== (Number(chr.gauge) || 0)) db.prepare('UPDATE chars SET gauge = ? WHERE user_id = ?').run(next, userId);
  return next;
}

function consumeFight(userId) {
  const chr = getChar(userId);
  if (!chr) return false;
  const buff = buffOf(chr);
  if (!buff) return false;
  const fights = buff.fights - 1;
  if (fights <= 0) {
    db.prepare("UPDATE chars SET gauge_buff = '{}' WHERE user_id = ?").run(userId);
    return true;
  }
  buff.fights = fights;
  db.prepare('UPDATE chars SET gauge_buff = ? WHERE user_id = ?').run(JSON.stringify(buff), userId);
  return false;
}

function release(userId) {
  const chr = getChar(userId);
  if (!chr) return { error: 'No character.' };
  if ((Number(chr.gauge) || 0) < MAX) return { error: `Your ${forClass(chr.class).gaugeName} meter is not full yet.` };
  const d = forClass(chr.class);
  const arch = ARCH[d.arch];
  const buff = {
    key: arch.key, release: arch.release, desc: arch.desc, fights: FIGHTS,
    dmg: arch.dmg, taken: arch.taken, crit: arch.crit, healPct: arch.healPct,
  };
  db.prepare("UPDATE chars SET gauge = 0, gauge_buff = ? WHERE user_id = ?").run(JSON.stringify(buff), userId);
  let healed = 0;
  if (arch.instantHeal) {
    const G = require('./game');
    const stats = G.statsFor(getChar(userId));
    const cur = getChar(userId);
    const want = Math.round(stats.health * arch.instantHeal / 100);
    healed = Math.max(0, Math.min(stats.health, cur.health_now + want) - cur.health_now);
    if (healed > 0) db.prepare('UPDATE chars SET health_now = ?, hp_at = ? WHERE user_id = ?').run(cur.health_now + healed, now(), userId);
  }
  return {
    ok: true, release: arch.release, desc: arch.desc, healed,
    text: `You release ${arch.release}! ${arch.desc}${healed ? ` You recover ${healed} health now.` : ''}`,
  };
}

module.exports = { MAX, FIGHTS, ARCH, CLASS_GAUGE, forClass, buffOf, info, gain, consumeFight, release };
