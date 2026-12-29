'use strict';
// QoL upgrades and Astral ViP, bought with Credits from approved Gil orders.
const { get, run, transaction, log, now } = require('./db');
const B = require('./boosts');

const PERKS = {
  attack: {
    key: 'attack', name: 'Battle Flow', cost: 100,
    desc: 'Your Attack! button recharges in 1 second instead of 2 seconds.',
  },
  auto: {
    key: 'auto', name: 'Auto Flow', cost: 150,
    desc: 'Auto runs wait 3 seconds between fights instead of 6 seconds.',
  },
};
const PERK_KEYS = Object.keys(PERKS);
const VIP = { name: 'Astral ViP', cost: 600, autos: 50 };
const AUTO_PACK = { name: 'Auto Reserve', cost: 40, autos: 25 };

function parsePerks(raw) {
  let list = [];
  try {
    const parsed = JSON.parse(raw || '[]');
    if (Array.isArray(parsed)) list = parsed;
  } catch { list = []; }
  return list.filter((key) => PERK_KEYS.includes(key));
}

async function state(userId) {
  const row = await get('SELECT vip, vip_since, perks FROM qol_vip WHERE user_id = $1', [userId]);
  const vip = !!(row && Number(row.vip));
  const owned = parsePerks(row && row.perks);
  const perks = {};
  for (const key of PERK_KEYS) perks[key] = vip || owned.includes(key);
  return { vip, vipSince: row && row.vip_since ? Number(row.vip_since) : null, perks };
}

async function savePerks(userId, vip, vipSince, perks) {
  await run(`INSERT INTO qol_vip (user_id, vip, vip_since, perks, updated)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (user_id) DO UPDATE SET
      vip = EXCLUDED.vip,
      vip_since = COALESCE(qol_vip.vip_since, EXCLUDED.vip_since),
      perks = EXCLUDED.perks,
      updated = EXCLUDED.updated`,
  [userId, vip ? 1 : 0, vipSince || null, JSON.stringify(perks), now()]);
}

async function buy(userId, item) {
  return transaction(async () => {
    const char = await get('SELECT credits, boost_meta FROM chars WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!char) return { error: 'No character.' };
    const credits = Number(char.credits) || 0;
    const row = await get('SELECT vip, vip_since, perks FROM qol_vip WHERE user_id = $1', [userId]);
    const vip = !!(row && Number(row.vip));
    const owned = parsePerks(row && row.perks);

    if (PERKS[item]) {
      const def = PERKS[item];
      if (vip) return { error: `${VIP.name} already includes ${def.name}.` };
      if (owned.includes(item)) return { error: `You already own ${def.name}.` };
      if (credits < def.cost) return { error: `You need ${def.cost - credits} more Credits for ${def.name}.` };
      await run('UPDATE chars SET credits = credits - $1 WHERE user_id = $2', [def.cost, userId]);
      await savePerks(userId, false, null, [...owned, item]);
      await log(userId, `${def.name} activated for ${def.cost} Credits.`);
      return { ok: true, item, message: `${def.name} is now active. ${def.desc}`, cost: def.cost };
    }

    if (item === 'vip') {
      if (vip) return { error: `${VIP.name} is already active on your account.` };
      if (credits < VIP.cost) return { error: `You need ${VIP.cost - credits} more Credits for ${VIP.name}.` };
      const meta = B.metaOf({ boost_meta: char.boost_meta });
      const before = meta.autos;
      meta.autos = Math.min(B.MAX_AUTOS, before + VIP.autos);
      const gained = meta.autos - before;
      await run('UPDATE chars SET credits = credits - $1, boost_meta = $2 WHERE user_id = $3',
        [VIP.cost, JSON.stringify(meta), userId]);
      await savePerks(userId, true, now(), PERK_KEYS);
      const autosText = gained > 0 ? ` +${gained} autos added.` : '';
      await log(userId, `${VIP.name} activated for ${VIP.cost} Credits.${autosText}`);
      return {
        ok: true, item, cost: VIP.cost, autos: gained,
        message: `${VIP.name} is now active.${autosText} Battle Flow and Auto Flow are included.`,
      };
    }

    if (item === 'autos') {
      if (credits < AUTO_PACK.cost) return { error: `You need ${AUTO_PACK.cost - credits} more Credits for ${AUTO_PACK.name}.` };
      const meta = B.metaOf({ boost_meta: char.boost_meta });
      if (meta.autos + AUTO_PACK.autos > B.MAX_AUTOS) return { error: `That would pass the maximum of ${B.MAX_AUTOS} autos.` };
      meta.autos += AUTO_PACK.autos;
      await run('UPDATE chars SET credits = credits - $1, boost_meta = $2 WHERE user_id = $3',
        [AUTO_PACK.cost, JSON.stringify(meta), userId]);
      await log(userId, `${AUTO_PACK.name}: +${AUTO_PACK.autos} autos for ${AUTO_PACK.cost} Credits.`);
      return {
        ok: true, item, cost: AUTO_PACK.cost, autos: AUTO_PACK.autos,
        message: `${AUTO_PACK.name} added ${AUTO_PACK.autos} autos. You now have ${meta.autos} autos.`,
      };
    }

    return { error: 'Unknown QoL or ViP package.' };
  });
}

module.exports = { PERKS, PERK_KEYS, VIP, AUTO_PACK, state, buy };
