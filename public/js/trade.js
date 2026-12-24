// Trade Hub: commissions, gem sockets, player shops, market desk, rare nodes,
// crafting mastery, wardrobe and the daily casino cup.
import { api } from './api.js';
import { h, clear, fmtMoney, fmtNum, bar } from './ui.js';
import { nameLink } from './profile.js';

const TABS = [
  ['commissions', 'Commissions'],
  ['socketing', 'Socketing'],
  ['shops', 'Player Shops'],
  ['marketdesk', 'Market Desk'],
  ['raregather', 'Rare Nodes'],
  ['mastery', 'Crafting Mastery'],
  ['wardrobe', 'Wardrobe'],
  ['casino', 'Casino Cup'],
];
let activeTab = 'commissions';
let lastCasino = null;
let shopTarget = null;
let masterySlot = null;
let masteryTier = null;
let wardrobeSlot = null;

const GEAR_SLOTS = ['weapon', 'shield', 'helmet', 'body', 'gauntlets', 'legs', 'boots', 'cape', 'earring', 'amulet', 'bracelet', 'ring'];
const SLOT_LABEL = {
  weapon: 'Main Hand', shield: 'Off Hand', helmet: 'Head', body: 'Body', gauntlets: 'Hands',
  legs: 'Legs', boots: 'Feet', cape: 'Cloak', earring: 'Ears', amulet: 'Neck', bracelet: 'Wrists', ring: 'Ring',
};
const GEMS = [
  ['diamond', 'Starstones'], ['sapphire', 'Skystones'], ['ruby', 'Emberstones'],
  ['emerald', 'Verdstones'], ['opal', 'Miststones'],
  ['gem', 'Gem'], ['gem_t2', 'Greater Gem'], ['gem_t3', 'Grand Gem'],
  ['jade', 'Spiritstone'], ['jade_t2', 'Greater Spiritstone'], ['jade_t3', 'Grand Spiritstone'],
];
const GEM_FALLBACK_BONUS = {
  diamond: '+4 Strength, +2 Precision',
  sapphire: '+4 Intelligence, +2 Mind',
  ruby: '+2 Strength, +4 Might',
  emerald: '+4 Vitality, +2 Vigor',
  opal: '+4 Dexterity, +2 Fleetness',
  gem: '+10 Attack, +8 Defence, +20 Health',
  gem_t2: '+24 Attack, +18 Defence, +45 Health',
  gem_t3: '+60 Attack, +45 Defence, +110 Health',
  jade: '+12 Speed, +6 Defence, +30 Health',
  jade_t2: '+28 Speed, +14 Defence, +70 Health',
  jade_t3: '+68 Speed, +34 Defence, +170 Health',
};
const CRAFTER_SLOTS = new Set(['weapon', 'shield', 'gauntlets', 'helmet', 'body', 'legs', 'boots', 'cape', 'ring', 'amulet', 'bracelet', 'earring']);
const POTION_LABEL = { small: 'Minor Healing Draught', heal: 'Healing Draught', greater: 'Greater Healing Draught' };
const RARITY_LABEL = ['Common', 'Fine', 'Superior', 'Radiant', 'Legendary'];

function cap(s) { return String(s || '').replace(/(^|[\s_-])([a-z])/g, (_, a, b) => `${a === '_' || a === '-' ? ' ' : a}${b.toUpperCase()}`); }
function numVal(el, fallback = 0) { const n = parseInt(el && el.value, 10); return Number.isFinite(n) ? n : fallback; }
function input(attrs) { return h('input', attrs); }
function select(options, attrs = {}) {
  return h('select', attrs, ...(options || []).map(o => Array.isArray(o)
    ? h('option', { value: o[0] }, o[1])
    : h('option', { value: o }, o)));
}
function field(label, control, hint) {
  return h('label', { class: 'wt-field' }, h('span', { class: 'wt-label' }, label), control,
    hint ? h('span', { class: 'wt-hint' }, hint) : null);
}
function needList(needs) {
  if (!Array.isArray(needs) || !needs.length) return null;
  return h('div', { class: 'wt-needs' }, ...needs.map(n => {
    const have = Number(n.have || 0), need = Number(n.need || 0);
    return h('span', { class: `wt-need ${have >= need ? 'ok' : 'short'}` },
      `${n.name || n.itemId || 'Item'} ${fmtNum(have)} / ${fmtNum(need)}`);
  }));
}
function rarityName(r) {
  if (typeof r === 'string') return r;
  const n = Number(r || 0);
  return RARITY_LABEL[n] || (n ? `Rank ${n}` : 'Common');
}
function rewardText(r) {
  if (r === null || r === undefined) return '';
  if (typeof r === 'string') return r;
  if (typeof r === 'number') return `${fmtNum(r)} Crowns`;
  if (Array.isArray(r)) return r.map(rewardText).filter(Boolean).join(', ');
  if (typeof r === 'object') {
    const bits = [];
    if (r.gold) bits.push(`${fmtNum(r.gold)} Crowns`);
    if (r.jade) bits.push(`${fmtNum(r.jade)} Spiritstone`);
    if (r.rareName) bits.push(r.rareName);
    else if (r.itemName) bits.push(r.itemName);
    else if (r.item) bits.push(String(r.item));
    if (r.frags) bits.push(`${fmtNum(r.frags)} Gem Splinters`);
    if (r.exp) bits.push(`${fmtNum(r.exp)} exp`);
    return bits.join(', ') || JSON.stringify(r);
  }
  return String(r);
}
function gemName(info, key) {
  if (info && typeof info === 'object' && !Array.isArray(info) && info[key]) {
    return info[key].name || GEMS.find(g => g[0] === key)?.[1] || cap(key);
  }
  if (Array.isArray(info)) {
    const row = info.find(x => x && (x.key === key || x.id === key));
    if (row) return row.name || GEMS.find(g => g[0] === key)?.[1] || cap(key);
  }
  return GEMS.find(g => g[0] === key)?.[1] || cap(key);
}
function gemBonus(info, key) {
  if (info && typeof info === 'object' && !Array.isArray(info) && info[key]) {
    return info[key].bonus || info[key].desc || GEM_FALLBACK_BONUS[key] || '';
  }
  if (Array.isArray(info)) {
    const row = info.find(x => x && (x.key === key || x.id === key));
    if (row) return row.bonus || row.desc || GEM_FALLBACK_BONUS[key] || '';
  }
  return GEM_FALLBACK_BONUS[key] || '';
}

async function act(ctx, btn, body, reload, call, msgFn) {
  if (btn) btn.disabled = true;
  try {
    const res = await call();
    if (res && res.state) ctx.setState(res.state);
    const msg = msgFn ? msgFn(res) : (res && res.text);
    if (msg) ctx.toast(msg, 'good');
    if (body && body.isConnected) await reload();
    return res;
  } catch (err) {
    ctx.toast(err.message || 'Something went wrong.', 'error');
    if (btn && btn.isConnected) btn.disabled = false;
    return null;
  }
}

export async function renderTradeHub(root, ctx, initialTab) {
  if (initialTab && TABS.some(t => t[0] === initialTab)) activeTab = initialTab;
  clear(root);
  const purse = h('div', { class: 'wt-purse' },
    h('div', {}, h('span', { class: 'muted tiny' }, 'Crowns'), h('b', {}, fmtMoney(ctx.user.gold))),
    h('div', {}, h('span', { class: 'muted tiny' }, 'Spiritstone'), h('b', {}, fmtNum(ctx.user.jade))),
    h('div', {}, h('span', { class: 'muted tiny' }, 'Gems'), h('b', {}, fmtNum(Object.values(ctx.user.gemsBy || {}).reduce((a, b) => a + Number(b || 0), 0)))),
  );
  const tabs = h('div', { class: 'wp-tabs wt-tabs' });
  const body = h('div', { class: 'wt-body' });
  const hub = h('div', { class: 'panel wt-hub' },
    h('div', { class: 'wt-head' },
      h('div', {},
        h('h2', {}, 'Trade Hub'),
        h('p', { class: 'small muted' }, 'Make items for other players, open a shop, place buy orders, socket gems, gather rare goods and climb the daily casino cup.'),
      ),
      purse,
    ),
    tabs,
    body,
  );
  root.append(hub);

  const drawTabs = () => {
    clear(tabs);
    for (const [key, label] of TABS) {
      tabs.append(h('button', {
        class: `wp-tab wt-tab ${activeTab === key ? 'on' : ''}`,
        onclick: () => { activeTab = key; drawTabs(); load(); },
      }, label));
    }
  };
  const load = async () => {
    clear(body);
    body.append(h('div', { class: 'empty' }, 'Loading…'));
    try {
      await LOADERS[activeTab](body, ctx, load);
    } catch (err) {
      if (!body.isConnected) return;
      clear(body);
      body.append(h('p', { class: 'red' }, err.message || 'Could not load this section.'));
    }
  };
  drawTabs();
  await load();
}

/* ------------------------------------------------------------ commissions */
function normProfLevels(raw) {
  if (Array.isArray(raw)) return raw.map(x => typeof x === 'string' ? { key: x, name: cap(x), level: 0 } : { key: x.key || x.prof || x.name, name: x.name || cap(x.key || x.prof || x.name), level: x.level || 0 });
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([k, v]) => typeof v === 'object' && v !== null
      ? { key: k, name: v.name || cap(k), level: v.level || 0 }
      : { key: k, name: cap(k), level: v || 0 });
  }
  return [];
}

function commissionCard(c, ctx, body, reload) {
  const status = c.status || 'open';
  const mine = c.mine === true || c.isMine === true;
  const open = status === 'open';
  const accept = c.canAccept === true || (open && c.mine === false && c.canAccept === undefined);
  const deliver = c.canDeliver === true;
  const card = h('div', { class: `wp-card wt-card ${mine ? 'wt-mine' : ''}` },
    h('div', { class: 'wt-card-head' },
      h('b', {}, c.label || c.itemId || 'Crafted item', c.qty > 1 ? ` ×${fmtNum(c.qty)}` : ''),
      h('span', { class: `wp-badge wt-status wt-${status}` }, status),
    ),
    h('div', { class: 'wt-meta' },
      h('span', {}, 'Reward: ', h('b', { class: 'gold' }, fmtMoney(c.reward))),
      c.requesterName ? h('span', {}, 'For: ', nameLink(c.requesterName)) : null,
      c.crafterName ? h('span', {}, 'Crafter: ', nameLink(c.crafterName)) : null,
      c.reqProf ? h('span', {}, `${cap(c.reqProf)} ${fmtNum(c.reqLevel || 1)}+`) : null,
      c.levelReq && c.kind === 'gear' ? h('span', {}, `Char level ${fmtNum(c.levelReq)}`) : null,
      mine ? h('span', { class: 'wp-badge gold' }, 'Mine') : null,
    ),
    c.note ? h('p', { class: 'small muted' }, `Note: ${c.note}`) : null,
    needList(c.needs),
  );
  const actions = h('div', { class: 'wt-actions' });
  if (accept) {
    actions.append(h('button', {
      class: 'btn gold sm',
      onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/commissions/accept', { id: c.id })),
    }, 'Accept'));
  }
  if (deliver) {
    actions.append(h('button', {
      class: 'btn gold sm',
      onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/commissions/deliver', { id: c.id })),
    }, 'Deliver'));
  }
  if (mine && open) {
    actions.append(h('button', {
      class: 'btn danger sm',
      onclick: async (e) => {
        const yes = await ctx.ask('Cancel commission?', 'The reward goes back to your purse.');
        if (!yes) return;
        act(ctx, e.currentTarget, body, reload, () => api('/api/world/commissions/cancel', { id: c.id }));
      },
    }, 'Cancel'));
  }
  if (actions.children.length) card.append(actions);
  return card;
}

async function commissionsTab(body, ctx, reload) {
  const d = await api('/api/world/commissions');
  if (!body.isConnected) return;
  clear(body);

  const levels = normProfLevels(d.professionLevels);
  body.append(h('div', { class: 'wp-card wt-card' },
    h('h3', {}, 'Crafting commissions'),
    h('p', { class: 'small muted' }, 'Post a request with a Crowns reward. A crafter accepts it, uses materials and delivers the item to your inventory.'),
    levels.length ? h('div', { class: 'wt-chips' }, ...levels.map(p => h('span', { class: 'wp-badge' }, `${p.name} ${fmtNum(p.level)}`))) : null,
  ));

  const kindSel = select([['gear', 'Gear'], ['potion', 'Potion']], { 'aria-label': 'Commission kind' });
  const slotSel = select(GEAR_SLOTS.map(s => [s, SLOT_LABEL[s] || cap(s)]), { 'aria-label': 'Gear slot' });
  const tierSel = select(Array.from({ length: 10 }, (_, i) => [String(i), `Tier ${i + 1}`]), { 'aria-label': 'Tier' });
  const potionSel = select(Object.entries(POTION_LABEL).map(([k, v]) => [k, v]), { 'aria-label': 'Potion' });
  const qtyIn = input({ type: 'number', min: '1', max: '20', value: '1', 'aria-label': 'Quantity' });
  const rewardIn = input({ type: 'number', min: '100', step: '50', value: '500', 'aria-label': 'Reward in Crowns' });
  const noteIn = input({ type: 'text', maxlength: '120', placeholder: 'Optional note for the crafter', 'aria-label': 'Note' });
  const gearBox = h('div', { class: 'wt-inline' },
    field('Gear slot', slotSel), field('Tier', tierSel));
  const potionBox = h('div', { class: 'wt-inline', style: { display: 'none' } }, field('Potion', potionSel));
  const preview = h('div', { class: 'wt-preview small muted' });
  const recipes = Array.isArray(d.recipes) ? d.recipes : [];

  const syncKind = () => {
    const gear = kindSel.value === 'gear';
    gearBox.style.display = gear ? '' : 'none';
    potionBox.style.display = gear ? 'none' : '';
    if (gear) qtyIn.value = '1';
    qtyIn.disabled = gear;
    updatePreview();
  };
  const updatePreview = () => {
    const gear = kindSel.value === 'gear';
    const r = recipes.find(x => gear
      ? (x.slot === slotSel.value && Number(x.tier) === Number(tierSel.value))
      : (x.potion === potionSel.value && (x.prof === 'alchemist' || x.kind === 'potion')));
    if (r) {
      const needs = (r.needs || []).map(n => `${n.name} ${fmtNum(n.have || 0)}/${fmtNum(n.need || 0)}`).join(', ');
      preview.textContent = `Recipe: ${r.label || r.name || r.itemId || 'selected item'}${r.reqProf || r.prof ? ` · ${cap(r.reqProf || r.prof)} ${fmtNum(r.reqLevel || r.req || 1)}+` : ''}${needs ? ` · Needs: ${needs}` : ''}`;
    } else {
      preview.textContent = gear
        ? `${SLOT_LABEL[slotSel.value]} at Tier ${Number(tierSel.value) + 1} for your class.`
        : `${POTION_LABEL[potionSel.value]} from an Alchemist.`;
    }
  };
  kindSel.addEventListener('change', syncKind);
  slotSel.addEventListener('change', updatePreview);
  tierSel.addEventListener('change', updatePreview);
  potionSel.addEventListener('change', updatePreview);
  const createBtn = h('button', { class: 'btn gold' }, 'Post commission');
  createBtn.addEventListener('click', async () => {
    const gear = kindSel.value === 'gear';
    const payload = {
      kind: gear ? 'gear' : 'potion',
      qty: gear ? 1 : Math.max(1, Math.min(20, numVal(qtyIn, 1))),
      reward: Math.max(100, numVal(rewardIn, 100)),
      note: noteIn.value.trim(),
    };
    if (gear) { payload.slot = slotSel.value; payload.tier = Number(tierSel.value); }
    else payload.potion = potionSel.value;
    const res = await act(ctx, createBtn, body, reload, () => api('/api/world/commissions/create', payload));
    if (res) { /* state + reload handled by act */ }
  });
  body.append(h('div', { class: 'wp-card wt-card wt-form' },
    h('h3', {}, 'Post a commission'),
    field('Item kind', kindSel),
    gearBox, potionBox,
    h('div', { class: 'wt-inline' },
      field('Quantity', qtyIn),
      field('Reward (Crowns)', rewardIn, 'Minimum 100 Crowns. Held until delivery.'),
    ),
    field('Note', noteIn),
    preview,
    h('div', { class: 'wt-actions' }, createBtn),
  ));
  syncKind();

  const seen = new Set();
  const rows = [];
  const addSection = (title, list) => {
    if (!Array.isArray(list)) return;
    const fresh = list.filter(c => c && !seen.has(c.id)).filter(c => { seen.add(c.id); return true; });
    if (!fresh.length) return;
    rows.push(h('h3', { class: 'wt-sec-title' }, title));
    rows.push(h('div', { class: 'wp-grid wt-grid' }, ...fresh.map(c => commissionCard(c, ctx, body, reload))));
  };
  addSection('My open commissions', d.myOpen);
  addSection('My commissions', d.mine);
  addSection('Commissions I accepted', d.myWork);
  addSection('Open board', d.open);
  if (!rows.length) body.append(h('div', { class: 'empty' }, 'No commissions yet. Post one above or check back later.'));
  else body.append(...rows);
}

/* --------------------------------------------------------------- socketing */
async function socketingTab(body, ctx, reload) {
  const d = await api('/api/world/socketing');
  if (!body.isConnected) return;
  clear(body);
  const gems = d.gems || {};
  const info = d.gemInfo || null;
  const gear = Array.isArray(d.gear) ? d.gear : [];

  body.append(h('div', { class: 'wp-card wt-card' },
    h('h3', {}, 'Gem socketing'),
    h('p', { class: 'small muted' }, 'Place gems into gear for extra stats. Removing a gem returns it to your pouch. Common and Fine gear have 1 socket, Superior and Radiant gear have 2, Legendary gear has 3. Pouch gemstones and socketable Gem and Spiritstone items share these sockets.'),
    h('div', { class: 'wt-gem-list' }, ...GEMS.map(([key, fallback]) => h('div', { class: `wt-gem ${(gems[key] || 0) > 0 ? '' : 'empty'}` },
      h('b', {}, gemName(info, key)),
      h('span', { class: 'wp-badge' }, `×${fmtNum(gems[key] || 0)}`),
      h('span', { class: 'tiny muted' }, gemBonus(info, key)),
    ))),
  ));

  const upgrades = Array.isArray(d.upgrades) ? d.upgrades : [];
  if (upgrades.length) {
    body.append(h('div', { class: 'wp-card wt-card' },
      h('h3', {}, 'Upgrade gemstones'),
      h('p', { class: 'small muted' }, 'Combine 10 gemstones into one of the next tier for a bigger socket bonus. Safe upgrades always succeed. Risky upgrades have a 50% chance: a failed upgrade destroys all 10 gemstones used.'),
      h('div', { class: 'wt-gem-list' }, ...upgrades.map(u => {
        const have = Number(u.have) || 0;
        const enough = have >= u.need;
        const chancePct = Math.round((Number(u.chance) || 0) * 100);
        const btn = h('button', {
          class: 'btn sm gold', disabled: !enough,
          onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            try {
              const res = await api('/api/world/socketing/upgrade', { from: u.from });
              if (res && res.state) ctx.setState(res.state);
              ctx.toast(res.text || (res.success ? 'Upgrade complete.' : 'Upgrade failed.'), res.success ? 'good' : 'error');
              if (body.isConnected) await reload();
            } catch (err) {
              ctx.toast(err.message || 'Something went wrong.', 'error');
              if (b.isConnected) b.disabled = false;
            }
          },
        }, u.destroys ? `Risky upgrade: ${u.need} ${u.fromName}s → 1 ${u.toName} (${chancePct}%)` : `Upgrade: ${u.need} ${u.fromName}s → 1 ${u.toName}`);
        return h('div', { class: `wt-gem ${enough ? '' : 'empty'}` },
          h('b', {}, `${u.fromName} → ${u.toName}`),
          h('span', { class: 'wp-badge' }, `${fmtNum(have)} / ${u.need}`),
          h('span', { class: 'tiny muted' }, u.destroys ? `${chancePct}% success. Failure destroys all ${u.need} ${u.fromName}s.` : `${chancePct}% success.`),
          btn,
        );
      })),
    ));
  }

  if (!gear.length) {
    body.append(h('div', { class: 'empty' }, 'You have no gear to socket.'));
    return;
  }
  body.append(h('div', { class: 'wp-grid wt-grid' }, ...gear.map(g => {
    const sockets = Array.isArray(g.sockets) ? g.sockets : [];
    const max = Number(g.max || 0);
    const card = h('div', { class: `wp-card wt-card ${g.equipped ? 'wt-mine' : ''}` },
      h('div', { class: 'wt-card-head' },
        h('b', {}, g.name || `Gear #${g.invId}`),
        h('span', { class: 'wp-badge' }, `${g.equipped ? 'Equipped · ' : ''}${SLOT_LABEL[g.slot] || cap(g.slot)}`),
      ),
      h('div', { class: 'wt-meta' }, h('span', {}, `${rarityName(g.rarity)} · Tier ${fmtNum((Number(g.tier) || 0) + 1)}`), h('span', {}, `Sockets ${sockets.length} / ${max}`)),
      h('div', { class: 'wt-sockets' },
        ...sockets.map((sock, i) => h('span', { class: 'wt-socket filled' },
          `${gemName(info, sock)} `,
          h('button', {
            class: 'wt-x', title: 'Remove gem',
            onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/socketing/remove', { invId: g.invId, index: i })),
          }, '×'),
        )),
        ...Array.from({ length: Math.max(0, max - sockets.length) }, () => h('span', { class: 'wt-socket' }, 'Empty')),
      ),
    );
    if (sockets.length < max) {
      const avail = GEMS.filter(([key]) => Number(gems[key] || 0) > 0);
      const actionRow = h('div', { class: 'wt-actions' });
      if (avail.length) {
        for (const [key] of avail) {
          actionRow.append(h('button', {
            class: 'btn sm',
            title: gemBonus(info, key),
            onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/socketing/add', { invId: g.invId, gem: key }), () => `${gemName(info, key)} socketed.`),
          }, `Add ${gemName(info, key)}`));
        }
      } else {
        actionRow.append(h('span', { class: 'tiny muted' }, 'No gems to socket. Find pouch gemstones in battles, Gems and Spiritstones in Red Starlight Gift Bags, and treasure bonus chambers.'));
      }
      card.append(actionRow);
    }
    return card;
  })));
}

/* ------------------------------------------------------------ player shops */
async function shopsTab(body, ctx, reload) {
  const d = await api('/api/world/shops');
  const meName = ctx.user.username;
  let ownView = null;
  if (d.mine) {
    try { ownView = await api(`/api/world/shops/view?user=${encodeURIComponent(meName)}`); } catch { ownView = null; }
  }
  let targetView = null;
  if (shopTarget && shopTarget !== meName) {
    try { targetView = await api(`/api/world/shops/view?user=${encodeURIComponent(shopTarget)}`); }
    catch (err) { ctx.toast(err.message, 'error'); shopTarget = null; }
  }
  if (!body.isConnected) return;
  clear(body);

  // Open or rename my shop.
  const nameIn = input({ type: 'text', maxlength: '40', value: d.mine?.name || '', placeholder: 'Shop name', 'aria-label': 'Shop name' });
  const mottoIn = input({ type: 'text', maxlength: '120', value: d.mine?.motto || '', placeholder: 'Short motto', 'aria-label': 'Shop motto' });
  const openBtn = h('button', { class: 'btn gold' }, d.mine ? 'Save shop' : 'Open shop');
  openBtn.addEventListener('click', () => {
    const name = nameIn.value.trim();
    if (name.length < 2) { ctx.toast('Enter a shop name.', 'error'); return; }
    act(ctx, openBtn, body, reload, () => api('/api/world/shops/open', { name, motto: mottoIn.value.trim() }));
  });
  body.append(h('div', { class: 'wp-card wt-card wt-form' },
    h('h3', {}, d.mine ? `My shop: ${d.mine.name}` : 'Open your own shop'),
    h('p', { class: 'small muted' }, 'A shop sells items from your inventory. You get 95% of each sale. Buyers can visit at any time.'),
    h('div', { class: 'wt-inline' }, field('Shop name', nameIn), field('Motto', mottoIn)),
    h('div', { class: 'wt-actions' }, openBtn),
    d.mine ? h('p', { class: 'tiny muted' }, `Visits: ${fmtNum(d.mine.visits || 0)} · Items for sale: ${fmtNum(d.mine.itemCount ?? (ownView?.items || []).length)}`) : null,
  ));

  // Stock and unlist controls for my shop.
  if (d.mine) {
    const items = ownView?.items || d.mine.items || [];
    if (items.length) {
      body.append(h('div', { class: 'wp-card wt-card' },
        h('h3', {}, 'Items in my shop'),
        h('div', { class: 'wt-list' }, ...items.map(it => h('div', { class: 'wt-row' },
          h('div', { class: 'wt-row-main' },
            h('b', {}, it.name || it.itemId),
            h('span', { class: 'tiny muted' }, ` ×${fmtNum(it.qty || 1)} · ${fmtMoney(it.price)} each${it.rarity ? ` · ${rarityName(it.rarity)}` : ''}`),
          ),
          h('button', {
            class: 'btn sm ghost',
            onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/shops/unlist', { id: it.id })),
          }, 'Unlist'),
        ))),
      ));
    }
    const inv = Array.isArray(d.inventory) ? d.inventory : [];
    const invSel = select(inv.map(i => [String(i.id), `${i.name}${i.qty > 1 || i.kind !== 'gear' ? ` ×${fmtNum(i.qty)}` : ''}${i.cls ? ` (${i.cls})` : ''}`]), { 'aria-label': 'Item to sell' });
    const listQty = input({ type: 'number', min: '1', value: '1', 'aria-label': 'Quantity' });
    const listPrice = input({ type: 'number', min: '1', value: '100', 'aria-label': 'Price in Crowns' });
    const listBtn = h('button', { class: 'btn gold sm' }, 'List item');
    listBtn.addEventListener('click', () => {
      if (!inv.length) return;
      act(ctx, listBtn, body, reload, () => api('/api/world/shops/list', {
        invId: Number(invSel.value), qty: Math.max(1, numVal(listQty, 1)), price: Math.max(1, numVal(listPrice, 1)),
      }));
    });
    body.append(h('div', { class: 'wp-card wt-card wt-form' },
      h('h3', {}, 'Add an item to my shop'),
      inv.length
        ? h('div', { class: 'wt-inline' }, field('Item', invSel), field('Quantity', listQty), field('Price each (Crowns)', listPrice))
        : h('p', { class: 'small muted' }, 'Your inventory has no spare items to list. Unequip gear first.'),
      inv.length ? h('div', { class: 'wt-actions' }, listBtn) : null,
    ));
  }

  // Viewed shop panel.
  const view = targetView || (shopTarget === meName ? ownView : null);
  if (view && view.shop) {
    const s = view.shop;
    const vItems = Array.isArray(view.items) ? view.items : [];
    body.append(h('div', { class: 'wp-card wt-card wt-view-panel' },
      h('div', { class: 'wt-card-head' },
        h('h3', {}, s.name || `${s.ownerName || s.username || shopTarget}'s shop`),
        h('button', { class: 'btn sm ghost', onclick: () => { shopTarget = null; reload(); } }, 'Close shop'),
      ),
      h('div', { class: 'wt-meta' },
        s.ownerName || s.username ? h('span', {}, 'Owner: ', nameLink(s.ownerName || s.username)) : null,
        h('span', {}, `Visits ${fmtNum(s.visits || 0)}`),
        s.motto ? h('span', { class: 'muted' }, `“${s.motto}”`) : null,
      ),
      vItems.length
        ? h('div', { class: 'wt-list' }, ...vItems.map(it => {
          const qtyIn = input({ type: 'number', min: '1', max: String(it.qty || 1), value: '1', 'aria-label': 'Buy quantity' });
          const buyBtn = h('button', { class: 'btn gold sm' }, `Buy · ${fmtMoney(it.price)}`);
          buyBtn.addEventListener('click', () => {
            const qty = Math.max(1, Math.min(Number(it.qty) || 1, numVal(qtyIn, 1)));
            act(ctx, buyBtn, body, reload, () => api('/api/world/shops/buy', { id: it.id, qty }));
          });
          return h('div', { class: 'wt-row' },
            h('div', { class: 'wt-row-main' },
              h('b', {}, it.name || it.itemId),
              h('span', { class: 'tiny muted' }, ` ×${fmtNum(it.qty)} · ${fmtMoney(it.price)} each${it.rarity ? ` · ${rarityName(it.rarity)}` : ''}`),
            ),
            view.mine
              ? h('button', { class: 'btn sm ghost', onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/shops/unlist', { id: it.id })) }, 'Unlist')
              : h('div', { class: 'wt-inline tight' }, qtyIn, buyBtn),
          );
        }))
        : h('p', { class: 'small muted' }, 'This shop has no items for sale.'),
    ));
  }

  // Shop directory.
  const shops = Array.isArray(d.shops) ? d.shops : [];
  body.append(h('h3', { class: 'wt-sec-title' }, `Shop directory (${fmtNum(shops.length)})`));
  if (!shops.length) {
    body.append(h('div', { class: 'empty' }, 'No shops are open yet. Open the first one above.'));
  } else {
    body.append(h('div', { class: 'wp-grid wt-grid' }, ...shops.map(s => h('div', { class: 'wp-card wt-card' },
      h('div', { class: 'wt-card-head' },
        h('b', {}, s.name),
        s.userId === ctx.user.id ? h('span', { class: 'wp-badge gold' }, 'Mine') : null,
      ),
      h('div', { class: 'wt-meta' },
        h('span', {}, nameLink(s.username)),
        h('span', {}, `${fmtNum(s.itemCount ?? 0)} items`),
        h('span', {}, `${fmtNum(s.visits || 0)} visits`),
      ),
      s.motto ? h('p', { class: 'small muted' }, s.motto) : null,
      h('div', { class: 'wt-actions' },
        h('button', { class: 'btn sm gold', onclick: () => { shopTarget = s.username; reload(); } }, 'Visit shop'),
      ),
    ))));
  }
}

/* ------------------------------------------------------------- market desk */
async function marketdeskTab(body, ctx, reload) {
  const d = await api('/api/world/marketdesk');
  if (!body.isConnected) return;
  clear(body);

  const names = {};
  const opts = [];
  const addOpt = (itemId, name, have) => {
    if (!itemId || names[itemId]) return;
    names[itemId] = name || itemId;
    opts.push({ itemId, name: name || itemId, have: have || 0 });
  };
  for (const o of (Array.isArray(d.itemOptions) ? d.itemOptions : [])) addOpt(o.itemId, o.name, o.have);
  for (const o of (Array.isArray(d.buyOrders) ? d.buyOrders : [])) addOpt(o.itemId, o.name || o.itemName);
  for (const o of (Array.isArray(d.myBuyOrders) ? d.myBuyOrders : [])) addOpt(o.itemId, o.name || o.itemName);
  for (const o of (Array.isArray(d.history) ? d.history : [])) addOpt(o.itemId, o.name);
  for (const o of (Array.isArray(d.watchlist) ? d.watchlist : [])) addOpt(o.itemId, o.name);
  const lowest = Array.isArray(d.lowestSells)
    ? d.lowestSells
    : Object.entries(d.lowestSells || {}).map(([itemId, v]) => (typeof v === 'object' ? { itemId, ...v } : { itemId, price: v }));
  for (const o of lowest) addOpt(o.itemId, o.name || o.itemName);
  const optName = (id) => names[id] || id;

  const alerts = Array.isArray(d.alerts) ? d.alerts : [];
  if (alerts.length) {
    body.append(h('div', { class: 'wp-card wt-card wt-alert-card' },
      h('h3', {}, 'Market alerts'),
      ...alerts.map(a => h('div', { class: 'wt-alert' },
        typeof a === 'string' ? a : (a.message || `${a.name || optName(a.itemId)}: best sell price is ${fmtMoney(a.lowestSell ?? a.price)} (limit ${fmtMoney(a.maxPrice)}).`))),
    ));
  }

  const buyOrderOpts = opts.length ? opts : [{ itemId: '', name: 'No items', have: 0 }];
  const boItem = select(buyOrderOpts.map(o => [o.itemId, `${o.name} (you hold ${fmtNum(o.have)})`]), { 'aria-label': 'Item for buy order' });
  const boQty = input({ type: 'number', min: '1', max: '999', value: '1', 'aria-label': 'Quantity' });
  const boPrice = input({ type: 'number', min: '1', value: '100', 'aria-label': 'Price each' });
  const boBtn = h('button', { class: 'btn gold sm' }, 'Place buy order');
  boBtn.addEventListener('click', () => {
    if (!boItem.value) { ctx.toast('Pick an item first.', 'error'); return; }
    act(ctx, boBtn, body, reload, () => api('/api/world/marketdesk/buyorder', {
      itemId: boItem.value, qty: Math.max(1, numVal(boQty, 1)), price: Math.max(1, numVal(boPrice, 1)),
    }));
  });
  body.append(h('div', { class: 'wp-card wt-card wt-form' },
    h('h3', {}, 'Place a buy order'),
    h('p', { class: 'small muted' }, 'Name your price and amount. The Crowns are held until a seller fills the order or you cancel it.'),
    h('div', { class: 'wt-inline' }, field('Item', boItem), field('Quantity', boQty), field('Price each (Crowns)', boPrice)),
    h('div', { class: 'wt-actions' }, boBtn),
  ));

  const myOrders = Array.isArray(d.myBuyOrders) ? d.myBuyOrders : [];
  body.append(h('h3', { class: 'wt-sec-title' }, 'My buy orders'));
  if (myOrders.length) {
    body.append(h('div', { class: 'wt-list' }, ...myOrders.map(o => {
      const remaining = Number(o.qty ?? o.remaining ?? 0);
      const cancelBtn = h('button', { class: 'btn sm danger' }, 'Cancel');
      cancelBtn.addEventListener('click', async () => {
        const yes = await ctx.ask('Cancel buy order?', 'The remaining Crowns go back to your purse.');
        if (!yes) return;
        act(ctx, cancelBtn, body, reload, () => api('/api/world/marketdesk/cancel', { id: o.id }));
      });
      return h('div', { class: 'wt-row' },
        h('div', { class: 'wt-row-main' },
          h('b', {}, o.name || o.itemName || optName(o.itemId)),
          h('span', { class: 'tiny muted' }, ` ×${fmtNum(remaining)} · ${fmtMoney(o.price)} each`),
          o.created ? h('span', { class: 'tiny muted' }, ` · expires ${new Date(o.expires || o.created).toLocaleString('en-GB')}`) : null,
        ),
        cancelBtn,
      );
    })));
  } else body.append(h('p', { class: 'small muted' }, 'You have no buy orders.'));

  const orders = (Array.isArray(d.buyOrders) ? d.buyOrders : []).filter(o => !o.mine && Number(o.qty ?? o.remaining ?? 0) > 0);
  if (orders.length) {
    body.append(h('h3', { class: 'wt-sec-title' }, 'Open buy orders — sell to them'));
    body.append(h('div', { class: 'wt-list' }, ...orders.map(o => {
      const maxQty = Number(o.qty ?? o.remaining ?? 1);
      const fillQty = input({ type: 'number', min: '1', max: String(maxQty), value: '1', 'aria-label': 'Quantity to sell' });
      const fillBtn = h('button', { class: 'btn gold sm' }, 'Sell');
      fillBtn.addEventListener('click', () => {
        act(ctx, fillBtn, body, reload, () => api('/api/world/marketdesk/fill', {
          id: o.id, qty: Math.max(1, Math.min(maxQty, numVal(fillQty, 1))),
        }));
      });
      return h('div', { class: 'wt-row' },
        h('div', { class: 'wt-row-main' },
          h('b', {}, o.name || o.itemName || optName(o.itemId)),
          h('span', { class: 'tiny muted' }, ` ×${fmtNum(maxQty)} · pays ${fmtMoney(o.price)} each${o.username || o.buyerName ? ` · ${o.username || o.buyerName}` : ''}`),
        ),
        h('div', { class: 'wt-inline tight' }, fillQty, fillBtn),
      );
    })));
  }

  // Watch list.
  const watchOpts = opts.length ? opts : [{ itemId: '', name: 'No items', have: 0 }];
  const watchItem = select(watchOpts.map(o => [o.itemId, o.name]), { 'aria-label': 'Item to watch' });
  const watchPrice = input({ type: 'number', min: '0', value: '100', 'aria-label': 'Alert price' });
  const watchBtn = h('button', { class: 'btn sm' }, 'Set alert');
  watchBtn.addEventListener('click', () => {
    if (!watchItem.value) { ctx.toast('Pick an item first.', 'error'); return; }
    act(ctx, watchBtn, body, reload, () => api('/api/world/marketdesk/watch', {
      itemId: watchItem.value, maxPrice: Math.max(0, numVal(watchPrice, 0)),
    }));
  });
  body.append(h('div', { class: 'wp-card wt-card wt-form' },
    h('h3', {}, 'Price alerts'),
    h('p', { class: 'small muted' }, 'Set the highest price you want to pay. The alert shows when the lowest market listing is at or below it. Set 0 to remove an alert.'),
    h('div', { class: 'wt-inline' }, field('Item', watchItem), field('Alert at or below (Crowns)', watchPrice)),
    h('div', { class: 'wt-actions' }, watchBtn),
  ));
  const watchlist = Array.isArray(d.watchlist) ? d.watchlist : [];
  if (watchlist.length) {
    body.append(h('div', { class: 'wt-list' }, ...watchlist.map(w => {
      const rm = h('button', { class: 'btn sm ghost' }, 'Remove');
      rm.addEventListener('click', () => act(ctx, rm, body, reload, () => api('/api/world/marketdesk/watch', { itemId: w.itemId, maxPrice: 0 })));
      return h('div', { class: `wt-row ${w.alert ? 'wt-alert-row' : ''}` },
        h('div', { class: 'wt-row-main' },
          h('b', {}, w.name || optName(w.itemId)),
          h('span', { class: 'tiny muted' }, `Alert ≤ ${fmtMoney(w.maxPrice)} · Lowest sell ${w.lowestSell ? fmtMoney(w.lowestSell) : '—'} · Highest buy ${w.highestBuy ? fmtMoney(w.highestBuy) : '—'}`),
          w.alert ? h('span', { class: 'wp-badge gold' }, 'Alert') : null,
        ),
        rm,
      );
    })));
  }

  const history = Array.isArray(d.history) ? d.history : [];
  body.append(h('h3', { class: 'wt-sec-title' }, 'Price history'));
  if (history.length) {
    body.append(h('div', { class: 'wt-table-wrap' }, h('table', { class: 'table wt-table' },
      h('thead', {}, h('tr', {}, ['Item', 'Last', 'Average', 'Low', 'High', 'Trades'].map(t => h('th', {}, t)))),
      h('tbody', {}, ...history.map(r => h('tr', {},
        h('td', {}, r.name || optName(r.itemId)),
        h('td', {}, fmtMoney(r.last)),
        h('td', {}, fmtMoney(r.avg)),
        h('td', {}, fmtMoney(r.low)),
        h('td', {}, fmtMoney(r.high)),
        h('td', {}, fmtNum(r.count)),
      ))),
    )));
  } else body.append(h('p', { class: 'small muted' }, 'No market trades are recorded yet.'));

  if (lowest.length) {
    body.append(h('h3', { class: 'wt-sec-title' }, 'Lowest market listings'));
    body.append(h('div', { class: 'wt-list' }, ...lowest.slice(0, 12).map(l => h('div', { class: 'wt-row' },
      h('div', { class: 'wt-row-main' }, h('b', {}, l.name || l.itemName || optName(l.itemId)),
        h('span', { class: 'tiny muted' }, l.qty ? ` ×${fmtNum(l.qty)}` : '')),
      h('b', { class: 'gold' }, l.price !== undefined ? fmtMoney(l.price) : fmtMoney(l.lowestSell || 0)),
    ))));
  }
}

/* -------------------------------------------------------------- rare nodes */
function normRareNodes(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([key, v]) => ({ key, ...(typeof v === 'object' ? v : { name: String(v) }) }));
  }
  return [];
}

async function raregatherTab(body, ctx, reload) {
  const d = await api('/api/world/raregather');
  if (!body.isConnected) return;
  clear(body);
  const gp = Number(d.gp ?? 0), gpMax = Number(d.gpMax ?? 200), cost = Number(d.cost ?? 30);
  const nodes = normRareNodes(d.nodes);
  const nowT = Date.now();

  body.append(h('div', { class: 'wp-card wt-card' },
    h('h3', {}, 'Rare gathering nodes'),
    h('p', { class: 'small muted' }, 'Rare nodes rotate every 15 minutes. You can gather each node once per rotation. Gather them in your selected continent. Each node costs gathering points (GP) and yields rare materials for masterwork crafting, commissions and trading.'),
    h('div', { class: 'kv' }, h('span', {}, 'Gathering points'), h('b', {}, `${fmtNum(gp)} / ${fmtNum(gpMax)}`)),
    bar(gp, gpMax, 'exp'),
    h('p', { class: 'tiny muted', style: { marginTop: '4px' } }, `Each gather costs ${fmtNum(cost)} GP. GP returns over time.`),
  ));

  if (!nodes.length) {
    body.append(h('div', { class: 'empty' }, 'No rare nodes are active right now.'));
    return;
  }
  body.append(h('div', { class: 'wp-grid wt-grid' }, ...nodes.map(n => {
    const gathered = !!n.gathered;
    const active = n.active !== false;
    const left = n.ends ? Math.max(0, Math.ceil((Number(n.ends) - nowT) / 60000)) : null;
    const btn = h('button', {
      class: 'btn gold sm', disabled: gathered || !active,
    }, gathered ? 'Gathered' : `Gather (${fmtNum(cost)} GP)`);
    btn.addEventListener('click', () => act(ctx, btn, body, reload, () => api('/api/world/raregather/gather', { key: n.key })));
    return h('div', { class: `wp-card wt-card ${gathered ? 'wt-dim' : ''}` },
      h('div', { class: 'wt-card-head' },
        h('b', {}, n.name || 'Rare node'),
        h('span', { class: 'wp-badge' }, n.continentName || cap(n.continentId)),
      ),
      h('div', { class: 'wt-meta' },
        h('span', {}, cap(n.prof || 'Gatherer')),
        n.region ? h('span', {}, n.region) : null,
        n.tier !== undefined ? h('span', {}, `Tier ${fmtNum((Number(n.tier) || 0) + 1)}`) : null,
        h('span', { class: 'gold' }, n.rareName || n.rareItem || 'Rare material'),
        left !== null ? h('span', {}, `Resets in ${left}m`) : null,
      ),
      gathered ? h('span', { class: 'wp-badge gold' }, 'Gathered this rotation') : null,
      !active ? h('p', { class: 'tiny muted' }, 'This node is not active.') : null,
      gp < cost && !gathered ? h('p', { class: 'tiny red' }, 'Not enough GP yet.') : null,
      h('div', { class: 'wt-actions' }, btn),
    );
  })));
}

/* ------------------------------------------------------ crafting mastery */
function normMs(ms) { return Array.isArray(ms) ? ms : []; }
function needsFromRecipe(r) {
  if (!r) return [];
  if (Array.isArray(r.needs)) return r.needs;
  if (r.needs && typeof r.needs === 'object') return Object.entries(r.needs).map(([k, v]) => typeof v === 'object' ? { itemId: k, ...v } : { itemId: k, name: cap(k), have: r.have?.[k] ?? 0, need: v });
  return [];
}

async function masteryTab(body, ctx, reload) {
  const d = await api('/api/world/mastery');
  if (!body.isConnected) return;
  clear(body);

  const profs = Array.isArray(d.professions) ? d.professions : [];
  body.append(h('h3', { class: 'wt-sec-title' }, 'Profession mastery'));
  body.append(h('p', { class: 'small muted' }, 'Raise a gathering or crafting profession to reach mastery milestones. Claim each milestone once for bonus materials and rewards.'));
  if (!profs.length) body.append(h('div', { class: 'empty' }, 'No profession data.'));
  body.append(h('div', { class: 'wp-grid wt-grid' }, ...profs.map(p => {
    const level = Number(p.level || 1);
    const need = Number(p.need || 1);
    const exp = Number(p.exp || 0);
    const ms = normMs(p.milestones);
    return h('div', { class: 'wp-card wt-card' },
      h('div', { class: 'wt-card-head' },
        h('b', {}, p.name || cap(p.key)),
        h('span', { class: 'wp-badge' }, `Level ${fmtNum(level)}`),
      ),
      p.rank ? h('div', { class: 'tiny muted' }, `Mastery rank: ${p.rank}`) : null,
      bar(exp, need, 'exp'),
      h('div', { class: 'tiny muted', style: { margin: '4px 0 8px' } }, `${fmtNum(exp)} / ${fmtNum(need)} exp`),
      ...ms.map(m => {
        const unlocked = m.unlocked === true || level >= Number(m.level || 0);
        const claimed = !!m.claimed;
        const btn = h('button', { class: 'btn sm gold', disabled: claimed || !unlocked }, claimed ? 'Claimed' : 'Claim');
        btn.addEventListener('click', () => act(ctx, btn, body, reload, () => api('/api/world/mastery/claim', { prof: p.key, tier: m.tier })));
        return h('div', { class: `wt-ms ${unlocked ? 'open' : 'locked'}` },
          h('div', { class: 'wt-row-main' },
            h('b', {}, m.name || `Milestone ${fmtNum((m.tier ?? 0) + 1)}`),
            h('span', { class: 'tiny muted' }, `Level ${fmtNum(m.level)}${m.desc ? ` · ${m.desc}` : ''}${m.reward ? ` · Reward: ${rewardText(m.reward)}` : ''}`),
          ),
          btn,
        );
      }),
    );
  })));

  // Masterwork crafting.
  const recipes = Array.isArray(d.recipes) ? d.recipes : [];
  const slotsWithRecipes = [...new Set(recipes.map(r => r.slot).filter(Boolean))];
  const slots = slotsWithRecipes.length ? slotsWithRecipes : (d.slots || GEAR_SLOTS).filter(Boolean);
  // Only gear slots make sense for masterwork gear (fall back to gear slots if server sends supply mats).
  const gearSlotList = slots.filter(s => CRAFTER_SLOTS.has(s));
  const slotChoices = gearSlotList.length ? gearSlotList : GEAR_SLOTS;
  const tiers = [...new Set(recipes.map(r => Number(r.tier)).filter(n => Number.isFinite(n)))].sort((a, b) => a - b);
  const tierChoices = tiers.length ? tiers : Array.from({ length: 10 }, (_, i) => i);
  if (!slotChoices.includes(masterySlot)) masterySlot = slotChoices[0];
  if (masteryTier === null || !tierChoices.includes(Number(masteryTier))) masteryTier = tierChoices[0];

  const findRecipe = () => recipes.find(r => r.slot === masterySlot && Number(r.tier) === Number(masteryTier)) || null;
  const slotSel = select(slotChoices.map(s => [s, SLOT_LABEL[s] || cap(s)]), { 'aria-label': 'Masterwork slot' });
  slotSel.value = masterySlot;
  const tierSel = select(tierChoices.map(t => [String(t), `Tier ${Number(t) + 1}`]), { 'aria-label': 'Masterwork tier' });
  tierSel.value = String(masteryTier);
  const recipeBox = h('div', { class: 'wt-preview' });
  const craftBtn = h('button', { class: 'btn gold sm' }, 'Craft masterwork');

  const drawRecipe = () => {
    clear(recipeBox);
    const r = findRecipe();
    if (r) {
      const profName = r.reqProfName || (typeof r.prof === 'string' ? cap(r.prof) : 'Crafter');
      const profReq = Number(r.reqLevel || r.reqProfLevel || 1);
      recipeBox.append(
        h('div', { class: 'wt-row-main' },
          h('b', {}, r.name || r.label || `${rarityName(3)} ${SLOT_LABEL[r.slot] || cap(r.slot)}`),
          h('span', { class: 'tiny muted' }, ` ${profName} ${fmtNum(profReq)}+${r.levelReq ? ` · Char level ${fmtNum(r.levelReq)}` : ''}`),
        ),
        needList(needsFromRecipe(r)),
      );
    } else {
      recipeBox.append(h('p', { class: 'small muted' }, `Masterwork ${SLOT_LABEL[masterySlot] || cap(masterySlot)} at Tier ${Number(masteryTier) + 1} for your class. Crafting needs the right crafting profession level and materials.`));
    }
    craftBtn.disabled = false;
  };
  slotSel.addEventListener('change', () => { masterySlot = slotSel.value; drawRecipe(); });
  tierSel.addEventListener('change', () => { masteryTier = Number(tierSel.value); drawRecipe(); });
  craftBtn.addEventListener('click', () => act(ctx, craftBtn, body, reload, () => api('/api/world/mastery/craft', { slot: masterySlot, tier: Number(masteryTier) })));

  body.append(h('h3', { class: 'wt-sec-title' }, 'Masterwork crafting'));
  body.append(h('div', { class: 'wp-card wt-card wt-form' },
    h('p', { class: 'small muted' }, 'Masterwork gear is made for your class at Radiant rarity. Select a slot and tier, then craft if you have the profession level and materials.'),
    h('div', { class: 'wt-inline' }, field('Gear slot', slotSel), field('Tier', tierSel)),
    recipeBox,
    h('div', { class: 'wt-actions' }, craftBtn),
  ));
  drawRecipe();
}

/* ---------------------------------------------------------------- wardrobe */
async function wardrobeTab(body, ctx, reload) {
  const d = await api('/api/world/wardrobe');
  if (!body.isConnected) return;
  clear(body);
  const looks = Array.isArray(d.looks) ? d.looks : [];
  const owned = Array.isArray(d.owned) ? d.owned : [];
  const slotList = (Array.isArray(d.slots) && d.slots.length ? d.slots : GEAR_SLOTS).map(s => typeof s === 'string' ? s : s.key).filter(Boolean);
  const lookBySlot = Object.fromEntries(looks.filter(l => l && l.slot).map(l => [l.slot, l]));

  body.append(h('div', { class: 'wp-card wt-card' },
    h('h3', {}, 'Wardrobe'),
    h('p', { class: 'small muted' }, 'Change how your gear looks without changing its stats. Any gear you own is added to your wardrobe. Your real equipped piece still gives the stats.'),
    h('div', { class: 'wt-looks' }, ...(slotList.length ? slotList : GEAR_SLOTS).map(slot => {
      const look = lookBySlot[slot];
      const clearBtn = look ? h('button', {
        class: 'btn sm ghost',
        onclick: (e) => act(ctx, e.currentTarget, body, reload, () => api('/api/world/wardrobe/equip', { slot, itemId: '' }), () => 'Look cleared. Your real gear shows again.'),
      }, 'Clear look') : null;
      return h('div', { class: 'wt-look' },
        h('span', { class: 'tiny muted' }, SLOT_LABEL[slot] || cap(slot)),
        h('b', {}, look?.name || 'Original gear look'),
        clearBtn,
      );
    })),
  ));

  const ownedFiltered = owned.filter(o => !o.cls || o.cls === ctx.user.className);
  const slotsOwned = [...new Set(ownedFiltered.map(o => o.slot).filter(Boolean))];
  const palette = slotsOwned.length ? slotsOwned : slotList;
  if (!palette.includes(wardrobeSlot)) wardrobeSlot = palette[0] || GEAR_SLOTS[0];
  const slotSel = select(palette.map(s => [s, SLOT_LABEL[s] || cap(s)]), { 'aria-label': 'Wardrobe slot' });
  slotSel.value = wardrobeSlot;
  const listBox = h('div', { class: 'wp-grid wt-grid' });

  const drawOwned = () => {
    clear(listBox);
    const activeLook = lookBySlot[wardrobeSlot];
    const items = ownedFiltered.filter(o => o.slot === wardrobeSlot);
    if (!items.length) {
      listBox.append(h('div', { class: 'empty' }, 'No looks collected for this slot yet. Find or craft gear to add looks.'));
      return;
    }
    for (const it of items) {
      const isActive = activeLook && activeLook.itemId === it.itemId;
      const unlocked = it.unlocked !== false;
      const btn = h('button', {
        class: `btn sm ${isActive ? 'ghost' : 'gold'}`, disabled: !unlocked,
        onclick: (e) => {
          const itemId = isActive ? '' : it.itemId;
          act(ctx, e.currentTarget, body, reload, () => api('/api/world/wardrobe/equip', { slot: wardrobeSlot, itemId }),
            () => (isActive ? 'Look cleared. Your real gear shows again.' : `Now wearing the look of ${it.name}.`));
        },
      }, isActive ? 'Worn · clear' : unlocked ? 'Wear look' : 'Locked');
      listBox.append(h('div', { class: `wp-card wt-card ${isActive ? 'wt-mine' : ''}` },
        h('div', { class: 'wt-card-head' },
          h('b', {}, it.name || it.itemId),
          isActive ? h('span', { class: 'wp-badge gold' }, 'Active look') : null,
        ),
        h('div', { class: 'wt-meta' },
          h('span', {}, SLOT_LABEL[it.slot] || cap(it.slot)),
          it.rarity !== undefined && it.rarity !== null ? h('span', {}, rarityName(it.rarity)) : null,
          it.cls ? h('span', {}, it.cls) : null,
          h('span', { class: unlocked ? 'green' : 'red' }, unlocked ? 'Unlocked' : 'Not unlocked'),
        ),
        h('div', { class: 'wt-actions' }, btn),
      ));
    }
  };
  slotSel.addEventListener('change', () => { wardrobeSlot = slotSel.value; drawOwned(); });
  drawOwned();
  body.append(h('div', { class: 'wp-card wt-card wt-form' },
    h('h3', {}, 'Collected gear looks'),
    field('Slot', slotSel),
    listBox,
  ));
}

/* -------------------------------------------------------------- casino cup */
function casinoResultPanel(r) {
  if (!r) return null;
  if (typeof r === 'string') return h('div', { class: 'wp-card wt-card wt-casino-result' }, h('p', {}, r));
  const lines = Array.isArray(r.lines) ? r.lines : (Array.isArray(r.detail) ? r.detail : (typeof r.detail === 'string' ? r.detail.split('\n') : []));
  return h('div', { class: 'wp-card wt-card wt-casino-result' },
    h('h3', {}, 'Your cup result'),
    r.text ? h('p', {}, r.text) : null,
    h('div', { class: 'wt-meta' },
      r.score !== undefined ? h('span', {}, `Score: ${fmtNum(r.score)}`) : null,
      r.rank !== undefined ? h('span', {}, `Rank: #${fmtNum(r.rank)}`) : null,
      r.win ? h('span', { class: 'gold' }, `Prize: ${fmtMoney(r.win)}`) : null,
    ),
    lines.length ? h('div', { class: 'fight-log wt-result-log' }, ...lines.map(l => h('p', {}, l))) : null,
  );
}

async function casinoTab(body, ctx, reload) {
  const d = await api('/api/world/casino');
  if (!body.isConnected) return;
  clear(body);
  const t = d.tournament || d;
  const buyin = Number(t.buyin ?? 500);
  const prizePool = Number(t.prizePool ?? 0);
  const canEnter = t.canEnter !== false && d.canEnter !== false;
  const entries = Array.isArray(t.entries) ? t.entries : [];
  const ends = t.ends ? new Date(t.ends).toLocaleString('en-GB') : null;

  body.append(h('div', { class: 'wp-card wt-card wt-casino-head' },
    h('div', { class: 'wt-card-head' },
      h('h3', {}, t.name || 'Daily Casino Cup'),
      h('span', { class: 'wp-badge gold' }, t.theme || 'Daily'),
    ),
    h('p', { class: 'small muted' }, 'Pay the entry fee and play three casino hands. Your score goes on the board against eight house rivals. First place wins 50% of the prize pool, second wins 25% and third wins 10%. One entry per day.'),
    h('div', { class: 'wt-meta' },
      h('span', {}, 'Entry: ', h('b', { class: 'gold' }, fmtMoney(buyin))),
      h('span', {}, 'Prize pool: ', h('b', { class: 'gold' }, fmtMoney(prizePool))),
      ends ? h('span', {}, `Ends ${ends}`) : null,
    ),
    h('div', { class: 'wt-actions' },
      h('button', {
        class: 'btn gold', disabled: !canEnter,
        onclick: async (e) => {
          const btn = e.currentTarget;
          const yes = await ctx.ask('Enter the casino cup?', `Pay ${fmtMoney(buyin)} Crowns to play three hands.`);
          if (!yes) return;
          const res = await act(ctx, btn, body, reload, () => api('/api/world/casino/enter', {}), r => r.text || 'Cup finished.');
          if (res) lastCasino = res;
        },
      }, canEnter ? `Enter cup · ${fmtMoney(buyin)}` : 'Already entered today'),
    ),
  ));

  const mine = d.myEntry || t.myEntry || null;
  const shownResult = lastCasino || d.lastResult || t.lastResult ||
    (mine ? { score: mine.score, rank: mine.rank, win: mine.prize, lines: mine.detail || [] } : null);
  if (shownResult) body.append(casinoResultPanel(shownResult));

  body.append(h('h3', { class: 'wt-sec-title' }, 'Cup standings'));
  if (!entries.length) {
    body.append(h('div', { class: 'empty' }, 'No entries yet today. Enter first to set the score.'));
  } else {
    body.append(h('div', { class: 'wt-table-wrap' }, h('table', { class: 'table wt-table' },
      h('thead', {}, h('tr', {}, ['Rank', 'Player', 'Score', 'Hands'].map(x => h('th', {}, x)))),
      h('tbody', {}, ...entries.map((en, i) => h('tr', { class: en.mine ? 'wt-mine-row' : '' },
        h('td', {}, `#${fmtNum(en.rank ?? (i + 1))}`),
        h('td', {}, en.npc ? h('span', { class: 'muted' }, en.username || en.name || 'House rival') : nameLink(en.username || en.name || 'Player'),
          en.mine ? h('span', { class: 'wp-badge gold', style: { marginLeft: '6px' } }, 'You') : null),
        h('td', {}, fmtNum(en.score)),
        h('td', { class: 'small muted' }, en.detail || (Array.isArray(en.lines) ? en.lines.join(' ') : '')),
      ))),
    )));
  }
}

const LOADERS = {
  commissions: commissionsTab,
  socketing: socketingTab,
  shops: shopsTab,
  marketdesk: marketdeskTab,
  raregather: raregatherTab,
  mastery: masteryTab,
  wardrobe: wardrobeTab,
  casino: casinoTab,
};
