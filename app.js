// Felület. A lámpák állapota mindig a Core.Lamp.view-ból jön, itt semmi nem tárolja külön.
(function () {
  'use strict';
  const VERSION = '0.4.0', KEY = 'lampak-v1', $ = s => document.querySelector(s), C = Core;
  const demo = location.search.includes('demo'), hasBle = demo || !!navigator.bluetooth;
  const link = demo ? Sim({ forget: location.search.includes('ujra') }) : hasBle ? WebBle() : { on() {}, async send(op) { if (op === 'pick') throw new Error('nincs Bluetooth'); } }; // Safariban csak a wifi megy
  const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const I = {
    bulb: icon('<path d="M9 18h6M10 21h4M8.5 15c-1.6-1.2-2.8-3-2.8-5.300a6.300 6.300 0 0 1 12.600 0c0 2.300-1.200 4.100-2.800 5.300z"/>'), power: icon('<path d="M12 3v9M6.500 6.500a8 8 0 1 0 11 0"/>'), plus: icon('<path d="M12 5v14M5 12h14"/>'),
    scene: icon('<circle cx="9" cy="9" r="5.500"/><circle cx="15" cy="15" r="5.500"/>'), clock: icon('<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3 2"/>'), gear: icon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.200"/><circle cx="9" cy="17" r="2.200"/>'), pen: icon('<path d="M4 20l1-4L16.500 4.500a2.100 2.100 0 0 1 3 3L8 19z"/>'), link: icon('<path d="M7 7l10 10-5 4V3l5 4L7 17"/>'), wifi: icon('<path d="M3 9.500a13 13 0 0 1 18 0M6.200 13a8.500 8.500 0 0 1 11.600 0M9.300 16.300a4 4 0 0 1 5.400 0"/><circle cx="12" cy="19.300" r=".6"/>'), x: icon('<path d="M6 6l12 12M18 6L6 18"/>')
  };
  const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), css = c => `rgb(${c.join()})`;
  const START = [
    { id: 'd1', name: 'Meleg este', kind: 'still', all: { bri: 45, k: 2700 } }, { id: 'd2', name: 'Nappali fény', kind: 'still', all: { bri: 100, k: 5000 } },
    { id: 'd3', name: 'Éjjeli fény', kind: 'still', all: { bri: 3, rgb: [255, 90, 10] } }, { id: 'd4', name: 'Naplemente', kind: 'flow', colors: [[255, 80, 10], [255, 20, 60], [150, 20, 160], [255, 130, 20]], bri: 60, sec: 8, lag: 3 }
  ];
  let store = { lamps: [], scenes: START };
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.lamps) && Array.isArray(s.scenes)) store = s; } catch (e) { }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { toast('Nem sikerült elmenteni a telefonon.'); } };

  let lamps = [], tab = 'home', active = null, flow = null, sheet = null; const needPick = new Set();
  const byId = id => lamps.find(l => l.id === id), label = l => l.info.label || C.modelOf(l.info.name);
  function make(info) { const l = new C.Lamp(info, link, () => sync()); lamps.push(l); return l; }
  // napló a kapcsolati hibákhoz; csak ezen a telefonon van, és csak a felhasználó tudja kimásolni
  let logs = []; try { logs = JSON.parse(localStorage.getItem('lampak-naplo')) || []; } catch (e) { }
  const log = t => { logs.push(new Date().toTimeString().slice(0, 8) + ' ' + t); logs = logs.slice(-150); try { localStorage.setItem('lampak-naplo', JSON.stringify(logs)); } catch (e) { } };
  link.on(m => {
    const l = lamps.find(x => x.bid === m.id); if (!l) return; if (m.ev !== 'data') log(`${label(l)}: ${{ connected: 'csatlakozott', disconnected: 'szétkapcsolt', needpick: 'újra ki kell választani' }[m.ev]}${m.why ? ' (' + m.why + ')' : ''}`);
    if (m.ev === 'connected') { needPick.delete(l.id); l.onConnected(); }
    if (m.ev === 'disconnected') l.onDisconnected();
    if (m.ev === 'data') l.onData(C.unhex(m.hex));
    if (m.ev === 'needpick') { needPick.add(l.id); l.close(); }
  });
  let toastT; function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('show'), 3200); }

  // --- műveletek ---
  function user(l, p) { stopFlow(); active = null; tune(l, p); }
  function tune(l, p) { l.set(p); if (hasBle && !l.net && needPick.has(l.id)) repick(l); }
  const stuck = l => l.state !== 'ready' && (needPick.has(l.id) || !l.bid || l.fails > 2);

  // --- wifi (Govee-felhő) ---
  const KEYNAME = 'govee-kulcs' + (demo ? '-proba' : ''); let cloud = null, wantBle = false, keyBad = false;
  const WHY = { kulcs: 'a Govee nem fogadta el a kulcsot', sok: 'túl sok kérés, várj egy percet', nincs: 'nem érhető el wifin. Van alatta áram?', halozat: 'nincs internetkapcsolat', hiba: 'a Govee hibát jelzett' };
  function attach(l) { if (cloud && l.info.cloud) { l.net = new Net(cloud, l.info.cloud, () => sync(), e => { log(`${label(l)}: wifi, ${e.kind} ${e.message}`); if (e.kind === 'kulcs') { if (keyBad) return; keyBad = true; toast('A Govee nem fogadta el a kulcsot. Nézd meg a Beállításokban.'); } else toast(`${label(l)}: ${WHY[e.kind]}`); }); l.net.refresh(); } else l.net = null; }
  function setKey(k) { keyBad = false; cloud = k ? new Cloud(k, demo ? { fetch: window.simCloud = window.simCloud || SimCloud() } : {}) : null; lamps.forEach(attach); }
  // beolvassa a fiók lámpáit, a már ismertekhez hozzápárosítja, a többit felveszi
  async function loadCloud(c) {
    const list = await c.lights(); let added = 0;
    list.forEach(d => {
      const free = lamps.filter(l => !l.info.cloud && C.modelOf(l.info.name) === d.sku);
      let l = lamps.find(l => l.info.cloud && l.info.cloud.device === d.device) || free.find(l => sameLamp(l.info.name, d)) || (free.length === 1 && list.filter(x => x.sku === d.sku).length === 1 ? free[0] : null);
      if (!l) { l = make({ id: 'w:' + d.device, name: d.sku, label: d.name }); store.lamps.push(l.info); added++; }
      l.info.cloud = { sku: d.sku, device: d.device }; if (/^H[0-9A-F]{4}( \d+)?$/.test(l.info.label || '')) l.info.label = d.name;
    });
    save(); return { n: list.length, added };
  }
  // a Bluetooth-listából választott lámpa: meglévő, vagy egy eddig csak wifis lámpa párja
  function adopt(d) {
    let l = lamps.find(l => l.bid === d.id); if (l) return l;
    const free = lamps.filter(l => !l.bid && l.info.cloud && l.info.cloud.sku === C.modelOf(d.name)); l = free.find(l => sameLamp(d.name, l.info.cloud)) || (free.length === 1 ? free[0] : null);
    if (l) { l.info.ble = d.id; l.info.name = d.name; save(); } return l;
  }
  function reopen(l) { needPick.delete(l.id); l.close(); l.fails = 0; l.open(); }
  async function pick(m) { try { return await link.send('pick', m); } catch (e) { log('kiválasztás hibája: ' + (e && e.message)); toast('A Bluetooth nem érhető el. Kapcsold be, és engedélyezd a böngészőnek.'); return null; } }
  async function repick(l) {
    const d = await pick({ name: l.info.name, have: [] }); if (!d) return sync(); const x = adopt(d); // akkor is jó, ha egy másik saját lámpát választott
    if (!x) return toast('Ez nem az a lámpa. Új lámpát a + gombbal adhatsz hozzá.');
    reopen(x); sync();
  }
  // egymás után kéri be az összes hiányzó lámpát; ha a böngésző közben új koppintást kér, a gomb onnan folytatja
  // wifi mellett a Bluetooth csak akkor kell, ha mozgó hangulat vagy időzítés kérte
  const missing = () => hasBle ? lamps.filter(l => stuck(l) && (wantBle || !(l.net && l.net.state !== 'kulcs'))) : []; let joining = false;
  async function connectAll() {
    if (joining) return; joining = true; const todo = missing(), n = todo.length; let i = 0;
    for (const l of todo) {
      i++; if (!stuck(l)) continue; toast(`${i}/${n}: válaszd ki ezt: ${label(l)}`); let d;
      try { d = await link.send('pick', { name: l.bid ? l.info.name : null, exact: !!l.bid, sku: C.modelOf(l.info.name), have: lamps.filter(x => x.bid && !stuck(x)).map(x => x.bid) }); } catch (e) { log('összes csatlakoztatása megállt: ' + (e && e.name)); break; }
      if (!d) { if (i < n) toast('Megállítva. A gombbal bármikor folytathatod.'); break; }
      const x = adopt(d); if (x) reopen(x); else toast('Ez a lámpa nincs a listádban, kihagytam.'); sync();
    }
    joining = false; if (!missing().length) wantBle = false; sync(); if (!missing().length) toast('Kész, mindegyik csatlakozik.');
  }
  async function add() {
    if (!hasBle) return settings();
    const d = await pick({ have: lamps.map(l => l.bid) }); if (!d) return; const old = adopt(d);
    if (old) { reopen(old); return toast('Ez a lámpa már a listában van, csatlakoztatom.'); }
    const same = lamps.filter(l => C.modelOf(l.info.name) === C.modelOf(d.name)).length, info = { id: d.id, name: d.name, label: C.modelOf(d.name) + (same ? ' ' + (same + 1) : '') };
    store.lamps.push(info); save(); make(info).open(); render(); openLamp(byId(d.id), true);
  }
  function stopFlow() { if (flow) clearInterval(flow); flow = null; }
  function run(s) {
    stopFlow(); active = s.id;
    if (!lamps.length) return toast('Előbb adj hozzá egy lámpát.');
    lamps.forEach((l, n) => { const t = C.target(s, l.id, n); if (t) l.set(t); });
    if (s.kind === 'flow') {
      if (lamps.some(l => l.state !== 'ready')) { wantBle = true; toast(hasBle ? 'A mozgó színekhez Bluetooth kell. Koppints a csatlakoztatás gombra.' : 'A mozgó színekhez Bluetooth kell, ezt iPhone-on a Bluefyban nyisd meg. Most az első színen áll.'); if (hasBle && tab !== 'home') { tab = 'home'; render(); } }
      const t0 = Date.now(); flow = setInterval(() => lamps.forEach((l, n) => {
        if (l.state === 'ready' && !l.want.col && l.view.on) l.set({ rgb: C.flowColor(s, n, (Date.now() - t0) / 1000) });
      }), 150);
    }
    sync();
  }
  const all = on => { stopFlow(); active = null; lamps.forEach(l => l.set({ on })); } ;

  // --- segédelemek ---
  const colorOf = v => v.rgb || [255, 200, 140];
  const paint = s => {
    const c = s.kind === 'flow' ? s.colors : [...Object.values(s.lamps || {}), ...(s.all ? [s.all] : [])].filter(t => t.on !== false).map(t => t.k ? C.kelvinRgb(t.k) : t.rgb || [255, 255, 255]);
    return !c.length ? '#5b6675' : c.length === 1 ? `linear-gradient(135deg, ${css(c[0].map(v => Math.round(v + (255 - v) * .5)))}, ${css(c[0])} 75%)` : `linear-gradient(100deg, ${c.map(css).join()})`;
  };
  function status(l) {
    const v = l.view;
    const via = l.wifi ? ' · Wifi' : '';
    if (!l.usable) {
      if (l.net && l.net.state === 'uj') return 'Kapcsolódás wifin…';
      if (needPick.has(l.id) || !l.bid) return `<span class="warn">${l.net ? 'Wifin nem érhető el' : 'Nincs csatlakoztatva'}</span>`;
      if (stuck(l) || l.state === 'lost' || l.fails > 1) return `<span class="warn">Nem érhető el${l.pending ? ', várakozik' : ''}</span>`;
      return 'Csatlakozás…';
    }
    if (l.wifi && l.net.waiting) return 'Várok a Govee korlátja miatt';
    if (!v.known) return 'Állapot lekérése…';
    if (!v.on) return 'Kikapcsolva' + via;
    return (v.k ? `Fehér, ${v.k} K` : v.rgb ? 'Szín' : 'Govee-effekt') + via;
  }
  // csúszka: függőleges görgetést átenged, vízszintes húzásra állít
  function slider(el, o) {
    const [min, max] = o.range || [1, 100]; el.className = 'slider ' + (o.cls || ''); el.tabIndex = 0;
    el.setAttribute('role', 'slider'); el.setAttribute('aria-label', o.label); el.setAttribute('aria-valuemin', min); el.setAttribute('aria-valuemax', max);
    el.innerHTML = '<i></i><b></b><span></span>'; const [i, b, s] = el.children; let val = min, drag = null;
    const show = v => { val = v; const p = (v - min) / (max - min) * 100; i.style.width = p + '%'; b.style.left = Math.max(p, 4) + '%'; s.textContent = o.text(v); el.setAttribute('aria-valuenow', v); };
    const at = e => { const r = el.getBoundingClientRect(); return Math.round(C.clamp((e.clientX - r.left) / r.width, 0, 1) * (max - min) + min); };
    el.onpointerdown = e => { drag = { x: e.clientX, moved: false }; };
    el.onpointermove = e => { if (!drag) return; if (!drag.moved && Math.abs(e.clientX - drag.x) < 5) return; if (!drag.moved) { drag.moved = true; try { el.setPointerCapture(e.pointerId); } catch (x) { } } show(at(e)); o.set(val); };
    el.onpointerup = e => { if (!drag) return; drag = null; show(at(e)); o.set(val); }; el.onpointercancel = () => { drag = null; };
    el.onkeydown = e => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (d) { e.preventDefault(); show(C.clamp(val + d * (max - min) / 20 | 0, min, max)); o.set(val); } };
    el.show = (v, fill) => { if (fill) el.style.setProperty('--fill', fill); if (!drag) show(v); }; return el;
  }
  const hs = c => { const [r, g, b] = c.map(v => v / 255), M = Math.max(r, g, b), d = M - Math.min(r, g, b); if (!d) return [0, 0]; const h = M === r ? (g - b) / d % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4; return [(h * 60 + 360) % 360, d / M]; };
  const rgb = (h, s) => [5, 3, 1].map(n => { const k = (n + h / 60) % 6; return Math.round(255 * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)))); });
  function wheel(el, set) {
    el.className = 'wheel'; el.innerHTML = '<b></b>'; const b = el.firstChild; let drag = false;
    el.show = c => { if (drag) return; if (!c) { b.style.display = 'none'; return; } const [h, s] = hs(c), a = h * Math.PI / 180; b.style.display = ''; b.style.left = 50 + 50 * s * Math.cos(a) + '%'; b.style.top = 50 + 50 * s * Math.sin(a) + '%'; b.style.background = css(rgb(h, s)); };
    const at = e => { const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1; const c = rgb((Math.atan2(y, x) * 180 / Math.PI + 360) % 360, Math.min(1, Math.hypot(x, y))); const d = drag; drag = false; el.show(c); drag = d; set(c); };
    el.onpointerdown = e => { drag = true; try { el.setPointerCapture(e.pointerId); } catch (x) { } at(e); }; el.onpointermove = e => { if (drag) at(e); }; el.onpointerup = el.onpointercancel = () => { drag = false; }; return el;
  }
  // szín + fehér + fényerő egyben; get() az aktuális értéket adja, set(p) a változást kapja
  function picker(box, get, set, noWhite) {
    let mode = get().k ? 'k' : 'c';
    box.innerHTML = `${noWhite ? '' : '<div class="seg"><button data-m="c">Szín</button><button data-m="k">Fehér</button></div>'}<div class="c"><div></div><div class="dots"></div></div><div class="k"><label>Színhőmérséklet</label><div></div></div>${noWhite ? '' : '<label>Fényerő</label><div class="bri"></div>'}`;
    const w = wheel(box.querySelector('.c > div'), c => set({ rgb: c })), k = noWhite ? null : slider(box.querySelector('.k > div'), { label: 'Színhőmérséklet', cls: 'kelvin', range: [2700, 6500], text: v => v + ' K', set: v => set({ k: Math.round(v / 50) * 50 }) });
    const b = noWhite ? null : slider(box.querySelector('.bri'), { label: 'Fényerő', text: v => v + '%', set: v => set({ bri: v }) });
    const dots = box.querySelector('.dots');
    [[255, 0, 0], [255, 100, 0], [255, 190, 40], [0, 255, 60], [0, 210, 255], [30, 60, 255], [150, 30, 255], [255, 40, 150]].forEach(c => { const d = document.createElement('button'); d.className = 'dot'; d.style.background = css(c); d.setAttribute('aria-label', 'Szín ' + css(c)); d.onclick = () => { set({ rgb: c }); show(); }; dots.append(d); });
    const show = () => { const v = get(); box.querySelector('.c').hidden = mode !== 'c'; box.querySelector('.k').hidden = mode !== 'k'; box.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === mode)); w.show(v.k ? null : v.rgb); if (k) k.show(v.k || 2700); if (b) b.show(v.bri || 100, css(colorOf(v))); };
    box.querySelectorAll('.seg button').forEach(x => x.onclick = () => { mode = x.dataset.m; show(); });
    show(); return show;
  }

  // --- oldalak ---
  function head(t, sub, btn) { return `<header><div><h1>${t}</h1><p class="dim" id="sub">${sub}</p></div>${btn || ''}</header>`; }
  let cards = {};
  function render() {
    const p = $('#page'); cards = {};
    $('#tabs').innerHTML = [['home', 'Lámpák', I.bulb], ['scenes', 'Hangulatok', I.scene], ['timers', 'Időzítés', I.clock]].map(([k, n, i]) => `<button data-t="${k}" ${k === tab ? 'aria-current="page"' : ''}>${i}${n}</button>`).join('');
    document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { tab = b.dataset.t; render(); scrollTo(0, 0); });
    if (tab === 'home') home(p); if (tab === 'scenes') scenes(p); if (tab === 'timers') timers(p);
    if (demo) p.insertAdjacentHTML('afterbegin', `<div class="demo">Próbaüzem: szimulált lámpák. </div>`);
    sync();
  }
  function home(p) {
    p.innerHTML = head('Lámpák', '', `<button class="round" id="gear" aria-label="Beállítások">${I.gear}</button><button class="round" id="all" aria-label="Összes ki- vagy bekapcsolása">${I.power}</button>`)
      + (lamps.length ? `<div class="chips">${store.scenes.map(s => `<button class="chip" data-s="${s.id}"><i style="background:${paint(s)}"></i>${esc(s.name)}</button>`).join('')}</div><div class="card join" id="join" hidden><span class="bulb">${I.link}</span><div class="grow"><p class="name"></p><p class="dim">Sorban felajánlja őket, neked csak rá kell bökni.</p></div><button class="btn">Összes csatlakoztatása</button></div><div class="grid" id="list"></div>`
        : `<div class="card empty"><h2>Még nincs lámpa</h2><p class="dim">Wifin a Govee-fiókod lámpái egyszerre jönnek be, és nem kell őket csatlakoztatni.</p><button class="btn" id="wf">Beállítás wifin</button>${hasBle ? '<button class="btn alt" id="add2" style="margin-top:10px">Hozzáadás Bluetooth-on</button>' : ''}</div>`);
    if ($('#wf')) $('#wf').onclick = settings;
    $('#gear').onclick = settings; if ($('#join')) $('#join .btn').onclick = connectAll; if ($('#add2')) $('#add2').onclick = add; $('#all').hidden = !lamps.length; $('#all').onclick = () => all(!lamps.some(l => l.view.on));
    p.querySelectorAll('.chip').forEach(b => b.onclick = () => run(store.scenes.find(s => s.id === b.dataset.s)));
    lamps.forEach(l => {
      const e = document.createElement('div'); e.className = 'card lamp';
      e.innerHTML = `<div class="top"><span class="bulb">${I.bulb}</span><button class="switch" role="switch"></button></div><button class="open"><span class="name"></span><span class="dim"></span></button><div></div>`;
      const sw = e.querySelector('.switch'), sl = slider(e.lastChild, { label: 'Fényerő, ' + label(l), text: v => v + '%', set: v => user(l, { bri: v }) });
      e.querySelector('.open').onclick = () => hasBle && !l.usable && !l.net && stuck(l) ? repick(l) : openLamp(l); sw.onclick = () => user(l, { on: !l.view.on }); sw.setAttribute('aria-label', label(l));
      cards[l.id] = { e, sw, sl, n: e.querySelector('.name'), s: e.querySelector('.dim') }; $('#list').append(e);
    });
    if (lamps.length) { const b = document.createElement('button'); b.className = 'tile'; b.id = 'add'; b.innerHTML = I.plus + 'Új lámpa'; b.onclick = add; $('#list').append(b); }
  }
  function sync() { // csak a változó részeket frissíti, húzás közben sem rajzol újra
    if (tab === 'home') {
      const on = lamps.filter(l => l.view.on).length, ok = lamps.filter(l => l.usable).length; if ($('#sub')) $('#sub').textContent = lamps.length ? `${on} világít${ok < lamps.length ? `, ${lamps.length - ok} nincs kapcsolatban` : ''}` : '';
      const j = $('#join'), m = missing().length; if (j) { j.hidden = !m; j.querySelector('.name').textContent = m + (wantBle ? ' lámpa Bluetooth-ra vár' : ' lámpa nincs csatlakoztatva'); j.querySelector('.btn').textContent = joining ? 'Válaszd ki a listából…' : m === 1 ? 'Csatlakoztatás' : 'Összes csatlakoztatása'; j.querySelector('.btn').disabled = joining; }
      lamps.forEach(l => { const c = cards[l.id]; if (!c) return; const v = l.view, col = css(colorOf(v)); c.e.classList.toggle('lit', v.on); c.e.classList.toggle('away', !l.usable); c.e.classList.toggle('blind', !v.known); c.e.style.setProperty('--glow', col); c.n.textContent = label(l); const s = status(l); if (c.st !== s) c.s.innerHTML = c.st = s; c.sw.setAttribute('aria-checked', v.on); c.sl.show(v.bri, col); });
    }
    if (tab === 'timers' && !sheet) { const k = JSON.stringify(lamps.map(l => [l.slots, l.jobs.length, l.state])); if (k !== timerKey) { timerKey = k; timerList(); } }
    document.querySelectorAll('[data-s]').forEach(e => e.classList.toggle('active', e.dataset.s === active));
    if (sheet && sheet.sync) sheet.sync();
  }
  function scenes(p) {
    p.innerHTML = head('Hangulatok', 'Koppints rá, és azonnal beáll') + `<div class="grid">${store.scenes.map(s => `<div class="scene" data-s="${s.id}"><button class="go"><i class="${s.kind}" style="background:${paint(s)}"></i><div class="txt"><div class="name">${esc(s.name)}</div><div class="dim">${s.kind === 'flow' ? 'Mozgó színek' : 'Álló fény'}</div></div></button><button class="more" aria-label="${esc(s.name)} szerkesztése">${I.pen}</button></div>`).join('')}</div>
      <button class="btn" id="snap">Mostani fények mentése</button><button class="btn alt" id="newflow">Új mozgó hangulat</button>`;
    p.querySelectorAll('.scene').forEach(e => { const s = store.scenes.find(x => x.id === e.dataset.s); e.querySelector('.go').onclick = () => run(s); e.querySelector('.more').onclick = () => editScene(s); });
    $('#snap').onclick = () => {
      const k = lamps.filter(l => l.view.known); if (!k.length) return toast('Nincs olyan lámpa, aminek ismerem az állapotát.');
      if (k.length < lamps.length) toast('Csak az elérhető lámpák kerülnek bele.');
      editScene({ name: '', kind: 'still', lamps: Object.fromEntries(k.map(l => { const v = l.view; return [l.id, v.on ? { on: true, bri: v.bri, ...(v.k ? { k: v.k } : { rgb: colorOf(v) }) } : { on: false }]; })) });
    };
    $('#newflow').onclick = () => editScene({ name: '', kind: 'flow', colors: [[255, 90, 0], [255, 0, 90]], bri: 60, sec: 6, lag: 2 });
  }

  // --- lapok ---
  function openSheet(title, body, o = {}) {
    sheet = o; const e = $('#sheet'); e.innerHTML = `<header><div><h1>${esc(title)}</h1></div><button class="round" id="close" aria-label="Bezárás">${I.x}</button></header>${body}`; e.setAttribute('aria-label', title); e.scrollTop = 0;
    document.body.classList.add('open'); $('#close').onclick = closeSheet; return e;
  }
  function closeSheet() { const s = sheet; sheet = null; document.body.classList.remove('open'); if (document.activeElement) document.activeElement.blur(); if (s && s.closed) s.closed(); render(); }
  $('#shade').onclick = closeSheet; addEventListener('keydown', e => { if (e.key === 'Escape' && sheet) closeSheet(); });

  function settings() {
    openSheet('Beállítások', `<label>Wifi</label><p class="dim">Kulcsot a Govee appban kérhetsz: profil, beállítások, „Apply for API Key”. E-mailben jön meg. Csak ezen a telefonon tárolom, és csak a Govee-nak küldöm el.</p>
      <input type="password" id="key" placeholder="${cloud ? 'Kulcs elmentve. Csere: írd be az újat' : 'Govee API-kulcs'}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Govee API-kulcs"><button class="btn" id="ks">${cloud ? 'Lámpák újraolvasása' : 'Lámpák beolvasása'}</button><p class="dim" id="ki" role="status" style="margin-top:8px"></p>${cloud ? '<button class="btn del" id="kd" style="margin-top:0">Kulcs törlése</button>' : ''}
      <label>Megjelenés</label><div class="seg">${[['auto', 'Automatikus'], ['vilagos', 'Világos'], ['sotet', 'Sötét']].map(([k, n]) => `<button data-k="${k}">${n}</button>`).join('')}</div>
      <label>Kapcsolati napló</label><div id="log">${esc(logs.slice().reverse().join('\n')) || 'Még üres.'}</div><button class="btn alt" id="cp">Napló másolása</button><p class="dim" style="margin-top:14px">Verzió: ${VERSION}</p>`);
    const show = () => document.querySelectorAll('[data-k]').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === (localStorage.getItem('lampak-mod') || 'auto'))); show();
    document.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { localStorage.setItem('lampak-mod', b.dataset.k); setTheme(); show(); });
    $('#ks').onclick = async () => {
      const k = $('#key').value.trim(), info = $('#ki'), b = $('#ks'); if (!k && !cloud) { $('#key').focus(); info.textContent = 'Előbb írd be a kulcsot.'; return; }
      b.disabled = true; info.textContent = 'Lámpák keresése a fiókodban…';
      try {
        const c = k ? new Cloud(k, demo ? { fetch: window.simCloud = window.simCloud || SimCloud() } : {}) : cloud, r = await loadCloud(c);
        if (k) localStorage.setItem(KEYNAME, k); setKey(c.key); log(`wifi: ${r.n} lámpa a fiókban, ${r.added} új`);
        if (!r.n) { info.textContent = 'A kulcs jó, de a Govee ezen a fiókon nem ad vezérelhető lámpát.'; b.disabled = false; return; }
        closeSheet(); toast(`${r.n} lámpa megy wifin.`);
      } catch (e) { log(`wifi beállítás: ${e.kind || ''} ${e.message}`); b.disabled = false; info.textContent = e.kind === 'kulcs' ? 'A Govee nem fogadta el ezt a kulcsot. Másold be újra, szóköz nélkül.' : 'Nem sikerült: ' + (WHY[e.kind] || 'ismeretlen hiba') + '.'; }
    };
    if ($('#kd')) $('#kd').onclick = () => { if (!confirm('Törlöd a kulcsot erről a telefonról? A lámpák a listában maradnak.')) return; localStorage.removeItem(KEYNAME); setKey(null); closeSheet(); };
    $('#cp').onclick = async () => { try { await navigator.clipboard.writeText('Lámpák ' + VERSION + '\n' + navigator.userAgent + '\n' + logs.join('\n')); toast('Kimásolva.'); } catch (e) { toast('Nem sikerült. Jelöld ki kézzel a szöveget.'); } };
  }
  function openLamp(l, fresh) {
    const e = openSheet(fresh ? 'Hogy hívjuk?' : label(l), `<p class="dim" id="st"></p><div class="rename">${I.pen}<input type="text" id="nm" maxlength="24" aria-label="A lámpa neve" enterkeyhint="done"></div>${fresh ? `<div class="ideas">${['Nappali', 'Hálószoba', 'Íróasztal', 'Állólámpa', 'Konyha'].map(n => `<button class="pick">${n}</button>`).join('')}</div>` : ''}<div id="pk"></div>${lamps.length > 1 ? '<button class="btn alt" id="copy">Ugyanez az összes lámpára</button>' : ''}<p class="dim" style="margin-top:14px;text-align:center">${esc(l.info.name)}${l.net ? ' · wifi' : ''}</p>${hasBle && l.net && l.state !== 'ready' ? '<button class="btn alt" id="bt">Csatlakozás Bluetooth-on is</button>' : ''}<button class="btn del" id="rm">Lámpa eltávolítása</button>`);
    const show = picker($('#pk'), () => l.view, p => user(l, p)); sheet.sync = () => { const s = status(l); if ($('#st').dataset.v !== s) { $('#st').innerHTML = s; $('#st').dataset.v = s; } show(); }; sheet.sync();
    const nm = $('#nm'), named = n => { n = n.trim(); if (n) { l.info.label = n; save(); e.querySelector('h1').textContent = n; } }; nm.value = label(l);
    nm.oninput = () => named(nm.value); nm.onblur = () => { nm.value = label(l); }; nm.onkeydown = ev => { if (ev.key === 'Enter') nm.blur(); };
    e.querySelectorAll('.ideas button').forEach(b => b.onclick = () => { nm.value = b.textContent; named(nm.value); });
    if ($('#bt')) $('#bt').onclick = () => { closeSheet(); repick(l); };
    if ($('#copy')) $('#copy').onclick = () => { const v = l.view; stopFlow(); active = null; lamps.forEach(x => { if (x !== l) x.set({ on: true, bri: v.bri, ...(v.k ? { k: v.k } : { rgb: colorOf(v) }) }); }); toast('Átvitte a többi lámpa is.'); };
    $('#rm').onclick = () => { if (!confirm(`Eltávolítod: ${label(l)}? A lámpa saját időzítései megmaradnak benne.`)) return; l.close(); lamps = lamps.filter(x => x !== l); store.lamps = store.lamps.filter(x => x.id !== l.id); save(); closeSheet(); };
  }

  function editScene(src) {
    const s = JSON.parse(JSON.stringify(src)); s.kind = s.kind || 'still'; let sel = null;
    if (s.all) { s.lamps = Object.fromEntries(lamps.map(l => [l.id, (s.lamps && s.lamps[l.id]) || { on: true, ...s.all }])); }
    const isNew = !s.id, flowing = s.kind === 'flow';
    openSheet(isNew ? 'Új hangulat' : 'Hangulat szerkesztése', `<label>Név</label><input type="text" id="nm" maxlength="24" placeholder="Például: Filmezés"><div id="ed"></div><div class="two"><button class="btn alt" id="try">Kipróbálom</button><button class="btn" id="ok">Mentés</button></div>${isNew ? '' : '<button class="btn del" id="rm">Hangulat törlése</button>'}`);
    $('#nm').value = s.name; $('#nm').oninput = () => { s.name = $('#nm').value; }; const ed = $('#ed');
    function drawFlow() {
      ed.innerHTML = `<label>Színek sorrendben (koppints rá a módosításhoz)</label><div class="dots" style="justify-content:flex-start;margin-top:0">${s.colors.map((c, i) => `<button class="dot ${i === sel ? 'sel' : ''}" data-i="${i}" style="background:${css(c)}" aria-label="${i + 1}. szín"></button>`).join('')}${s.colors.length < 8 ? '<button class="dot add" aria-label="Új szín">+</button>' : ''}</div><div id="pk"></div>${sel !== null && s.colors.length > 2 ? '<button class="btn del" id="dc">Szín törlése</button>' : ''}
        <label>Egy színváltás ideje</label><div id="sec"></div><label>Fényerő</label><div id="bri"></div><label>Csúsztatás: ennyivel később követi minden lámpa az előzőt</label><div id="lag"></div><p class="dim" style="margin-top:12px">A mozgó hangulat addig fut, amíg az app nyitva van. Utána a lámpa az utolsó színen marad.</p>`;
      ed.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { sel = sel === +b.dataset.i ? null : +b.dataset.i; drawFlow(); });
      const a = ed.querySelector('.add'); if (a) a.onclick = () => { s.colors.push([255, 255, 255]); sel = s.colors.length - 1; drawFlow(); };
      if (sel !== null) picker($('#pk'), () => ({ rgb: s.colors[sel] }), p => { s.colors[sel] = p.rgb; ed.querySelector('.dot.sel').style.background = css(p.rgb); }, true);
      if ($('#dc')) $('#dc').onclick = () => { s.colors.splice(sel, 1); sel = null; drawFlow(); };
      slider($('#sec'), { label: 'Színváltás ideje', range: [2, 60], text: v => v + ' mp', set: v => { s.sec = v; } }).show(s.sec); slider($('#bri'), { label: 'Fényerő', text: v => v + '%', set: v => { s.bri = v; } }).show(s.bri);
      if (s.lag === undefined) s.lag = s.shift ? s.sec : 0; delete s.shift;
      slider($('#lag'), { label: 'Csúsztatás lámpánként', range: [0, 40], text: v => v ? String(v / 2).replace('.', ',') + ' mp' : 'Együtt', set: v => { s.lag = v / 2; } }).show(Math.min(40, Math.round(s.lag * 2)));
    }
    function drawStill() {
      s.lamps = s.lamps || {}; ed.innerHTML = '<label>Lámpák (koppints rá a szín és a fényerő állításához)</label>';
      lamps.forEach(l => {
        const t = s.lamps[l.id], e = document.createElement('div'); e.className = 'card'; e.style.background = 'var(--bg)'; e.style.boxShadow = 'none';
        const txt = () => { const t = s.lamps[l.id]; return !t ? 'Nem nyúl hozzá' : t.on === false ? 'Kikapcsolja' : `${t.bri}%, ${t.k ? t.k + ' K' : 'szín'}`; }, bg = () => { const t = s.lamps[l.id]; return !t || t.on === false ? 'var(--off)' : css(t.k ? C.kelvinRgb(t.k) : t.rgb); };
        e.innerHTML = `<button class="row" style="width:100%"><span class="dot" style="background:${bg()}"></span><span class="grow"><span class="name" style="display:block">${esc(label(l))}</span><span class="dim">${txt()}</span></span></button>`;
        e.firstChild.onclick = () => { sel = sel === l.id ? null : l.id; drawStill(); };
        if (sel === l.id) {
          e.insertAdjacentHTML('beforeend', `<div class="seg" style="background:var(--card)">${[['on', 'Világít'], ['off', 'Kikapcsol'], ['', 'Kihagy']].map(([v, n]) => `<button data-v="${v}" aria-pressed="${(t ? t.on === false ? 'off' : 'on' : '') === v}">${n}</button>`).join('')}</div>`);
          e.querySelectorAll('.seg [data-v]').forEach(b => b.onclick = () => { const v = b.dataset.v; if (v === 'on') s.lamps[l.id] = { bri: 60, k: 2700, ...(t || {}), on: true }; else if (v) s.lamps[l.id] = { on: false }; else delete s.lamps[l.id]; delete s.all; drawStill(); });
          if (t && t.on !== false) { const d = document.createElement('div'); e.append(d); const sh = picker(d, () => s.lamps[l.id], p => { const x = s.lamps[l.id]; if (p.rgb) { x.rgb = p.rgb; delete x.k; } if (p.k) { x.k = p.k; delete x.rgb; } if (p.bri) x.bri = p.bri; delete s.all; e.querySelector('.row .dim').textContent = txt(); e.querySelector('.row .dot').style.background = bg(); sh(); user(l, p); }); }
        }
        ed.append(e);
      });
      if (!lamps.length) ed.innerHTML += '<p class="dim">Előbb adj hozzá lámpát, akkor állítható.</p>';
    }
    flowing ? drawFlow() : drawStill();
    $('#try').onclick = () => run({ ...s, id: s.id || 'proba' });
    $('#ok').onclick = () => {
      s.name = $('#nm').value.trim(); if (!s.name) { $('#nm').focus(); return toast('Adj neki nevet.'); }
      if (s.all) delete s.lamps; else if (!flowing && !Object.keys(s.lamps).length) return toast('Legalább egy lámpát állíts be.');
      if (isNew) { s.id = 's' + Date.now(); store.scenes.unshift(s); } else store.scenes[store.scenes.findIndex(x => x.id === s.id)] = s;
      save(); closeSheet(); toast('Elmentve: ' + s.name);
    };
    if ($('#rm')) $('#rm').onclick = () => { if (!confirm(`Törlöd: ${s.name}?`)) return; if (active === s.id) { stopFlow(); active = null; } store.scenes = store.scenes.filter(x => x.id !== s.id); save(); closeSheet(); };
  }

  // --- időzítés: maguk a lámpák tárolják, az app csak kiolvassa és írja ---
  const DAY = ['H', 'K', 'Sze', 'Cs', 'P', 'Szo', 'V']; let timerKey = '';
  const two = n => String(n).padStart(2, '0'), days = d => !d ? 'Egyszer' : d === 127 ? 'Minden nap' : d === 31 ? 'Hétköznap' : d === 96 ? 'Hétvégén' : DAY.filter((_, i) => d >> i & 1).join(', ');
  function groups() {
    const g = {}; lamps.forEach(l => (l.slots || []).forEach((t, i) => { if (!t) return; const k = [t.h, t.m, t.days, t.on, t.enabled].join(); (g[k] = g[k] || { t, at: [] }).at.push({ l, i }); }));
    return Object.values(g).sort((a, b) => a.t.h * 60 + a.t.m - b.t.h * 60 - b.t.m);
  }
  function timers(p) { p.innerHTML = head('Időzítés', 'A lámpák tárolják, telefon nélkül is működik', `<button class="round" id="addt" aria-label="Új időzítés">${I.plus}</button>`) + '<div id="tl"></div>'; $('#addt').onclick = () => editTimer(null); timerKey = ''; }
  function timerList() {
    const b = $('#tl'); if (!b) return; const g = groups(), away = lamps.filter(l => !l.slots); b.innerHTML = '';
    if (!lamps.length) { b.innerHTML = '<div class="card empty"><h2>Még nincs lámpa</h2><p class="dim">Az időzítéshez előbb adj hozzá egyet a Lámpák oldalon.</p></div>'; return; }
    g.forEach(x => {
      const e = document.createElement('div'); e.className = 'card'; const busy = x.at.some(a => a.l.jobs.some(j => j.i === a.i));
      e.innerHTML = `<div class="row"><button class="grow ${x.t.enabled ? '' : 'idle'}"><span class="time">${two(x.t.h)}:${two(x.t.m)}</span><span class="name" style="display:block">${x.t.on ? 'Bekapcsol' : 'Kikapcsol'}</span><span class="dim">${days(x.t.days)} · ${x.at.map(a => esc(label(a.l))).join(', ')}${busy ? ' · <span class="warn">még nem ért oda</span>' : ''}</span></button><button class="switch" role="switch" aria-label="Időzítés ${two(x.t.h)}:${two(x.t.m)}" aria-checked="${x.t.enabled}"></button></div>`;
      e.querySelector('.grow').onclick = () => editTimer(x); e.querySelector('.switch').onclick = () => x.at.forEach(a => a.l.setTimer(a.i, { ...x.t, enabled: !x.t.enabled })); b.append(e);
    });
    if (!g.length && away.length < lamps.length) b.innerHTML = '<div class="card empty"><h2>Nincs időzítés</h2><p class="dim">A lámpa a beállított időben magától kapcsol, a legutóbbi színével és fényerejével.</p></div>';
    if (g.length) b.insertAdjacentHTML('beforeend', '<p class="dim" style="margin-bottom:10px">A lámpa a saját óráját követi. Ha áram nélkül volt, vagy óraátállítás történt, nyisd meg egyszer a Govee appban, az állítja be az óráját.</p>');
    if (away.length) b.insertAdjacentHTML('beforeend', `<p class="dim">Az időzítést a lámpák Bluetooth-on adják át. Még nem tudom, mi van ezekben: ${away.map(l => esc(label(l))).join(', ')}.</p>${hasBle && away.some(stuck) ? '<button class="btn alt" id="tj">Csatlakoztatás Bluetooth-on</button>' : ''}`);
    if ($('#tj')) $('#tj').onclick = () => { wantBle = true; connectAll(); };
  }
  function editTimer(g) {
    const t = g ? { ...g.t } : { enabled: true, on: true, h: 7, m: 0, days: 31 }, on = new Set(g ? g.at.map(a => a.l.id) : lamps.filter(l => l.slots).map(l => l.id));
    if (!lamps.some(l => l.slots)) return toast(hasBle ? 'Az időzítés beállításához előbb Bluetooth-on kell csatlakozni.' : 'Az időzítést Bluetooth-on lehet beállítani, ezt iPhone-on a Bluefyban nyisd meg.');
    openSheet(g ? 'Időzítés szerkesztése' : 'Új időzítés', `<div class="seg"><button data-v="1">Bekapcsol</button><button data-v="">Kikapcsol</button></div><label>Időpont</label><input type="time" id="tm" value="${two(t.h)}:${two(t.m)}"><label>Napok (ha egyik sem, akkor egyszer)</label><div class="days">${DAY.map((d, i) => `<button data-d="${i}">${d}</button>`).join('')}</div><label>Lámpák</label><div>${lamps.filter(l => l.slots).map(l => `<button class="pick" data-l="${esc(l.id)}">${esc(label(l))}</button>`).join('')}</div><button class="btn" id="ok">Mentés</button>${g ? '<button class="btn del" id="rm">Időzítés törlése</button>' : ''}`);
    const show = () => { document.querySelectorAll('#sheet .seg button').forEach(b => b.setAttribute('aria-pressed', !!b.dataset.v === t.on)); document.querySelectorAll('[data-d]').forEach(b => b.setAttribute('aria-pressed', !!(t.days >> b.dataset.d & 1))); document.querySelectorAll('[data-l]').forEach(b => b.setAttribute('aria-pressed', on.has(b.dataset.l))); }; show();
    document.querySelectorAll('#sheet .seg button').forEach(b => b.onclick = () => { t.on = !!b.dataset.v; show(); }); document.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { t.days ^= 1 << b.dataset.d; show(); });
    document.querySelectorAll('[data-l]').forEach(b => b.onclick = () => { const i = b.dataset.l; on.has(i) ? on.delete(i) : on.add(i); show(); });
    const old = l => g && g.at.find(a => a.l === l);
    $('#ok').onclick = () => {
      const v = /^(\d\d):(\d\d)/.exec($('#tm').value); if (!v) return toast('Adj meg egy időpontot.'); if (!on.size) return toast('Válassz legalább egy lámpát.'); t.h = +v[1]; t.m = +v[2]; if (!g) t.enabled = true;
      const plan = lamps.filter(l => l.slots && on.has(l.id)).map(l => ({ l, i: old(l) ? old(l).i : l.slots.indexOf(null) })), full = plan.find(x => x.i < 0);
      if (full) return toast(`${label(full.l)}: mind a 4 hely foglalt, törölj egyet.`);
      if (g) g.at.forEach(a => { if (!on.has(a.l.id)) a.l.setTimer(a.i, null); }); plan.forEach(x => x.l.setTimer(x.i, { ...t })); closeSheet();
    };
    if ($('#rm')) $('#rm').onclick = () => { g.at.forEach(a => a.l.setTimer(a.i, null)); closeSheet(); };
  }

  // --- indulás; háttérben elengedi a lámpákat, hogy más (Govee app, TV-s film) is elérje őket ---
  store.lamps.forEach(make); { const k = localStorage.getItem(KEYNAME); if (k) setKey(k); } render(); lamps.forEach(l => l.open());
  log('--- megnyitva, ' + VERSION);
  let away, last = Date.now();
  const wake = why => { clearTimeout(away); if (document.hidden) return; log('visszatérés: ' + why); lamps.forEach(l => { if (!needPick.has(l.id)) l.wake(); else if (l.net) l.net.refresh(); }); };
  document.addEventListener('visibilitychange', () => {
    clearTimeout(away); if (!document.hidden) return wake('előtér'); log('háttérbe került');
    away = setTimeout(() => { if (document.hidden && !flow) lamps.forEach(l => { if (!l.pending && !l.jobs.length) l.close(); }); }, 5000);
  });
  addEventListener('pageshow', e => { if (e.persisted) wake('oldal vissza'); });
  addEventListener('pagehide', () => { if (link.release) link.release(); });
  // az iPhone jelzés nélkül is megállíthatja az oldalt: ha kimaradt idő, vagy tétlen lámpa maradt, magától újraéled
  setInterval(() => { const gap = Date.now() - last; last = Date.now(); if (document.hidden) return; if (gap > 8000) wake('szünet, ' + Math.round(gap / 1000) + ' mp'); else lamps.forEach(l => { if (l.state === 'idle' && !needPick.has(l.id)) l.open(); }); }, 2000);
  setInterval(() => { if (!document.hidden) lamps.forEach(l => { if (l.net && l.state !== 'ready' && l.net.state !== 'kulcs') l.net.refresh(); }); }, 30000); // máshol történt változások
  window.App = { lamps: () => lamps, link, store: () => store, VERSION };
})();
