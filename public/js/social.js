// Guild, rankings and settings panels.
import { api } from './api.js';
import { h, clear, fmtMoney, fmtNum, toast, ask, bar } from './ui.js';
import { openProfile } from './profile.js';

function loading(root, title) {
  clear(root);
  root.append(h('div', { class: 'panel' }, h('h2', {}, title), h('p', { class: 'muted small' }, 'Loading…')));
}

function errorPanel(root, title, message) {
  clear(root);
  root.append(h('div', { class: 'panel' }, h('h2', {}, title), h('p', { class: 'red' }, message)));
}

/* ------------------------------------------------------------------ guild */
export { renderGuildPage as renderGuild } from './guild.js';

/* --------------------------------------------------------------- rankings */
export async function renderRankings(root, ctx) {
  loading(root, 'Rankings');
  let data;
  try {
    data = await api('/api/rankings');
  } catch (err) {
    errorPanel(root, 'Rankings', err.message);
    toast(err.message, 'error');
    return;
  }
  if (!root.isConnected) return;

  let tab = 'level';
  const me = ctx.user.username;
  const panel = h('div', { class: 'panel' });
  const tabs = h('div', { class: 'tabs' });

  const table = (headers, rows) => h('table', { class: 'table' },
    h('thead', {}, h('tr', {}, headers.map(([label, cls]) => h('th', { class: cls || '' }, label)))),
    h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: String(headers.length), class: 'muted' }, 'No one on this ranking yet.'))),
  );

  const nameLink = (n) => h('span', { class: 'clickname', title: 'View character', onclick: () => openProfile(n) }, n);

  const row = (cells, own) => h('tr', { style: own ? { background: 'rgba(216, 180, 90, 0.08)' } : undefined },
    cells.map((c, i) => h('td', { class: i === 0 ? 'num' : '' }, c)));

  const draw = () => {
    clear(panel);
    panel.append(h('h2', {}, 'Rankings'));
    clear(tabs);
    for (const [key, label] of [['level', 'Levels'], ['gold', 'Crowns'], ['kills', 'Kills'], ['guilds', 'Guilds'], ['class', 'By Class'], ['area', 'By Area']]) {
      tabs.append(h('button', { class: tab === key ? 'on' : '', onclick: () => { tab = key; draw(); } }, label));
    }
    panel.append(tabs);

    if (tab === 'level') {
      const rows = data.byLevel.map((r, i) => row([
        i + 1,
        nameLink(r.username),
        h('span', { class: 'muted small' }, r.tag ? `[${r.tag}]` : '—'),
        fmtNum(r.level),
        fmtNum(r.kills),
      ], r.username === me));
      panel.append(table([['#', 'num'], ['Player', ''], ['Guild', ''], ['Level', 'num'], ['Kills', 'num']], rows));
    } else if (tab === 'gold') {
      const rows = data.byGold.map((r, i) => row([i + 1, nameLink(r.username), ctx.money(r.gold)], r.username === me));
      panel.append(table([['#', 'num'], ['Player', ''], ['Crowns', 'num']], rows));
    } else if (tab === 'kills') {
      const rows = data.byKills.map((r, i) => row([i + 1, nameLink(r.username), fmtNum(r.kills)], r.username === me));
      panel.append(table([['#', 'num'], ['Player', ''], ['Kills', 'num']], rows));
    } else if (tab === 'guilds') {
      const rows = data.guilds.map((g, i) => h('tr', {},
        h('td', { class: 'num' }, i + 1),
        h('td', {}, g.crest && g.crest.symbol
          ? h('span', { style: { color: g.crest.color, marginRight: '6px' } }, g.crest.symbol)
          : null, g.name),
        h('td', {}, h('span', { class: 'tag' }, g.tag)),
        h('td', { class: 'num' }, fmtNum(g.level)),
        h('td', { class: 'num' }, fmtNum(g.members)),
      ));
      panel.append(table([['#', 'num'], ['Guild', ''], ['Tag', ''], ['Level', 'num'], ['Members', 'num']], rows));
    } else if (tab === 'class') {
      const rows = [];
      for (const g of (data.byClass || [])) for (const r of (g.entries || []).slice(0, 3)) rows.push({ className: g.className, ...r });
      rows.sort((a, b) => b.level - a.level || b.kills - a.kills);
      panel.append(table([['#', 'num'], ['Class', ''], ['Player', ''], ['Level', 'num'], ['Kills', 'num']],
        rows.map((r, i) => row([i + 1, r.className, nameLink(r.username), fmtNum(r.level), fmtNum(r.kills)], r.username === me))));
    } else {
      const rows = [];
      for (const g of (data.byArea || [])) for (const r of (g.entries || []).slice(0, 3)) rows.push({ area: g.name, ...r });
      panel.append(table([['#', 'num'], ['Area', ''], ['Player', ''], ['Kills', 'num']],
        rows.map((r, i) => row([i + 1, r.area, nameLink(r.username), fmtNum(r.kills)], r.username === me))));
    }
    panel.append(h('p', { class: 'progress-note' }, 'Rankings show the top 50. Ties go to the older character.'));
  };

  clear(root);
  draw();
  root.append(panel);
}

/* --------------------------------------------------------------- settings */
export async function renderSettings(root, ctx) {
  const user = ctx.user;
  const settings = (user && user.settings) || {};
  const night = (ctx.state && ctx.state.night) || null;
  const theme = settings.theme || 'ember';
  const layout = ['default', 'wide', 'crystal', 'shadow'].includes(settings.layout)
    ? settings.layout : (settings.wide ? 'wide' : 'default');

  const save = async (body) => {
    try {
      const res = await api('/api/settings', body);
      ctx.setState(res.state);
      const next = (res.state && res.state.user && res.state.user.settings) || body;
      document.body.dataset.theme = next.theme || theme;
      toast('Saved', 'good');
    } catch (err) { toast(err.message, 'error'); }
  };

  const themeSelect = h('select', { 'aria-label': 'Theme' },
    h('option', { value: 'ember', selected: theme === 'ember' }, 'Ember (dark)'),
    h('option', { value: 'parchment', selected: theme === 'parchment' }, 'Parchment (light)'),
    h('option', { value: 'midnight', selected: theme === 'midnight' }, 'Midnight (blue)'),
  );
  const layoutSelectEl = h('select', { 'aria-label': 'Layout' },
    h('option', { value: 'default', selected: layout === 'default' }, 'Default'),
    h('option', { value: 'wide', selected: layout === 'wide' }, 'Wide'),
    h('option', { value: 'crystal', selected: layout === 'crystal' }, 'Crystal'),
    h('option', { value: 'shadow', selected: layout === 'shadow' }, 'Shadow'),
  );
  themeSelect.addEventListener('change', () => {
    const value = themeSelect.value;
    document.body.dataset.theme = value;
    save({ theme: value, layout: layoutSelectEl.value });
  });
  layoutSelectEl.addEventListener('change', () => {
    save({ layout: layoutSelectEl.value });
  });

  const logout = async () => {
    try { await api('/api/logout', {}); } catch { /* ignore */ }
    location.href = '/';
  };

  let joined = 'Unknown';
  if (user && user.created) {
    try {
      joined = new Date(user.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    } catch { joined = String(user.created); }
  }

  const boosts = (user && user.boosts) || {};
  const boostDefs = ctx.state.boostDefs || [];
  const boostNames = Object.fromEntries(boostDefs.map(d => [d.key, d]));
  const activeBoosts = Object.entries(boosts).filter(([, v]) => Number(v) > 0);
  const fmtBoost = (k, v) => {
    const def = boostNames[k];
    if (def && def.unit === '') return `+${fmtNum(v)}`;
    return `+${Number.isInteger(Number(v)) ? fmtNum(v) : Number(v).toFixed(1)}%`;
  };
  const boostRows = activeBoosts.length
    ? activeBoosts.map(([k, v]) => h('div', { class: 'kv' },
      h('span', { class: 'k' }, boostNames[k] ? boostNames[k].name : k),
      h('b', {}, fmtBoost(k, v))))
    : h('p', { class: 'muted small' }, 'No permanent boosts yet. Buy them with Gil from the Gil Shop.');

  const resendEmail = async () => {
    try {
      const r = await api('/api/resend', {});
      if (r.verifyPath) {
        const box = document.getElementById('verifyBox');
        const a = document.createElement('a');
        a.href = location.origin + r.verifyPath;
        a.textContent = 'Confirm your account';
        if (box) { box.textContent = 'Email is not set up. Use this link: '; box.append(a); }
        toast('Use the link in this panel.', 'error');
      } else {
        toast('Email sent.', 'good');
      }
    } catch (e) { toast(e.message, 'error'); }
  };

  clear(root);
  root.append(
    h('div', { class: 'panel' },
      h('h2', {}, 'Settings'),
      h('h3', {}, 'Account'),
      h('div', { class: 'grid2' },
        h('div', {},
          h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Username'), h('b', {}, user.username)),
          h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Character ID'), h('b', {}, fmtNum(user.id))),
          h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Member since'), h('b', {}, joined)),
        ),
        h('div', {},
          h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Level'), h('b', {}, fmtNum(user.level))),
          h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Kills'), h('b', {}, fmtNum(user.kills))),
          h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Guild'), h('b', {}, user.guild ? user.guild.name : 'None')),
        ),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Email'),
      h('p', { class: 'muted small' }, user.verified ? 'Your email is confirmed. Chat is open.' : 'Confirm your email to use chat.'),
      !user.verified ? h('button', { class: 'btn gold', onclick: resendEmail }, 'Send the link again') : null,
      !user.verified ? h('p', { class: 'small', id: 'verifyBox' }) : null,
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Display'),
      h('label', { class: 'field' }, h('span', {}, 'Theme'), themeSelect),
      h('label', { class: 'field' }, h('span', {}, 'Layout'), layoutSelectEl),
      h('p', { class: 'progress-note' }, 'Crystal and Shadow add full HUD styles. The theme and layout save to your account, so they follow you to any browser.'),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Local time and night'),
      h('p', { class: 'muted small' }, 'The game reads your browser time zone. Day is 06:00 to 20:00 local time. Night is 20:00 to 06:00 local time. At night field mobs, area bosses, FATEs, dungeon monsters and raids are 2.5 times stronger and give 2.5 times better rewards. Raids use the party leader\'s local time when the run starts.'),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Time zone'), h('b', {}, settings.tzName || 'Browser local time')),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Your local time'), h('b', {}, night ? `${night.localTime} (${night.active ? 'Night' : 'Day'})` : 'Unknown')),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, 'Next change'), h('b', {}, night ? `${night.active ? 'Night ends' : 'Night starts'} at ${night.nextChange} local time` : '—')),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Permanent boosts'),
      boostRows,
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Help and rules'),
      h('div', { class: 'list' },
        h('div', { class: 'rowline' }, h('span', { class: 'grow' }, h('a', { href: '/new-player-guide.html' }, 'New Player Guide')), h('span', { class: 'muted small' }, 'How to play')),
        h('div', { class: 'rowline' }, h('span', { class: 'grow' }, h('a', { href: '/terms.html' }, 'Terms of Service')), h('span', { class: 'muted small' }, 'The rules')),
        h('div', { class: 'rowline' }, h('span', { class: 'grow' }, h('a', { href: '/privacy.html' }, 'Privacy Policy')), h('span', { class: 'muted small' }, 'Your data')),
      ),
    ),
    h('div', { class: 'panel' },
      h('h2', {}, 'Session'),
      h('p', { class: 'muted small' }, 'Logging out ends this session on this browser.'),
      h('button', { class: 'btn danger', onclick: logout }, 'Log out'),
    ),
  );
}
