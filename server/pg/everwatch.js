'use strict';
// Async Postgres port of the Everwatch player monitor from server/index.js.
const PDB = require('./db');
const G = require('./game');
const GC = require('./gc');
const WORLD = require('./world');
const SOCIAL = require('./socialworld');

const { get, all, getChar, now } = PDB;
const { ITEMS } = G;

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function everwatchAllowed(userId) {
  const u = await get('SELECT username_lc FROM users WHERE id = $1', [userId]);
  return !!(u && u.username_lc === 'ravenknight');
}

async function everwatchRecordCounts(userId) {
  const idCols = ['user_id', 'owner', 'seller', 'requester', 'recipient', 'sender_id', 'recipient_id', 'crafter', 'mentor',
    'mentee', 'host', 'author_id', 'started_by', 'claimed_by', 'buyer', 'leader', 'actor', 'reporter', 'summoned_by', 'built_by'];
  const skip = new Set(['users', 'sessions', 'sqlite_sequence', 'news', 'market_history']);
  const tableRows = await all(`SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT LIKE 'everwatch_%'`);
  const columnRows = await all(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`);
  const colsByTable = new Map();
  for (const row of columnRows) {
    let cols = colsByTable.get(row.table_name);
    if (!cols) { cols = new Set(); colsByTable.set(row.table_name, cols); }
    cols.add(row.column_name);
  }
  const out = [];
  for (const { table_name: table } of tableRows) {
    if (skip.has(table) || table.startsWith('everwatch_')) continue;
    const cols = colsByTable.get(table);
    if (!cols) continue;
    const hits = idCols.filter(c => cols.has(c));
    if (!hits.length) continue;
    const where = hits.map(c => `${quoteIdent(c)} = $1`).join(' OR ');
    try {
      const row = await get(`SELECT COUNT(*)::int AS c FROM ${quoteIdent(table)} WHERE ${where}`, [userId]);
      if (row && row.c > 0) out.push({ table, count: row.c });
    } catch { /* skip tables that cannot be queried */ }
  }
  return out.sort((a, b) => b.count - a.count || a.table.localeCompare(b.table));
}

// Linked account checks: shared IP, frequent trade/mail contact, and close creation dates.
const EVERWATCH_LINK_WINDOW_DAYS = 7;
const EVERWATCH_LINK_OFTEN = 3;

async function everwatchLinkedAccounts(user) {
  const windowMs = EVERWATCH_LINK_WINDOW_DAYS * 86400000;
  const others = await all(`SELECT id, username, role, ip, created, last_seen, banned, npc
    FROM users WHERE id != $1 AND COALESCE(npc, 0) = 0`, [user.id]);
  const byId = new Map(others.map((u) => [u.id, u]));
  const linked = new Map();
  const ensure = (id) => {
    if (!id || id === user.id) return null;
    let a = linked.get(id);
    if (a) return a;
    const other = byId.get(id);
    if (!other) return null;
    a = {
      id: other.id, username: other.username, role: other.role || 'player',
      ip: other.ip || '', sharedIp: '', created: other.created, lastSeen: other.last_seen,
      banned: !!other.banned, daysApart: null,
      shopSales: 0, soldToThem: 0, boughtFromThem: 0, commissions: 0, requestedFromThem: 0, craftedForThem: 0,
      tradeCount: 0, tradeVolume: 0,
      mailCount: 0, mailSent: 0, mailReceived: 0, mailItems: 0, mailCrowns: 0,
      reasons: [],
    };
    linked.set(id, a);
    return a;
  };
  const addReason = (a, reason) => { if (a && !a.reasons.includes(reason)) a.reasons.push(reason); };

  const ip = String(user.ip || '').trim();
  if (ip && ip !== 'unknown' && ip !== '127.0.0.1' && ip !== '::1') {
    for (const other of others) {
      if (String(other.ip || '').trim() === ip) {
        const a = ensure(other.id);
        if (a) { a.sharedIp = ip; addReason(a, 'Shared IP'); }
      }
    }
  }
  for (const other of others) {
    const diff = Math.abs((other.created || 0) - (user.created || 0));
    if (diff <= windowMs) {
      const a = ensure(other.id);
      if (a) {
        a.daysApart = Math.round((diff / 86400000) * 10) / 10;
        addReason(a, 'Created close together');
      }
    }
  }

  const [sales, commissions, mails, mailItems] = await Promise.all([
    all(`SELECT CASE WHEN seller = $1 THEN buyer ELSE seller END AS other_id,
      SUM(CASE WHEN seller = $1 THEN 1 ELSE 0 END)::int AS sold, SUM(CASE WHEN buyer = $1 THEN 1 ELSE 0 END)::int AS bought,
      COUNT(*)::int AS count, COALESCE(SUM(total), 0)::bigint AS volume
      FROM shop_sales WHERE seller = $1 OR buyer = $1 GROUP BY other_id`, [user.id]),
    all(`SELECT CASE WHEN requester = $1 THEN crafter ELSE requester END AS other_id,
      SUM(CASE WHEN requester = $1 THEN 1 ELSE 0 END)::int AS requested, SUM(CASE WHEN crafter = $1 THEN 1 ELSE 0 END)::int AS crafted,
      COUNT(*)::int AS count, COALESCE(SUM(reward), 0)::bigint AS volume
      FROM commissions WHERE requester = $1 OR crafter = $1 GROUP BY other_id`, [user.id]),
    all(`SELECT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS other_id,
      COUNT(*)::int AS count, COALESCE(SUM(crowns), 0)::bigint AS crowns,
      SUM(CASE WHEN sender_id = $1 THEN 1 ELSE 0 END)::int AS sent, SUM(CASE WHEN recipient_id = $1 THEN 1 ELSE 0 END)::int AS received
      FROM mail
      WHERE (sender_id = $1 OR recipient_id = $1) AND sender_id IS NOT NULL AND recipient_id IS NOT NULL AND sender_id != recipient_id
      GROUP BY other_id`, [user.id]),
    all(`SELECT CASE WHEN m.sender_id = $1 THEN m.recipient_id ELSE m.sender_id END AS other_id, COUNT(a.id)::int AS items
      FROM mail m JOIN mail_attachments a ON a.mail_id = m.id
      WHERE (m.sender_id = $1 OR m.recipient_id = $1) AND m.sender_id IS NOT NULL AND m.recipient_id IS NOT NULL AND m.sender_id != m.recipient_id
      GROUP BY other_id`, [user.id]),
  ]);
  for (const row of sales) {
    const a = ensure(row.other_id);
    if (!a) continue;
    a.shopSales += Number(row.count) || 0; a.soldToThem += Number(row.sold) || 0;
    a.boughtFromThem += Number(row.bought) || 0; a.tradeVolume += Number(row.volume) || 0;
  }
  for (const row of commissions) {
    const a = ensure(row.other_id);
    if (!a) continue;
    a.commissions += Number(row.count) || 0; a.requestedFromThem += Number(row.requested) || 0;
    a.craftedForThem += Number(row.crafted) || 0; a.tradeVolume += Number(row.volume) || 0;
  }
  for (const row of mails) {
    const a = ensure(row.other_id);
    if (!a) continue;
    a.mailCount += Number(row.count) || 0; a.mailSent += Number(row.sent) || 0;
    a.mailReceived += Number(row.received) || 0; a.mailCrowns += Number(row.crowns) || 0;
  }
  for (const row of mailItems) {
    const a = ensure(row.other_id);
    if (a) a.mailItems += Number(row.items) || 0;
  }

  for (const a of linked.values()) {
    a.tradeCount = a.shopSales + a.commissions;
    if (a.tradeCount >= EVERWATCH_LINK_OFTEN) addReason(a, 'Trades often');
    if (a.mailCount >= EVERWATCH_LINK_OFTEN) addReason(a, 'Mails often');
  }
  const accounts = [...linked.values()]
    .filter((a) => a.reasons.length > 0)
    .sort((a, b) => b.reasons.length - a.reasons.length
      || (b.tradeCount + b.mailCount) - (a.tradeCount + a.mailCount)
      || Math.abs((a.created || 0) - (user.created || 0)) - Math.abs((b.created || 0) - (user.created || 0)));
  const summary = {
    total: accounts.length,
    sharedIp: accounts.filter((a) => a.reasons.includes('Shared IP')).length,
    tradesOften: accounts.filter((a) => a.reasons.includes('Trades often')).length,
    mailsOften: accounts.filter((a) => a.reasons.includes('Mails often')).length,
    createdClose: accounts.filter((a) => a.reasons.includes('Created close together')).length,
  };
  return {
    windowDays: EVERWATCH_LINK_WINDOW_DAYS, oftenThreshold: EVERWATCH_LINK_OFTEN,
    summary, truncated: accounts.length > 200, accounts: accounts.slice(0, 200),
  };
}

const EVERWATCH_HIGH_VALUE = 10000;
const EVERWATCH_CURRENCY_NAMES = {
  gold: 'Crowns', jade: 'Spiritstone', tokens: 'Gil', rtokens: 'Raid Tokens',
  credits: 'Credits', dp: 'Delve Marks', frags: 'Gem Splinters', gems: 'Gems',
};
function everwatchItemValue(itemId, qty = 1) {
  return (Number((ITEMS[itemId] || {}).price) || 0) * Math.max(0, Number(qty) || 0);
}
function everwatchFlagType(source) {
  const s = String(source || '');
  if (/mail/i.test(s)) return 'High-value mail';
  if (/market|shop|commission|trade/i.test(s)) return 'High-value trade';
  return '';
}

async function everwatchPlayerHistory(user) {
  const [totalRow, rows, mails, sales, comms, listings] = await Promise.all([
    get('SELECT COUNT(*)::int AS c FROM everwatch_changes WHERE user_id = $1', [user.id]),
    all('SELECT * FROM everwatch_changes WHERE user_id = $1 ORDER BY id DESC LIMIT 1000', [user.id]),
    all(`SELECT m.*, su.username AS sender_username, ru.username AS recipient_username
      FROM mail m LEFT JOIN users su ON su.id = m.sender_id LEFT JOIN users ru ON ru.id = m.recipient_id
      WHERE m.sender_id = $1 OR m.recipient_id = $1 ORDER BY m.id DESC LIMIT 150`, [user.id, user.id]),
    all(`SELECT s.*, su.username AS seller_name, bu.username AS buyer_name FROM shop_sales s
      LEFT JOIN users su ON su.id = s.seller LEFT JOIN users bu ON bu.id = s.buyer
      WHERE s.seller = $1 OR s.buyer = $1 ORDER BY s.id DESC LIMIT 150`, [user.id, user.id]),
    all(`SELECT c.*, ru.username AS requester_user, cu.username AS crafter_user FROM commissions c
      LEFT JOIN users ru ON ru.id = c.requester LEFT JOIN users cu ON cu.id = c.crafter
      WHERE c.requester = $1 OR c.crafter = $1 ORDER BY c.id DESC LIMIT 150`, [user.id, user.id]),
    all('SELECT * FROM market WHERE seller = $1 ORDER BY id DESC LIMIT 100', [user.id]),
  ]);
  const total = totalRow.c;
  const changes = rows.map((r) => {
    const isCurrency = r.kind === 'currency';
    const currency = isCurrency ? (EVERWATCH_CURRENCY_NAMES[r.currency] || r.currency) : '';
    const def = r.item_id ? ITEMS[r.item_id] : null;
    const itemName = def ? def.name : (r.item_id || '');
    const type = isCurrency ? 'Currency' : (r.kind === 'item_update' ? 'Item change' : 'Item');
    const label = isCurrency ? currency : (r.kind === 'item_update' ? `${itemName} (rarity ${r.rarity}, upgrade +${r.upgrade})` : itemName);
    const source = r.actor_name || (r.source === 'Game' ? 'System' : r.source || 'System');
    const target = r.target_name || (r.target_id ? `#${r.target_id}` : '—');
    let flag = '';
    const htype = everwatchFlagType(r.source);
    if (htype && isCurrency && Math.abs(r.delta) >= EVERWATCH_HIGH_VALUE) flag = htype;
    else if (htype && !isCurrency && r.delta !== 0 && everwatchItemValue(r.item_id, Math.abs(r.delta)) >= EVERWATCH_HIGH_VALUE) flag = htype;
    let note = r.note || '';
    if (!note && r.kind === 'item_update') note = `Rarity ${r.rarity}, upgrade +${r.upgrade}`;
    return {
      id: r.id, time: r.created, type, label, action: r.source || 'Game',
      currency: isCurrency ? currency : '', itemId: r.item_id || '', itemName: isCurrency ? '' : itemName,
      delta: r.delta, before: r.before_qty, after: r.after_qty, rarity: r.rarity, upgrade: r.upgrade,
      source, target, actorId: r.actor_id, targetId: r.target_id, note, flag,
    };
  });

  const alerts = [];
  const attsByMail = new Map();
  if (mails.length) {
    const ids = mails.map((m) => m.id);
    const atts = await all('SELECT mail_id, item_id, item_name, qty, rarity FROM mail_attachments WHERE mail_id = ANY($1::bigint[])', [ids]);
    for (const a of atts) {
      let list = attsByMail.get(a.mail_id);
      if (!list) { list = []; attsByMail.set(a.mail_id, list); }
      list.push(a);
    }
  }
  for (const m of mails) {
    const atts = attsByMail.get(m.id) || [];
    const itemValue = atts.reduce((sum, a) => sum + everwatchItemValue(a.item_id, a.qty), 0);
    const totalValue = (m.crowns || 0) + itemValue;
    if (m.crowns >= EVERWATCH_HIGH_VALUE || itemValue >= EVERWATCH_HIGH_VALUE) {
      const parts = [];
      if (m.crowns >= EVERWATCH_HIGH_VALUE) parts.push(`${G.fmt(m.crowns)} Crowns`);
      if (itemValue >= EVERWATCH_HIGH_VALUE) parts.push(`items worth ${G.fmt(itemValue)} Crowns`);
      alerts.push({
        time: m.created, type: 'Mail', source: m.sender_username || m.sender_name || 'System',
        target: m.recipient_username || m.recipient_name || '—', value: totalValue,
        reason: `High-value mail: ${parts.join(' + ')}`,
        note: [m.subject, atts.map((a) => `${a.qty} x ${a.item_name || a.item_id}`).join(', ')].filter(Boolean).join(' · '),
      });
    }
  }
  for (const s of sales) {
    if ((s.total || 0) < EVERWATCH_HIGH_VALUE) continue;
    const def = ITEMS[s.item_id];
    alerts.push({
      time: s.created, type: 'Player shop', source: s.buyer_name || `#${s.buyer}`, target: s.seller_name || `#${s.seller}`,
      value: s.total, reason: `High-value trade: ${G.fmt(s.total)} Crowns`, note: `${s.qty} x ${def ? def.name : s.item_id}`,
    });
  }
  for (const c of comms) {
    if ((c.reward || 0) < EVERWATCH_HIGH_VALUE) continue;
    alerts.push({
      time: c.created, type: 'Commission', source: c.requester_user || c.requester_name, target: c.crafter_user || c.crafter_name || 'Open',
      value: c.reward, reason: `High-value trade: ${G.fmt(c.reward)} Crowns`, note: c.label,
    });
  }
  for (const l of listings) {
    const value = (l.price || 0) * (l.qty || 0);
    if (value < EVERWATCH_HIGH_VALUE) continue;
    const def = ITEMS[l.item_id];
    alerts.push({
      time: l.created, type: 'Market listing', source: user.username, target: 'Market', value,
      reason: `High-value market listing: ${G.fmt(value)} Crowns`, note: `${l.qty} x ${def ? def.name : l.item_id}`,
    });
  }
  const seen = new Set(alerts.map((a) => `${a.type}|${a.time}|${a.value}|${a.source}|${a.target}`));
  for (const c of changes) {
    if (!c.flag || !/market/i.test(c.action)) continue;
    const value = Math.abs(c.delta);
    const type = c.action || 'Trade';
    const key = `${type}|${c.time}|${value}|${c.source}|${c.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    alerts.push({
      time: c.time, type, source: c.source, target: c.target, value,
      reason: `${c.flag}: ${G.fmt(value)} ${c.currency || c.label}`, note: c.note,
    });
  }
  alerts.sort((a, b) => (b.time || 0) - (a.time || 0));
  return { total, truncated: total > rows.length, threshold: EVERWATCH_HIGH_VALUE, changes, highValue: alerts.slice(0, 200) };
}

const EVERWATCH_ALERT_WINDOW_MS = 24 * 3600000;
const EVERWATCH_ALERT_10_MIN = 10 * 60000;
const EVERWATCH_ALERT_RULES = {
  suddenGold: 100000, suddenOtherCurrency: 50000, rapidGold: 250000,
  suddenItemValue: 100000, rapidItemValue: 250000,
  fastLevelStep: 10, fastLevel10Min: 15,
  longSessionMs: 8 * 3600000, rapidShopTrades: 5, highValueTradeCount: 3,
  marketOutlierRatio: 10, marketMinUnitPrice: 10000,
};
const EVERWATCH_SEVERITY = { high: 3, medium: 2, low: 1 };

async function everwatchAlerts() {
  const nowMs = now();
  const since = nowMs - EVERWATCH_ALERT_WINDOW_MS;
  const alerts = [];
  const alertKeys = new Set();
  const add = (userId, username, category, reason, detail, time, severity = 'medium') => {
    if (!userId || !username) return;
    const key = `${userId}|${category}|${reason}`;
    if (alertKeys.has(key)) return;
    alertKeys.add(key);
    alerts.push({ userId, username, category, reason, detail: detail || '', time: time || nowMs, severity });
  };
  const fmtWhen = (ms) => new Date(Number(ms) || nowMs).toLocaleString('en-GB', { hour12: false });
  const groupByUser = (rows) => {
    const map = new Map();
    for (const row of rows) {
      let g = map.get(row.user_id);
      if (!g) { g = { username: row.username, rows: [] }; map.set(row.user_id, g); }
      g.rows.push(row);
    }
    return map;
  };

  // 1. Sudden currency or item jumps from the change ledger.
  const ledger = await all(`SELECT c.*, u.username FROM everwatch_changes c
    JOIN users u ON u.id = c.user_id AND COALESCE(u.npc, 0) = 0
    WHERE c.created >= $1 ORDER BY c.user_id, c.created`, [since]);
  for (const [userId, group] of groupByUser(ledger)) {
    const name = group.username;
    const rows = group.rows;
    for (const r of rows) {
      if (r.kind === 'currency' && r.delta > 0) {
        const currency = EVERWATCH_CURRENCY_NAMES[r.currency] || r.currency;
        const limit = r.currency === 'gold' ? EVERWATCH_ALERT_RULES.suddenGold : EVERWATCH_ALERT_RULES.suddenOtherCurrency;
        if (r.delta >= limit) {
          add(userId, name, 'Sudden jump',
            `Sudden currency jump: +${G.fmt(r.delta)} ${currency} in one change (${r.source})`,
            `Balance ${G.fmt(r.before_qty)} to ${G.fmt(r.after_qty)}; source ${r.actor_name || 'System'}; target ${r.target_name || '—'}`,
            r.created, r.delta >= limit * 5 ? 'high' : 'medium');
        }
      }
      if (r.kind === 'item' && r.delta > 0) {
        const def = ITEMS[r.item_id];
        const itemName = def ? def.name : r.item_id;
        const value = everwatchItemValue(r.item_id, r.delta);
        if (value >= EVERWATCH_ALERT_RULES.suddenItemValue || (r.rarity >= 4 && value >= 50000)) {
          add(userId, name, 'Sudden jump',
            `Sudden item jump: +${G.fmt(r.delta)} x ${itemName} (${G.fmt(value)} Crowns value) from ${r.source}`,
            `Source ${r.actor_name || 'System'}; target ${r.target_name || '—'}`,
            r.created, value >= EVERWATCH_ALERT_RULES.suddenItemValue * 5 ? 'high' : 'medium');
        }
      }
    }
    // Rapid gains in a 10-minute window.
    const currencyRows = rows.filter((r) => r.kind === 'currency' && r.currency === 'gold' && r.delta > 0);
    for (let i = 0; i < currencyRows.length; i++) {
      let sum = 0, count = 0, last = currencyRows[i].created;
      for (let j = i; j < currencyRows.length && currencyRows[j].created - currencyRows[i].created <= EVERWATCH_ALERT_10_MIN; j++) {
        sum += currencyRows[j].delta; count++; last = currencyRows[j].created;
      }
      if (count >= 2 && sum >= EVERWATCH_ALERT_RULES.rapidGold) {
        add(userId, name, 'Sudden jump', `Sudden currency jump: +${G.fmt(sum)} Crowns in 10 minutes across ${count} changes`,
          'Short burst of currency gains', last, sum >= EVERWATCH_ALERT_RULES.rapidGold * 4 ? 'high' : 'medium');
        break;
      }
    }
    const itemRows = rows.filter((r) => r.kind === 'item' && r.delta > 0).map((r) => ({ ...r, value: everwatchItemValue(r.item_id, r.delta) }));
    for (let i = 0; i < itemRows.length; i++) {
      let sum = 0, count = 0, last = itemRows[i].created;
      for (let j = i; j < itemRows.length && itemRows[j].created - itemRows[i].created <= EVERWATCH_ALERT_10_MIN; j++) {
        sum += itemRows[j].value; count++; last = itemRows[j].created;
      }
      if (count >= 2 && sum >= EVERWATCH_ALERT_RULES.rapidItemValue) {
        add(userId, name, 'Sudden jump', `Sudden item jump: items worth ${G.fmt(sum)} Crowns gained in 10 minutes across ${count} changes`,
          'Short burst of item gains', last, sum >= EVERWATCH_ALERT_RULES.rapidItemValue * 4 ? 'high' : 'medium');
        break;
      }
    }
  }

  // 2. Fast progress: sudden level jumps and high level on a new account.
  const progress = await all(`SELECT p.*, u.username FROM everwatch_progress p
    JOIN users u ON u.id = p.user_id AND COALESCE(u.npc, 0) = 0
    WHERE p.created >= $1 ORDER BY p.user_id, p.created`, [since]);
  for (const [userId, group] of groupByUser(progress)) {
    const rows = group.rows;
    for (const r of rows) {
      if (r.delta >= EVERWATCH_ALERT_RULES.fastLevelStep) {
        add(userId, group.username, 'Fast progress',
          `Fast progress: +${G.fmt(r.delta)} levels in one step (level ${r.before_level} to ${r.after_level})`,
          `Action ${r.source}; time ${fmtWhen(r.created)}`, r.created, r.delta >= 25 ? 'high' : 'medium');
      }
    }
    for (let i = 0; i < rows.length; i++) {
      let sum = 0, count = 0, last = rows[i].created;
      for (let j = i; j < rows.length && rows[j].created - rows[i].created <= EVERWATCH_ALERT_10_MIN; j++) {
        sum += rows[j].delta; count++; last = rows[j].created;
      }
      if (count >= 2 && sum >= EVERWATCH_ALERT_RULES.fastLevel10Min) {
        add(userId, group.username, 'Fast progress', `Fast progress: +${G.fmt(sum)} levels in 10 minutes across ${count} level ups`,
          'Short burst of level gains', last, sum >= 30 ? 'high' : 'medium');
        break;
      }
    }
  }
  const chars = await all(`SELECT u.id, u.username, u.created, c.level, c.kills, c.class FROM users u
    JOIN chars c ON c.user_id = u.id WHERE COALESCE(u.npc, 0) = 0 AND c.level >= 20`);
  for (const c of chars) {
    const ageMs = Math.max(0, nowMs - (c.created || nowMs));
    const hours = ageMs / 3600000;
    const days = ageMs / 86400000;
    let reason = '';
    let severity = 'medium';
    if (days <= 2 && c.level >= 20) {
      reason = `Fast progress: level ${c.level} within ${hours < 24 ? `${hours.toFixed(1)} hours` : `${days.toFixed(1)} days`} of account creation`;
    } else if (days <= 7 && c.level >= 50) {
      reason = `Fast progress: level ${c.level} within ${days.toFixed(1)} days of account creation`;
      severity = 'high';
    } else if (days <= 30 && c.level >= 300) {
      reason = `Fast progress: level ${c.level} within ${days.toFixed(1)} days of account creation`;
      severity = 'high';
    }
    if (reason) add(c.id, c.username, 'Fast progress', reason,
      `Class ${c.class}; kills ${G.fmt(c.kills)}; account created ${fmtWhen(c.created)}`, nowMs, severity);
  }

  // 3. Long sessions: active now and logged in 8 or more hours ago.
  const sessions = await all(`SELECT u.id, u.username, u.last_seen, MAX(s.created) AS started
    FROM users u JOIN sessions s ON s.user_id = u.id
    WHERE COALESCE(u.npc, 0) = 0 AND u.last_seen > $1 GROUP BY u.id, u.username, u.last_seen`, [nowMs - 10 * 60000]);
  for (const s of sessions) {
    const age = nowMs - (s.started || nowMs);
    if (age >= EVERWATCH_ALERT_RULES.longSessionMs) {
      add(s.id, s.username, 'Long session', `Long session: active for ${(age / 3600000).toFixed(1)} hours since login`,
        `Last seen ${fmtWhen(s.last_seen)}`, nowMs, age >= 24 * 3600000 ? 'high' : 'medium');
    }
  }

  // 4. Odd market or trade activity.
  const sales = await all(`SELECT s.id, s.seller, s.buyer, s.total, s.created, s.item_id, s.qty,
      su.username AS seller_name, bu.username AS buyer_name
    FROM shop_sales s
    LEFT JOIN users su ON su.id = s.seller AND COALESCE(su.npc, 0) = 0
    LEFT JOIN users bu ON bu.id = s.buyer AND COALESCE(bu.npc, 0) = 0
    WHERE s.created >= $1 ORDER BY s.created`, [since]);
  const tradeEvents = new Map();
  const tradeHigh = new Map();
  const touchTrade = (uid, name) => {
    if (!uid || !name) return null;
    let e = tradeEvents.get(uid);
    if (!e) { e = { name, times: [], total: 0 }; tradeEvents.set(uid, e); }
    return e;
  };
  const bumpHighTrade = (uid, name, kind) => {
    if (!uid || !name) return;
    let e = tradeHigh.get(uid);
    if (!e) { e = { name, count: 0, kinds: {} }; tradeHigh.set(uid, e); }
    e.count++; e.kinds[kind] = (e.kinds[kind] || 0) + 1;
  };
  for (const s of sales) {
    const e1 = touchTrade(s.seller, s.seller_name); if (e1) { e1.times.push(s.created); e1.total += s.total || 0; }
    const e2 = touchTrade(s.buyer, s.buyer_name); if (e2) { e2.times.push(s.created); e2.total += s.total || 0; }
    if ((s.total || 0) >= EVERWATCH_HIGH_VALUE) {
      bumpHighTrade(s.seller, s.seller_name, 'player shop');
      bumpHighTrade(s.buyer, s.buyer_name, 'player shop');
    }
  }
  for (const [uid, e] of tradeEvents) {
    const times = e.times.sort((a, b) => a - b);
    for (let i = 0; i < times.length; i++) {
      let count = 0, last = times[i];
      for (let j = i; j < times.length && times[j] - times[i] <= 3600000; j++) { count++; last = times[j]; }
      if (count >= EVERWATCH_ALERT_RULES.rapidShopTrades) {
        add(uid, e.name, 'Odd market/trade', `Odd trade activity: ${count} player shop trades in 1 hour`,
          `Total value ${G.fmt(e.total)} Crowns in the last 24 hours`, last, count >= 10 ? 'high' : 'medium');
        break;
      }
    }
  }
  const highMail = await all(`SELECT m.id, m.sender_id, m.recipient_id, m.crowns, m.created,
      su.username AS sender_user, ru.username AS recipient_user
    FROM mail m
    LEFT JOIN users su ON su.id = m.sender_id AND COALESCE(su.npc, 0) = 0
    LEFT JOIN users ru ON ru.id = m.recipient_id AND COALESCE(ru.npc, 0) = 0
    WHERE m.created >= $1 AND m.crowns >= $2 AND m.sender_id IS NOT NULL`, [since, EVERWATCH_HIGH_VALUE]);
  for (const m of highMail) {
    bumpHighTrade(m.sender_id, m.sender_user, 'mail');
    bumpHighTrade(m.recipient_id, m.recipient_user, 'mail');
  }
  const highComms = await all(`SELECT c.id, c.requester, c.crafter, c.reward, c.created,
      ru.username AS requester_user, cu.username AS crafter_user
    FROM commissions c
    LEFT JOIN users ru ON ru.id = c.requester AND COALESCE(ru.npc, 0) = 0
    LEFT JOIN users cu ON cu.id = c.crafter AND COALESCE(cu.npc, 0) = 0
    WHERE c.created >= $1 AND c.reward >= $2 AND c.status != 'cancelled'`, [since, EVERWATCH_HIGH_VALUE]);
  for (const c of highComms) {
    bumpHighTrade(c.requester, c.requester_user, 'commission');
    bumpHighTrade(c.crafter, c.crafter_user, 'commission');
  }
  for (const [uid, e] of tradeHigh) {
    if (e.count >= EVERWATCH_ALERT_RULES.highValueTradeCount) {
      const kinds = Object.entries(e.kinds).map(([k, n]) => `${n} ${k}`).join(', ');
      add(uid, e.name, 'Odd market/trade', `Odd trade activity: ${e.count} high-value trades or letters in 24 hours`,
        `Includes ${kinds}; high-value means ${G.fmt(EVERWATCH_HIGH_VALUE)} Crowns or more`, nowMs, e.count >= 6 ? 'high' : 'medium');
    }
  }
  const avgRows = await all('SELECT item_id, AVG(price)::float8 AS avg, COUNT(*)::int AS n FROM market_history WHERE created >= $1 GROUP BY item_id', [nowMs - 7 * 86400000]);
  const avgMap = new Map(avgRows.map((r) => [r.item_id, r]));
  const oddListing = (uid, name, itemId, qty, price, created) => {
    if (!uid || !name) return;
    const def = ITEMS[itemId];
    const itemName = def ? def.name : itemId;
    const avg = avgMap.get(itemId);
    const ref = avg && avg.n >= 3 ? Number(avg.avg) : Number((def || {}).price) || 0;
    if (!(ref > 0) || price < EVERWATCH_ALERT_RULES.marketMinUnitPrice) return;
    const ratio = price / ref;
    if (ratio >= EVERWATCH_ALERT_RULES.marketOutlierRatio) {
      add(uid, name, 'Odd market/trade', `Odd market activity: ${qty} x ${itemName} listed at ${G.fmt(price)} Crowns each (${ratio.toFixed(1)}x normal)`,
        `Normal price ${G.fmt(Math.round(ref))} Crowns; listing created ${fmtWhen(created)}`, created, ratio >= 50 ? 'high' : 'medium');
    }
  };
  const listings = await all(`SELECT m.id, m.seller, m.item_id, m.qty, m.price, m.created, u.username
    FROM market m JOIN users u ON u.id = m.seller AND COALESCE(u.npc, 0) = 0 WHERE m.expires > $1`, [nowMs]);
  for (const l of listings) oddListing(l.seller, l.username, l.item_id, l.qty, l.price, l.created);
  const orders = await all(`SELECT b.id, b.user_id, b.item_id, b.qty, b.price, b.created, u.username
    FROM market_buy_orders b JOIN users u ON u.id = b.user_id AND COALESCE(u.npc, 0) = 0 WHERE b.expires > $1`, [nowMs]);
  for (const b of orders) {
    const def = ITEMS[b.item_id];
    const itemName = def ? def.name : b.item_id;
    const avg = avgMap.get(b.item_id);
    const ref = avg && avg.n >= 3 ? Number(avg.avg) : Number((def || {}).price) || 0;
    if (!(ref > 0) || b.price < EVERWATCH_ALERT_RULES.marketMinUnitPrice) continue;
    const ratio = b.price / ref;
    if (ratio >= EVERWATCH_ALERT_RULES.marketOutlierRatio) {
      add(b.user_id, b.username, 'Odd market/trade', `Odd market activity: buy order for ${b.qty} x ${itemName} at ${G.fmt(b.price)} Crowns each (${ratio.toFixed(1)}x normal)`,
        `Normal price ${G.fmt(Math.round(ref))} Crowns; order created ${fmtWhen(b.created)}`, b.created, ratio >= 50 ? 'high' : 'medium');
    }
  }

  const playerMap = new Map();
  for (const a of alerts) {
    let e = playerMap.get(a.userId);
    if (!e) { e = { userId: a.userId, username: a.username, alerts: [], severity: 'low', latest: 0 }; playerMap.set(a.userId, e); }
    e.alerts.push(a);
    if (EVERWATCH_SEVERITY[a.severity] > EVERWATCH_SEVERITY[e.severity]) e.severity = a.severity;
    if (a.time > e.latest) e.latest = a.time;
  }
  const userIds = [...playerMap.keys()];
  const userRows = userIds.length
    ? await all('SELECT id, role, banned, last_seen FROM users WHERE id = ANY($1::bigint[])', [userIds])
    : [];
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  const entries = [...playerMap.values()].map((e) => {
    const u = userMap.get(e.userId) || {};
    return {
      ...e,
      role: u.role || 'player',
      banned: !!u.banned,
      lastSeen: u.last_seen || 0,
      alerts: e.alerts.sort((a, b) => b.time - a.time),
      alertCount: e.alerts.length,
    };
  }).sort((a, b) => EVERWATCH_SEVERITY[b.severity] - EVERWATCH_SEVERITY[a.severity] || b.latest - a.latest);
  alerts.sort((a, b) => b.time - a.time);
  return {
    generatedAt: nowMs, windowHours: 24, rules: EVERWATCH_ALERT_RULES,
    summary: { players: entries.length, alerts: alerts.length, high: alerts.filter((a) => a.severity === 'high').length },
    entries: entries.slice(0, 200), alerts: alerts.slice(0, 500),
  };
}

function register(app, helpers = {}) {
  const { auth, bad, clean } = helpers;
  const safe = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      console.error('Everwatch route failed:', e);
      if (!res.headersSent) bad(res, 'Something went wrong. Try again.', 500);
    }
  };

  app.get('/api/everwatch/watchlist', auth, safe(async (req, res) => {
    if (!await everwatchAllowed(req.userId)) return bad(res, 'Only RavenKnight can use the Everwatch.', 403);
    res.json(await everwatchAlerts());
  }));

  app.get('/api/everwatch/player', auth, safe(async (req, res) => {
    if (!await everwatchAllowed(req.userId)) return bad(res, 'Only RavenKnight can use the Everwatch.', 403);
    const name = clean(req.query.name, 30).toLowerCase();
    if (!name) return bad(res, 'Type a player name.');
    const user = await get(`SELECT id, username, username_lc, email, gender, ref_code, ip, created, last_seen, role, verified,
      muted_until, banned, ban_reason, npc
      FROM users WHERE username_lc = $1`, [name]);
    if (!user) return bad(res, 'No player has that name.');
    const char = await getChar(user.id);
    if (!char) return bad(res, 'That account has no character.');
    const [snapshot, stats, gcm, inventory, chat, logs, staffLog, reports, market, buyOrders, shopSales, commissions,
      mail, sessions, gcRows, titlesRow, recordCounts, linkedAccounts, history, allAlerts, worldMetrics, worldProfile, socialProfile,
      chatCount, logCount, reportCount, mailCount] = await Promise.all([
      G.playerSnapshot(user.id),
      G.statsFor(char),
      GC.mine(user.id),
      G.inventoryFor(user.id),
      all(`SELECT c.id, c.channel, c.message, c.created, c.area_id, c.target, tu.username AS target_name
        FROM chat c LEFT JOIN users tu ON tu.id = c.target WHERE c.user_id = $1 ORDER BY c.id DESC LIMIT 120`, [user.id]),
      all('SELECT line, created FROM logs WHERE user_id = $1 ORDER BY id DESC LIMIT 120', [user.id]),
      all('SELECT * FROM staff_log WHERE target = $1 OR actor = $1 ORDER BY id DESC LIMIT 60', [user.id]),
      all(`SELECT r.*, ru.username AS reporter_name FROM reports r LEFT JOIN users ru ON ru.id = r.reporter
        WHERE r.reporter = $1 OR r.target = $1 ORDER BY r.id DESC LIMIT 40`, [user.id]),
      all('SELECT * FROM market WHERE seller = $1 ORDER BY id DESC LIMIT 60', [user.id]),
      all('SELECT * FROM market_buy_orders WHERE user_id = $1 ORDER BY id DESC LIMIT 60', [user.id]),
      all('SELECT * FROM shop_sales WHERE seller = $1 OR buyer = $1 ORDER BY id DESC LIMIT 60', [user.id]),
      all('SELECT * FROM commissions WHERE requester = $1 OR crafter = $1 ORDER BY id DESC LIMIT 60', [user.id]),
      all(`SELECT id, sender_id, sender_name, recipient_id, recipient_name, subject, body, crowns, is_read, is_claimed, created
        FROM mail WHERE sender_id = $1 OR recipient_id = $1 ORDER BY id DESC LIMIT 60`, [user.id]),
      get('SELECT COUNT(*)::int AS count, MIN(created) AS first, MAX(created) AS latest FROM sessions WHERE user_id = $1', [user.id]),
      all('SELECT company, rank, seals, joined FROM gc_members WHERE user_id = $1 ORDER BY joined DESC', [user.id]),
      get('SELECT COUNT(*)::int AS c FROM user_titles WHERE user_id = $1 AND earned = 1', [user.id]),
      everwatchRecordCounts(user.id),
      everwatchLinkedAccounts(user),
      everwatchPlayerHistory(user),
      everwatchAlerts(),
      WORLD.metricsFor(user.id),
      WORLD.profileCard(user.id),
      SOCIAL.profileCard(user.id),
      get('SELECT COUNT(*)::int AS c FROM chat WHERE user_id = $1', [user.id]),
      get('SELECT COUNT(*)::int AS c FROM logs WHERE user_id = $1', [user.id]),
      get('SELECT COUNT(*)::int AS c FROM reports WHERE reporter = $1 OR target = $1', [user.id]),
      get('SELECT COUNT(*)::int AS c FROM mail WHERE sender_id = $1 OR recipient_id = $1', [user.id]),
    ]);
    chat.reverse();
    logs.reverse();
    const titlesEarned = titlesRow ? titlesRow.c : 0;
    const playerAlerts = allAlerts.alerts.filter((a) => a.userId === user.id);
    res.json({
      inspectedAt: now(),
      user, char, snapshot, stats, guild: snapshot.guild, linkedAccounts,
      history, alerts: playerAlerts,
      company: gcm ? { key: gcm.company, name: gcm.def.name, rank: gcm.rank, rankName: GC.RANKS[gcm.rank], seals: gcm.seals } : null,
      gcRows, worldMetrics, worldProfile, socialProfile, titlesEarned, sessions, inventory, chat, logs,
      staffLog, reports, market, buyOrders, shopSales, commissions, mail, recordCounts,
      counts: {
        inventoryRows: inventory.length, chatMessages: chatCount.c,
        logLines: logCount.c, reports: reportCount.c, mail: mailCount.c, ledgerRows: history.total,
      },
    });
  }));
}

module.exports = {
  register, everwatchAllowed, everwatchRecordCounts, everwatchLinkedAccounts,
  everwatchPlayerHistory, everwatchAlerts,
};
