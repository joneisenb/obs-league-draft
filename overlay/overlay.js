import { channel } from '../config.js';
import { normalizeDraft, emptyDraft, currentStep, diff, teamsBySide, ORDER, PHASE_LABEL } from '../shared/draft.js';
import { loadChampions, resolve, allChampions, img } from '../shared/ddragon.js';
import { listen } from '../shared/firebase.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const DEBUG = params.has('debug');
if (params.has('transparent')) document.body.classList.add('transparent');
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');

// Shrink a one-line text until it fits its box (long names like Nunu & Willump or Fiddlesticks).
// Starts from the size in the CSS and never goes below 55% of it.
function fit(el) {
  el.style.fontSize = '';
  if (!el.textContent || !el.clientWidth) return;
  const max = parseFloat(getComputedStyle(el).fontSize);
  // Exact text width (scrollWidth rounds, which leaves a "..." on names that overflow by a fraction of a pixel).
  const range = document.createRange(); range.selectNodeContents(el);
  const tooWide = () => range.getBoundingClientRect().width > el.clientWidth - 2;
  let size = max;
  while (tooWide() && size > max * 0.55) el.style.fontSize = `${(size -= 1)}px`;
}
const setFit = (el, text) => { if (el.textContent !== text) { el.textContent = text; fit(el); } };
// Web fonts change text widths once they load: measure everything again then.
document.fonts?.ready.then(() => document.querySelectorAll('.label .name, .label .role, .sp-name').forEach(fit));

// ───────────── Build slot DOM once ─────────────
// Pick order labels: blue B1..B5, red R1..R5 (draft order within each side).
const slots = { blue: { bans: [], picks: [] }, red: { bans: [], picks: [] } };
for (const side of ['blue', 'red']) for (const type of ['bans', 'picks']) {
  const box = document.querySelector(type === 'picks' ? `.picks.${side}` : `.bans.${side} .row`);
  for (let i = 0; i < 5; i++) {
    const el = document.createElement('div');
    el.className = `slot ${type === 'bans' ? 'ban' : 'pick'}`;
    el.dataset.state = 'empty';
    el.innerHTML = type === 'picks'
      ? `<div class="frame"><div class="idx">${i + 1}</div><img alt=""><div class="tint"></div>
           <div class="state">Selecting</div><div class="flash"></div>
           <div class="label"><span class="role">Pick ${i + 1}</span><span class="name"></span></div></div>`
      : `<div class="frame"><img alt=""><div class="tint"></div><div class="flash"></div></div>`;
    el.addEventListener('animationend', e => { if (e.animationName === 'flash') el.classList.remove('just-locked'); });
    box.appendChild(el);
    slots[side][type].push(el);
  }
}

// ───────────── Rendering ─────────────
let prev = null, meta = {}, sides = teamsBySide({}), stepKey = null, timerMax = 30, lastFearless = '';

// ───────────── Spotlight ─────────────
// Shows the champion on the active slot while it's being hovered, then keeps the last locked-in
// champion up until the next team starts hovering. Two cards crossfade so art never pops in.
const spot = { el: $('spotlight'), cards: [...document.querySelectorAll('.sp-card')], cur: 0, key: '', target: null };

function featured(draft, step) {
  if (step.phase !== 'done') {
    const s = draft[step.side][step.type][step.i];
    if (s.champ) return { ...step, slot: s };
  }
  for (let n = step.n - 1; n >= 0; n--) {
    const st = ORDER[n], s = draft[st.side][st.type][st.i];
    if (s.champ) return { ...st, slot: s };
  }
  return null;
}

// After the last pick locks, the spotlight shows it for a moment, then fades out for good.
const SPOT_HIDE_AFTER_DONE_MS = 3000;
let doneTimer = null, doneHidden = false;

function renderSpotlight(draft, step) {
  if (step.phase === 'done') {
    if (!doneTimer && !doneHidden) doneTimer = setTimeout(() => { doneHidden = true; spot.el.classList.remove('show'); }, SPOT_HIDE_AFTER_DONE_MS);
  } else { clearTimeout(doneTimer); doneTimer = null; doneHidden = false; }     // new draft: spotlight is back
  const f = featured(draft, step);
  const c = !doneHidden && f && resolve(f.slot.champ);
  spot.el.classList.toggle('show', !!c);
  if (!c) { spot.key = ''; return; }

  const key = `${f.side}-${f.type}-${f.i}-${c.id}`;
  if (key !== spot.key) {
    spot.key = key;
    const card = spot.target = spot.cards[spot.cur ^ 1];
    card.dataset.side = f.side; card.dataset.type = f.type; card.dataset.state = '';
    setFit(card.querySelector('.sp-name'), c.name);
    card.querySelector('.sp-title').textContent = c.title || '';
    const im = card.querySelector('img');
    im.style.visibility = '';
    im.onerror = () => (im.style.visibility = 'hidden');      // unknown champ: text only
    im.src = img.splash(c.id);
    const reveal = () => {
      if (spot.key !== key) return;                            // a newer champion arrived meanwhile
      spot.cards[spot.cur].classList.remove('on');
      card.classList.remove('on'); void card.offsetWidth; card.classList.add('on');
      spot.cur ^= 1;
    };
    (im.decode ? im.decode() : Promise.resolve()).then(reveal, reveal);
  }

  const card = spot.target;
  const t = sides[f.side], player = f.type === 'picks' && t.players[f.i];
  card.querySelector('.sp-who').textContent = `${t.name || (f.side === 'blue' ? 'Blue' : 'Red')} \u00b7 ${player || `${f.type === 'bans' ? 'Ban' : 'Pick'} ${f.i + 1}`}`;
  const state = f.slot.locked ? 'locked' : 'hover';
  if (card.dataset.state === 'hover' && state === 'locked') {
    card.classList.remove('just-locked'); void card.offsetWidth; card.classList.add('just-locked');
  }
  card.dataset.state = state;
  card.querySelector('.sp-state').textContent = state === 'hover' ? 'Selecting' : (f.type === 'bans' ? 'Banned' : 'Locked in');
}

function renderSlot(el, slot, type, active) {
  const c = resolve(slot.champ);
  el.dataset.state = slot.locked ? (c ? 'locked' : 'nochamp') : (c ? 'hover' : 'empty');
  el.classList.toggle('active', active);
  const im = el.querySelector('img');
  const src = c ? (type === 'picks' ? img.loading(c.id) : img.icon(c.id)) : '';
  if (im.getAttribute('src') !== src) src ? im.setAttribute('src', src) : im.removeAttribute('src');
  const name = el.querySelector('.label .name');
  if (name) setFit(name, c ? c.name : '');
}

function renderFearless(f) {
  const key = JSON.stringify(f);
  if (key === lastFearless) return;
  lastFearless = key;
  const games = Math.max(f.blue.length, f.red.length);
  $('fearless').hidden = games === 0;
  const icon = champ => {
    const c = resolve(champ);
    return `<div class="fl-icon${c ? '' : ' empty'}">${c ? `<img src="${img.icon(c.id)}" alt="${c.name}" title="${c.name}">` : ''}</div>`;
  };
  const five = list => Array.from({ length: 5 }, (_, i) => icon(list?.[i])).join('');
  $('fearless').innerHTML = Array.from({ length: games }, (_, g) =>
    `<div class="fl-row"><div class="g">G${g + 1}</div>${five(f.blue[g])}<div class="sep"></div>${five(f.red[g])}<div class="g mirror">G${g + 1}</div></div>`).join('');
}

function render(draft) {
  const step = currentStep(draft);
  for (const side of ['blue', 'red']) for (const type of ['bans', 'picks']) {
    draft[side][type].forEach((s, i) => renderSlot(slots[side][type][i], s, type, step.side === side && step.type === type && step.i === i));
  }
  $('phase').textContent = PHASE_LABEL[step.phase];
  $('stage').classList.toggle('complete', step.phase === 'done');

  // Timer + bar in the active team's color
  if (`${step.n}` !== stepKey) { stepKey = `${step.n}`; timerMax = Math.max(draft.timer || 30, 1); }
  const t = step.phase === 'done' ? null : draft.timer;
  $('timer').textContent = t == null ? (step.phase === 'done' ? '✓' : '–') : t;
  $('timer').classList.toggle('urgent', t != null && t <= 10);
  const fill = $('timerfill');
  fill.className = step.side || '';
  fill.style.transform = `scaleX(${t == null ? (step.phase === 'done' ? 1 : 0) : Math.min(t / timerMax, 1)})`;

  renderFearless(draft.fearless);
  renderSpotlight(draft, step);
  if (DEBUG) { $('debug').hidden = false; $('debug').textContent = JSON.stringify({ step, meta, draft }, null, 1); }
}

function renderMeta(m) {
  meta = m || {};
  sides = teamsBySide(meta);          // teams carry their players to whichever side they're on
  for (const side of ['blue', 'red']) {
    const t = sides[side];
    $(`${side}-name`).textContent = t.name || side.toUpperCase();
    $(`${side}-score`).textContent = t.score;
    setImg($(`${side}-logo`), t.logo);
    slots[side].picks.forEach((el, i) => {
      el.classList.toggle('has-player', !!t.players[i]);
      const role = el.querySelector('.label .role');
      role.textContent = t.players[i] || `Pick ${i + 1}`; fit(role);   // refit: has-player changes its size
    });
  }
  $('game-label').textContent = meta.gameLabel || '';
  $('stage').classList.toggle('hidden', meta.visible === false);

  // Background picture: control panel URL, else overlay/background.jpg if you've added one to the repo.
  const bg = $('bg-art'), bgSrc = meta.bgImage || 'background.jpg';
  if (bg.dataset.src !== bgSrc) {
    bg.dataset.src = bgSrc; bg.classList.remove('missing');
    bg.onerror = () => bg.classList.add('missing');
    bg.src = bgSrc;
  }
  renderCountdown();
}

// ───────────── Countdown (meta.countdownEndsAt = ms timestamp, set from the control panel) ─────────────
function fmtClock(ms) {
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}
function renderCountdown() {
  const ends = Number(meta.countdownEndsAt) || 0;
  $('countdown').hidden = !ends;
  $('stage').classList.toggle('counting', !!ends);
  if (!ends) return;
  const left = Math.max(0, ends - Date.now());
  $('cd-label').textContent = meta.countdownLabel || 'Game starts in';
  const t = fmtClock(left);
  if ($('cd-time').textContent !== t) $('cd-time').textContent = t;
  $('countdown').classList.toggle('zero', left === 0);
}
setInterval(renderCountdown, 250);
const setImg = (el, src) => src ? el.setAttribute('src', src) : el.removeAttribute('src');

function update(rawDraft) {
  const draft = normalizeDraft(rawDraft);
  const events = prev ? diff(prev, draft) : [];
  render(draft);
  for (const ev of events) {
    if (ev.kind === 'ban' || ev.kind === 'pick') {
      const el = slots[ev.side][ev.type][ev.i];
      el.classList.remove('just-locked'); void el.offsetWidth; el.classList.add('just-locked');
    }
  }
  prev = draft;
}

// ───────────── Boot ─────────────
await loadChampions();

if (DEMO) runDemo();
else {
  listen(`channels/${channel()}`, tree => {
    renderMeta(tree?.meta);
    // Manual mode replaces picks/bans but keeps the live fearless history.
    const live = tree?.draft;
    update(tree?.meta?.manual ? { ...(tree?.manual || {}), fearless: live?.fearless } : live);
  }, status => console.info('[firebase]', status));
}

// ───────────── Demo: fake draft so you can design without a live room ─────────────
function runDemo() {
  if (params.get('demo') === 'countdown') return renderMeta({ gameLabel: 'Game 4 · Bo5', countdownEndsAt: Date.now() + 272000 });
  renderMeta({ gameLabel: 'Game 4 · Bo5 · Fearless', blueTeam: 'a', teams: {
    a: { name: 'Blue Univ', score: 2, players: ['Summit', 'Canopy', 'Meridian', 'Volley', 'Anchor'] },
    b: { name: 'Red State', score: 1, players: ['Granite', 'Thicket', 'Prism', 'Flare', 'Harbor'] } } });
  const fallback = ['Ahri', 'Aatrox', 'Jinx', 'LeeSin', 'Thresh', 'Orianna', 'Kaisa', 'Vi', 'Nautilus', 'Azir', 'Gnar', 'Varus', 'Rell', 'Sejuani', 'Viktor',
    'KSante', 'Ezreal', 'Rakan', 'Maokai', 'Corki', 'Renekton', 'Xayah', 'Ashe', 'Braum', 'Syndra', 'Jayce', 'Kalista', 'Poppy', 'Taliyah', 'Nidalee',
    'Jax', 'Rumble', 'Lucian', 'Nami', 'Yone', 'Wukong', 'Zeri', 'Alistar', 'Sylas', 'Graves', 'Camille', 'Leona', 'Senna', 'Akali', 'Galio',
    'Ornn', 'Elise', 'Kennen', 'Lulu', 'Aphelios', 'Karma', 'Zed', 'Ziggs', 'Gragas', 'Skarner'];
  const pool = (allChampions().length ? allChampions().map(c => c.id) : [...fallback]).sort(() => Math.random() - 0.5);
  const d = emptyDraft();
  d.fearless = { blue: [0, 1, 2].map(() => pool.splice(0, 5)), red: [0, 1, 2].map(() => pool.splice(0, 5)) };
  let n = 0, t = 30, hovers = 0;
  update(structuredClone(d));
  setInterval(() => {
    if (n >= ORDER.length) return;
    const st = ORDER[n];
    const slot = d[st.side][st.type][st.i];
    t -= 1; d.timer = t;
    if (t % 2 === 0 && hovers < 2) { slot.champ = pool.pop() || fallback[Math.floor(Math.random() * fallback.length)]; hovers++; }
    else if (hovers >= 2) { slot.locked = true; n++; t = 30; hovers = 0; }
    update(structuredClone(d));
  }, params.get('demo') === 'fast' ? 250 : 700);
}
