// Travel, dungeon, casino and pet panels.
import { api } from './api.js';
import { h, clear, bar, fmtNum, nightNotice } from './ui.js';
import { drawDungeon, roomAtPoint, centerOfRoom } from './dungeonmap.js';

// Kept outside the render so results survive the re-render after every action.
let dungeonLines = [];
let casinoResult = '';

/* ------------------------------- Travel -------------------------------- */
// The area picked in the drop down. It survives the re-render after every action.
let travelChoice = null;

export function renderTravel(root, ctx) {
  clear(root);
  const { areas, area: here, user } = ctx.state;
  const options = areas.slice().sort((a, b) => a.id - b.id);
  if (!travelChoice || !options.some(a => a.id === travelChoice)) {
    travelChoice = (options.find(a => a.id !== here.id) || here).id;
  }
  const dest = options.find(a => a.id === travelChoice);
  const isHere = dest.id === here.id;
  const locked = user.level < dest.reqLevel;
  const cost = here.id * 1000000;
  const poor = user.gold < cost;

  const sel = h('select', {
    id: 'travelArea', style: { display: 'block', width: '100%', marginTop: '4px', padding: '5px' },
    onchange: (e) => { travelChoice = Number(e.target.value); ctx.go('travel'); },
  }, ...options.map(a => h('option', { value: String(a.id), selected: a.id === dest.id }, `${a.id}. ${a.name}`)));

  const btn = h('button', {
    class: 'btn gold', style: { marginTop: '8px' },
    disabled: isHere || locked || poor,
    onclick: () => travel(dest, btn, ctx),
  }, isHere ? 'You are here' : 'Travel');

  root.append(
    h('div', {},
      h('h2', {}, 'Travel'),
      h('p', { class: 'small muted' }, `You are in ${here.name}. Your purse holds ${ctx.money(user.gold)}.`),
      h('div', { class: 'card', style: { maxWidth: '560px' } },
        h('div', { class: 'small muted' }, 'Location'),
        sel,
        btn,
        h('div', { class: 'small', style: { marginTop: '10px' } },
          h('div', { class: 'red' }, `Requires level ${dest.reqLevel}. You are level ${user.level}.`),
          h('div', { class: 'red', style: { marginTop: '4px' } }, "It will cost you 1p per level of area you're in to travel out of it."),
          h('div', { class: 'red', style: { marginTop: '4px' } }, `Leaving ${here.name} will cost ${cost / 1000000}p.`),
          poor && !isHere ? h('div', { class: 'red' }, `You need ${ctx.money(cost - user.gold)} more.`) : null,
        ),
      ),
    ),
  );
}

async function travel(area, btn, ctx) {
  btn.disabled = true;
  try {
    await api('/api/travel', { areaId: area.id });
    ctx.toast(`You travel to ${area.name}.`, 'good');
    await ctx.refresh();
  } catch (err) {
    ctx.toast(err.message, 'error');
    btn.disabled = false;
  }
}

/* ------------------------------- Dungeon ------------------------------- */
let dungeonZoom = 1;

function dungeonLog() {
  if (!dungeonLines.length) return null;
  return h('div', { class: 'log dlog' }, ...dungeonLines.map((l) => h('p', {}, l)));
}

function dungeonNightNotice(ctx) {
  const night = (ctx.state && ctx.state.night) || null;
  const m = night ? (night.active ? night.mult : night.nightMult) : 2.5;
  return nightNotice(night, {
    dayTitle: 'Day: dungeon monsters are normal',
    nightTitle: `Night: dungeon monsters are ${m}× stronger`,
    dayText: `Dungeon monsters and dungeon bosses are normal. At night (${night ? night.nightStart : '20:00'} to ${night ? night.nightEnd : '06:00'} your local time), they have ${night ? night.nightMult : 2.5}× more health, attack, defence, accuracy and evasion. They give ${night ? night.nightMult : 2.5}× experience and Crowns and ${night ? night.nightMult : 2.5}× better drop chances.`,
    nightText: `Dungeon monsters and dungeon bosses have ${m}× more health, attack, defence, accuracy and evasion. They give ${m}× experience and Crowns and ${m}× better drop chances.`,
  });
}

export function renderDungeon(root, ctx) {
  clear(root);
  const dungeon = ctx.state.user.dungeon;
  if (dungeon) root.append(dungeonPanel(dungeon, ctx));
  else root.append(dungeonIntro(ctx));
}

function dungeonIntro(ctx) {
  const nightInfo = dungeonNightNotice(ctx);
  const owned = (ctx.state.inventory || []).filter(i => i.kind === 'map' && i.qty > 0);
  const cards = owned.map(item => {
    const btn = h('button', { class: 'btn gold sm', onclick: () => startMap(item.map, btn, ctx) }, 'Enter map');
    return h('div', { class: 'card' },
      h('h4', {}, `${item.name} ×${item.qty}`),
      h('p', { class: 'small muted' }, item.desc || ''),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } }, btn),
    );
  });
  return h('div', { class: 'panel' },
    h('div', { class: 'dmap-head' },
      h('h2', {}, 'Dungeon'),
      h('span', { class: 'spacer' }),
      h('span', { class: 'tag' }, `${ctx.num(ctx.state.user.dp)} DP`),
    ),
    h('p', { class: 'small muted', style: { marginTop: '8px' } },
      'A dungeon opens only from a Dungeon Map. Each map is a huge grid of rooms with monster packs, chests and a strong boss. The map is used up when you enter.'),
    nightInfo,
    owned.length
      ? h('div', { class: 'grid2', style: { marginTop: '10px' } }, ...cards)
      : h('div', { class: 'empty' }, 'You have no Dungeon Maps. Maps drop from monsters at a low chance.'),
    dungeonLog(),
  );
}

async function startMap(mapN, btn, ctx) {
  btn.disabled = true;
  try {
    dungeonLines = [];
    const res = await api('/api/dungeon/start', { map: mapN });
    dungeonLines = (res.lines || []).slice(-80);
    dungeonZoom = 1;
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
    btn.disabled = false;
  }
}

async function dungeonAction(path, body, ctx, btn) {
  if (btn) btn.disabled = true;
  try {
    const res = await api(path, body);
    if (res.lines && res.lines.length) dungeonLines = dungeonLines.concat(res.lines).slice(-80);
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
}

function dungeonPanel(d, ctx) {
  const user = ctx.state.user;
  const nightInfo = dungeonNightNotice(ctx);
  const rooms = new Map(d.r.map(r => [`${r[0]},${r[1]}`, r]));
  const curKey = `${d.x},${d.y}`;
  const cur = rooms.get(curKey) || [d.x, d.y, 0, 0, 0];
  const st = (d.rooms && d.rooms[curKey]) || {};
  const neighbours = d.l
    .filter(([ax, ay, bx, by]) => (ax === d.x && ay === d.y) || (bx === d.x && by === d.y))
    .map(([ax, ay, bx, by]) => (ax === d.x && ay === d.y ? [bx, by] : [ax, ay]));
  const has = (dx, dy) => neighbours.some(([nx, ny]) => nx - d.x === dx && ny - d.y === dy);

  const canvas = h('canvas', { class: 'dmap-canvas' });
  const scroll = h('div', { class: 'dmap-scroll' }, canvas);
  const zoomLabel = h('span', { class: 'small muted' }, `${Math.round(dungeonZoom * 100)}%`);

  function paint() {
    drawDungeon(canvas, d, { zoom: dungeonZoom });
    zoomLabel.textContent = `${Math.round(dungeonZoom * 100)}%`;
  }
  function centerOnMe() {
    const [cx, cy] = centerOfRoom(d.x, d.y);
    scroll.scrollLeft = Math.max(0, cx * dungeonZoom - scroll.clientWidth / 2);
    scroll.scrollTop = Math.max(0, cy * dungeonZoom - scroll.clientHeight / 2);
  }
  function setZoom(z) {
    dungeonZoom = Math.max(0.4, Math.min(1.8, Math.round(z * 100) / 100));
    paint();
    centerOnMe();
  }
  canvas.addEventListener('click', (ev) => {
    const hit = roomAtPoint(canvas, d, ev.clientX, ev.clientY, dungeonZoom);
    if (!hit) return;
    if (neighbours.some(([nx, ny]) => nx === hit[0] && ny === hit[1])) {
      dungeonAction('/api/dungeon/move', { to: hit }, ctx);
    }
  });
  setTimeout(() => { paint(); centerOnMe(); }, 0);

  let action = null;
  let hint = '';
  if (cur[3] === 1) {
    const left = st.left == null ? cur[4] : st.left;
    hint = left > 0
      ? `A pack of ${d.mobInfo.name}s blocks the room. They are level ${d.mobInfo.level} · HP ${fmtNum(d.mobInfo.health)} each.${d.nightActive ? ` Night ×${d.nightMult}: they are ${d.nightMult}× stronger.` : ''}`
      : 'This room is cleared.';
    if (left > 0) {
      action = h('button', { class: 'btn gold', onclick: (e) => dungeonAction('/api/dungeon/fight', {}, ctx, e.currentTarget) },
        `Fight ${left} monster${left === 1 ? '' : 's'}`);
    }
  } else if (cur[3] === 2) {
    if (st.opened) hint = 'The chest is empty.';
    else {
      hint = 'A locked chest sits in this room.';
      action = h('button', { class: 'btn gold', onclick: (e) => dungeonAction('/api/dungeon/chest', {}, ctx, e.currentTarget) }, 'Open chest');
    }
  } else if (cur[3] === 3) {
    hint = `The boss ${d.bossInfo.name} (level ${d.bossInfo.level} · HP ${fmtNum(d.bossInfo.health)}) rules this room. It is extremely strong.${d.nightActive ? ` Night ×${d.nightMult}: the boss has ${d.nightMult}× more health and is ${d.nightMult}× stronger.` : ''} If you fall, you lose this map.`;
    action = h('button', { class: 'btn gold', onclick: (e) => dungeonAction('/api/dungeon/boss', {}, ctx, e.currentTarget) },
      `Challenge ${d.bossInfo.name}`);
  } else if (cur[3] === 4) {
    hint = 'You stand at the entrance. Pick a passage to move on.';
  } else {
    hint = 'The room is empty. Pick a passage to move on.';
  }

  const moveBtn = (label, dx, dy) => h('button', {
    class: 'btn sm',
    disabled: !has(dx, dy),
    onclick: (e) => {
      const nb = neighbours.find(([nx, ny]) => nx - d.x === dx && ny - d.y === dy);
      if (nb) dungeonAction('/api/dungeon/move', { to: nb }, ctx, e.currentTarget);
    },
  }, label);

  return h('div', { class: 'panel' },
    h('div', { class: 'dmap-head' },
      h('h2', {}, `Map ${d.map}: ${d.name}`),
      h('span', { class: `rar-tag r-${d.rarity.key}` }, d.rarity.name),
      h('span', { class: 'spacer' }),
      h('span', { class: 'tag' }, `${ctx.num(user.dp)} DP`),
    ),
    nightInfo,
    h('div', { class: 'small muted dmap-stats' },
      `${fmtNum(d.roomsTotal)} rooms`, ' · ', `Rooms cleared ${d.cleared || 0}`, ' · ', `Monsters slain ${d.kills || 0}`, ' · ',
      h('span', { class: 'red' }, `HP ${ctx.num(user.healthNow)} / ${ctx.num(user.stats.healthMax)}`), ' · ',
      `Boss: ${d.bossInfo.name} (level ${d.bossInfo.level} · HP ${fmtNum(d.bossInfo.health)})${d.nightActive ? ` · Night ×${d.nightMult}` : ''}`),
    h('div', { class: 'dmap-toolbar' },
      h('span', { class: 'small muted' }, 'Zoom'),
      h('button', { class: 'btn sm', onclick: () => setZoom(dungeonZoom - 0.2) }, '−'),
      zoomLabel,
      h('button', { class: 'btn sm', onclick: () => setZoom(dungeonZoom + 0.2) }, '+'),
      h('button', { class: 'btn sm', onclick: () => { paint(); centerOnMe(); } }, 'Center on me'),
      h('span', { class: 'small muted dmap-tip' }, 'Click a lit doorway room to move. Scroll to look around the map.'),
    ),
    scroll,
    h('div', { class: 'dungeon-room' },
      h('div', { class: 'small' }, hint),
      action ? h('div', { class: 'btn-row', style: { marginTop: '8px' } }, action) : null,
    ),
    h('div', { class: 'btn-row' },
      moveBtn('Up', 0, -1), moveBtn('Down', 0, 1), moveBtn('Left', -1, 0), moveBtn('Right', 1, 0),
      h('button', { class: 'btn sm ghost', onclick: () => leaveMap(ctx) }, 'Leave map'),
    ),
    dungeonLog(),
  );
}

async function leaveMap(ctx) {
  const yes = await ctx.ask('Leave this map?', 'The map is used up. You lose the rooms you have not cleared.');
  if (!yes) return;
  try {
    const res = await api('/api/dungeon/abandon', {});
    dungeonLines = dungeonLines.concat(res.lines || []).slice(-80);
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

/* ------------------------------- Casino -------------------------------- */
export function renderCasino(root, ctx) {
  clear(root);
  const user = ctx.state.user;

  root.append(
    h('div', { class: 'panel' },
      h('h2', {}, 'Casino'),
      h('p', { class: 'muted' }, 'The house always wins in the end. Do not bet money you need for gear.'),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Your purse'), h('b', {}, ctx.money(user.gold))),
      casinoResult ? h('div', { class: 'log', style: { height: 'auto', marginTop: '10px' } }, h('p', { class: 'win' }, casinoResult)) : null,
    ),
    h('div', { class: 'grid2' },
      coinCard(ctx),
      slotsCard(ctx),
    ),
  );
}

function betInput(id, ctx) {
  return h('input', {
    id,
    type: 'number',
    min: '10',
    step: '10',
    value: '100',
    'aria-label': 'Bet in Crowns',
  });
}

function coinCard(ctx) {
  const bet = betInput('coinBet', ctx);
  return h('div', { class: 'panel' },
    h('h2', {}, 'Coin toss'),
    h('p', { class: 'small muted' }, 'Call the coin. Correct call pays even money.'),
    h('label', { class: 'field' }, h('span', {}, 'Bet (Crowns)'), bet),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn gold', onclick: () => playCoin('heads', bet, ctx) }, 'Heads'),
      h('button', { class: 'btn gold', onclick: () => playCoin('tails', bet, ctx) }, 'Tails'),
    ),
  );
}

async function playCoin(pick, bet, ctx) {
  const amount = Math.max(10, parseInt(bet.value, 10) || 10);
  if (amount > ctx.state.user.gold) return ctx.toast('You cannot afford that bet.', 'error');
  try {
    const res = await api('/api/casino', { game: 'coin', bet: amount, pick });
    casinoResult = res.text;
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

function slotsCard(ctx) {
  const bet = betInput('slotBet', ctx);
  return h('div', { class: 'panel' },
    h('h2', {}, 'Slots'),
    h('p', { class: 'small muted' }, 'Three matching symbols pay 8x. Two matching symbols pay 2x.'),
    h('label', { class: 'field' }, h('span', {}, 'Bet (Crowns)'), bet),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn gold', onclick: () => playSlots(bet, ctx) }, 'Spin'),
    ),
  );
}

async function playSlots(bet, ctx) {
  const amount = Math.max(10, parseInt(bet.value, 10) || 10);
  if (amount > ctx.state.user.gold) return ctx.toast('You cannot afford that bet.', 'error');
  try {
    const res = await api('/api/casino', { game: 'slots', bet: amount });
    casinoResult = res.text;
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

/* -------------------------------- Pets --------------------------------- */
export function renderPets(root, ctx) {
  clear(root);
  const user = ctx.state.user;
  const pets = ctx.state.pets || [];
  const pet = user.pet;
  const owned = pets.filter(p => p.owned).length;

  const activeCard = pet
    ? h('div', { class: 'card sel', style: { marginTop: '10px' } },
      h('h4', {}, `${pet.name} — level ${pet.level} (equipped)`,
        pet.hiddenSource ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, pet.keeper ? 'Secret source (you)' : 'Secret source') : null),
      h('p', { class: 'small' }, `When equipped: ${pet.effectText}.`),
      h('p', { class: 'small muted' }, `${pet.hiddenSource && pet.keeper ? 'How to get (only you can see this)' : 'How to get'}: ${pet.source}`),
      h('div', { class: 'bar-wrap', style: { margin: '8px 0' } },
        h('div', { class: 'bar-label' }, h('span', {}, 'Experience'), h('span', {}, `${ctx.num(pet.exp)} / ${ctx.num(pet.need || pet.level * 60)}`)),
        bar(pet.exp, pet.need || pet.level * 60, 'exp'),
      ),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn sm ghost', onclick: () => releasePet(ctx) }, 'Release pet'),
      ),
    )
    : h('p', { class: 'muted small', style: { marginTop: '8px' } }, 'No pet is equipped. Buy a Gil Shop pet or use a pet charm from your Inventory.');

  root.append(
    h('div', { class: 'panel' },
      h('h2', {}, 'Pets'),
      h('p', { class: 'muted' }, `There are ${pets.length} pets. Each pet has a bonus when equipped. You can own them all and equip one at a time. You own ${owned} of ${pets.length}.`),
      h('p', { class: 'small muted' }, 'Some pets have secret sources. Only RavenKnight can see how to get them.'),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Your Gil'), h('b', {}, ctx.num(user.tokens))),
      activeCard,
      h('h3', { style: { marginTop: '14px' } }, `All pets (${pets.length})`),
      h('div', { class: 'grid2', style: { marginTop: '8px' } }, ...pets.map((p) => petCard(p, ctx))),
      h('p', { class: 'progress-note' }, 'Your equipped pet gains 20% of battle experience. It needs pet level × 60 experience for the next level. Pet level cap is 300. Pet charms and the Red Starlight Gift Bag are used from the Pet items tab of your Inventory.'),
    ),
  );
}

function petCard(pet, ctx) {
  const user = ctx.state.user;
  const active = !!(user.pet && user.pet.key === pet.key);
  let action;
  if (active) {
    action = h('span', { class: 'tag gold' }, 'Equipped');
  } else if (pet.owned) {
    action = h('button', {
      class: 'btn sm gold',
      onclick: async (e) => {
        e.currentTarget.disabled = true;
        try {
          const res = await api('/api/pet/equip', { key: pet.key });
          ctx.toast(`${pet.name} is now equipped.`, 'good');
          ctx.setState(res.state);
        } catch (err) { ctx.toast(err.message, 'error'); e.currentTarget.disabled = false; }
      },
    }, 'Equip');
  } else if (pet.sourceType === 'gil') {
    const can = user.tokens >= pet.price;
    action = h('button', {
      class: 'btn sm gold',
      disabled: !can,
      onclick: (e) => buyPet(pet, e.currentTarget, ctx),
    }, can ? `Buy · ${ctx.num(pet.price)} Gil` : `Needs ${ctx.num(pet.price)} Gil`);
  } else {
    action = h('span', { class: 'tag' }, 'Not owned yet');
  }

  return h('div', { class: `card${active ? ' sel' : ''}` },
    h('h4', {}, pet.name,
      pet.owned && !active ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'Owned') : null,
      pet.hiddenSource ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, pet.keeper ? 'Secret source (you)' : 'Secret source') : null),
    h('p', { class: 'small muted' }, `${pet.hiddenSource && pet.keeper ? 'How to get (only you can see this)' : 'How to get'}: ${pet.source}`),
    h('p', { class: 'small' }, `When equipped: ${pet.effectText}. Cap: ${pet.maxText}.`),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } }, action),
  );
}

async function buyPet(pet, btn, ctx) {
  btn.disabled = true;
  try {
    const res = await api('/api/pet/buy', { key: pet.key });
    ctx.toast(`${pet.name} joins your collection${res.equipped ? ' and is equipped' : ''}.`, 'good');
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
    btn.disabled = false;
  }
}

async function releasePet(ctx) {
  const yes = await ctx.ask('Release your pet?', 'It leaves your collection and its level and experience are lost. You can find it again later.');
  if (!yes) return;
  try {
    const res = await api('/api/pet/release', {});
    ctx.toast('Your pet leaves.', 'info');
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
  }
}

/* -------------------------------- Mounts -------------------------------- */
const MOUNT_RARITIES = [
  ['all', 'All'], ['common', 'Common'], ['uncommon', 'Uncommon'], ['rare', 'Rare'],
  ['highrare', 'High Rare'], ['epic', 'Epic'], ['legendary', 'Legendary'],
  ['mythic', 'Mythic'], ['celestial', 'Celestial'],
];
let mountRarity = 'all';
let mountOwnedOnly = false;

export function renderMounts(root, ctx) {
  clear(root);
  const user = ctx.user;
  const mounts = ctx.state.mounts || [];
  const ownedCount = mounts.filter(m => m.owned).length;
  const active = user.mount;
  const shown = mounts.filter(m => (mountRarity === 'all' || m.rarity === mountRarity) && (!mountOwnedOnly || m.owned));
  const activeName = active
    ? h('span', { class: `mount-name mount-r-${active.rarity || ''}${active.celestial ? ' mount-celestial' : ''}` },
      active.celestial ? `✦ ${active.name} ✦` : active.name)
    : null;
  const activeCard = active
    ? h('div', { class: `card sel mount-card${active.celestial ? ' celestial' : ''}`, style: { marginTop: '10px' } },
      h('h4', {}, activeName, h('span', { class: 'tag', style: { marginLeft: '6px' } }, active.rarityName || 'Mount')),
      h('p', { class: 'small' }, `When summoned: ${active.effectText || ''}.`),
      h('p', { class: 'small muted' }, 'Your mount shows beside your name in chat and raid lists.'),
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', { class: 'btn sm ghost', onclick: (e) => toggleMount('', ctx, e.currentTarget) }, 'Dismiss')),
    )
    : h('p', { class: 'muted small', style: { marginTop: '8px' } }, 'No mount is summoned. Owned mounts can be summoned from the list below.');

  const tabs = h('div', { class: 'tabs' }, ...MOUNT_RARITIES.map(([k, label]) =>
    h('button', {
      class: k === mountRarity ? 'on' : '',
      onclick: () => { mountRarity = k; renderMounts(root, ctx); },
    }, label)));

  root.append(
    h('div', { class: 'panel' },
      h('h2', {}, 'Mounts'),
      h('p', { class: 'muted' }, `There are ${mounts.length} mounts. Each mount has its own rarity and passive bonus. You can own them all and summon one at a time. You own ${ownedCount} of ${mounts.length}.`),
      h('p', { class: 'small muted' }, 'Some mounts have secret sources. Only RavenKnight can see how to get them.'),
      activeCard,
      tabs,
      h('div', { class: 'btn-row', style: { marginTop: '8px' } },
        h('button', { class: 'btn sm', onclick: () => { mountOwnedOnly = !mountOwnedOnly; renderMounts(root, ctx); } }, mountOwnedOnly ? 'Show all mounts' : 'Owned only')),
      h('h3', { style: { marginTop: '12px' } }, `${mountOwnedOnly ? 'Owned' : 'All'} mounts (${shown.length})`),
      shown.length
        ? h('div', { class: 'grid2', style: { marginTop: '8px' } }, ...shown.map(m => mountCard(m, ctx)))
        : h('div', { class: 'empty' }, 'No mounts match this filter.'),
      h('p', { class: 'progress-note' }, 'Mounts are account-bound. They cannot be sold, listed on the market, or placed in the guild chest. Mount bonuses work while that mount is summoned.'),
    ),
  );
}

function mountCard(m, ctx) {
  const active = !!m.active;
  let action;
  if (active) {
    action = h('button', { class: 'btn sm ghost', onclick: (e) => toggleMount('', ctx, e.currentTarget) }, 'Dismiss');
  } else if (m.owned) {
    action = h('button', { class: 'btn sm gold', onclick: (e) => toggleMount(m.key, ctx, e.currentTarget) }, 'Summon');
  } else {
    action = h('span', { class: 'tag' }, m.exclusive ? 'Special mount' : m.hiddenSource ? 'Secret mount' : 'Not owned');
  }
  const nameCls = `mount-name mount-r-${m.rarity}${m.celestial ? ' mount-celestial' : ''}`;
  const sourceText = m.hiddenSource && m.keeper ? `Only you can see this: ${m.source}` : m.source;
  return h('div', { class: `card mount-card${m.celestial ? ' celestial' : ''}${active ? ' sel' : ''}` },
    h('h4', {},
      h('span', { class: nameCls }, m.celestial ? `✦ ${m.name} ✦` : m.name),
      h('span', { class: 'tag', style: { marginLeft: '6px' } }, m.rarityName),
      m.owned ? h('span', { class: 'tag gold', style: { marginLeft: '4px' } }, active ? 'Summoned' : 'Owned') : null),
    h('p', { class: 'small muted' }, `How to get: ${sourceText}`),
    h('p', { class: 'small' }, `When summoned: ${m.effectText}.`),
    h('div', { class: 'btn-row', style: { marginTop: '8px' } }, action),
  );
}

async function toggleMount(key, ctx, btn) {
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/mount', { itemId: key });
    const name = res.state && res.state.user && res.state.user.mount ? res.state.user.mount.name : '';
    ctx.toast(key ? `${name || 'Mount'} is summoned.` : 'Mount dismissed.', 'good');
    ctx.setState(res.state);
  } catch (err) {
    ctx.toast(err.message, 'error');
    if (btn) btn.disabled = false;
  }
}
