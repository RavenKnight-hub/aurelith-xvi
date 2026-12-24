// Home and Guild Hall: showcase cards, guestbooks and home visits.
import { api } from './api.js';
import { h, clear, toast } from './ui.js';

let tab = 'home';
let visited = null;
let busy = false;
let data = null;

function fmtDate(ms) {
  try { return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); }
  catch { return ''; }
}

async function load(root, ctx) {
  clear(root);
  root.append(h('div', { class: 'empty' }, 'Loading Home & Hall…'));
  try {
    data = await api('/api/hall');
  } catch (e) {
    clear(root);
    root.append(h('p', { class: 'red' }, e.message));
    return;
  }
  draw(root, ctx);
}

async function act(root, ctx, request, fallback) {
  if (busy) return;
  busy = true;
  try {
    const r = await request();
    if (r.home && visited && r.home.ownerName === visited.ownerName) visited = r.home;
    toast(r.text || fallback, 'good');
    busy = false;
    if (r.state) ctx.setState(r.state);
    else await load(root, ctx);
  } catch (e) {
    toast(e.message, 'error');
    busy = false;
  } finally {
    busy = false;
  }
}

function showcaseGrid(s) {
  if (!s) return null;
  const items = [
    ['Title', s.title || 'No title equipped'],
    ['Mount', s.mount ? `${s.mount}${s.mountRarity ? ` (${s.mountRarity})` : ''}` : 'No active mount'],
    ['Pet', s.pet ? `${s.pet} · Level ${s.petLevel}` : 'No active pet'],
    ['Trophy', s.trophy || 'No trophy shown'],
    ['Class', `${s.className} · Level ${s.level}`],
  ];
  return h('div', { class: 'hall-showcase' },
    ...items.map(([label, value]) => h('div', { class: 'hall-show-item' },
      h('span', { class: 'hall-show-label' }, label),
      h('b', {}, value),
    )),
  );
}

function homeCard(home) {
  return h('div', { class: 'card hall-card' },
    h('div', { class: 'hall-card-head' },
      h('div', {},
        h('h3', {}, home.name),
        h('div', { class: 'small muted' }, `${home.style} · ${home.regionName}, ${home.continentName}`),
      ),
      h('div', { class: 'hall-owner small' },
        h('b', {}, home.ownerName),
        h('div', { class: 'muted' }, `${home.visitors} visit${home.visitors === 1 ? '' : 's'}`),
      ),
    ),
    showcaseGrid(home.showcase),
    h('div', { class: 'hall-quote' },
      home.showcase && home.showcase.quote
        ? h('span', {}, `“${home.showcase.quote}”`)
        : h('span', { class: 'muted small' }, 'No message yet.'),
    ),
  );
}

function guestbookSection(root, ctx, entries, opts) {
  const me = (ctx.user && ctx.user.username) || '';
  return h('div', { class: 'card hall-guestbook' },
    h('h3', {}, opts.title || 'Guestbook'),
    h('p', { class: 'tiny muted' }, opts.note || 'Leave a short message for the owner. Messages show to every visitor.'),
    (entries && entries.length)
      ? h('div', { class: 'hall-gb-list' }, ...entries.map((e) => h('div', { class: 'hall-gb-entry' },
        h('div', { class: 'hall-gb-head' },
          h('b', {}, e.authorName),
          h('span', { class: 'tiny muted' }, fmtDate(e.created)),
          (opts.canDelete && opts.canDelete(e))
            ? h('button', {
              class: 'btn sm ghost hall-gb-del', disabled: busy,
              onclick: () => act(root, ctx, () => api('/api/hall/guestbook/delete', { id: e.id }), 'Entry removed.'),
            }, 'Delete')
            : null,
        ),
        h('div', { class: 'hall-gb-text' }, e.message),
      )))
      : h('div', { class: 'small muted', style: { marginBottom: '8px' } }, 'The guestbook is empty.'),
    opts.canSign
      ? (() => {
        const input = h('input', { type: 'text', maxlength: '200', placeholder: 'Write a message (max 200 characters)', 'aria-label': 'Guestbook message' });
        return h('div', { class: 'hall-gb-form' },
          input,
          h('button', {
            class: 'btn gold', disabled: busy,
            onclick: () => act(root, ctx, () => api('/api/hall/guestbook', {
              targetType: opts.targetType, name: opts.name, message: input.value,
            }), 'Guestbook signed.'),
          }, 'Sign guestbook'),
        );
      })()
      : null,
  );
}

function myHomeSection(root, ctx) {
  const d = data;
  const home = d && d.myHome;
  const out = [];

  if (!home) {
    out.push(h('div', { class: 'card hall-note' },
      h('h3', {}, 'You do not own a home yet'),
      h('p', { class: 'small muted' }, `Buy a home for ${Number(d.homeCost || 50000).toLocaleString('en-GB')} Crowns on the World Map. Open World Map, pick Explore, then Housing. You can name your home, choose a style and grow herbs in the garden.`),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn gold', onclick: () => ctx.go && ctx.go('world') }, 'Open World Map'),
      ),
    ));
  } else {
    out.push(homeCard(home));
    const sc = home.showcase || {};
    const quoteIn = h('input', { type: 'text', maxlength: '200', placeholder: 'Write a short welcome message', 'aria-label': 'Home message' });
    quoteIn.value = sc.quote || '';
    const trophySel = h('select', { 'aria-label': 'Trophy' },
      h('option', { value: '' }, 'No trophy'),
      ...(d.trophies || []).map(t => h('option', { value: t, selected: sc.trophy === t }, t)),
    );
    out.push(h('div', { class: 'card hall-edit' },
      h('h3', {}, 'Edit your showcase'),
      h('p', { class: 'tiny muted' }, 'Your current title, active mount and active pet show on your card. Pick a trophy and write a short message for visitors.'),
      h('label', { class: 'field' }, h('span', {}, 'Message for visitors'), quoteIn),
      h('label', { class: 'field' }, h('span', {}, 'Trophy'), trophySel),
      h('div', { class: 'btn-row' },
        h('button', {
          class: 'btn gold', disabled: busy,
          onclick: () => act(root, ctx, () => api('/api/hall/showcase', { quote: quoteIn.value, trophy: trophySel.value }), 'Showcase saved.'),
        }, 'Save showcase'),
      ),
    ));
    out.push(guestbookSection(root, ctx, home.guestbook, {
      title: 'Your guestbook',
      note: 'Visitors can sign your book. You can remove any entry.',
      canSign: false,
      canDelete: () => true,
    }));
  }

  // Visit another player's home.
  const searchIn = h('input', { type: 'text', maxlength: '25', placeholder: 'Player name', 'aria-label': 'Player name' });
  const goVisit = async () => {
    const name = searchIn.value.trim();
    if (!name || busy) return;
    busy = true;
    try {
      const r = await api(`/api/hall/visit?name=${encodeURIComponent(name)}`);
      visited = r.home;
      toast(r.text || 'You visit the home.', 'good');
      busy = false;
      draw(root, ctx);
    } catch (e) {
      toast(e.message, 'error');
      busy = false;
    } finally {
      busy = false;
    }
  };
  searchIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') goVisit(); });
  out.push(h('div', { class: 'card hall-visit-box' },
    h('h3', {}, 'Visit a home'),
    h('p', { class: 'tiny muted' }, 'Enter the name of a player who owns a home. You can look at their showcase and sign their guestbook.'),
    h('div', { class: 'hall-gb-form' },
      searchIn,
      h('button', { class: 'btn', disabled: busy, onclick: goVisit }, 'Visit'),
    ),
  ));

  if (visited) {
    const me = (ctx.user && ctx.user.username) || '';
    out.push(h('div', { class: 'hall-visited' },
      h('div', { class: 'hall-visited-head' },
        h('h3', {}, `Visiting ${visited.ownerName}'s home`),
        h('button', { class: 'btn sm ghost', onclick: () => { visited = null; draw(root, ctx); } }, 'Close'),
      ),
      homeCard(visited),
      guestbookSection(root, ctx, visited.guestbook, {
        title: 'Guestbook',
        note: 'Write a friendly message for the owner.',
        canSign: true,
        targetType: 'home',
        name: visited.ownerName,
        canDelete: (e) => e.authorName === me,
      }),
    ));
  }
  return out;
}

function guildSection(root, ctx) {
  const d = data;
  const g = d && d.myGuildHall;
  if (!g) {
    return h('div', { class: 'card hall-note' },
      h('h3', {}, 'You are not in a guild'),
      h('p', { class: 'small muted' }, 'Join or start a guild to unlock a shared guild hall.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn gold', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild'),
      ),
    );
  }
  if (!g.land) {
    return h('div', { class: 'card hall-note' },
      h('h3', {}, `${g.name} has no guild hall yet`),
      h('p', { class: 'small muted' }, 'The guild leader can buy the guild hall on the Guild page at guild rank 6. The hall adds 5% guild credits and opens this shared hall space.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn gold', onclick: () => ctx.go && ctx.go('guild') }, 'Open Guild'),
      ),
    );
  }

  const me = (ctx.user && ctx.user.username) || '';
  const out = [];
  out.push(h('div', { class: 'card hall-card hall-guild-card' },
    h('div', { class: 'hall-card-head' },
      h('div', { class: 'hall-guild-title' },
        h('span', { class: 'hall-crest', style: { color: g.crest.color } }, g.crest.symbol),
        h('div', {},
          h('h3', {}, g.name),
          h('div', { class: 'small muted' }, `[${g.tag}] · Guild level ${g.level} · ${g.members} member${g.members === 1 ? '' : 's'}`),
        ),
      ),
      h('div', { class: 'hall-owner small' },
        h('b', {}, g.leaderName),
        h('div', { class: 'muted' }, 'Guild leader'),
      ),
    ),
    h('div', { class: 'hall-quote' },
      g.quote
        ? h('span', {}, `“${g.quote}”`)
        : h('span', { class: 'muted small' }, 'The guild leader has not written a message yet.'),
    ),
  ));

  if (g.isLeader) {
    const quoteIn = h('input', { type: 'text', maxlength: '200', placeholder: 'Write a message for the guild hall', 'aria-label': 'Guild hall message' });
    quoteIn.value = g.quote || '';
    out.push(h('div', { class: 'card hall-edit' },
      h('h3', {}, 'Edit the guild hall message'),
      h('p', { class: 'tiny muted' }, 'Only the guild leader can change this message.'),
      h('div', { class: 'hall-gb-form' },
        quoteIn,
        h('button', {
          class: 'btn gold', disabled: busy,
          onclick: () => act(root, ctx, () => api('/api/hall/guild/quote', { quote: quoteIn.value }), 'Guild hall message saved.'),
        }, 'Save message'),
      ),
    ));
  }

  if (g.featured && g.featured.length) {
    out.push(h('div', { class: 'card' },
      h('h3', {}, 'Member showcase'),
      h('div', { class: 'hall-members' }, ...g.featured.map(s => h('div', { class: 'hall-member' },
        h('b', {}, s.username),
        h('div', { class: 'tiny muted' }, `${s.className} · Level ${s.level}`),
        h('div', { class: 'tiny' }, s.title ? `“${s.title}”` : 'No title'),
        h('div', { class: 'tiny muted' }, [s.mount, s.pet, s.trophy].filter(Boolean).join(' · ') || 'No showcase items'),
      ))),
    ));
  }

  out.push(guestbookSection(root, ctx, g.guestbook, {
    title: 'Guild hall guestbook',
    note: 'Any guild member can sign. The guild leader can remove entries.',
    canSign: true,
    targetType: 'guild',
    name: g.name,
    canDelete: (e) => g.isLeader || e.authorName === me,
  }));
  return out;
}

function draw(root, ctx) {
  clear(root);
  const tabs = h('div', { class: 'tabs' },
    h('button', { class: tab === 'home' ? 'on' : '', onclick: () => { tab = 'home'; draw(root, ctx); } }, 'My Home'),
    h('button', { class: tab === 'guild' ? 'on' : '', onclick: () => { tab = 'guild'; draw(root, ctx); } }, 'Guild Hall'),
  );
  root.append(h('div', { class: 'hall-page' },
    h('div', {},
      h('h2', {}, 'Home & Hall'),
      h('p', { class: 'small muted' }, 'Show your title, mount, pet and trophy in your home. Visit other player homes and sign their guestbooks. Guilds with a hall get a shared space for members.'),
    ),
    tabs,
    h('div', { class: 'hall-tab' }, ...(tab === 'home' ? myHomeSection(root, ctx) : [guildSection(root, ctx)])),
  ));
}

export async function renderHall(root, ctx) {
  await load(root, ctx);
}
