// Draft broadcaster: reads the draft from a drafter.lol page and sends it to Firebase.
// Loaded into the drafter.lol tab by the bookmarklet (see control panel) or the optional
// Tampermonkey loader. Firebase settings come from ../config.js, so there's one place to edit.
(async function () {
  'use strict';
  if (window.__draftBroadcaster) { window.__draftBroadcaster.toggle(); return; }   // clicked twice -> show/hide panel

  // ========================= DRAFTER.LOL SELECTORS =========================
  // drafter.lol gives every slot an id: #blue-ban-1..5, #red-ban-1..5, #blue-pick-1..5, #red-pick-1..5.
  // (Red's slots are in reverse order on the page, so match by id rather than position.)
  // A value can be a list of selectors (one element each, in draft order) or one selector string.
  const ids = (side, type) => [1, 2, 3, 4, 5].map(i => `#${side}-${type}-${i}`);
  const SEL = {
    bluePicks: ids('blue', 'pick'),
    redPicks:  ids('red', 'pick'),
    blueBans:  ids('blue', 'ban'),
    redBans:   ids('red', 'ban'),
    timer:     '#timer',

  };

  // LOCKED vs HOVERED on drafter.lol:
  //   ban  hovered: <img class="... grayscale-0">       locked: "ban-lock-image" (or "grayscale-90" if locked before page load)
  //   pick hovered: <img> without "pick-lock-image"    locked: "pick-lock-image"
  // readDraft() also forces every filled slot before the newest one (in draft order) to locked,
  // so a reloaded page can't show old picks as hovers.
  function isLocked(el, champ) {
    if (!champ) return false;
    const cls = el.querySelector('img')?.className || '';
    if (/lock-image|grayscale-90/.test(cls)) return true;
    return false;
  }

  // Champion from a slot. drafter.lol uses two image styles:
  //   bans:  /game-sized/champions/22-128.webp    -> 22 = Riot's numeric champion id (Ashe)
  //   picks: /game-sized/splashes/aphelios-1280.webp -> champion name
  // Pick slots also show the name as text, used as a last resort. The overlay maps ids/names to art.
  function readChamp(el) {
    const img = el.querySelector('img') || (el.tagName === 'IMG' ? el : null);
    const fromUrl = url => {
      if (!url) return null;
      const id = url.match(/champions?\/(\d+)(?:-\d+)?\.(?:png|jpe?g|webp)/i);
      if (id) return id[1];
      const splash = url.match(/splash(?:es)?\/([a-z0-9'._&-]+?)(?:[-_]\d+)?\.(?:png|jpe?g|webp)/i);
      if (splash) return splash[1];
      const m = url.match(/\/(?:champion\/(?:splash\/|loading\/|tiles\/)?)?([A-Za-z' .&]+?)(?:_\d+)?\.(?:png|jpe?g|webp)/i);
      return m ? m[1] : null;
    };
    if (img) {
      const c = fromUrl(img.currentSrc || img.src) || img.title || img.alt;
      if (c && !/^(ban|pick)$|placeholder|empty|none|default/i.test(c)) return c.trim();
    }
    const bg = getComputedStyle(el).backgroundImage;
    const c = bg && bg !== 'none' ? fromUrl(bg) : null;
    if (c) return c;
    const t = el.getAttribute('data-champion') || el.getAttribute('title');
    if (t) return t.trim();
    const text = (el.innerText || '').trim().split('\n')[0].trim();
    return /^[A-Za-z][A-Za-z' .&]{1,20}$/.test(text) ? text : null;
  }

  // ========================= Nothing below needs editing =====================
  const scriptUrl = new URL(document.currentScript?.src || window.__draftBroadcasterSrc);
  const BASE = new URL('../', scriptUrl).href;
  const CHANNEL_OVERRIDE = scriptUrl.searchParams.get('ch');
  const { CONFIG } = await import(`${BASE}config.js?v=${Date.now()}`);
  const DB = CONFIG.firebase.databaseURL.replace(/\/$/, '');
  const KEY = CONFIG.firebase.apiKey;
  const CH = CHANNEL_OVERRIDE || CONFIG.channel;

  // --------- Auth (refresh token kept only for this tab's session; password never stored) ---------
  const ss = { get: k => { try { return sessionStorage.getItem(k); } catch { return null; } },
               set: (k, v) => { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch {} } };
  let idToken = null, exp = 0;
  const post = async (url, body, form) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }, body });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || j.error || r.status); return j;
  };
  async function signIn(email, password) {
    const j = await post(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${KEY}`, JSON.stringify({ email, password, returnSecureToken: true }));
    idToken = j.idToken; exp = Date.now() + (j.expiresIn - 120) * 1000; ss.set('draftBroadcasterRefresh', j.refreshToken);
  }
  async function token() {
    if (idToken && Date.now() < exp) return idToken;
    const rt = ss.get('draftBroadcasterRefresh');
    if (!rt) throw new Error('NEED_LOGIN');
    let j;
    try { j = await post(`https://securetoken.googleapis.com/v1/token?key=${KEY}`, `grant_type=refresh_token&refresh_token=${encodeURIComponent(rt)}`, true); }
    catch (e) { signOut(); throw new Error('NEED_LOGIN'); }   // saved session expired or revoked
    idToken = j.id_token; exp = Date.now() + (j.expires_in - 120) * 1000; ss.set('draftBroadcasterRefresh', j.refresh_token);
    return idToken;
  }
  function signOut() { idToken = null; exp = 0; ss.set('draftBroadcasterRefresh', null); }
  const emailOf = t => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || ''; } catch { return ''; } };
  async function put(path, data) {
    const tok = await token();
    const r = await fetch(`${DB}/channels/${CH}/${path}.json?auth=${tok}`, { method: 'PUT', body: JSON.stringify(data) });
    if (r.status === 401 || r.status === 403) {
      // Signed in, but this account can't write. Forget it so the next sign-in starts fresh.
      signOut();
      const e = new Error('NOT_ADMIN'); e.email = emailOf(tok); throw e;
    }
    if (!r.ok) throw new Error(`Write failed (${r.status})`);
  }

  // --------- Reading the page ---------
  const find = sel => Array.isArray(sel) ? sel.map(x => document.querySelector(x)).filter(Boolean) : [...document.querySelectorAll(sel)];
  const slotEl = (sel, i) => Array.isArray(sel) ? document.querySelector(sel[i]) : document.querySelectorAll(sel)[i];
  const readSlots = sel => Array.from({ length: 5 }, (_, i) => {
    const el = slotEl(sel, i);
    if (!el) return { champ: null, locked: false };
    const champ = readChamp(el);
    return { champ, locked: isLocked(el, champ) };
  });
  // Tournament order, to tell which filled slot is the newest (the only one that can be hovering).
  const ORDER = [['blue','bans',0],['red','bans',0],['blue','bans',1],['red','bans',1],['blue','bans',2],['red','bans',2],
    ['blue','picks',0],['red','picks',0],['red','picks',1],['blue','picks',1],['blue','picks',2],['red','picks',2],
    ['red','bans',3],['blue','bans',3],['red','bans',4],['blue','bans',4],
    ['red','picks',3],['blue','picks',3],['blue','picks',4],['red','picks',4]];
  function onlyNewestHovers(d) {
    let newest = -1;
    ORDER.forEach(([side, type, i], n) => { if (d[side][type][i].champ) newest = n; });
    ORDER.forEach(([side, type, i], n) => { const s = d[side][type][i]; if (s.champ && n < newest) s.locked = true; });
    return d;
  }
  // Fearless series history: drafter.lol lists earlier games' picks as
  // #blue-fearless-game-<game>-pick-<slot> / #red-fearless-game-<game>-pick-<slot> (both 0-based).
  function readFearless() {
    const out = { blue: [], red: [] };
    document.querySelectorAll('[id*="-fearless-game-"]').forEach(el => {
      const m = el.id.match(/^(blue|red)-fearless-game-(\d+)-pick-(\d+)$/);
      if (!m) return;
      const [, side, g, i] = m;
      const game = out[side][+g] || (out[side][+g] = [null, null, null, null, null]);
      if (+i < 5) game[+i] = readChamp(el);
    });
    for (const side of ['blue', 'red']) out[side] = Array.from(out[side], g => g || [null, null, null, null, null]);
    return out;
  }
  function readDraft() {
    const timerEl = find(SEL.timer).find(e => /\d/.test(e.textContent) && e.textContent.trim().length <= 6);
    const t = parseInt((timerEl?.textContent || '').replace(/\D/g, ''), 10);
    return onlyNewestHovers({
      blue: { picks: readSlots(SEL.bluePicks), bans: readSlots(SEL.blueBans) },
      red:  { picks: readSlots(SEL.redPicks),  bans: readSlots(SEL.redBans) },
      timer: Number.isFinite(t) ? t : null,
      fearless: readFearless(),
    });
  }

  // --------- Panel UI ---------
  const ui = document.createElement('div');
  ui.style.cssText = 'all:initial;position:fixed;z-index:2147483647;right:12px;bottom:12px;font:13px system-ui,sans-serif;color:#fff;background:#111e;border:1px solid #444;border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:8px;min-width:240px;box-shadow:0 4px 20px #0008';
  ui.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
      <b style="font:600 13px system-ui">\ud83d\udce1 Draft Broadcaster</b><span data-s style="font:12px system-ui;opacity:.7">off</span>
    </div>
    <div data-needlogin style="display:none;flex-direction:column;gap:6px">
      <div data-why style="display:none;font:12px/1.35 system-ui;color:#ffb3ba;max-width:240px"></div>
      <button data-popup>Sign in (opens a small window)</button>
      <a data-inline href="#" style="font:12px system-ui;color:#9ab;text-align:center">Pop-up blocked? Sign in here instead</a>
    </div>
    <form data-login style="display:none;flex-direction:column;gap:6px">
      <input data-email type="email" placeholder="Email" autocomplete="username" required>
      <input data-pw type="password" placeholder="Password" autocomplete="current-password" required>
      <button>Sign in &amp; broadcast</button>
    </form>
    <div style="display:flex;gap:6px">
      <button data-b style="flex:1">\ud83d\udd34 Broadcast this draft</button><button data-d>Debug</button><button data-info title="Copy what's on this page, to send for troubleshooting">Copy page info</button><button data-x title="Hide (click the bookmark to show again)">\u2715</button>
    </div>
    <a data-switch href="#" style="font:12px system-ui;color:#9ab;text-align:center">Switch account</a>`;
  ui.querySelectorAll('input,button').forEach(el => el.style.cssText = 'font:13px system-ui;padding:6px 8px;border-radius:6px;border:1px solid #555;background:#222;color:#fff;cursor:pointer');
  document.body.appendChild(ui);
  const $ = s => ui.querySelector(s);
  const status = $('[data-s]'), btn = $('[data-b]'), form = $('[data-login]');
  const setStatus = (s, c) => { status.textContent = s; status.style.color = c || ''; };

  let broadcasting = false, debug = false, last = '', pending = null, lastSent = 0, fresh = false;
  const needLogin = $('[data-needlogin]'), why = $('[data-why]');
  // Show the sign-in choices. fresh = don't silently reuse the control panel's saved account.
  function askLogin(msg, isFresh) {
    if (isFresh) fresh = true;
    broadcasting = false; btn.textContent = '\ud83d\udd34 Broadcast this draft';
    why.textContent = msg || ''; why.style.display = msg ? 'block' : 'none';
    form.style.display = 'none'; needLogin.style.display = 'flex';
  }
  function handleError(e, again) {
    if (e.message === 'NOT_ADMIN') {
      askLogin(`${e.email || 'This account'} isn't allowed to broadcast. Sign in with an admin account.`, true);
      setStatus('not an admin', '#ff5a6a');
    } else if (e.message === 'NEED_LOGIN') { askLogin('', false); setStatus(again ? 'sign in again' : 'sign in', again ? '#ff5a6a' : ''); }
    else setStatus(e.message, '#ff5a6a');
  }

  // drafter.lol has keyboard shortcuts on its page; keep key presses inside our panel.
  for (const t of ['keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'paste', 'copy', 'cut'])
    ui.addEventListener(t, e => e.stopPropagation());

  // Sign in through a pop-up on the overlay's own site (drafter.lol can't intercept typing there).
  const LOGIN_ORIGIN = new URL(BASE).origin;
  $('[data-popup]').onclick = () => {
    const w = window.open(`${BASE}broadcaster/login.html?origin=${encodeURIComponent(location.origin)}${fresh ? '&fresh=1' : ''}`, 'draftBroadcasterLogin', 'width=420,height=460');
    if (!w) { setStatus('pop-up blocked', '#ff5a6a'); return; }
    setStatus('waiting for sign-in...');
  };
  $('[data-inline]').onclick = e => { e.preventDefault(); needLogin.style.display = 'none'; form.style.display = 'flex'; $('[data-email]').focus(); };
  window.addEventListener('message', e => {
    if (e.origin !== LOGIN_ORIGIN || e.data?.type !== 'draft-broadcaster-login' || !e.data.refreshToken) return;
    ss.set('draftBroadcasterRefresh', e.data.refreshToken); idToken = null; fresh = false;
    needLogin.style.display = 'none';
    start();
  });

  async function start() {
    try {
      await put('source', { url: location.href, startedAt: Date.now() });
      broadcasting = true; last = ''; finished = null; btn.textContent = '\u23f9 Stop broadcasting'; form.style.display = 'none'; needLogin.style.display = 'none';
      setStatus('live', '#3ccf7a'); tick();
    } catch (e) { handleError(e, false); }
  }
  function stop() { broadcasting = false; btn.textContent = '\ud83d\udd34 Broadcast this draft'; setStatus('off'); }
  btn.onclick = () => (broadcasting ? stop() : start());
  form.onsubmit = async e => {
    e.preventDefault(); setStatus('signing in\u2026');
    try { await signIn($('[data-email]').value, $('[data-pw]').value); $('[data-pw]').value = ''; fresh = false; start(); }
    catch (err) { setStatus(err.message.replace(/_/g, ' ').toLowerCase(), '#ff5a6a'); }
  };
  $('[data-d]').onclick = () => { debug = !debug; debug ? tick() : clearDebug(); };
  $('[data-switch]').onclick = e => { e.preventDefault(); signOut(); askLogin('', true); setStatus('signed out'); };
  $('[data-x]').onclick = () => (ui.style.display = 'none');

  // Snapshot of the draft area for troubleshooting (e.g. a phase the reader doesn't understand yet).
  function pageInfo() {
    const short = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
      (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 8).join('.') : '');
    const chain = el => { const out = []; for (let n = el, k = 0; n && n !== document.body && k < 6; n = n.parentElement, k++) out.push(short(n)); return out.join(' < '); };
    const mine = el => ui.contains(el) || dbg.contains(el);
    const imgs = [...document.querySelectorAll('img')].filter(i => !mine(i) && /champion|splash|tile|portrait|icon|loading/i.test(i.currentSrc || i.src))
      .slice(0, 60).map(i => ({ src: (i.currentSrc || i.src).replace(/^https?:\/\/[^/]+/, ''), alt: i.alt, cls: i.className, in: chain(i.parentElement) }));
    const ids = [...document.querySelectorAll('[id]')].filter(e => !mine(e)).map(e => e.id).filter(id => /blue|red|pick|ban|role|swap|timer|phase|lane/i.test(id)).slice(0, 150);
    const roleEls = [...document.querySelectorAll('[class*="role" i],[id*="role" i],[class*="swap" i],[class*="lane" i],[draggable="true"]')]
      .filter(e => !mine(e)).slice(0, 25).map(e => ({ el: short(e), html: e.outerHTML.replace(/\s+/g, ' ').slice(0, 400) }));
    const text = [...document.body.children].filter(e => !mine(e)).map(e => e.innerText || '').join(' ').replace(/\s+/g, ' ').slice(0, 800);
    return JSON.stringify({ url: location.pathname + location.search, read: readDraft(), ids, imgs, roleEls, text }, null, 1);
  }
  $('[data-info]').onclick = () => {
    const info = pageInfo();
    const show = () => {                                       // clipboard blocked: show it to copy by hand
      dbg.style.display = 'block'; dbg.style.userSelect = 'text'; dbg.textContent = info;
      const r = document.createRange(); r.selectNodeContents(dbg); getSelection().removeAllRanges(); getSelection().addRange(r);
      setStatus('select + copy the text on the left');
    };
    (navigator.clipboard ? navigator.clipboard.writeText(info) : Promise.reject()).then(() => setStatus('page info copied', '#3ccf7a'), show);
  };

  // --------- Change detection -> throttled writes ---------
  // Once every pick is locked, the draft is finished. drafter.lol then re-renders the page for its
  // role phase, which can read as missing or broken champions. Keep sending the finished draft until
  // the page shows a complete draft again (e.g. after a role swap) or the URL changes (next game).
  let finished = null, finishedUrl = '', holding = false;
  const picksDone = d => ['blue', 'red'].every(s => d[s].picks.every(p => p.champ && p.locked));
  function guard(draft) {
    if (finished && finishedUrl !== location.href) finished = null;
    if (picksDone(draft)) { finished = draft; finishedUrl = location.href; holding = false; return draft; }
    holding = !!finished;
    return finished || draft;
  }

  function tick() {
    const was = holding, draft = guard(readDraft());
    if (debug) showDebug(draft);
    if (!broadcasting) return;
    if (holding !== was) setStatus(holding ? 'live - draft finished' : 'live', '#3ccf7a');
    const json = JSON.stringify(draft);
    if (json === last) return;
    last = json; pending = draft;
    setTimeout(flush, Math.max(0, 120 - (Date.now() - lastSent)));   // max ~8 writes/sec
  }
  async function flush() {
    if (!pending) return;
    const d = pending; pending = null; lastSent = Date.now();
    try { await put('draft', { ...d, updatedAt: Date.now() }); setStatus(holding ? 'live - draft finished' : 'live', '#3ccf7a'); }
    catch (e) {
      console.error('[broadcaster]', e); last = '';
      handleError(e, true);
    }
  }

  const dbg = document.createElement('pre');
  dbg.style.cssText = 'all:initial;position:fixed;z-index:2147483646;left:12px;bottom:12px;max-height:60vh;overflow:auto;padding:8px;background:#000d;color:#7f7;font:11px/1.35 monospace;border-radius:6px;white-space:pre;display:none';
  document.body.appendChild(dbg);

  // Ignore changes inside our own panel. Debug outlines/text are only written when they differ,
  // so the extra mutation they cause settles after one pass instead of looping.
  const ours = r => ui.contains(r.target) || dbg.contains(r.target);
  new MutationObserver(recs => { if (!recs.every(ours)) tick(); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  setInterval(tick, 1000);   // safety net

  const OUT = { bluePicks: '3px solid #2f8cff', redPicks: '3px solid #ff3b4e', blueBans: '2px dashed #2f8cff', redBans: '2px dashed #ff3b4e', timer: '2px solid #ffd34d' };
  function showDebug(draft) {
    dbg.style.display = 'block';
    const counts = Object.fromEntries(Object.keys(SEL).map(k => [k, find(SEL[k]).length]));
    for (const k in OUT) find(SEL[k]).forEach(el => { if (!el.style.outline) { el.style.outline = OUT[k]; el.style.outlineOffset = '-2px'; } });
    const fmt = s => s.map(x => (x.champ || '\u00b7') + (x.locked ? '\u2713' : x.champ ? '?' : '')).join('  ');
    const text = `matches (want 5 each, timer 1+): ${JSON.stringify(counts)}\n` +
      `BLUE bans : ${fmt(draft.blue.bans)}\nBLUE picks: ${fmt(draft.blue.picks)}\n` +
      `RED  bans : ${fmt(draft.red.bans)}\nRED  picks: ${fmt(draft.red.picks)}\ntimer: ${draft.timer}   channel: ${CH}\n` +
      draft.fearless.blue.map((g, n) => `fearless G${n + 1}: ${g.map(c => c || '\u00b7').join(' ')}  |  ${(draft.fearless.red[n] || []).map(c => c || '\u00b7').join(' ')}\n`).join('') +
      `(\u2713 locked, ? hovering)`;
    if (dbg.textContent !== text) dbg.textContent = text;
  }
  function clearDebug() {
    dbg.style.display = 'none';
    for (const k in OUT) find(SEL[k]).forEach(el => { el.style.outline = ''; });
  }

  window.__draftBroadcaster = { toggle: () => (ui.style.display = ui.style.display === 'none' ? 'flex' : 'none') };
  if (ss.get('draftBroadcasterRefresh')) setStatus('ready - press Broadcast');
})().catch(e => alert('Draft broadcaster failed to load: ' + e.message + '\n\nIf this mentions "Content Security Policy", drafter.lol blocks bookmarklets - use manual mode in the control panel.'));
