'use strict';
// Async Postgres port of server/loadouts.js: gear loadouts and glamour plates.
const { get, all, run, transaction, getChar, log, now, seed } = require('./db');
const G = require('./game');

const MAX_LOADOUTS = 10;
const MAX_PLATES = 10;
const MAX_NAME = 40;

const SLOT_LABEL = {
  weapon: 'Weapon', shield: 'Shield', helmet: 'Helm', body: 'Plate', gauntlets: 'Gauntlets',
  legs: 'Greaves', boots: 'Boots', cape: 'Cape', ring: 'Ring', amulet: 'Amulet', bracelet: 'Bracelet', earring: 'Earring',
};
const SLOTS = Object.keys(SLOT_LABEL);

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function cleanName(value) {
  return String(value ?? '').trim().slice(0, MAX_NAME);
}

async function syncWardrobe(userId) {
  const rows = await all('SELECT DISTINCT item_id FROM items WHERE owner = $1', [userId]);
  for (const row of rows) {
    const def = seed.ITEMS[row.item_id];
    if (def && def.kind === 'gear') {
      await run(`INSERT INTO user_wardrobe (user_id, item_id, unlocked) VALUES ($1, $2, $3)
        ON CONFLICT (user_id, item_id) DO NOTHING`, [userId, row.item_id, now()]);
    }
  }
}

async function lookFor(userId, slot) {
  const row = await get('SELECT item_id FROM wardrobe_looks WHERE user_id = $1 AND slot = $2', [userId, slot]);
  if (!row) return null;
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return null;
  return { itemId: row.item_id, name: def.name };
}

async function gearSnapshot(userId) {
  const rows = await all('SELECT * FROM items WHERE owner = $1 AND equipped = 1 ORDER BY id', [userId]);
  const out = [];
  for (const row of rows) {
    const def = seed.ITEMS[row.item_id];
    if (!def || def.kind !== 'gear') continue;
    out.push({
      invId: row.id,
      itemId: row.item_id,
      slot: def.slot,
      rarity: row.rarity || 0,
      upgrade: row.upgrade || 0,
      augment: row.augment || 0,
    });
  }
  return out;
}

async function enrichGearEntries(entries, userId) {
  const out = [];
  for (const e of entries) {
    const def = seed.ITEMS[e.itemId];
    if (!def) continue;
    const owned = await get('SELECT id FROM items WHERE id = $1 AND owner = $2', [e.invId, userId]);
    const fallback = owned ? owned : await get(
      'SELECT id FROM items WHERE owner = $1 AND item_id = $2 AND rarity = $3 AND upgrade = $4 AND equipped = 0 LIMIT 1',
      [userId, e.itemId, e.rarity || 0, e.upgrade || 0],
    );
    out.push({
      ...e,
      slotLabel: SLOT_LABEL[e.slot] || e.slot,
      name: G.itemName({ item_id: e.itemId, rarity: e.rarity || 0, upgrade: e.upgrade || 0, augment: e.augment || 0 }),
      baseName: def.name,
      rarityName: G.RARITY[e.rarity || 0] || 'Common',
      power: G.gearPower({ item_id: e.itemId, rarity: e.rarity || 0, upgrade: e.upgrade || 0, augment: e.augment || 0 }),
      available: !!fallback,
    });
  }
  return out.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
}

async function viewLoadout(row, userId) {
  const entries = await enrichGearEntries(parse(row.gear_json, []), userId);
  return {
    id: row.id,
    name: row.name,
    items: entries,
    slots: entries.length,
    totalPower: entries.reduce((sum, e) => sum + (e.power || 0), 0),
    created: row.created,
    updated: row.updated,
  };
}

function viewPlate(row, userId, activeId) {
  const raw = parse(row.looks_json, []);
  const looks = [];
  for (const l of raw) {
    const def = seed.ITEMS[l.itemId];
    if (!def) continue;
    looks.push({
      slot: l.slot,
      slotLabel: SLOT_LABEL[l.slot] || l.slot,
      itemId: l.itemId,
      name: def.name,
    });
  }
  looks.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  return {
    id: row.id,
    name: row.name,
    looks,
    slots: looks.length,
    active: activeId === row.id,
    created: row.created,
    updated: row.updated,
  };
}

async function currentOutfit(userId) {
  const equipped = await all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [userId]);
  const bySlot = new Map();
  for (const row of equipped) {
    const def = seed.ITEMS[row.item_id];
    if (def && def.kind === 'gear') bySlot.set(def.slot, row);
  }
  const out = [];
  for (const slot of SLOTS) {
    const row = bySlot.get(slot) || null;
    const def = row ? seed.ITEMS[row.item_id] : null;
    const look = await lookFor(userId, slot);
    out.push({
      slot,
      slotLabel: SLOT_LABEL[slot],
      equipped: row ? {
        invId: row.id, itemId: row.item_id, name: G.itemName(row), baseName: def.name,
        rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0,
        power: G.gearPower(row),
      } : null,
      look: look ? { itemId: look.itemId, name: look.name } : null,
      visibleName: look ? look.name : (row ? def.name : '—'),
    });
  }
  return out;
}

async function view(userId, char) {
  if (char === undefined) char = await getChar(userId);
  if (!char) return null;
  await syncWardrobe(userId);
  const loadoutRows = await all('SELECT * FROM loadout_sets WHERE user_id = $1 ORDER BY updated DESC, id DESC', [userId]);
  const loadouts = [];
  for (const row of loadoutRows) loadouts.push(await viewLoadout(row, userId));
  const activeRow = await get('SELECT plate_id FROM glamour_plate_active WHERE user_id = $1', [userId]);
  const activeId = activeRow ? activeRow.plate_id : null;
  const plateRows = await all('SELECT * FROM glamour_plate_sets WHERE user_id = $1 ORDER BY updated DESC, id DESC', [userId]);
  const plates = plateRows.map((row) => viewPlate(row, userId, activeId));
  const outfit = await currentOutfit(userId);
  const ownedLooks = (await all('SELECT item_id FROM user_wardrobe WHERE user_id = $1', [userId]))
    .map((r) => seed.ITEMS[r.item_id])
    .filter((def) => def && def.kind === 'gear')
    .map((def) => ({ itemId: def.id, name: def.name, slot: def.slot, slotLabel: SLOT_LABEL[def.slot] || def.slot, cls: def.cls || null }))
    .sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot) || a.name.localeCompare(b.name));
  return {
    ok: true,
    loadouts,
    plates,
    activePlateId: activeId,
    outfit,
    currentLooks: outfit.filter((o) => o.look).map((o) => ({ slot: o.slot, slotLabel: o.slotLabel, itemId: o.look.itemId, name: o.look.name })),
    ownedLooks,
    slots: SLOTS.map((slot) => ({ key: slot, label: SLOT_LABEL[slot] })),
    maxLoadouts: MAX_LOADOUTS,
    maxPlates: MAX_PLATES,
    charClass: char.class,
    charLevel: char.level,
  };
}

async function saveLoadout(userId, rawName) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const name = cleanName(rawName);
  if (!name) return { error: 'Give the loadout a name.' };
  const snap = await gearSnapshot(userId);
  if (!snap.length) return { error: 'Equip some gear before you save a loadout.' };
  const existing = await get('SELECT * FROM loadout_sets WHERE user_id = $1 AND name = $2', [userId, name]);
  if (!existing) {
    const count = (await get('SELECT COUNT(*)::int AS n FROM loadout_sets WHERE user_id = $1', [userId])).n;
    if (count >= MAX_LOADOUTS) return { error: `You can save ${MAX_LOADOUTS} loadouts. Delete one first.` };
  }
  const t = now();
  if (existing) {
    await run('UPDATE loadout_sets SET gear_json = $1, updated = $2 WHERE id = $3', [JSON.stringify(snap), t, existing.id]);
  } else {
    await run('INSERT INTO loadout_sets (user_id, name, gear_json, created, updated) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [userId, name, JSON.stringify(snap), t, t]);
  }
  return {
    ok: true,
    name,
    slots: snap.length,
    text: existing ? `Updated loadout "${name}" with ${snap.length} gear pieces.` : `Saved loadout "${name}" with ${snap.length} gear pieces.`,
  };
}

async function equipLoadout(userId, id) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const loadout = await get('SELECT * FROM loadout_sets WHERE id = $1 AND user_id = $2', [parseInt(id, 10), userId]);
  if (!loadout) return { error: 'That loadout does not exist.' };
  const entries = parse(loadout.gear_json, []);
  const targetSlots = new Set(entries.map((e) => e.slot));
  const chosen = [];
  const skipped = [];
  for (const entry of entries) {
    const def = seed.ITEMS[entry.itemId];
    let row = await get('SELECT * FROM items WHERE id = $1 AND owner = $2', [entry.invId, userId]);
    if (!row) {
      row = await get(
        'SELECT * FROM items WHERE owner = $1 AND item_id = $2 AND rarity = $3 AND upgrade = $4 ORDER BY id LIMIT 1',
        [userId, entry.itemId, entry.rarity || 0, entry.upgrade || 0],
      );
    }
    if (!def || def.kind !== 'gear' || !row) { skipped.push(entry.itemId); continue; }
    if (def.slot !== entry.slot) { skipped.push(entry.itemId); continue; }
    if (def.cls && def.cls !== char.class) { skipped.push(def.name); continue; }
    if (char.level < def.reqLevel) { skipped.push(def.name); continue; }
    chosen.push({ row, def });
  }
  if (!chosen.length) return { error: 'None of that loadout\'s gear is available. Check your inventory and level.' };
  await transaction(async () => {
    const equippedRows = await all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [userId]);
    for (const row of equippedRows) {
      const def = seed.ITEMS[row.item_id];
      if (def && def.kind === 'gear' && targetSlots.has(def.slot)) {
        await run('UPDATE items SET equipped = 0 WHERE id = $1', [row.id]);
      }
    }
    for (const { row } of chosen) await run('UPDATE items SET equipped = 1 WHERE id = $1 AND owner = $2', [row.id, userId]);
  });
  await log(userId, `Equipped loadout "${loadout.name}".`);
  return {
    ok: true,
    name: loadout.name,
    equipped: chosen.length,
    skipped: skipped.length,
    text: `Equipped loadout "${loadout.name}" (${chosen.length} gear piece${chosen.length === 1 ? '' : 's'}).${skipped.length ? ` Skipped ${skipped.length} unavailable item${skipped.length === 1 ? '' : 's'}.` : ''}`,
  };
}

async function deleteLoadout(userId, id) {
  const info = await run('DELETE FROM loadout_sets WHERE id = $1 AND user_id = $2', [parseInt(id, 10), userId]);
  if (!info.changes) return { error: 'That loadout does not exist.' };
  return { ok: true, text: 'Deleted the loadout.' };
}

async function visibleOutfitSnapshot(userId) {
  await syncWardrobe(userId);
  const char = await getChar(userId);
  const equipped = await all('SELECT * FROM items WHERE owner = $1 AND equipped = 1', [userId]);
  const bySlot = new Map();
  for (const row of equipped) {
    const def = seed.ITEMS[row.item_id];
    if (def && def.kind === 'gear' && (!def.cls || def.cls === char.class)) bySlot.set(def.slot, row);
  }
  const snap = [];
  for (const slot of SLOTS) {
    const look = await lookFor(userId, slot);
    if (look) {
      snap.push({ slot, itemId: look.itemId });
      continue;
    }
    const row = bySlot.get(slot);
    if (row) snap.push({ slot, itemId: row.item_id });
  }
  return snap;
}

async function savePlate(userId, rawName) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const name = cleanName(rawName);
  if (!name) return { error: 'Give the glamour plate a name.' };
  const snap = await visibleOutfitSnapshot(userId);
  if (!snap.length) return { error: 'Equip or collect some gear looks before you save a glamour plate.' };
  const existing = await get('SELECT * FROM glamour_plate_sets WHERE user_id = $1 AND name = $2', [userId, name]);
  if (!existing) {
    const count = (await get('SELECT COUNT(*)::int AS n FROM glamour_plate_sets WHERE user_id = $1', [userId])).n;
    if (count >= MAX_PLATES) return { error: `You can save ${MAX_PLATES} glamour plates. Delete one first.` };
  }
  const t = now();
  if (existing) {
    await run('UPDATE glamour_plate_sets SET looks_json = $1, updated = $2 WHERE id = $3', [JSON.stringify(snap), t, existing.id]);
  } else {
    await run('INSERT INTO glamour_plate_sets (user_id, name, looks_json, created, updated) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [userId, name, JSON.stringify(snap), t, t]);
  }
  return {
    ok: true,
    name,
    slots: snap.length,
    text: existing ? `Updated glamour plate "${name}" with ${snap.length} looks.` : `Saved glamour plate "${name}" with ${snap.length} looks.`,
  };
}

async function applyPlate(userId, id) {
  const char = await getChar(userId);
  if (!char) return { error: 'No character.' };
  const plate = await get('SELECT * FROM glamour_plate_sets WHERE id = $1 AND user_id = $2', [parseInt(id, 10), userId]);
  if (!plate) return { error: 'That glamour plate does not exist.' };
  await syncWardrobe(userId);
  const wanted = parse(plate.looks_json, []);
  const bySlot = new Map();
  for (const look of wanted) {
    const def = seed.ITEMS[look.itemId];
    if (!def || def.kind !== 'gear' || def.slot !== look.slot) continue;
    if (def.cls && def.cls !== char.class) continue;
    const unlocked = await get('SELECT 1 AS x FROM user_wardrobe WHERE user_id = $1 AND item_id = $2', [userId, look.itemId]);
    if (!unlocked) continue;
    bySlot.set(look.slot, look.itemId);
  }
  let applied = 0;
  await transaction(async () => {
    for (const slot of SLOTS) {
      if (bySlot.has(slot)) {
        const itemId = bySlot.get(slot);
        await run(`INSERT INTO wardrobe_looks (user_id, slot, item_id, updated) VALUES ($1, $2, $3, $4)
          ON CONFLICT (user_id, slot) DO UPDATE SET item_id = excluded.item_id, updated = excluded.updated`,
        [userId, slot, itemId, now()]);
        applied++;
      } else {
        await run('DELETE FROM wardrobe_looks WHERE user_id = $1 AND slot = $2', [userId, slot]);
      }
    }
    await run(`INSERT INTO glamour_plate_active (user_id, plate_id, updated) VALUES ($1, $2, $3)
      ON CONFLICT (user_id) DO UPDATE SET plate_id = excluded.plate_id, updated = excluded.updated`,
    [userId, plate.id, now()]);
  });
  await log(userId, `Applied glamour plate "${plate.name}".`);
  return {
    ok: true,
    name: plate.name,
    applied,
    text: `Applied glamour plate "${plate.name}" to ${applied} slot${applied === 1 ? '' : 's'}. Stats do not change.`,
  };
}

async function deletePlate(userId, id) {
  const plate = await get('SELECT * FROM glamour_plate_sets WHERE id = $1 AND user_id = $2', [parseInt(id, 10), userId]);
  if (!plate) return { error: 'That glamour plate does not exist.' };
  await transaction(async () => {
    await run('DELETE FROM glamour_plate_sets WHERE id = $1 AND user_id = $2', [plate.id, userId]);
    await run('DELETE FROM glamour_plate_active WHERE user_id = $1 AND plate_id = $2', [userId, plate.id]);
  });
  return { ok: true, text: `Deleted glamour plate "${plate.name}".` };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Loadout route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  const send = async (res, userId, result) => {
    if (result.error) return bad(res, result.error);
    res.json({ ...result, view: await view(userId), state: await stateFor(userId) });
  };

  app.get('/api/loadouts', auth, safe(async (req, res) => res.json(await view(req.userId))));
  app.post('/api/loadouts/save', auth, safe(async (req, res) => send(res, req.userId, await saveLoadout(req.userId, req.body.name))));
  app.post('/api/loadouts/equip', auth, safe(async (req, res) => {
    const r = await equipLoadout(req.userId, req.body.id);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: await stateFor(req.userId) });
  }));
  app.post('/api/loadouts/delete', auth, safe(async (req, res) => send(res, req.userId, await deleteLoadout(req.userId, req.body.id))));

  app.post('/api/loadouts/plate/save', auth, safe(async (req, res) => send(res, req.userId, await savePlate(req.userId, req.body.name))));
  app.post('/api/loadouts/plate/apply', auth, safe(async (req, res) => {
    const r = await applyPlate(req.userId, req.body.id);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: await view(req.userId), state: await stateFor(req.userId) });
  }));
  app.post('/api/loadouts/plate/delete', auth, safe(async (req, res) => send(res, req.userId, await deletePlate(req.userId, req.body.id))));
}

module.exports = {
  register, MAX_LOADOUTS, MAX_PLATES, SLOTS, SLOT_LABEL,
  view, saveLoadout, equipLoadout, deleteLoadout, savePlate, applyPlate, deletePlate,
};
