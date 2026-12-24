import { api } from './api.js';
import { h, clear, fmtNum, fmtMoney, toast } from './ui.js';

const TABS = [['attributes', 'Attributes'], ['profile', 'Profile'], ['classes', 'Classes/Jobs'], ['reputation', 'Reputation'], ['adventure', 'Adventure Card']];

const STAFF_LABEL = {
  owner: 'Lead Game Master', admin: 'Administrator', community: 'Community Manager',
  moderator: 'Moderator', support: 'Player Support',
};

const ROLE_GLYPH = { Tank: '⛨', Healer: '✚', DPS: '⚔' };

const SLOT_L = [
  ['weapon', 'Sword', 'MH'], ['helmet', 'Helm', 'HD'], ['body', 'Plate', 'BD'],
  ['gauntlets', 'Gauntlets', 'HN'], ['legs', 'Greaves', 'LG'], ['boots', 'Boots', 'FT'],
];
const SLOT_R = [
  ['shield', 'Shield', 'OH'], ['cape', 'Cape', 'CL'], ['earring', 'Earring', 'ER'],
  ['amulet', 'Amulet', 'NK'], ['bracelet', 'Bracelet', 'WR'], ['ring', 'Ring', 'RG'],
];

let openWrap = null;

function group(title, rows) {
  return h('div', { class: 'cs-group' },
    h('div', { class: 'cs-title' }, h('span', { class: 'cs-mark' }, '◆'), title),
    ...rows.map(([label, value]) => h('div', { class: 'cs-row' },
      h('span', { class: 'cs-k' }, label),
      h('b', { class: 'cs-v' }, value),
    )),
  );
}

function kv(label, value) {
  return h('div', { class: 'cs-row' }, h('span', { class: 'cs-k' }, label), h('b', { class: 'cs-v' }, value));
}

function titleNode(info, name) {
  if (!name) return '—';
  if (!info) return name;
  return h('span', {
    class: `title-name title-r-${info.rarity}${info.effect ? ' title-mythic' : ''}`,
    style: `--tc:${info.color};--tc2:${info.color2};color:${info.color}`,
    title: `${info.name} · ${info.rarityLabel || 'Title'}`,
  }, name);
}

function ancientGroup(list) {
  const items = list && list.length
    ? list.map(a => h('div', { class: 'cs-anc' }, h('b', {}, a.name), h('span', {}, a.text)))
    : h('div', { class: 'cs-none' }, 'None active yet.');
  return h('div', { class: 'cs-group' },
    h('div', { class: 'cs-title' }, h('span', { class: 'cs-mark' }, '◆'), 'Ancient Effects'),
    items,
  );
}

function slotBox(slot, label, code, gear) {
  const it = gear.find(g => g.slot === slot);
  if (!it) {
    return h('div', { class: 'cs-slot empty', title: `${label} — empty` },
      h('span', { class: 'cs-slot-i' }, code), h('small', {}, '—'));
  }
  const name = it.name;
  return h('div', { class: `cs-slot r-${(it.rarity || 'common').toLowerCase()}`, title: `${label}: ${name} (item level ${it.iLvl})` },
    h('span', { class: 'cs-slot-i' }, code), h('small', {}, `i${it.iLvl}`));
}

export function nameLink(name, extra = '') {
  return h('span', {
    class: `clickname ${extra}`.trim(), title: 'View character',
    onclick: (e) => { e.stopPropagation(); openProfile(name); },
  }, name);
}

function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error('Please choose a PNG, JPEG or WebP image.'));
    if (file.size > 8 * 1024 * 1024) return reject(new Error('That image is too large. Use one under 8 MB.'));
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Could not read that file.'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That file is not a valid image.'));
      img.onload = () => {
        const max = 480;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const hh = Math.max(1, Math.round(img.height * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = hh;
        const g = cv.getContext('2d');
        g.fillStyle = '#14120f';
        g.fillRect(0, 0, w, hh);
        g.drawImage(img, 0, 0, w, hh);
        resolve(cv.toDataURL('image/jpeg', 0.82));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

export async function openProfile(name) {
  let data;
  try {
    data = await api(`/api/profile?name=${encodeURIComponent(name)}`);
  } catch (e) {
    toast(e.message, 'error');
    return;
  }
  if (openWrap) { openWrap.remove(); openWrap = null; }
  const p = data.profile;
  const c = p.character || {};
  const isOwner = p.staff === 'owner';
  let tab = 'attributes';
  let achList = [];
  if (p.isSelf) {
    try { const a = await api('/api/world/achievements'); achList = (a.list || []).filter(x => x.claimed); } catch { /* optional */ }
  }

  const esc = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    if (openWrap) openWrap.remove();
    openWrap = null;
    document.removeEventListener('keydown', esc);
  };

  const vital = (cls, label, now, max) => h('div', { class: `cs-vital ${cls}` },
    h('div', { class: 'cs-vital-top' },
      h('span', {}, label),
      h('small', { class: 'cs-vital-sub' }, `${fmtNum(now)} / ${fmtNum(max)}`),
    ),
    h('div', { class: 'cs-vital-bar' }, h('span', { style: { width: `${max > 0 ? Math.max(0, Math.min(100, (now / max) * 100)) : 0}%` } })),
  );

  const head = h('div', { class: 'cs-head' },
    h('div', { class: 'cs-head-l' },
      h('div', { class: 'cs-title-main' }, isOwner ? 'Shadow Monarch' : 'Character'),
      isOwner ? h('span', { class: 'cs-owner-badge' }, '♛ Lead Game Master') : null,
    ),
    h('div', { class: 'cs-world' }, p.guild ? `${p.guild.name} [${p.guild.tag}]` : 'Aurelith XVI: Echoes of the Astral Tide'),
  );

  const tabBar = h('div', { class: 'cs-tabs' });

  const vitals = h('div', { class: 'cs-vitals' },
    vital('hp', 'HP', p.healthNow, p.healthMax),
    h('div', { class: 'cs-gearset' },
      h('div', { class: 'cs-gearset-top' }, h('span', {}, '▤'), ' GEAR SET 1'),
      h('div', { class: 'cs-ilvl' }, h('small', {}, 'Average Item Level'), h('b', {}, fmtNum(p.itemLevel))),
    ),
  );

  const body = h('div', { class: 'cs-body' });

  const gearCol = (list) => h('div', { class: 'cs-gearcol' }, list.map(([k, label, code]) => slotBox(k, label, code, p.gear)));

  const portraitArt = h('div', { class: 'cs-portrait-art' },
    h('div', { class: 'cs-portrait-shade' }),
    isOwner ? h('div', { class: 'cs-owner-aura' }) : null,
    h('span', { class: 'cs-clsname' }, String(p.className || '').toUpperCase()),
  );

  const fileIn = h('input', {
    type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'hidden',
    onchange: async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const dataUrl = await shrinkImage(file);
        const res = await api('/api/avatar', { avatar: dataUrl });
        p.avatar = res.avatar;
        paintAvatar();
        toast('Profile picture updated.', 'good');
      } catch (err) { toast(err.message, 'error'); }
    },
  });
  const removeBtn = h('button', {
    class: 'btn ghost sm cs-upload-rm', onclick: async () => {
      try {
        await api('/api/avatar', { avatar: '' });
        p.avatar = null;
        paintAvatar();
        toast('Profile picture removed.');
      } catch (err) { toast(err.message, 'error'); }
    },
  }, 'Remove');
  const uploadRow = p.isSelf ? h('div', { class: 'cs-upload-row' },
    fileIn,
    h('button', { class: 'btn ghost sm cs-upload-btn', onclick: () => fileIn.click() }, 'Upload picture'),
    removeBtn,
  ) : null;

  const portrait = h('div', { class: `cs-portrait p-${p.portrait || 'melee'}${isOwner ? ' cs-portrait-owner' : ''}` },
    portraitArt,
    h('div', { class: 'cs-plate' },
      h('span', { class: 'cs-level' }, isOwner ? `SHADOW MONARCH · LEVEL ${p.level}` : `LEVEL ${p.level}`),
      h('span', { class: 'cs-job' }, String(p.className || '').toUpperCase()),
    ),
    h('div', { class: 'cs-ilvl-chip' }, `◇ ${fmtNum(p.itemLevel)}`),
    uploadRow,
  );

  const paintAvatar = () => {
    portraitArt.style.backgroundImage = p.avatar ? `url("${p.avatar}")` : '';
    removeBtn.classList.toggle('hidden', !p.avatar);
  };
  paintAvatar();

  const resources = () => h('div', { class: 'cs-res' },
    h('div', {}, h('small', {}, 'Crowns'), h('b', {}, fmtMoney(p.resources.gold))),
    h('div', {}, h('small', {}, 'Spiritstone'), h('b', {}, fmtNum(p.resources.jade))),
    h('div', {}, h('small', {}, 'Delve Marks'), h('b', {}, fmtNum(p.resources.dp))),
    h('div', {}, h('small', {}, 'Raid Tokens'), h('b', {}, fmtNum(p.resources.rtokens))),
    h('div', {}, h('small', {}, 'Gil'), h('b', {}, fmtNum(p.resources.tokens))),
    h('div', {}, h('small', {}, 'Gems'), h('b', {}, fmtNum(Object.values(p.resources.gems || {}).reduce((a, b) => a + b, 0)))),
  );

  const ownerBanner = isOwner ? h('div', { class: 'cs-owner-banner' },
    h('span', { class: 'cs-owner-crown' }, '♛'),
    h('div', {},
      h('b', {}, 'Shadow Monarch'),
      h('small', {}, 'Lead Game Master of Aurelith XVI: Echoes of the Astral Tide · the shadows answer his call'),
    ),
  ) : null;

  const draw = () => {
    clear(tabBar);
    for (const [key, label] of TABS) {
      tabBar.append(h('button', { class: tab === key ? 'on' : '', onclick: () => { tab = key; draw(); } }, label));
    }
    clear(body);

    if (tab === 'attributes') {
      body.append(
        h('div', { class: 'cs-left' },
          h('div', { class: 'cs-col' },
            group('Attributes', [
              ['Strength', fmtNum(c.strength)], ['Dexterity', fmtNum(c.dexterity)], ['Vitality', fmtNum(c.vitality)],
              ['Intelligence', fmtNum(c.intelligence)], ['Mind', fmtNum(c.mind)],
            ]),
            group('Offensive Properties', [
              ['Critical Hit', fmtNum(c.criticalHit)], ['Determination', fmtNum(c.determination)], ['Direct Hit Rate', fmtNum(c.directHit)],
            ]),
            group('Physical Properties', [
              ['Attack Power', fmtNum(c.attackPower)], ['Skill Speed', fmtNum(c.skillSpeed)],
            ]),
            group('Gear', [['Average Item Level', fmtNum(p.itemLevel)]]),
            group('Role', [['Role', p.classRole || '—']]),
          ),
          h('div', { class: 'cs-col' },
            group('Elemental Resistances', [
              ['Fire', fmtNum(c.fire)], ['Ice', fmtNum(c.ice)], ['Wind', fmtNum(c.wind)],
              ['Earth', fmtNum(c.earth)], ['Lightning', fmtNum(c.lightning)], ['Water', fmtNum(c.water)],
            ]),
            group('Defensive Properties', [
              ['Defense', fmtNum(c.defense)], ['Magic Defense', fmtNum(c.magicDefense)],
              ['Tenacity', fmtNum(c.tenacity)], ['Piety', fmtNum(c.piety)],
            ]),
            group('Mental Properties', [
              ['Attack Magic Potency', fmtNum(c.attackMagic)], ['Healing Magic Potency', fmtNum(c.healingMagic)],
              ['Spell Speed', fmtNum(c.spellSpeed)],
            ]),
            ancientGroup(p.ancients),
          ),
        ),
        h('div', { class: 'cs-right' },
          gearCol(SLOT_L),
          portrait,
          gearCol(SLOT_R),
        ),
      );
    } else if (tab === 'profile') {
      body.append(
        h('div', { class: 'cs-page' },
          h('div', { class: 'cs-page-col' },
            h('h4', {}, 'Character'),
            kv('Name', p.username),
            kv('Title', titleNode(p.titleInfo, p.title)),
            kv('Class', p.className),
            kv('Level', fmtNum(p.level)),
            kv('Experience', `${fmtNum(p.exp)} / ${fmtNum(p.expNeeded ?? 0)}`),
            kv('Guild', p.guild ? p.guild.name : 'None'),
            kv('Grand Company', p.company ? p.company.name : 'None'),
            kv('Staff role', p.staff && p.staff !== 'player' ? (STAFF_LABEL[p.staff] || p.staff) : '—'),
          ),
          h('div', { class: 'cs-page-col' },
            h('h4', {}, 'Records'),
            kv('Monsters slain', fmtNum(p.kills)),
            kv('Quests done', fmtNum(p.questsDone ?? 0)),
            kv('Story chapters', `${fmtNum(p.storyDone ?? 0)} / ${fmtNum(p.storyTotal ?? 0)}`),
            p.storyTitles && p.storyTitles.length ? kv('Story titles', p.storyTitles.join(', ')) : null,
            kv('Item level', fmtNum(p.itemLevel)),
            kv('Joined', new Date(p.created).toLocaleDateString('en-GB')),
            h('h4', {}, 'Resources'),
            resources(),
            ancientGroup(p.ancients),
          ),
        ),
      );
    } else if (tab === 'classes') {
      body.append(
        h('div', { class: 'cs-page' },
          h('div', { class: 'cs-page-col wide' },
            h('h4', {}, 'Classes and Jobs'),
            h('div', { class: 'cs-classlist' }, p.classes.map(k => h('div', { class: `cs-classrow ${k.name === p.className ? 'on' : ''}` },
              h('span', { class: 'cs-classrole' }, ROLE_GLYPH[k.role] || '⚔'),
              h('span', { class: 'cs-classname' }, k.name),
              h('span', { class: 'cs-classrole-t' }, k.role),
              h('span', { class: 'cs-classlvl' }, k.name === p.className ? `Level ${p.level}` : '—'),
            ))),
          ),
        ),
      );
    } else if (tab === 'adventure') {
      const adv = p.adventure || {};
      const contNames = { valenmark: 'Valenmark', isenreach: 'Isenreach', qadresh: 'Qadresh' };
      const showKeys = new Set((adv.showcase || []).map(s => typeof s === 'string' ? s : s.key));
      const bioEl = p.isSelf
        ? h('textarea', { maxlength: '300', rows: '3', style: { width: '100%', marginTop: '4px' } }, adv.bio || '')
        : h('div', { class: 'small' }, adv.bio || 'No bio yet.');
      const favSel = p.isSelf ? h('select', { style: { marginTop: '6px' } },
        h('option', { value: '' }, 'No favourite'),
        ...Object.entries(contNames).map(([k, n]) => h('option', { value: k, selected: adv.favorite === k }, n))) : null;
      const checks = p.isSelf ? (achList.length
        ? achList.map(a => h('label', { class: 'check', style: { display: 'flex', gap: '6px', margin: '3px 0' } },
          h('input', { type: 'checkbox', value: a.key, checked: showKeys.has(a.key) }),
          h('span', {}, `${a.name} (${fmtNum(a.points || 0)} pts)`)))
        : h('div', { class: 'muted small' }, 'Claim achievements first to show them on your card.')) : null;
      const saveCard = async () => {
        const showcase = p.isSelf ? [...body.querySelectorAll('input[type=checkbox][value]:checked')].slice(0, 4).map(x => x.value) : [];
        try {
          const res = await api('/api/world/profile', { bio: bioEl.value.trim(), favorite: favSel.value, showcase });
          p.adventure = { ...adv, ...(res.card || {}) };
          toast('Adventure card saved.', 'good');
          draw();
        } catch (e) { toast(e.message, 'error'); }
      };
      const badges = (adv.showcase || []).length
        ? (adv.showcase || []).map(a => h('span', { class: 'tag', style: { marginRight: '4px' } }, typeof a === 'string' ? a : a.name))
        : h('span', { class: 'muted small' }, 'No showcase achievements yet.');
      body.append(
        h('div', { class: 'cs-page' },
          h('div', { class: 'cs-page-col' },
            h('h4', {}, 'Adventure Card'),
            kv('Favourite continent', contNames[adv.favorite] || '—'),
            kv('Top explored', adv.topContinent || '—'),
            kv('Exploration', `${fmtNum(adv.explorePct || 0)}%`),
            kv('Lore recovered', `${fmtNum(adv.loreFound || 0)} / ${fmtNum(adv.loreTotal || 0)}`),
            kv('Tower best floor', fmtNum(adv.towerBest || 0)),
            kv('Achievement points', fmtNum(adv.achievementsPoints || 0)),
            kv('Friends', fmtNum(adv.friendsCount || 0)),
            kv('Home', adv.housing ? adv.housing.name : 'None'),
            kv('Guild hall', adv.guildHall ? adv.guildHall.name : (p.guild ? 'Not founded yet' : 'No guild')),
            h('h4', {}, 'Showcase'),
            h('div', {}, badges),
          ),
          h('div', { class: 'cs-page-col' },
            h('h4', {}, 'Bio'),
            bioEl,
            p.isSelf ? h('div', { class: 'small muted', style: { marginTop: '8px' } }, 'Favourite continent') : null,
            favSel,
            p.isSelf && checks ? h('div', {}, h('h4', { style: { marginTop: '10px' } }, 'Choose up to 4 achievements'), checks) : null,
            p.isSelf ? h('button', { class: 'btn gold sm', style: { marginTop: '10px' }, onclick: saveCard }, 'Save adventure card') : null,
          ),
        ),
      );
    } else {
      body.append(
        h('div', { class: 'cs-page' },
          h('div', { class: 'cs-page-col' },
            h('h4', {}, 'Guild'),
            kv('Name', p.guild ? p.guild.name : 'None'),
            kv('Tag', p.guild ? `[${p.guild.tag}]` : '—'),
            kv('Level', p.guild ? fmtNum(p.guild.level) : '—'),
            h('h4', {}, 'Grand Company'),
            kv('Company', p.company ? p.company.name : 'None'),
            kv('Rank', p.company ? p.company.rankName : '—'),
            kv('Seals', p.company ? fmtNum(p.company.seals) : '—'),
          ),
          h('div', { class: 'cs-page-col' },
            h('h4', {}, 'Standing'),
            kv('Staff role', p.staff && p.staff !== 'player' ? (STAFF_LABEL[p.staff] || p.staff) : '—'),
            kv('Title', titleNode(p.titleInfo, p.title)),
            kv('Monsters slain', fmtNum(p.kills)),
            kv('Item level', fmtNum(p.itemLevel)),
          ),
        ),
      );
    }
  };

  draw();

  const win = h('div', { class: `cs-win${isOwner ? ' cs-owner' : ''}` },
    head,
    ownerBanner,
    tabBar,
    vitals,
    body,
    h('button', { class: 'cs-close', title: 'Close', onclick: close }, '✕'),
  );

  const wrap = h('div', { class: 'cs-wrap', onclick: (e) => { if (e.target === wrap) close(); } }, win);
  openWrap = wrap;
  document.body.append(wrap);
  document.addEventListener('keydown', esc);
}
