// Market, shop and Spiritstone Temple panels.
import { api } from './api.js';
import { h, clear, fmtMoney, fmtNum, toast, ask } from './ui.js';

// Rough value hints used only to pre-fill price boxes.
const BASE_PRICE = {
  gem: 5000, jade: 250, token: 150000,
  orb_basic: 2500, orb_greater: 12000, orb_master: 60000, orb_legendary: 300000,
  small_heal: 40, heal: 160, greater_heal: 700,
};

function basePrice(item) {
  if (item.kind === 'map') return Math.max(5000, item.price || 0);
  return BASE_PRICE[item.itemId] || 500;
}

function suggestPrice(item) {
  if (item.kind === 'gear') return Math.max(100, Math.round((item.power || 1) * 50));
  return basePrice(item);
}

function sellValue(item) {
  if (item.kind === 'gear') return Math.max(30, Math.round((item.power || 1) * 20));
  return Math.max(10, Math.round(basePrice(item) * 0.4));
}

function tabs(items, current, onPick) {
  return h('div', { class: 'tabs' }, items.map(([key, label]) =>
    h('button', {
      class: key === current ? 'on' : '',
      onclick: () => onPick(key),
    }, label)));
}

function applyState(ctx, res, fallback) {
  if (res && res.state) ctx.setState(res.state);
  else if (fallback) ctx.refresh();
}

function sellable(ctx) {
  return (ctx.state.inventory || []).filter(i => !i.equipped && i.qty > 0 && i.kind !== 'mount');
}

// ---------------------------------------------------------------- market ---
export async function renderMarket(root, ctx) {
  clear(root);
  let tab = 'buy';
  let data = null;
  let error = '';

  const body = h('div', {});
  const tabBar = h('div', {});
  const panel = h('div', { class: 'panel' },
    h('h2', {}, 'Market', h('span', { class: 'spacer' }),
      h('span', { class: 'tag gold' }, fmtMoney(ctx.user.gold))),
    h('p', { class: 'muted small' },
      'Listings last 7 days. A 5% fee is taken from the sale price when an item sells. Buy orders are not open yet. You only see gear for your class.'),
    tabBar,
    body,
  );
  root.append(panel);

  function paintTabs() {
    clear(tabBar);
    tabBar.append(tabs([['buy', 'Buy'], ['sell', 'Sell / my listings']], tab, (k) => {
      tab = k;
      paintTabs();
      paint();
    }));
  }

  async function load() {
    try {
      data = await api('/api/market');
      error = '';
    } catch (err) {
      error = err.message;
    }
    paint();
  }

  function paintBuy() {
    if (error) return h('div', { class: 'empty' }, error);
    if (!data) return h('div', { class: 'empty' }, 'Loading listings…');
    const list = (data.listings || []).filter(l => !l.mine);
    if (!list.length) return h('div', { class: 'empty' }, 'No listings right now. Check back later, or put something up yourself.');
    const rows = list.map(l => {
      const qtyBox = h('input', { type: 'number', min: 1, max: l.qty, value: 1, style: { width: '62px' } });
      return h('tr', {},
        h('td', {},
          h('div', { class: l.kind === 'gear' ? `rar-${l.rarity}` : '' }, l.name),
          h('div', { class: 'small muted' }, `${l.kind === 'gear' && l.iLvl ? `Item level ${l.iLvl} · ` : ''}from ${l.seller}${l.cls ? ` · ${l.cls} only` : ''}`)),
        h('td', { class: 'num' }, fmtNum(l.qty)),
        h('td', { class: 'num nowrap' }, fmtMoney(l.price)),
        h('td', { class: 'right' },
          h('div', { class: 'btn-row' },
            l.qty > 1 ? qtyBox : null,
            h('button', {
              class: 'btn sm gold',
              onclick: (ev) => buy(l, ev.currentTarget, l.qty > 1 ? qtyBox.value : 1),
            }, l.qty > 1 ? 'Buy' : 'Buy 1'),
            l.qty > 1 ? h('button', {
              class: 'btn sm', onclick: (ev) => buy(l, ev.currentTarget, l.qty),
            }, 'Buy all') : null,
          )),
      );
    });
    return h('div', {},
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Item'),
          h('th', { class: 'num' }, 'Qty'),
          h('th', { class: 'num' }, 'Unit price'),
          h('th', { class: 'right' }, 'Buy'))),
        h('tbody', {}, rows)),
      h('p', { class: 'progress-note' }, `Your Crowns: ${fmtMoney(ctx.user.gold)}.`),
    );
  }

  async function buy(listing, btn, qty) {
    const amount = Math.max(1, Math.min(Number(qty) || 1, listing.qty));
    if (ctx.user.gold < listing.price * amount) {
      toast('You do not have enough money for that.', 'error');
      return;
    }
    btn.disabled = true;
    try {
      const res = await api('/api/market/buy', { id: listing.id, qty: amount });
      toast(`Bought ${amount} x ${listing.name} for ${fmtMoney(res.cost)}.`, 'good');
      applyState(ctx, res);
      if (root.isConnected) await load();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function paintSell() {
    if (!data) return h('div', { class: 'empty' }, 'Loading…');
    const mine = (data.listings || []).filter(l => l.mine);
    const inv = sellable(ctx);

    const invRows = inv.map(item => {
      const priceBox = h('input', {
        type: 'number', min: 1, value: suggestPrice(item), style: { width: '104px' },
      });
      const qtyBox = h('input', {
        type: 'number', min: 1, max: item.qty, value: 1, style: { width: '62px' },
      });
      return h('tr', {},
        h('td', {},
          h('div', { class: item.kind === 'gear' ? `rar-${item.rarity}` : '' }, item.name),
          h('div', { class: 'small muted' }, `${item.kind === 'gear' ? `Gear · Item level ${item.iLvl}` : item.kind}${item.cls ? ` · ${item.cls} only` : ''}${item.qty > 1 ? ` · ${fmtNum(item.qty)} owned` : ''}`)),
        h('td', { class: 'num' },
          qtyBox),
        h('td', {},
          priceBox),
        h('td', { class: 'right' },
          h('button', {
            class: 'btn sm gold',
            onclick: (ev) => list(item, ev.currentTarget, qtyBox.value, priceBox.value),
          }, 'List')),
      );
    });

    const mineRows = mine.map(l => h('tr', {},
      h('td', {},
        h('div', { class: l.kind === 'gear' ? `rar-${l.rarity}` : '' }, l.name),
        l.kind === 'gear' && l.iLvl ? h('div', { class: 'small muted' }, `Item level ${l.iLvl}${l.cls ? ` · ${l.cls} only` : ''}`) : null),
      h('td', { class: 'num' }, fmtNum(l.qty)),
      h('td', { class: 'num nowrap' }, fmtMoney(l.price)),
      h('td', { class: 'right' },
        h('button', {
          class: 'btn sm danger',
          onclick: async (ev) => {
            const ok = await ask('Cancel listing?', `Take ${l.name} back out of the market.`);
            if (!ok) return;
            ev.currentTarget.disabled = true;
            try {
              const res = await api('/api/market/cancel', { id: l.id });
              toast('Listing cancelled. The item is back in your inventory.', 'good');
              applyState(ctx, res);
              if (root.isConnected) await load();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        }, 'Cancel')),
    ));

    return h('div', {},
      h('h3', {}, 'Sell an item'),
      inv.length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'Item'), h('th', { class: 'num' }, 'Qty'),
            h('th', {}, 'Price each'), h('th', { class: 'right' }, ''))),
          h('tbody', {}, invRows))
        : h('div', { class: 'empty' }, 'Nothing spare to sell.'),
      h('h3', { style: { marginTop: '16px' } }, 'My listings'),
      mine.length
        ? h('table', { class: 'table' },
          h('thead', {}, h('tr', {},
            h('th', {}, 'Item'), h('th', { class: 'num' }, 'Qty'),
            h('th', { class: 'num' }, 'Price each'), h('th', { class: 'right' }, ''))),
          h('tbody', {}, mineRows))
        : h('div', { class: 'empty' }, 'You have no active listings.'),
    );
  }

  async function list(item, btn, qty, price) {
    const amount = Math.max(1, Math.min(Number(qty) || 1, item.qty));
    const unit = Math.max(1, Math.round(Number(price) || 0));
    if (!unit) {
      toast('Enter a price above zero.', 'error');
      return;
    }
    btn.disabled = true;
    try {
      const res = await api('/api/market/list', { invId: item.id, qty: amount, price: unit });
      toast(`Listed ${amount} x ${item.name} at ${fmtMoney(unit)} each.`, 'good');
      applyState(ctx, res);
      if (root.isConnected) await load();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function paint() {
    clear(body);
    body.append(tab === 'buy' ? paintBuy() : paintSell());
  }

  paintTabs();
  paint();
  await load();
}

// ------------------------------------------------------------------ shop ---
export async function renderShop(root, ctx) {
  clear(root);
  let tab = 'buy';

  const body = h('div', {});
  const tabBar = h('div', {});
  root.append(h('div', { class: 'panel' },
    h('h2', {}, 'Shop', h('span', { class: 'spacer' }),
      h('span', { class: 'tag gold' }, fmtMoney(ctx.user.gold))),
    h('p', { class: 'muted small' },
      'Potions and starter gear. Selling here is quick, but you will get more from another player on the market.'),
    tabBar,
    body,
  ));

  function paintTabs() {
    clear(tabBar);
    tabBar.append(tabs([['buy', 'Buy'], ['sell', 'Sell']], tab, (k) => {
      tab = k;
      paintTabs();
      paint();
    }));
  }

  function paintBuy() {
    const stock = ctx.state.shopStock || [];
    if (!stock.length) return h('div', { class: 'empty' }, 'The shelves are empty.');
    const rows = stock.map(item => {
      const qtySel = h('select', { style: { width: '68px' } },
        [1, 5, 10].map(n => h('option', { value: n }, String(n))));
      return h('tr', {},
        h('td', {},
          h('div', { class: item.kind === 'gear' ? `rar-${item.rarity}` : '' }, item.name),
          item.desc ? h('div', { class: 'small muted' }, item.desc) : null,
          item.cls ? h('div', { class: 'small muted' }, `${item.cls} only`) : null),
        h('td', { class: 'num nowrap' }, fmtMoney(item.price)),
        h('td', {}, qtySel),
        h('td', { class: 'right' },
          h('button', {
            class: 'btn sm gold',
            onclick: (ev) => buy(item, ev.currentTarget, qtySel.value),
          }, 'Buy')),
      );
    });
    return h('div', {},
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Item'), h('th', { class: 'num' }, 'Price'),
          h('th', {}, 'Qty'), h('th', { class: 'right' }, ''))),
        h('tbody', {}, rows)),
    );
  }

  async function buy(item, btn, qty) {
    const amount = Math.max(1, parseInt(qty, 10) || 1);
    if (ctx.user.gold < item.price * amount) {
      toast('You cannot afford that.', 'error');
      return;
    }
    btn.disabled = true;
    try {
      const res = await api('/api/shop/buy', { itemId: item.id, qty: amount });
      toast(`Bought ${amount} x ${item.name} for ${fmtMoney(res.cost)}.`, 'good');
      applyState(ctx, res);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function paintSell() {
    const inv = sellable(ctx);
    if (!inv.length) return h('div', { class: 'empty' }, 'You have nothing spare to sell.');
    const rows = inv.map(item => h('tr', {},
      h('td', {},
        h('div', {}, item.name),
        h('div', { class: 'small muted' }, `${item.kind}${item.qty > 1 ? ` · ${fmtNum(item.qty)} owned` : ''}`)),
      h('td', { class: 'num nowrap' }, `about ${fmtMoney(sellValue(item))}`),
      h('td', { class: 'right' },
        h('button', {
          class: 'btn sm',
          onclick: async (ev) => {
            ev.currentTarget.disabled = true;
            try {
              const res = await api('/api/shop/sell', { invId: item.id, qty: 1 });
              toast(`Sold ${item.name} for ${fmtMoney(res.value)}.`, 'good');
              applyState(ctx, res);
            } catch (err) {
              toast(err.message, 'error');
            } finally {
              ev.currentTarget.disabled = false;
            }
          },
        }, 'Sell one')),
    ));
    return h('div', {},
      h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Item'), h('th', { class: 'num' }, 'Shop value'),
          h('th', { class: 'right' }, ''))),
        h('tbody', {}, rows)),
    );
  }

  function paint() {
    clear(body);
    body.append(tab === 'buy' ? paintBuy() : paintSell());
  }

  paintTabs();
  paint();
}

// --------------------------------------------------- Spiritstone Temple -----
export async function renderTemple(root, ctx) {
  clear(root);
  const body = h('div', { class: 'empty' }, 'Loading…');
  root.append(h('div', { class: 'panel' },
    h('h2', {}, 'Spiritstone Temple', h('span', { class: 'spacer' }),
      h('span', { class: 'tag gold' }, `${fmtNum(ctx.user.jade)} Spiritstone`)),
    h('p', { class: 'muted small' },
      'Spiritstone buys permanent skills. Each level is a permanent +2% to that stat and stays with your character forever. You find Spiritstone from kills, quests and bosses, or buy it on the market.'),
    body,
  ));

  let data = null;
  try {
    data = await api('/api/temple');
  } catch (err) {
    clear(body);
    body.className = 'empty';
    body.append(err.message);
    return;
  }

  function paint() {
    clear(body);
    body.className = '';
    const jade = data.jade;
    const cards = data.skills.map(s => {
      const maxed = s.level >= s.max;
      const poor = s.cost > jade;
      const can = !maxed && !poor;
      let note = '';
      if (maxed) note = 'Fully trained.';
      else if (poor) note = `You need ${fmtNum(s.cost - jade)} more Spiritstone.`;
      else note = `Next level costs ${fmtNum(s.cost)} Spiritstone.`;
      return h('div', { class: 'card' },
        h('h4', {}, s.name),
        h('p', { class: 'muted small' }, s.desc),
        h('div', { class: 'kv' },
          h('span', { class: 'k' }, 'Level'),
          h('span', {}, `${fmtNum(s.level)} / ${fmtNum(s.max)}`)),
        h('div', { class: 'kv' },
          h('span', { class: 'k' }, 'Cost'),
          h('span', { class: 'gold' }, `${fmtNum(s.cost)} Spiritstone`)),
        h('div', { style: { marginTop: '8px' } },
          h('button', {
            class: 'btn gold sm',
            disabled: !can,
            onclick: async (ev) => {
              ev.currentTarget.disabled = true;
              try {
                const res = await api('/api/temple', { skill: s.key });
                toast(`${s.name} is now level ${res.level}.`, 'good');
                if (res.state) ctx.setState(res.state);
                data = await api('/api/temple');
                paint();
              } catch (err) {
                toast(err.message, 'error');
                ev.currentTarget.disabled = false;
              }
            },
          }, maxed ? 'Maxed' : 'Train')),
        h('p', { class: 'progress-note' }, note),
      );
    });
    body.append(
      h('div', { class: 'grid2' }, cards),
      h('p', { class: 'progress-note' },
        `Spiritstone available: ${fmtNum(jade)}. Training can also be bought with Spiritstone from the market if yours runs low.`),
    );
  }
  paint();
}

// ------------------------------------------------------------- Gil Shop ---
const GIL_PHONE = '9047295894';
const GIL_BULK = [[20, 5], [50, 10], [100, 15], [200, 20], [500, 25], [1000, 30], [2000, 35], [5000, 40]];
const GIL_CURRENCIES = [
  ['', 'Choose...'], ['USD', 'USD $'], ['EUR', 'EUR \u20ac'], ['GBP', 'GBP \u00a3'],
  ['CAD', 'CAD $'], ['AUD', 'AUD $'],
];
const GIL_RATES = { USD: 1, EUR: 0.92, GBP: 0.79, CAD: 1.37, AUD: 1.52 };
const GIL_SYMBOLS = { USD: '$', EUR: '\u20ac', GBP: '\u00a3', CAD: 'CA$', AUD: 'A$' };
const GIL_TABS = [
  ['purchase', 'Purchase Gil'], ['boosts', 'Permanent Boosts'], ['misc', 'Miscellaneous'],
  ['qol', 'QoL/ViP'], ['logs', 'Package Logs'],
];
const QOL_PRICES = { attack: 100, auto: 150, vip: 600, autos: 40 };
const QOL_AUTO_QTY = 25;
const QOL_VIP_AUTOS = 50;

function gilQuote(amount) {
  const bulkPct = GIL_BULK.reduce((best, [min, pct]) => amount >= min ? pct : best, 0);
  return { gil: Math.round(amount * 25 * 6 * 1.25 * (1 + bulkPct / 100)), credits: amount * 10 * 2, bulkPct };
}

function autoCost(current, qty) {
  const from = Math.max(1, Math.floor(Number(current) || 5));
  const n = Math.max(0, Math.floor(Number(qty) || 0));
  let total = 0;
  for (let i = 0; i < n; i++) total += Math.ceil(10 * Math.pow(Math.max(1, from - 4 + i), 1.6));
  return total;
}

function gilEstimate(amount, code) {
  const rate = GIL_RATES[code];
  if (!rate) return '';
  const sym = GIL_SYMBOLS[code] || '';
  return `Estimated: ${sym}${(amount * rate).toFixed(2)} ${code} (Zelle charges in USD)`;
}

export function openGilShop(ctx) {
  const old = document.querySelector('.gs-wrap');
  if (old) old.remove();

  let tab = 'purchase';
  let orders = [];
  let isOwner = false;
  let logsLoading = false;

  const wrap = h('div', { class: 'gs-wrap', onclick: (e) => { if (e.target === wrap) close(); } });
  const body = h('div', { class: 'gs-body' });
  const panel = h('div', { class: 'gs-panel', onclick: (e) => e.stopPropagation() },
    h('div', { class: 'gs-top' },
      h('select', { class: 'gs-top-select', 'aria-label': 'Gil Shop' }, h('option', {}, 'Gil Shop')),
      h('button', { class: 'gs-close', onclick: () => close() }, '[Close]'),
    ),
    body,
  );

  function close() {
    document.removeEventListener('keydown', onKey);
    wrap.remove();
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
  wrap.append(panel);
  document.body.append(wrap);

  async function loadOrders() {
    logsLoading = true;
    try {
      const res = await api('/api/gil/orders');
      orders = res.orders || [];
      isOwner = !!res.isOwner;
    } catch (err) {
      orders = [];
      toast(err.message, 'error');
    } finally {
      logsLoading = false;
    }
  }

  function paintTabs() {
    const bar = h('div', { class: 'gs-tabs' });
    GIL_TABS.forEach(([key, label], i) => {
      if (i) bar.append(h('span', { class: 'gs-sep' }, '|'));
      bar.append(h('button', {
        class: `gs-tab${tab === key ? ' on' : ''}`,
        onclick: () => {
          tab = key;
          if (key === 'logs') logsLoading = true;
          paint();
          if (key === 'logs') loadOrders().then(() => { if (tab === 'logs') paint(); });
        },
      }, label));
    });
    return bar;
  }

  function paintPurchase() {
    const user = ctx.user;
    const amountInput = h('input', {
      id: 'gsAmount', class: 'gs-amount-input', type: 'number', min: '1', max: '10000', step: '1', value: '1',
    });
    const giftInput = h('input', {
      id: 'gsGift', class: 'gs-gift-input', type: 'text', maxlength: '25',
      placeholder: 'Their username - leave empty to buy for yours',
    });
    const currencySel = h('select', { class: 'gs-currency-select' },
      ...GIL_CURRENCIES.map(([code, label]) => h('option', { value: code }, label)));
    const estimate = h('div', { class: 'gs-estimate' });
    const refInput = h('input', {
      class: 'gs-ref-input', type: 'text', maxlength: '80',
      placeholder: 'Zelle confirmation number',
    });
    const youGetGil = h('span', { class: 'gs-gain' });
    const newTotalGil = h('b', {});
    const youGetCredits = h('span', { class: 'gs-gain' });
    const newTotalCredits = h('b', {});
    const giftHint = h('div', { class: 'gs-note gs-gift-hint' });
    const zelleBox = h('div', { class: 'gs-zelle' });

    const bulkRows = GIL_BULK.map(([min, pct]) => h('div', {
      class: 'gs-bulk-row', dataset: { min: String(min) },
    }, h('span', {}, `$${fmtNum(min)} or more`), h('b', {}, `+${pct}% Gil`)));

    function amountNow() {
      const n = Math.floor(Number(amountInput.value) || 1);
      return Math.max(1, Math.min(10000, n));
    }

    function update() {
      const amt = amountNow();
      const q = gilQuote(amt);
      const gift = giftInput.value.trim();
      const curCredits = Number(user.credits || 0);
      youGetGil.textContent = `+${fmtNum(q.gil)}`;
      youGetCredits.textContent = `+${fmtNum(q.credits)}`;
      newTotalGil.textContent = fmtNum(gift ? user.tokens : user.tokens + q.gil);
      newTotalCredits.textContent = fmtNum(gift ? curCredits : curCredits + q.credits);
      giftHint.textContent = gift
        ? `Gift: ${gift} gets the Gil and Credits after the payment is approved.`
        : '';
      estimate.textContent = gilEstimate(amt, currencySel.value);
      for (const row of bulkRows) row.classList.toggle('on', amt >= Number(row.dataset.min));
    }

    amountInput.addEventListener('input', update);
    amountInput.addEventListener('change', () => { amountInput.value = String(amountNow()); update(); });
    giftInput.addEventListener('input', update);
    currencySel.addEventListener('change', update);

    const copyBtn = h('button', {
      class: 'btn sm ghost',
      onclick: async () => {
        try { await navigator.clipboard.writeText(GIL_PHONE); toast('Zelle number copied.', 'good'); }
        catch { toast('Could not copy. Select the number and copy it.', 'error'); }
      },
    }, 'Copy');

    const submitBtn = h('button', {
      class: 'btn gold',
      onclick: async () => {
        const reference = refInput.value.trim();
        if (reference.length < 4) {
          toast('Enter the Zelle confirmation number.', 'error');
          refInput.focus();
          return;
        }
        submitBtn.disabled = true;
        try {
          const res = await api('/api/gil/orders', {
            amount: amountNow(), currency: currencySel.value || 'USD',
            giftTo: giftInput.value.trim(), reference,
          });
          toast(`Order #${res.order.id} saved. Staff will check the Zelle payment and add your Gil.`, 'good');
          refInput.value = '';
          tab = 'logs';
          await loadOrders();
          paint();
        } catch (err) {
          toast(err.message, 'error');
          submitBtn.disabled = false;
        }
      },
    }, 'Submit Zelle payment');

    const buyNow = h('button', {
      class: 'btn gold gs-buynow',
      onclick: () => { zelleBox.scrollIntoView({ block: 'nearest' }); refInput.focus(); },
    }, 'Buy with Zelle');

    zelleBox.append(
      h('div', { class: 'gs-zelle-head' },
        h('span', {}, 'Pay with Zelle'),
        h('span', { class: 'gs-zelle-tag' }, 'Manual check'),
      ),
      h('div', { class: 'gs-zelle-phone' },
        h('span', {}, 'Zelle phone number'), h('b', {}, GIL_PHONE), copyBtn,
      ),
      h('p', { class: 'gs-note' },
        'Send the amount shown to this Zelle number. Then enter the confirmation number from your Zelle receipt. Staff add your Gil after they check the payment.'),
      h('label', { class: 'gs-field' }, h('span', {}, 'Zelle confirmation number'), refInput),
      h('div', { class: 'gs-zelle-submit' }, submitBtn),
    );

    update();

    return h('div', {},
      h('div', { class: 'gs-grid' },
        h('div', { class: 'gs-card' },
          h('h3', {}, 'Buy Gil'),
          h('p', { class: 'gs-sub' }, '25 Gil and 10 Credits for every $1, before the bonuses on the right.'),
          h('div', { class: 'gs-row gs-gift-row' },
            h('label', { class: 'gs-inline', for: 'gsGift' }, h('span', {}, 'Gift to (optional)')),
            giftInput,
          ),
          h('div', { class: 'gs-row gs-amount-row' },
            h('label', { class: 'gs-inline', for: 'gsAmount' }, h('span', {}, 'Amount $')),
            amountInput,
          ),
          h('div', { class: 'gs-row gs-currency-row' },
            h('span', { class: 'gs-currency-label' }, 'Show an estimated price in your currency:'),
            currencySel, buyNow,
          ),
          estimate,
          zelleBox,
          h('div', { class: 'gs-summary' },
            h('div', { class: 'gs-summary-head' },
              h('span', {}, ''), h('span', {}, 'You get'), h('span', {}, 'New total')),
            h('div', { class: 'gs-summary-row' },
              h('b', {}, 'Gil'), youGetGil, newTotalGil),
            h('div', { class: 'gs-summary-row' },
              h('b', {}, 'Credits'), youGetCredits, newTotalCredits),
          ),
          giftHint,
          h('p', { class: 'gs-fine' }, 'Includes x6 promo Gil multiplier, +25% promo bulk rate, x2 promo Credits.'),
        ),
        h('div', { class: 'gs-card gs-bulk' },
          h('h3', {}, 'Bulk Bonus'),
          h('p', { class: 'gs-sub' }, 'Spend more in one payment for extra Gil.'),
          ...bulkRows,
        ),
      ),
      h('div', { class: 'gs-card gs-promo' },
        h('h3', {}, 'Current Promotion'),
        h('div', { class: 'gs-promo-name' }, 'Christmas ', h('span', { class: 'gs-tree' }, '\ud83c\udf84')),
        h('div', { class: 'gs-promo-meta' }, 'x6 Gil multiplier  \u00b7  +25% promo bulk rate  \u00b7  x2 promo Credits'),
      ),
    );
  }

  function paintBoosts() {
    const user = ctx.user;
    const boosts = user.boosts || {};
    const defs = ctx.state.boostDefs || [];
    const info = ctx.state.boostInfo || {
      spent: 0, resets: 0, fee: 0, refund: 0, net: 0, autos: user.autos || 5,
    };
    const valText = (v) => Number.isInteger(Number(v)) ? fmtNum(v) : Number(v).toFixed(1);
    const ratio = (v, def) => def.unit === '%'
      ? `${valText(v)} / ${fmtNum(def.max)}%`
      : `${fmtNum(v)} / ${fmtNum(def.max)}`;

    async function buy(def, optIdx, step, cost, btn) {
      btn.disabled = true;
      try {
        const res = await api('/api/boosts/buy', { key: def.key, option: optIdx });
        toast(`${def.name} is now ${valText(res.value)}${def.unit === '%' ? '%' : ''}.`, 'good');
        ctx.setState(res.state);
        paint();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    }

    const boostRows = defs.map(def => {
      const cur = Number(boosts[def.key] || 0);
      const maxed = cur >= def.max;
      let controls;
      if (maxed) {
        controls = h('span', { class: 'gs-maxed' }, 'Maxed out.');
      } else if (def.options && def.options.length) {
        controls = h('div', { class: 'gs-perm-opts' }, ...def.options.map((opt, idx) => {
          const btn = h('button', {
            class: 'btn sm gold',
            disabled: cur + opt.step > def.max + 1e-9 || user.tokens < opt.cost,
            onclick: () => buy(def, idx, opt.step, opt.cost, btn),
          }, opt.label);
          return btn;
        }));
      } else {
        const btn = h('button', {
          class: 'btn sm gold',
          disabled: cur + def.step > def.max + 1e-9 || user.tokens < def.cost,
          onclick: () => buy(def, undefined, def.step, def.cost, btn),
        }, `+${valText(def.step)}${def.unit === '%' ? '%' : ''} for ${fmtNum(def.cost)} Gil`);
        controls = btn;
      }
      return h('div', { class: 'gs-perm-row' },
        h('div', { class: 'gs-perm-main' },
          h('b', {}, def.name),
          h('div', { class: 'gs-note' }, def.desc || ''),
        ),
        h('div', { class: 'gs-perm-side' },
          h('span', { class: 'gs-perm-val' }, ratio(cur, def)),
          controls,
        ),
      );
    });

    const autoQty = h('input', {
      class: 'gs-auto-input', type: 'number', min: '1', max: '9999', step: '1', value: '1',
    });
    const autoCostText = h('b', {});
    const autoBtn = h('button', {
      class: 'btn sm gold',
      onclick: async () => {
        const qty = Math.max(1, Math.floor(Number(autoQty.value) || 1));
        autoBtn.disabled = true;
        try {
          const res = await api('/api/boosts/autos', { qty });
          toast(`Bought ${fmtNum(res.qty)} autos for ${fmtNum(res.cost)} Gil. You now have ${fmtNum(res.autos)} autos.`, 'good');
          ctx.setState(res.state);
          paint();
        } catch (err) {
          toast(err.message, 'error');
          autoBtn.disabled = false;
        }
      },
    }, 'Buy autos');
    const updateAuto = () => {
      const qty = Math.max(0, Math.floor(Number(autoQty.value) || 0));
      const cost = autoCost(info.autos, qty);
      autoCostText.textContent = fmtNum(cost);
      autoBtn.disabled = qty < 1 || user.tokens < cost;
    };
    autoQty.addEventListener('input', updateAuto);
    updateAuto();

    const autoRow = h('div', { class: 'gs-perm-row gs-auto-row' },
      h('div', { class: 'gs-perm-main' },
        h('b', {}, 'Autos'),
        h('div', { class: 'gs-note' }, `Current autos: ${fmtNum(info.autos)}`),
        h('div', { class: 'gs-note' }, 'Each auto adds one more fight to an Auto run. The price goes up as you buy more.'),
        h('div', { class: 'gs-auto-buy' }, autoQty, h('span', {}, 'autos for'), autoCostText, h('span', {}, 'Gil.')),
      ),
      h('div', { class: 'gs-perm-side' }, autoBtn),
    );

    let resetArmed = false;
    let resetTimer = null;
    const resetBtn = h('button', {
      class: 'btn danger',
      disabled: info.spent <= 0,
      onclick: async () => {
        if (!resetArmed) {
          resetArmed = true;
          resetBtn.textContent = 'Click again to confirm reset';
          clearTimeout(resetTimer);
          resetTimer = setTimeout(() => { resetArmed = false; resetBtn.textContent = 'Reset Boosts'; }, 5000);
          return;
        }
        clearTimeout(resetTimer);
        resetBtn.disabled = true;
        try {
          const res = await api('/api/boosts/reset', {});
          toast(`Boosts reset. You got ${fmtNum(res.net)} Gil back (${fmtNum(res.refund)} Gil refund minus ${fmtNum(res.fee)} Gil fee).`, 'good');
          ctx.setState(res.state);
          paint();
        } catch (err) {
          toast(err.message, 'error');
          resetBtn.disabled = false;
          resetBtn.textContent = 'Reset Boosts';
          resetArmed = false;
        }
      },
    }, 'Reset Boosts');

    const resetBox = h('div', { class: 'gs-reset-box' },
      h('div', { class: 'gs-reset-head' },
        h('b', {}, 'Reset Boosts'),
        h('span', { class: 'gs-reset-spent' }, `Spent in this tab: ${fmtNum(info.spent)} Gil`),
      ),
      h('p', { class: 'gs-reset-info' },
        `You have reset ${fmtNum(info.resets)} times. Reset costs increase by 50 Gil or 10% of spent Gil each time, whichever is cheaper. Autos and boosts share the same reset counter. All boosts start at 0%.`),
      info.spent > 0
        ? h('p', { class: 'gs-reset-info' },
          `Next reset fee: ${fmtNum(info.fee)} Gil. You get back ${fmtNum(info.refund)} Gil minus the fee = ${fmtNum(info.net)} Gil.`)
        : h('p', { class: 'gs-reset-info' }, 'Buy a boost, utility upgrade or autos first. The full amount spent in this tab comes back when you reset, minus the reset fee.'),
      resetBtn,
    );

    return h('div', { class: 'gs-card' },
      h('h3', {}, 'Permanent Boosts'),
      h('p', { class: 'gs-sub' }, 'These bonuses stay on your account. All boosts start at 0%.'),
      h('div', { class: 'gs-perm-list' }, ...boostRows),
      h('div', { class: 'gs-section-title' }, 'Utility Upgrades'),
      h('div', { class: 'gs-perm-list' }, autoRow),
      resetBox,
      h('p', { class: 'gs-fine' }, `You have ${fmtNum(user.tokens)} Gil.`),
    );
  }

  function paintMisc() {
    const user = ctx.user;
    const pets = (ctx.state.pets || []).filter(p => p.sourceType === 'gil');
    const cards = pets.map((p) => {
      const owned = !!p.owned;
      const can = !owned && user.tokens >= p.price;
      const btn = h('button', {
        class: 'btn gold sm', disabled: !can,
        onclick: async () => {
          btn.disabled = true;
          try {
            const res = await api('/api/pet/buy', { key: p.key });
            toast(`${p.name} joins your collection${res.equipped ? ' and is equipped' : ''}.`, 'good');
            ctx.setState(res.state);
            paint();
          } catch (err) {
            toast(err.message, 'error');
            btn.disabled = false;
          }
        },
      }, owned ? 'Owned' : `${fmtNum(p.price)} Gil`);
      return h('div', { class: 'gs-boost-card' },
        h('div', {},
          h('b', {}, p.name),
          h('div', { class: 'gs-note' }, `When equipped: ${p.effectText}.`),
        ),
        h('div', { class: 'gs-boost-side' }, btn),
      );
    });
    return h('div', { class: 'gs-card' },
      h('h3', {}, 'Miscellaneous'),
      h('p', { class: 'gs-sub' }, `The Gil Shop sells ${pets.length} of the 34 pets. You can own all 34 and equip one at a time. The Pets page lists every pet with how to get it and what it does when equipped.`),
      ...cards,
      h('p', { class: 'gs-fine' }, 'You can gift Gil to another player with the Gift to field on the Purchase Gil tab.'),
    );
  }

    function paintQol() {
    const user = ctx.user;
    const credits = Number(user.credits || 0);
    const qol = user.qol || { vip: false, perks: {} };
    const vip = !!qol.vip;
    const perks = qol.perks || {};

    async function buy(item, btn) {
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/qol/buy', { item });
        toast(res.message || 'Purchase complete.', 'good');
        ctx.setState(res.state);
        paint();
      } catch (err) {
        toast(err.message, 'error');
        if (btn) btn.disabled = false;
      }
    }

    function creditButton(item, cost, label, extraClass) {
      const can = credits >= cost;
      const btn = h('button', {
        class: `btn gold sm${extraClass ? ` ${extraClass}` : ''}`,
        disabled: !can,
        onclick: () => buy(item, btn),
      }, label || `${fmtNum(cost)} Credits`);
      return { btn, note: can ? '' : `Need ${fmtNum(cost - credits)} more Credits.` };
    }

    const vipPerk = (icon, title, text) => h('div', { class: 'gs-vip-perk' },
      h('span', { class: 'gs-vip-perk-icon' }, icon),
      h('div', {}, h('b', {}, title), h('span', {}, text)),
    );

    const vipBtn = creditButton('vip', QOL_PRICES.vip, `Activate Astral ViP \u2014 ${fmtNum(QOL_PRICES.vip)} Credits`, 'gs-vip-buy');
    const vipCard = h('div', { class: `gs-vip-card${vip ? ' owned' : ''}` },
      h('div', { class: 'gs-vip-ribbon' }, vip ? 'ACTIVE' : 'TOP TIER'),
      h('div', { class: 'gs-vip-crown' }, '\u265b'),
      h('div', { class: 'gs-vip-kicker' }, 'THE ULTIMATE QUALITY-OF-LIFE PASS'),
      h('h3', { class: 'gs-vip-title' }, 'Astral ViP'),
      h('p', { class: 'gs-vip-tagline' }, 'Stand above the rest. Every quality-of-life upgrade, a golden crown in chat, and a head start of autos \u2014 all in one permanent pass.'),
      h('div', { class: 'gs-vip-perks' },
        vipPerk('\u265b', 'ViP crown and gold name', 'Your name shines gold in chat and in the Players Online list.'),
        vipPerk('\u2726', 'Battle Flow included', 'Your Attack! button recharges in 1 second instead of 2 seconds.'),
        vipPerk('\u25c6', 'Auto Flow included', 'Auto runs wait 3 seconds between fights instead of 6 seconds.'),
        vipPerk('+', `+${QOL_VIP_AUTOS} autos on activation`, 'Added the moment Astral ViP turns on.'),
        vipPerk('\u221e', 'Permanent prestige', 'One-time purchase. No monthly fee. Stays on your account.'),
      ),
      vip
        ? h('div', { class: 'gs-vip-active' }, '\u2726 ASTRAL ViP IS ACTIVE \u2726')
        : h('div', { class: 'gs-vip-buywrap' },
          vipBtn.btn,
          vipBtn.note ? h('div', { class: 'gs-vip-need' }, vipBtn.note) : null,
        ),
      h('p', { class: 'gs-vip-fine' }, 'Uses Credits only. Your Gil balance is not touched.'),
    );

    function qolCard(key, icon, title, tagline, cost, desc) {
      const active = !!perks[key];
      const included = vip && active;
      const purchase = creditButton(key, cost);
      return h('div', { class: `gs-qol-card${active ? ' on' : ''}` },
        h('div', { class: 'gs-qol-icon' }, icon),
        h('div', { class: 'gs-qol-main' },
          h('div', { class: 'gs-qol-title-row' },
            h('b', {}, title),
            included ? h('span', { class: 'gs-qol-tag' }, 'ViP PERK') : null,
          ),
          h('div', { class: 'gs-qol-tagline' }, tagline),
          h('div', { class: 'gs-qol-desc' }, desc),
          !active && purchase.note ? h('div', { class: 'gs-qol-need' }, purchase.note) : null,
        ),
        h('div', { class: 'gs-qol-side' },
          active
            ? h('span', { class: 'gs-qol-status' }, included ? '\u2726 Included' : '\u2713 Active')
            : h('div', { class: 'gs-qol-cost' }, `${fmtNum(cost)} Credits`),
          active ? null : purchase.btn,
        ),
      );
    }

    const autoBtn = creditButton('autos', QOL_PRICES.autos);
    const autoCard = h('div', { class: 'gs-qol-card wide' },
      h('div', { class: 'gs-qol-icon' }, '+'),
      h('div', { class: 'gs-qol-main' },
        h('div', { class: 'gs-qol-title-row' }, h('b', {}, 'Auto Reserve')),
        h('div', { class: 'gs-qol-tagline' }, `+${QOL_AUTO_QTY} autos, whenever you need them`),
        h('div', { class: 'gs-qol-desc' }, 'Each auto adds one more fight to an Auto run. Buy Auto Reserve as many times as you like.'),
        h('div', { class: 'gs-qol-need' }, `You have ${fmtNum(user.autos || 0)} autos.${autoBtn.note ? ` ${autoBtn.note}` : ''}`),
      ),
      h('div', { class: 'gs-qol-side' },
        h('div', { class: 'gs-qol-cost' }, `${fmtNum(QOL_PRICES.autos)} Credits`),
        autoBtn.btn,
      ),
    );

    return h('div', { class: 'gs-qol-page' },
      vipCard,
      h('div', { class: 'gs-qol-heading' },
        h('h3', {}, 'Quality of Life'),
        h('p', { class: 'gs-sub' }, 'Permanent upgrades that cut the wait. Buy one alone, or get both inside Astral ViP.'),
      ),
      h('div', { class: 'gs-qol-grid' },
        qolCard('attack', '\u2726', 'Battle Flow', 'Faster manual attacks', QOL_PRICES.attack,
          'Your Attack! button recharges in 1 second instead of 2 seconds. Permanent.'),
        qolCard('auto', '\u25c6', 'Auto Flow', 'Faster Auto runs', QOL_PRICES.auto,
          'Auto runs wait 3 seconds between fights instead of 6 seconds. Finish your Auto runs in half the time.'),
        autoCard,
      ),
      h('div', { class: 'gs-qol-wallet' },
        h('span', { class: 'gs-qol-wallet-label' }, 'Your Credits'),
        h('b', {}, fmtNum(credits)),
        h('span', { class: 'gs-qol-wallet-note' }, 'Credits come from approved Gil orders. QoL and ViP use Credits only.'),
      ),
    );
  }

  function paintLogs() {
    if (logsLoading) return h('div', { class: 'gs-card' }, h('h3', {}, 'Package Logs'), h('p', { class: 'gs-note' }, 'Loading\u2026'));
    const rows = orders.map(o => h('tr', {},
      h('td', {}, `#${o.id}`),
      h('td', { class: 'nowrap' }, new Date(o.created).toLocaleDateString('en-GB')),
      h('td', {}, o.mine ? o.username : `${o.username}`),
      h('td', {}, o.giftTo || '\u2014'),
      h('td', { class: 'num nowrap' }, `$${fmtNum(o.amount)} ${o.currency}`),
      h('td', { class: 'num nowrap' }, `+${fmtNum(o.gil)}`),
      h('td', { class: 'num nowrap' }, `+${fmtNum(o.credits)}`),
      h('td', {}, o.reference),
      h('td', {}, h('span', { class: `gs-status gs-${o.status}` }, o.status)),
      isOwner && o.status === 'pending'
        ? h('td', { class: 'right nowrap' },
          h('div', { class: 'btn-row', style: { justifyContent: 'flex-end' } },
            h('button', {
              class: 'btn sm gold',
              onclick: async (ev) => {
                ev.currentTarget.disabled = true;
                try {
                  await api(`/api/gil/orders/${o.id}/approve`, {});
                  toast(`Order #${o.id} paid. Gil and Credits added to ${o.recipientName}.`, 'good');
                  await ctx.refresh();
                  await loadOrders();
                  paint();
                } catch (err) {
                  toast(err.message, 'error');
                  ev.currentTarget.disabled = false;
                }
              },
            }, 'Approve'),
            h('button', {
              class: 'btn sm danger',
              onclick: async (ev) => {
                ev.currentTarget.disabled = true;
                try {
                  await api(`/api/gil/orders/${o.id}/reject`, {});
                  toast(`Order #${o.id} rejected.`, 'good');
                  await loadOrders();
                  paint();
                } catch (err) {
                  toast(err.message, 'error');
                  ev.currentTarget.disabled = false;
                }
              },
            }, 'Reject'),
          ),
        )
        : null,
    ));
    return h('div', { class: 'gs-card' },
      h('h3', {}, 'Package Logs'),
      h('p', { class: 'gs-sub' }, isOwner
        ? 'All Gil orders. Approve a pending order after you check the Zelle payment.'
        : 'Your Gil orders. A pending order is checked before Gil and Credits are added.'),
      orders.length
        ? h('div', { class: 'gs-table-wrap' },
          h('table', { class: 'gs-table' },
            h('thead', {}, h('tr', {},
              h('th', {}, 'Order'), h('th', {}, 'Date'), h('th', {}, 'Buyer'),
              h('th', {}, 'Gift to'), h('th', { class: 'num' }, 'Paid'),
              h('th', { class: 'num' }, 'Gil'), h('th', { class: 'num' }, 'Credits'),
              h('th', {}, 'Zelle ref'), h('th', {}, 'Status'),
              isOwner ? h('th', { class: 'right' }, 'Actions') : null)),
            h('tbody', {}, ...rows)),
        )
        : h('div', { class: 'empty' }, 'No Gil orders yet.'),
    );
  }

  function paint() {
    clear(body);
    const user = ctx.user;
    body.append(
      h('div', { class: 'gs-balances' },
        h('div', { class: 'gs-bal' }, h('small', {}, 'GIL'), h('b', {}, fmtNum(user.tokens))),
        h('div', { class: 'gs-bal' }, h('small', {}, 'CREDITS'), h('b', {}, fmtNum(user.credits || 0))),
      ),
      paintTabs(),
    );
    const content = { purchase: paintPurchase, boosts: paintBoosts, misc: paintMisc, qol: paintQol, logs: paintLogs }[tab] || paintPurchase;
    body.append(content());
  }

  paint();
}
