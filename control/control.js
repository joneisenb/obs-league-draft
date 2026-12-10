import { CONFIG, channel } from '../config.js';
import { normalizeDraft, normalizeTeam, teamsBySide, ROLES } from '../shared/draft.js';
import { loadChampions, allChampions, resolve } from '../shared/ddragon.js';
import { listen, Auth, write } from '../shared/firebase.js';

const CH = channel();
const base = `channels/${CH}`;
const $ = id => document.getElementById(id);
const auth = new Auth();
let tree = {}, gotData = false;
$('ch').textContent = `· ${CH}`;

// Bookmarklet: loads broadcaster.js from this same site into the drafter.lol tab.
{
  const src = new URL('../broadcaster/broadcaster.js', location.href).href + (CH !== CONFIG.channel ? `?ch=${encodeURIComponent(CH)}&` : '?');
  const bm = $('bookmarklet');
  bm.href = `javascript:(()=>{var s=document.createElement('script');s.src='${src}v='+Date.now();document.body.appendChild(s)})()`;
  bm.onclick = e => { e.preventDefault(); alert('Drag this to your bookmarks bar, then click it on the drafter.lol page.'); };
}

const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

// ───────────── Auth ─────────────
// Email of the signed-in user, read from the Firebase ID token.
function tokenEmail(t) {
  try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || ''; } catch { return ''; }
}

async function signedIn() {
  store.set('draft-refresh', auth.refreshToken);
  $('who').textContent = tokenEmail(auth.idToken);
  $('signout').hidden = false;
  $('login').hidden = true; $('app').hidden = false;
  migrate(tree.meta || {});
}
$('login-form').onsubmit = async e => {
  e.preventDefault(); $('login-err').textContent = '';
  try { await auth.signIn($('email').value, $('password').value); signedIn(); }
  catch (err) { $('login-err').textContent = err.message; }
};
// Sign out: forget the saved session in this browser (also used by the broadcaster's sign-in pop-up).
$('signout').onclick = () => {
  store.set('draft-refresh', null);
  auth.idToken = auth.refreshToken = null; auth.expires = 0;
  $('who').textContent = ''; $('signout').hidden = true;
  $('app').hidden = true; $('login').hidden = false;
  $('password').value = ''; $('email').focus();
};

const saved = store.get('draft-refresh');
if (saved) auth.restore(saved).then(signedIn).catch(() => store.set('draft-refresh', null));

const patchMeta = obj => write(auth, `${base}/meta`, obj, 'PATCH').catch(err => alert(err.message));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ───────────── Meta controls ─────────────
document.querySelectorAll('[data-meta]').forEach(el => {
  const send = debounce(() => patchMeta({ [el.dataset.meta]: el.value.trim() }), 400);
  el.addEventListener('input', send);
});
document.querySelectorAll('[data-meta-bool]').forEach(el => el.addEventListener('change', () => patchMeta({ [el.dataset.metaBool]: el.checked })));
document.querySelectorAll('[data-meta-num]').forEach(el => {
  const send = debounce(() => patchMeta({ [el.dataset.metaNum]: Number(el.value) }), 120);
  el.addEventListener('input', send);
});

// ───────────── Teams (stored per team; meta.blueTeam picks the blue-side team) ─────────────
const teamData = k => {
  const m = tree.meta || {};
  return normalizeTeam(m.teams ? m.teams[k] : teamsBySide(m)[k === 'a' ? 'blue' : 'red']);   // old data shows until migrated
};
const patchTeam = (k, obj) => write(auth, `${base}/meta/teams/${k}`, obj, 'PATCH').catch(err => alert(err.message));
for (const fs of document.querySelectorAll('fieldset[data-team]')) {
  const k = fs.dataset.team;
  fs.insertAdjacentHTML('beforeend', `
    <input data-field="name" placeholder="Team name">
    <input data-field="logo" placeholder="Logo URL (optional)">
    <div class="score"><button data-d="-1">−</button><output>0</output><button data-d="1">+</button></div>
    <div class="players">${ROLES.map((r, i) => `
      <div class="player"><span>${i + 1}</span><input data-player="${i}" placeholder="${r}">
        <button data-move="${i}" data-by="-1" title="Move up" ${i ? '' : 'disabled'}>↑</button>
        <button data-move="${i}" data-by="1" title="Move down" ${i < 4 ? '' : 'disabled'}>↓</button></div>`).join('')}
    </div>`);
  fs.querySelectorAll('[data-field]').forEach(el => el.addEventListener('input', debounce(() => patchTeam(k, { [el.dataset.field]: el.value.trim() }), 400)));
  // Roster is read from the boxes themselves, so quick edits across several boxes never overwrite each other.
  const roster = () => [...fs.querySelectorAll('[data-player]')].map(el => el.value.trim());
  const sendRoster = debounce(() => patchTeam(k, { players: roster() }), 400);
  fs.querySelectorAll('[data-player]').forEach(el => el.addEventListener('input', sendRoster));
  fs.querySelectorAll('.score button').forEach(b => b.onclick = () => patchTeam(k, { score: Math.max(0, teamData(k).score + Number(b.dataset.d)) }));
  fs.querySelectorAll('[data-move]').forEach(b => b.onclick = () => {
    const i = Number(b.dataset.move), j = i + Number(b.dataset.by), players = roster();
    [players[i], players[j]] = [players[j], players[i]];
    fs.querySelector(`[data-player="${i}"]`).value = players[i]; fs.querySelector(`[data-player="${j}"]`).value = players[j];
    patchTeam(k, { players });
  });
}
$('swap').onclick = () => patchMeta({ blueTeam: tree.meta?.blueTeam === 'b' ? 'a' : 'b' });

function fillTeams(m) {
  const sides = teamsBySide(m);
  for (const fs of document.querySelectorAll('fieldset[data-team]')) {
    const k = fs.dataset.team, t = teamData(k), side = sides.blue.key === k ? 'blue' : 'red';
    fs.classList.toggle('blue', side === 'blue'); fs.classList.toggle('red', side === 'red');
    fs.querySelector('.side-chip').textContent = side === 'blue' ? 'Blue side' : 'Red side';
    fs.querySelector('.score output').textContent = t.score;
    fs.querySelectorAll('[data-field]').forEach(el => { if (document.activeElement !== el) el.value = t[el.dataset.field]; });
    fs.querySelectorAll('[data-player]').forEach(el => { if (document.activeElement !== el) el.value = t.players[el.dataset.player]; });
  }
}

// One-time move from the old per-side fields (blueName, redName, ...) to per-team storage.
let migrated = false;
function migrate(m) {
  if (migrated || !gotData || m.teams || !auth.idToken) return;   // wait for real data, never overwrite
  migrated = true;
  const s = teamsBySide(m);
  patchMeta({ teams: { a: { name: s.blue.name, logo: s.blue.logo, score: s.blue.score }, b: { name: s.red.name, logo: s.red.logo, score: s.red.score } }, blueTeam: 'a' });
}

// ───────────── Countdown ─────────────
const cdEnds = () => Number(tree.meta?.countdownEndsAt) || 0;
$('cd-start').onclick = () => {
  const min = Number($('cd-min').value);
  if (!(min > 0)) return $('cd-min').focus();
  patchMeta({ countdownEndsAt: Date.now() + min * 60000 });
};
const nudge = ms => { const e = cdEnds(); if (e) patchMeta({ countdownEndsAt: Math.max(Date.now(), e) + ms }); };
$('cd-add').onclick = () => nudge(60000);
$('cd-sub').onclick = () => { const e = cdEnds(); if (e) patchMeta({ countdownEndsAt: Math.max(Date.now(), e - 60000) }); };
$('cd-stop').onclick = () => patchMeta({ countdownEndsAt: null });
setInterval(() => {
  const e = cdEnds(), left = Math.max(0, e - Date.now()), s = Math.ceil(left / 1000);
  $('cd-left').textContent = e ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left` : 'off';
  $('cd-left').classList.toggle('ok', !!e);
}, 250);

// ───────────── Manual draft editor ─────────────
const grid = $('manual-grid');
for (const side of ['blue', 'red']) {
  const col = document.createElement('div'); col.className = `mside ${side}`;
  col.innerHTML = `<h3>${side.toUpperCase()}</h3>`;
  for (const type of ['bans', 'picks']) for (let i = 0; i < 5; i++) {
    const row = document.createElement('div'); row.className = 'mslot';
    row.innerHTML = `<span>${type === 'bans' ? 'Ban' : 'Pick'} ${i + 1}</span>
      <input type="text" list="champ-list" data-path="${side}.${type}.${i}" placeholder="—">
      <label title="Locked in"><input type="checkbox" data-lock="${side}.${type}.${i}"> 🔒</label>`;
    col.appendChild(row);
  }
  grid.appendChild(col);
}

function readManual() {
  const d = normalizeDraft(null);
  grid.querySelectorAll('[data-path]').forEach(inp => {
    const [side, type, i] = inp.dataset.path.split('.');
    const c = inp.value.trim() ? resolve(inp.value.trim()) : null;
    d[side][type][i] = { champ: c ? c.id : null, locked: grid.querySelector(`[data-lock="${inp.dataset.path}"]`).checked };
  });
  d.timer = null; d.updatedAt = Date.now();
  return d;
}
function fillManual(d) {
  d = normalizeDraft(d);
  grid.querySelectorAll('[data-path]').forEach(inp => {
    const [side, type, i] = inp.dataset.path.split('.');
    const s = d[side][type][i];
    if (document.activeElement !== inp) inp.value = s.champ ? (resolve(s.champ)?.name || s.champ) : '';
    grid.querySelector(`[data-lock="${inp.dataset.path}"]`).checked = s.locked;
  });
}
const pushManual = debounce(() => write(auth, `${base}/manual`, readManual()).catch(err => alert(err.message)), 300);
grid.addEventListener('change', pushManual);
$('copy-live').onclick = () => { fillManual(tree.draft); pushManual(); };
$('clear-manual').onclick = () => { fillManual(null); pushManual(); };

// ───────────── Live sync ─────────────
loadChampions().then(list => { $('champ-list').innerHTML = list.map(c => `<option value="${c.name}">`).join(''); });

let filledOnce = false;
listen(base, t => {
  tree = t || {}; gotData = true;
  const m = tree.meta || {};
  document.querySelectorAll('[data-meta]').forEach(el => { if (document.activeElement !== el) el.value = m[el.dataset.meta] || ''; });
  document.querySelectorAll('[data-meta-bool]').forEach(el => { el.checked = el.dataset.metaBool === 'visible' ? m.visible !== false : !!m[el.dataset.metaBool]; });
  document.querySelectorAll('[data-meta-num]').forEach(el => { if (document.activeElement !== el && m[el.dataset.metaNum] != null) el.value = m[el.dataset.metaNum]; });
  migrate(m);
  fillTeams(m);

  const src = tree.source;
  const age = tree.draft?.updatedAt ? Math.round((Date.now() - tree.draft.updatedAt) / 1000) : null;
  $('source').textContent = src?.url
    ? `Broadcasting from ${src.url} · last update ${age ?? '?'}s ago`
    : 'No draft received yet.';
  if (!filledOnce && tree.manual) { fillManual(tree.manual); filledOnce = true; }
}, status => { $('conn').textContent = status; $('conn').classList.toggle('ok', status === 'connected'); });
