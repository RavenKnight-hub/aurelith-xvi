'use strict';
// Async Postgres port of server/extraction.js. Materia extraction and gear
// breaking: turn fully upgraded gear into gems and materials, or break any
// unequipped gear into crafting materials.
const { get, all, run, getChar, addItem, log, now } = require('./db');
require('./professions'); // registers ore/herb/fish/high-quality/boss material item defs
const seed = require('../seed');
const G = require('./game');
const ENDGAME = require('./endgame');

const UPGRADE_MAX = 200;
const AUGMENT_MAX = ENDGAME.AUGMENT_MAX || 5;
const RARITY = G.RARITY || ['Common', 'Fine', 'Superior', 'Radiant', 'Legendary'];

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function clampTier(t) {
  const n = parseInt(t, 10);
  return Number.isFinite(n) ? Math.max(0, Math.min(9, n)) : 0;
}

function matDef(id) {
  return seed.ITEMS[id] || { id, name: id, kind: 'material' };
}

function matsWithNames(list) {
  return (list || []).map((m) => ({
    id: m.id, name: matDef(m.id).name, qty: Math.max(1, Math.round(Number(m.qty) || 1)),
  }));
}

async function socketsFor(invId, userId) {
  const row = await get('SELECT gems FROM item_sockets WHERE inv_id = $1 AND user_id = $2', [invId, userId]);
  return row ? parse(row.gems, []) : [];
}

function rewardFor(row, def, sockets) {
  const tier = clampTier(def.tier || 0);
  const rarity = Math.max(0, Math.min(4, Number(row.rarity) || 0));
  const upgrade = Number(row.upgrade) || 0;
  const augment = Number(row.augment) || 0;
  const fullUpgrade = upgrade >= UPGRADE_MAX;
  const fullAugment = augment >= AUGMENT_MAX;
  const fullyUpgraded = fullUpgrade || fullAugment;
  const socketCount = Array.isArray(sockets) ? sockets.length : 0;

  const extractMaterials = fullyUpgraded ? [
    { id: `hq_ore_${tier}`, qty: 1 + Math.floor(tier / 4) + (fullUpgrade ? 1 : 0) },
    { id: `boss_mat_${tier}`, qty: 1 },
  ] : [];
  const extractGems = fullyUpgraded
    ? 2 + tier + rarity + (fullUpgrade ? 2 : 0) + (fullAugment ? 2 : 0) + socketCount
    : 0;

  const breakMaterials = [
    { id: `ore_${tier}`, qty: 2 + Math.floor(tier / 2) + rarity + (fullyUpgraded ? 2 : 0) },
    { id: `herb_${tier}`, qty: 1 + Math.floor(tier / 3) + (fullyUpgraded ? 1 : 0) },
  ];
  if (fullyUpgraded) breakMaterials.push({ id: `hq_ore_${tier}`, qty: 1 });

  return {
    fullyUpgraded, fullUpgrade, fullAugment,
    upgrade, augment, tier, rarity,
    extract: { gems: extractGems, materials: matsWithNames(extractMaterials) },
    break: { materials: matsWithNames(breakMaterials) },
  };
}

async function gearView(userId) {
  const rows = await all('SELECT * FROM items WHERE owner = $1 ORDER BY equipped DESC, id', [userId]);
  const out = [];
  for (const row of rows) {
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') continue;
    const sockets = await socketsFor(row.id, userId);
    const reward = rewardFor(row, def, sockets);
    const equipped = !!row.equipped;
    let extractReason = '';
    if (equipped) extractReason = 'Unequip that gear first.';
    else if (!reward.fullyUpgraded) extractReason = `Not fully upgraded. Reach +${UPGRADE_MAX} upgrades or Augment ${AUGMENT_MAX} first.`;
    let breakReason = equipped ? 'Unequip that gear first.' : '';
    out.push({
      id: row.id, itemId: row.item_id, name: G.itemName(row), baseName: def.name,
      slot: def.slot || '', tier: def.tier || 0, rarity: row.rarity || 0,
      rarityName: RARITY[row.rarity || 0] || 'Common', upgrade: reward.upgrade, augment: reward.augment,
      upgradeMax: UPGRADE_MAX, augmentMax: AUGMENT_MAX,
      equipped, power: G.gearPower(row), sockets, socketCount: sockets.length,
      fullyUpgraded: reward.fullyUpgraded, fullUpgrade: reward.fullUpgrade, fullAugment: reward.fullAugment,
      rewards: { extract: reward.extract, break: reward.break },
      canExtract: reward.fullyUpgraded && !equipped, canBreak: !equipped,
      extractReason, breakReason,
    });
  }
  return out.sort((a, b) => Number(b.fullyUpgraded) - Number(a.fullyUpgraded) || Number(b.equipped) - Number(a.equipped) || b.power - a.power);
}

async function materialSummary(userId) {
  const rows = await all('SELECT item_id, SUM(qty) AS qty FROM items WHERE owner = $1 GROUP BY item_id', [userId]);
  const list = [];
  for (const row of rows) {
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'material') continue;
    list.push({ id: row.item_id, name: def.name, qty: row.qty, tier: def.tier ?? 0 });
  }
  return list.sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));
}

async function historyView(userId, limit = 15) {
  const rows = await all('SELECT * FROM extract_history WHERE user_id = $1 ORDER BY id DESC LIMIT $2', [userId, limit]);
  return rows.map((h) => ({
    id: h.id, invId: h.inv_id, itemId: h.item_id, name: h.name, action: h.action,
    gems: h.gems, materials: matsWithNames(parse(h.materials, [])), created: h.created,
  }));
}

async function view(userId, char) {
  if (char === undefined) char = await getChar(userId);
  if (!char) return null;
  const by = parse(char.gems_json, {});
  return {
    rules: {
      upgradeMax: UPGRADE_MAX, augmentMax: AUGMENT_MAX,
      fullyUpgraded: `Fully upgraded means +${UPGRADE_MAX} upgrades or Augment ${AUGMENT_MAX}.`,
      extract: 'Extract fully upgraded gear for gemstones and high-quality materials, plus one boss material.',
      break: 'Break any unequipped gear for crafting materials. Fully upgraded gear gives bonus materials.',
      unequip: 'Unequip gear before you extract or break it.',
    },
    upgrades: { max: UPGRADE_MAX },
    augmentMax: AUGMENT_MAX,
    gems: { total: char.gems || 0, byType: by },
    materials: await materialSummary(userId),
    items: await gearView(userId),
    history: await historyView(userId),
    selected: null,
  };
}

async function applyRewards(userId, materials, gems) {
  let added = {};
  if (gems > 0) added = await G.addGems(userId, gems) || {};
  for (const m of materials) await addItem(userId, m.id, m.qty);
  return added;
}

async function removeGearRow(userId, row) {
  await run('DELETE FROM item_sockets WHERE inv_id = $1 AND user_id = $2', [row.id, userId]);
  await run('DELETE FROM items WHERE id = $1 AND owner = $2', [row.id, userId]);
}

async function extractGear(userId, invIdRaw) {
  const invId = parseInt(invIdRaw, 10);
  const row = Number.isFinite(invId)
    ? await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [invId, userId])
    : null;
  if (!row) return { error: 'Gear not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return { error: 'Only gear can be extracted.' };
  if (row.equipped) return { error: 'Unequip that gear before you extract it.' };
  const sockets = await socketsFor(row.id, userId);
  const reward = rewardFor(row, def, sockets);
  if (!reward.fullyUpgraded) {
    return { error: `That gear is not fully upgraded. Reach +${UPGRADE_MAX} upgrades or Augment ${AUGMENT_MAX} first.` };
  }
  const name = G.itemName(row);
  const materials = reward.extract.materials;
  const gems = reward.extract.gems;
  const addedGems = await applyRewards(userId, materials, gems);
  await removeGearRow(userId, row);
  const info = await run(`INSERT INTO extract_history (user_id, inv_id, item_id, name, action, gems, materials, created)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [userId, row.id, row.item_id, name, 'extract', gems, JSON.stringify(materials), now()]);
  const text = `Extracted ${name} into ${gems} gemstone${gems === 1 ? '' : 's'} and ${materials.map((m) => `${m.qty} x ${m.name}`).join(', ')}.${sockets.length ? ` Socketed gems were recovered as extra gemstones.` : ''}`;
  await log(userId, `Materia extraction: ${name} became ${gems} gemstones and ${materials.map((m) => `${m.qty} x ${m.name}`).join(', ')}.`);
  return {
    ok: true, action: 'extract', invId: row.id, item: { id: row.id, itemId: row.item_id, name },
    gems, addedGems, materials, historyId: Number(info.lastInsertRowid), text,
  };
}

async function breakGear(userId, invIdRaw) {
  const invId = parseInt(invIdRaw, 10);
  const row = Number.isFinite(invId)
    ? await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [invId, userId])
    : null;
  if (!row) return { error: 'Gear not found.' };
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return { error: 'Only gear can be broken down.' };
  if (row.equipped) return { error: 'Unequip that gear before you break it.' };
  const sockets = await socketsFor(row.id, userId);
  const reward = rewardFor(row, def, sockets);
  const name = G.itemName(row);
  const materials = reward.break.materials;
  await applyRewards(userId, materials, 0);
  await removeGearRow(userId, row);
  const info = await run(`INSERT INTO extract_history (user_id, inv_id, item_id, name, action, gems, materials, created)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [userId, row.id, row.item_id, name, 'break', 0, JSON.stringify(materials), now()]);
  const text = `Broke down ${name} into ${materials.map((m) => `${m.qty} x ${m.name}`).join(', ')}.${reward.fullyUpgraded ? ' Fully upgraded gear gave bonus materials.' : ''}`;
  await log(userId, `Gear breaking: ${name} became ${materials.map((m) => `${m.qty} x ${m.name}`).join(', ')}.`);
  return {
    ok: true, action: 'break', invId: row.id, item: { id: row.id, itemId: row.item_id, name },
    gems: 0, addedGems: {}, materials, historyId: Number(info.lastInsertRowid), text,
  };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Extraction route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  app.get('/api/extraction', auth, safe(async (req, res) => {
    res.json(await view(req.userId, await getChar(req.userId)));
  }));
  app.post('/api/extraction/extract', auth, safe(async (req, res) => {
    const r = await extractGear(req.userId, req.body && req.body.invId);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId, await getChar(req.userId)), state: stateFor ? await stateFor(req.userId) : undefined });
  }));
  app.post('/api/extraction/break', auth, safe(async (req, res) => {
    const r = await breakGear(req.userId, req.body && req.body.invId);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId, await getChar(req.userId)), state: stateFor ? await stateFor(req.userId) : undefined });
  }));
}

module.exports = {
  register, UPGRADE_MAX, AUGMENT_MAX, rewardFor, gearView, view, extractGear, breakGear,
};
