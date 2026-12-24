'use strict';
// Gear loadouts and glamour plates: save full gear sets, equip them again,
// and save or apply full outfit looks without changing combat stats.
const { db, seed, getChar, log } = require('./db');
const G = require('./game');

const now = () => Date.now();
const MAX_LOADOUTS = 10;
const MAX_PLATES = 10;
const MAX_NAME = 40;

const SLOT_LABEL = {
  weapon: 'Weapon', shield: 'Shield', helmet: 'Helm', body: 'Plate', gauntlets: 'Gauntlets',
  legs: 'Greaves', boots: 'Boots', cape: 'Cape', ring: 'Ring', amulet: 'Amulet', bracelet: 'Bracelet', earring: 'Earring',
};
const SLOTS = Object.keys(SLOT_LABEL);

db.exec(`
CREATE TABLE IF NOT EXISTS loadout_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  gear_json TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS glamour_plate_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  looks_json TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  UNIQUE(user_id, name)
);

CREATE TABLE IF NOT EXISTS glamour_plate_active (
  user_id INTEGER PRIMARY KEY,
  plate_id INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
`);

function parse(json, fallback) {
  try { return JSON.parse(json || 'null') ?? fallback; } catch { return fallback; }
}

function cleanName(value) {
  return String(value ?? '').trim().slice(0, MAX_NAME);
}

function syncWardrobe(userId) {
  const rows = db.prepare('SELECT DISTINCT item_id FROM items WHERE owner = ?').all(userId);
  const ins = db.prepare('INSERT OR IGNORE INTO user_wardrobe (user_id, item_id, unlocked) VALUES (?, ?, ?)');
  for (const row of rows) {
    const def = seed.ITEMS[row.item_id];
    if (def && def.kind === 'gear') ins.run(userId, row.item_id, now());
  }
}

function lookFor(userId, slot) {
  const row = db.prepare('SELECT item_id FROM wardrobe_looks WHERE user_id = ? AND slot = ?').get(userId, slot);
  if (!row) return null;
  const def = seed.ITEMS[row.item_id];
  if (!def || def.kind !== 'gear') return null;
  return { itemId: row.item_id, name: def.name };
}

function gearSnapshot(userId) {
  const rows = db.prepare('SELECT * FROM items WHERE owner = ? AND equipped = 1 ORDER BY id').all(userId);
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

function enrichGearEntries(entries, userId) {
  const out = [];
  for (const e of entries) {
    const def = seed.ITEMS[e.itemId];
    if (!def) continue;
    const owned = db.prepare('SELECT id FROM items WHERE id = ? AND owner = ?').get(e.invId, userId);
    const fallback = owned ? owned : db.prepare('SELECT id FROM items WHERE owner = ? AND item_id = ? AND rarity = ? AND upgrade = ? AND equipped = 0 LIMIT 1')
      .get(userId, e.itemId, e.rarity || 0, e.upgrade || 0);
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

function viewLoadout(row, userId) {
  const entries = enrichGearEntries(parse(row.gear_json, []), userId);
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

function currentOutfit(userId) {
  const char = getChar(userId);
  const equipped = db.prepare('SELECT * FROM items WHERE owner = ? AND equipped = 1').all(userId);
  const bySlot = new Map();
  for (const row of equipped) {
    const def = seed.ITEMS[row.item_id];
    if (def && def.kind === 'gear') bySlot.set(def.slot, row);
  }
  return SLOTS.map((slot) => {
    const row = bySlot.get(slot) || null;
    const def = row ? seed.ITEMS[row.item_id] : null;
    const look = lookFor(userId, slot);
    return {
      slot,
      slotLabel: SLOT_LABEL[slot],
      equipped: row ? {
        invId: row.id, itemId: row.item_id, name: G.itemName(row), baseName: def.name,
        rarity: row.rarity || 0, upgrade: row.upgrade || 0, augment: row.augment || 0,
        power: G.gearPower(row),
      } : null,
      look: look ? { itemId: look.itemId, name: look.name } : null,
      visibleName: look ? look.name : (row ? def.name : '—'),
    };
  });
}

function view(userId, char = getChar(userId)) {
  if (!char) return null;
  syncWardrobe(userId);
  const loadouts = db.prepare('SELECT * FROM loadout_sets WHERE user_id = ? ORDER BY updated DESC, id DESC').all(userId)
    .map((row) => viewLoadout(row, userId));
  const activeRow = db.prepare('SELECT plate_id FROM glamour_plate_active WHERE user_id = ?').get(userId);
  const activeId = activeRow ? activeRow.plate_id : null;
  const plates = db.prepare('SELECT * FROM glamour_plate_sets WHERE user_id = ? ORDER BY updated DESC, id DESC').all(userId)
    .map((row) => viewPlate(row, userId, activeId));
  const outfit = currentOutfit(userId);
  const ownedLooks = db.prepare('SELECT item_id FROM user_wardrobe WHERE user_id = ?').all(userId)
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

function saveLoadout(userId, rawName) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const name = cleanName(rawName);
  if (!name) return { error: 'Give the loadout a name.' };
  const snap = gearSnapshot(userId);
  if (!snap.length) return { error: 'Equip some gear before you save a loadout.' };
  const existing = db.prepare('SELECT * FROM loadout_sets WHERE user_id = ? AND name = ?').get(userId, name);
  if (!existing) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM loadout_sets WHERE user_id = ?').get(userId).n;
    if (count >= MAX_LOADOUTS) return { error: `You can save ${MAX_LOADOUTS} loadouts. Delete one first.` };
  }
  const t = now();
  if (existing) {
    db.prepare('UPDATE loadout_sets SET gear_json = ?, updated = ? WHERE id = ?').run(JSON.stringify(snap), t, existing.id);
  } else {
    db.prepare('INSERT INTO loadout_sets (user_id, name, gear_json, created, updated) VALUES (?, ?, ?, ?, ?)')
      .run(userId, name, JSON.stringify(snap), t, t);
  }
  return {
    ok: true,
    name,
    slots: snap.length,
    text: existing ? `Updated loadout "${name}" with ${snap.length} gear pieces.` : `Saved loadout "${name}" with ${snap.length} gear pieces.`,
  };
}

function equipLoadout(userId, id) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const loadout = db.prepare('SELECT * FROM loadout_sets WHERE id = ? AND user_id = ?').get(parseInt(id, 10), userId);
  if (!loadout) return { error: 'That loadout does not exist.' };
  const entries = parse(loadout.gear_json, []);
  const targetSlots = new Set(entries.map((e) => e.slot));
  const chosen = [];
  const skipped = [];
  for (const entry of entries) {
    const def = seed.ITEMS[entry.itemId];
    let row = db.prepare('SELECT * FROM items WHERE id = ? AND owner = ?').get(entry.invId, userId);
    if (!row) {
      row = db.prepare('SELECT * FROM items WHERE owner = ? AND item_id = ? AND rarity = ? AND upgrade = ? ORDER BY id LIMIT 1')
        .get(userId, entry.itemId, entry.rarity || 0, entry.upgrade || 0);
    }
    if (!def || def.kind !== 'gear' || !row) { skipped.push(entry.itemId); continue; }
    if (def.slot !== entry.slot) { skipped.push(entry.itemId); continue; }
    if (def.cls && def.cls !== char.class) { skipped.push(def.name); continue; }
    if (char.level < def.reqLevel) { skipped.push(def.name); continue; }
    chosen.push({ row, def });
  }
  if (!chosen.length) return { error: 'None of that loadout\'s gear is available. Check your inventory and level.' };
  db.transaction(() => {
    const equippedRows = db.prepare('SELECT * FROM items WHERE owner = ? AND equipped = 1').all(userId);
    for (const row of equippedRows) {
      const def = seed.ITEMS[row.item_id];
      if (def && def.kind === 'gear' && targetSlots.has(def.slot)) {
        db.prepare('UPDATE items SET equipped = 0 WHERE id = ?').run(row.id);
      }
    }
    for (const { row } of chosen) db.prepare('UPDATE items SET equipped = 1 WHERE id = ? AND owner = ?').run(row.id, userId);
  })();
  log(userId, `Equipped loadout "${loadout.name}".`);
  return {
    ok: true,
    name: loadout.name,
    equipped: chosen.length,
    skipped: skipped.length,
    text: `Equipped loadout "${loadout.name}" (${chosen.length} gear piece${chosen.length === 1 ? '' : 's'}).${skipped.length ? ` Skipped ${skipped.length} unavailable item${skipped.length === 1 ? '' : 's'}.` : ''}`,
  };
}

function deleteLoadout(userId, id) {
  const info = db.prepare('DELETE FROM loadout_sets WHERE id = ? AND user_id = ?').run(parseInt(id, 10), userId);
  if (!info.changes) return { error: 'That loadout does not exist.' };
  return { ok: true, text: 'Deleted the loadout.' };
}

function visibleOutfitSnapshot(userId) {
  syncWardrobe(userId);
  const char = getChar(userId);
  const equipped = db.prepare('SELECT * FROM items WHERE owner = ? AND equipped = 1').all(userId);
  const bySlot = new Map();
  for (const row of equipped) {
    const def = seed.ITEMS[row.item_id];
    if (def && def.kind === 'gear' && (!def.cls || def.cls === char.class)) bySlot.set(def.slot, row);
  }
  const snap = [];
  for (const slot of SLOTS) {
    const look = lookFor(userId, slot);
    if (look) {
      snap.push({ slot, itemId: look.itemId });
      continue;
    }
    const row = bySlot.get(slot);
    if (row) snap.push({ slot, itemId: row.item_id });
  }
  return snap;
}

function savePlate(userId, rawName) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const name = cleanName(rawName);
  if (!name) return { error: 'Give the glamour plate a name.' };
  const snap = visibleOutfitSnapshot(userId);
  if (!snap.length) return { error: 'Equip or collect some gear looks before you save a glamour plate.' };
  const existing = db.prepare('SELECT * FROM glamour_plate_sets WHERE user_id = ? AND name = ?').get(userId, name);
  if (!existing) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM glamour_plate_sets WHERE user_id = ?').get(userId).n;
    if (count >= MAX_PLATES) return { error: `You can save ${MAX_PLATES} glamour plates. Delete one first.` };
  }
  const t = now();
  if (existing) {
    db.prepare('UPDATE glamour_plate_sets SET looks_json = ?, updated = ? WHERE id = ?').run(JSON.stringify(snap), t, existing.id);
  } else {
    db.prepare('INSERT INTO glamour_plate_sets (user_id, name, looks_json, created, updated) VALUES (?, ?, ?, ?, ?)')
      .run(userId, name, JSON.stringify(snap), t, t);
  }
  return {
    ok: true,
    name,
    slots: snap.length,
    text: existing ? `Updated glamour plate "${name}" with ${snap.length} looks.` : `Saved glamour plate "${name}" with ${snap.length} looks.`,
  };
}

function applyPlate(userId, id) {
  const char = getChar(userId);
  if (!char) return { error: 'No character.' };
  const plate = db.prepare('SELECT * FROM glamour_plate_sets WHERE id = ? AND user_id = ?').get(parseInt(id, 10), userId);
  if (!plate) return { error: 'That glamour plate does not exist.' };
  syncWardrobe(userId);
  const wanted = parse(plate.looks_json, []);
  const bySlot = new Map();
  for (const look of wanted) {
    const def = seed.ITEMS[look.itemId];
    if (!def || def.kind !== 'gear' || def.slot !== look.slot) continue;
    if (def.cls && def.cls !== char.class) continue;
    const unlocked = db.prepare('SELECT 1 FROM user_wardrobe WHERE user_id = ? AND item_id = ?').get(userId, look.itemId);
    if (!unlocked) continue;
    bySlot.set(look.slot, look.itemId);
  }
  let applied = 0;
  db.transaction(() => {
    for (const slot of SLOTS) {
      if (bySlot.has(slot)) {
        const itemId = bySlot.get(slot);
        db.prepare(`INSERT INTO wardrobe_looks (user_id, slot, item_id, updated) VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id, slot) DO UPDATE SET item_id = excluded.item_id, updated = excluded.updated`)
          .run(userId, slot, itemId, now());
        applied++;
      } else {
        db.prepare('DELETE FROM wardrobe_looks WHERE user_id = ? AND slot = ?').run(userId, slot);
      }
    }
    db.prepare(`INSERT INTO glamour_plate_active (user_id, plate_id, updated) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET plate_id = excluded.plate_id, updated = excluded.updated`)
      .run(userId, plate.id, now());
  })();
  log(userId, `Applied glamour plate "${plate.name}".`);
  return {
    ok: true,
    name: plate.name,
    applied,
    text: `Applied glamour plate "${plate.name}" to ${applied} slot${applied === 1 ? '' : 's'}. Stats do not change.`,
  };
}

function deletePlate(userId, id) {
  const plate = db.prepare('SELECT * FROM glamour_plate_sets WHERE id = ? AND user_id = ?').get(parseInt(id, 10), userId);
  if (!plate) return { error: 'That glamour plate does not exist.' };
  db.transaction(() => {
    db.prepare('DELETE FROM glamour_plate_sets WHERE id = ? AND user_id = ?').run(plate.id, userId);
    db.prepare('DELETE FROM glamour_plate_active WHERE user_id = ? AND plate_id = ?').run(userId, plate.id);
  })();
  return { ok: true, text: `Deleted glamour plate "${plate.name}".` };
}

function register(app, helpers = {}) {
  const { auth, bad, stateFor } = helpers;
  const safe = (fn) => (req, res) => {
    try { fn(req, res); }
    catch (e) {
      console.error('Loadout route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };
  const send = (res, userId, result) => {
    if (result.error) return bad(res, result.error);
    res.json({ ...result, view: view(userId), state: stateFor(userId) });
  };

  app.get('/api/loadouts', auth, safe((req, res) => res.json(view(req.userId))));
  app.post('/api/loadouts/save', auth, safe((req, res) => send(res, req.userId, saveLoadout(req.userId, req.body.name))));
  app.post('/api/loadouts/equip', auth, safe((req, res) => {
    const r = equipLoadout(req.userId, req.body.id);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/loadouts/delete', auth, safe((req, res) => send(res, req.userId, deleteLoadout(req.userId, req.body.id))));

  app.post('/api/loadouts/plate/save', auth, safe((req, res) => send(res, req.userId, savePlate(req.userId, req.body.name))));
  app.post('/api/loadouts/plate/apply', auth, safe((req, res) => {
    const r = applyPlate(req.userId, req.body.id);
    if (r.error) return bad(res, r.error);
    res.json({ ...r, view: view(req.userId), state: stateFor(req.userId) });
  }));
  app.post('/api/loadouts/plate/delete', auth, safe((req, res) => send(res, req.userId, deletePlate(req.userId, req.body.id))));
}

module.exports = {
  register, MAX_LOADOUTS, MAX_PLATES, SLOTS, SLOT_LABEL,
  view, saveLoadout, equipLoadout, deleteLoadout, savePlate, applyPlate, deletePlate,
};
