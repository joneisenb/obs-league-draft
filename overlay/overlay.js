import { channel } from '../config.js';
import { normalizeDraft, emptyDraft, currentStep, diff, ORDER, PHASE_LABEL } from '../shared/draft.js';
import { loadChampions, resolve, allChampions, img } from '../shared/ddragon.js';
import { listen } from '../shared/firebase.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const DEBUG = params.has('debug');
if (params.has('transparent')) document.body.classList.add('transparent');
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');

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
      ? `<div class="frame"><div class="idx">${pad(i + 1)}</div><img alt=""><div class="tint"></div><div class="scan"></div>
           <div class="state">SELECTING</div><div class="flash"></div>
           <div class="label"><span class="role">PICK ${pad(i + 1)}</span><span class="name"></span></div></div>
         <span class="tag">${side === 'blue' ? 'B' : 'R'}${i + 1}</span>`
      : `<div class="frame"><img alt=""><div class="tint"></div><div class="scan"></div><div class="flash"></div></div>`;
    el.addEventListener('animationend', e => { if (e.animationName === 'flash') el.classList.remove('just-locked'); });
    box.appendChild(el);
    slots[side][type].push(el);
  }
}

// ───────────── Rendering ─────────────
let prev = null, meta = {}, stepKey = null, timerMax = 30, lastFearless = '';

function renderSlot(el, slot, type, active) {
  const c = resolve(slot.champ);
  el.dataset.state = slot.locked ? (c ? 'locked' : 'nochamp') : (c ? 'hover' : 'empty');
  el.classList.toggle('active', active);
  const im = el.querySelector('img');
  const src = c ? (type === 'picks' ? img.loading(c.id) : img.icon(c.id)) : '';
  if (im.getAttribute('src') !== src) src ? im.setAttribute('src', src) : im.removeAttribute('src');
  const name = el.querySelector('.label .name');
  if (name) name.textContent = c ? c.name : '';
}

function renderFearless(f) {
  const key = JSON.stringify(f);
  if (key === lastFearless) return;
  lastFearless = key;
  const games = Math.max(f.blue.length, f.red.length);
  $('fearless').hidden = games === 0;
  const icon = (champ, side) => {
    const c = resolve(champ);
    return `<div class="fl-icon ${side}${c ? '' : ' empty'}">${c ? `<img src="${img.icon(c.id)}" alt="${c.name}" title="${c.name}">` : ''}</div>`;
  };
  $('fearless-rows').innerHTML = Array.from({ length: games }, (_, g) => `
    <div class="fl-row">
      <div class="g">G${g + 1}<small>GAME</small></div>
      <div class="icons">${(f.blue[g] || []).map(c => icon(c, 'blue')).join('') || icon(null, 'blue').repeat(5)}</div>
      <div class="sep"></div>
      <div class="icons">${(f.red[g] || []).map(c => icon(c, 'red')).join('') || icon(null, 'red').repeat(5)}</div>
    </div>`).join('');
}

function render(draft) {
  const step = currentStep(draft);
  for (const side of ['blue', 'red']) for (const type of ['bans', 'picks']) {
    draft[side][type].forEach((s, i) => renderSlot(slots[side][type][i], s, type, step.side === side && step.type === type && step.i === i));
  }
  $('phase').textContent = PHASE_LABEL[step.phase];
  $('status-step').textContent = `STEP ${pad(Math.min(step.n, 20))}/20`;

  // Timer + bar in the active team's color
  if (`${step.n}` !== stepKey) { stepKey = `${step.n}`; timerMax = Math.max(draft.timer || 30, 1); }
  const t = step.phase === 'done' ? null : draft.timer;
  $('timer').textContent = t == null ? (step.phase === 'done' ? 'LOCK' : '--') : pad(t);
  $('timer').classList.toggle('urgent', t != null && t <= 10);
  const fill = $('timerfill');
  fill.className = step.side || '';
  fill.style.transform = `scaleX(${t == null ? (step.phase === 'done' ? 1 : 0) : Math.min(t / timerMax, 1)})`;

  renderFearless(draft.fearless);
  if (DEBUG) { $('debug').hidden = false; $('debug').textContent = JSON.stringify({ step, meta, draft }, null, 1); }
}

function renderMeta(m) {
  meta = m || {};
  $('blue-name').textContent = meta.blueName || 'BLUE';
  $('red-name').textContent  = meta.redName  || 'RED';
  $('blue-score').textContent = meta.blueScore ?? 0;
  $('red-score').textContent  = meta.redScore  ?? 0;
  $('game-label').textContent = meta.gameLabel || '';
  setImg($('blue-logo'), meta.blueLogo); setImg($('red-logo'), meta.redLogo);
  $('stage').classList.toggle('hidden', meta.visible === false);
}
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

function setStatus(text, offline) {
  $('status-text').textContent = text;
  $('status').classList.toggle('offline', !!offline);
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
  }, status => setStatus(status === 'connected' ? 'DRAFT FEED // LIVE' : 'DRAFT FEED // RECONNECTING', status !== 'connected'));
}

// ───────────── Demo: fake draft so you can design without a live room ─────────────
function runDemo() {
  renderMeta({ blueName: 'Blue Univ', redName: 'Red State', blueScore: 2, redScore: 1, gameLabel: 'Game 4 · Bo5 · Fearless' });
  setStatus('DEMO MODE // SIMULATED DRAFT');
  const fallback = ['Ahri', 'Aatrox', 'Jinx', 'LeeSin', 'Thresh', 'Orianna', 'Kaisa', 'Vi', 'Nautilus', 'Azir', 'Gnar', 'Varus', 'Rell', 'Sejuani', 'Viktor',
    'KSante', 'Ezreal', 'Rakan', 'Maokai', 'Corki', 'Renekton', 'Xayah', 'Ashe', 'Braum', 'Syndra', 'Jayce', 'Kalista', 'Poppy', 'Taliyah', 'Nidalee',
    'Jax', 'Rumble', 'Lucian', 'Nami', 'Yone', 'Wukong', 'Zeri', 'Alistar', 'Sylas', 'Graves', 'Camille', 'Leona', 'Senna', 'Akali', 'Galio',
    'Ornn', 'Elise', 'Kennen', 'Lulu', 'Aphelios', 'Karma', 'Zed', 'Ziggs', 'Gragas', 'Skarner'];
  const pool = (allChampions().length ? allChampions().map(c => c.id) : fallback).sort(() => Math.random() - 0.5);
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
