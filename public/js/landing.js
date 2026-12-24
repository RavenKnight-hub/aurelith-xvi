import { api } from './api.js';

const $ = (s) => document.querySelector(s);

function tab(name) {
  document.querySelectorAll('#authTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $('#loginForm').classList.toggle('hidden', name !== 'login');
  $('#registerForm').classList.toggle('hidden', name !== 'register');
  $('#forgotForm').classList.add('hidden');
  document.getElementById('loginError').textContent = '';
  document.getElementById('registerError').textContent = '';
  const totpField = document.getElementById('totpField');
  if (totpField) totpField.classList.add('hidden');
  const codeInput = document.querySelector('#loginForm [name=code]');
  if (codeInput) codeInput.value = '';
}

function newsItem(n) {
  const div = document.createElement('article');
  div.className = 'news-item';
  const head = document.createElement('h3');
  head.textContent = n.title;
  const date = document.createElement('span');
  date.className = 'date';
  date.textContent = n.date;
  head.append(date);
  const body = document.createElement('div');
  body.className = 'body';
  body.textContent = n.body;
  const by = document.createElement('div');
  by.className = 'by';
  by.textContent = 'Posted by: RavenKnight';
  div.append(head, body, by);
  return div;
}

async function load() {
  try {
    const site = await api('/api/site');
    $('#onlineCount').textContent = site.online.toLocaleString('en-GB');
    const news = $('#newsList');
    news.innerHTML = '';
    if (!site.news.length) news.innerHTML = '<div class="empty">No news yet.</div>';
    site.news.forEach(n => news.append(newsItem(n)));
    const updates = $('#updateList');
    updates.innerHTML = '';
    if (!site.updates.length) updates.innerHTML = '<div class="empty">No updates yet.</div>';
    site.updates.forEach(n => updates.append(newsItem(n)));
    if (site.loggedIn) location.href = '/game';
  } catch (e) {
    $('#newsList').innerHTML = '<div class="empty">Could not load the news feed.</div>';
  }
}

document.querySelectorAll('#authTabs button').forEach(b => {
  b.addEventListener('click', () => tab(b.dataset.tab));
});

$('#forgotLink').addEventListener('click', (e) => {
  e.preventDefault();
  document.querySelectorAll('#loginForm, #registerForm').forEach(f => f.classList.add('hidden'));
  $('#forgotForm').classList.remove('hidden');
});
$('#backLink').addEventListener('click', (e) => { e.preventDefault(); tab('login'); });

$('#showPw').addEventListener('change', (e) => {
  const input = $('#loginForm [name=password]');
  input.type = e.target.checked ? 'text' : 'password';
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $('#loginError');
  err.textContent = '';
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const res = await api('/api/login', {
      username: f.username.value,
      password: f.password.value,
      remember: f.remember.checked,
      code: f.code.value,
    });
    if (res && res.twoFactor) {
      const field = $('#totpField');
      field.classList.remove('hidden');
      err.textContent = res.error || 'Enter your authenticator code.';
      const codeInput = f.querySelector('[name=code]');
      codeInput.focus();
      btn.disabled = false;
      return;
    }
    location.href = '/game';
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
  }
});

const CLASS_GROUPS = {
  Tank: ['Gladiator', 'Marauder', 'Paladin', 'Warrior', 'Dark Knight', 'Gunbreaker'],
  Healer: ['Conjurer', 'White Mage', 'Scholar', 'Astrologian', 'Sage'],
  DPS: ['Pugilist', 'Lancer', 'Rogue', 'Monk', 'Dragoon', 'Ninja', 'Samurai', 'Reaper', 'Viper',
    'Archer', 'Bard', 'Machinist', 'Dancer', 'Thaumaturge', 'Arcanist', 'Black Mage', 'Summoner', 'Red Mage', 'Pictomancer'],
};
const classSel = document.getElementById('classSel');
if (classSel) {
  for (const [role, names] of Object.entries(CLASS_GROUPS)) {
    const group = document.createElement('optgroup');
    group.label = role;
    for (const name of names) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      group.append(opt);
    }
    classSel.append(group);
  }
}

$('#registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $('#registerError');
  err.textContent = '';
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const res = await api('/api/register', {
      username: f.username.value,
      email: f.email.value,
      password: f.password.value,
      confirm: f.confirm.value,
      gender: f.querySelector('[name=gender]:checked').value,
      class: f.querySelector('[name=class]').value,
      ref: f.ref.value,
      tos: f.tos.checked,
    });
    if (res && res.verifyPath) {
      err.className = 'form-note';
      err.textContent = 'Confirm your account: ';
      const a = document.createElement('a');
      a.href = location.origin + res.verifyPath;
      a.textContent = 'open the link';
      err.append(a);
      btn.disabled = false;
      return;
    }
    location.href = '/game';
  } catch (ex) {
    err.textContent = ex.message;
    btn.disabled = false;
  }
});

$('#forgotForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const note = $('#forgotNote');
  note.textContent = '';
  try {
    const r = await api('/api/forgot', { username: f.username.value, email: f.email.value });
    note.textContent = r.message;
  } catch (ex) {
    note.textContent = ex.message;
    note.style.color = 'var(--red)';
  }
});

load();
