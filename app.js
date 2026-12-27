// Felület. A lámpák állapota mindig a Core.Lamp.view-ból jön, itt semmi nem tárolja külön.
(function () {
  'use strict';
  const VERSION = '0.8.1', KEY = 'lampak-v1', $ = s => document.querySelector(s), C = Core;
  const demo = location.search.includes('demo'), hasBle = demo || !!navigator.bluetooth;
  const link = demo ? Sim({ forget: location.search.includes('ujra') }) : hasBle ? WebBle() : { on() {}, async send(op) { if (op === 'pick') throw new Error('nincs Bluetooth'); } }; // Safariban csak a wifi megy
  const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const I = {
    bulb: icon('<path d="M9 18h6M10 21h4M8.5 15c-1.6-1.2-2.8-3-2.8-5.300a6.300 6.300 0 0 1 12.600 0c0 2.300-1.200 4.100-2.800 5.300z"/>'), power: icon('<path d="M12 3v9M6.500 6.500a8 8 0 1 0 11 0"/>'), plus: icon('<path d="M12 5v14M5 12h14"/>'),
    scene: icon('<circle cx="9" cy="9" r="5.500"/><circle cx="15" cy="15" r="5.500"/>'), clock: icon('<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3 2"/>'), gear: icon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.200"/><circle cx="9" cy="17" r="2.200"/>'), pen: icon('<path d="M4 20l1-4L16.500 4.500a2.100 2.100 0 0 1 3 3L8 19z"/>'), link: icon('<path d="M7 7l10 10-5 4V3l5 4L7 17"/>'), wifi: icon('<path d="M3 9.500a13 13 0 0 1 18 0M6.200 13a8.500 8.500 0 0 1 11.600 0M9.300 16.300a4 4 0 0 1 5.400 0"/><circle cx="12" cy="19.300" r=".6"/>'), group: icon('<rect x="3.500" y="3.500" width="7" height="7" rx="2"/><rect x="13.500" y="3.500" width="7" height="7" rx="2"/><rect x="3.500" y="13.500" width="7" height="7" rx="2"/><rect x="13.500" y="13.500" width="7" height="7" rx="2"/>'), x: icon('<path d="M6 6l12 12M18 6L6 18"/>')
  };
  const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), css = c => `rgb(${c.join()})`;
  const START = [
    { id: 'd1', name: 'Meleg este', kind: 'still', all: { bri: 45, k: 2700 } }, { id: 'd2', name: 'Nappali fény', kind: 'still', all: { bri: 100, k: 5000 } },
    { id: 'd3', name: 'Éjjeli fény', kind: 'still', all: { bri: 3, rgb: [255, 90, 10] } }, { id: 'd4', name: 'Naplemente', kind: 'flow', colors: [[255, 80, 10], [255, 20, 60], [150, 20, 160], [255, 130, 20]], bri: 60, sec: 8, lag: 3 }
  ];
  let store = { lamps: [], scenes: START, groups: [] };
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.lamps) && Array.isArray(s.scenes)) store = s; } catch (e) { }
  store.groups = store.groups || [];
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { toast('Nem sikerült elmenteni.'); } };

  let lamps = [], tab = 'home', active = null, flow = null, drift = null, sheet = null; const needPick = new Set();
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
  const KEYNAME = 'govee-kulcs' + (demo ? '-proba' : ''); let cloud = null, wantBle = null, keyBad = false;
  const WHY = { kulcs: 'a Govee nem fogadta el a kulcsot', sok: 'túl sok kérés, várj egy percet', nap: 'elfogyott a Govee napi kerete. Bluetooth-on és a Govee appban továbbra is megy', nincs: 'nem érhető el wifin. Van alatta áram?', halozat: 'nincs internetkapcsolat', hiba: 'a Govee hibát jelzett' };
  function attach(l) { if (cloud && l.info.cloud) { l.net = new Net(cloud, l.info.cloud, () => sync(), e => { log(`${label(l)}: wifi, ${e.kind} ${e.message}`); if (e.kind === 'kulcs') { if (keyBad) return; keyBad = true; toast('A Govee nem fogadta el a kulcsot. Nézd meg a Beállításokban.'); } else toast(`${label(l)}: ${WHY[e.kind]}`); }); l.net.refresh(); } else l.net = null; }
  // a Govee napi keretének számlálója: ennek az eszköznek a mai kérései
  const COUNT = 'govee-szamlalo' + (demo ? '-proba' : ''), tally = { day: '', n: 0, get() { const d = new Date().toISOString().slice(0, 10); if (this.day !== d) { let o = null; try { o = JSON.parse(localStorage.getItem(COUNT)); } catch (e) { } this.day = d; this.n = o && o.day === d ? +o.n || 0 : 0; } return this.n; }, add() { this.n = this.get() + 1; if (this.n % 5 === 0) try { localStorage.setItem(COUNT, JSON.stringify({ day: this.day, n: this.n })); } catch (e) { } } };
  const mkCloud = k => new Cloud(k, { tally, ...(demo ? { fetch: window.simCloud = window.simCloud || SimCloud() } : {}) });
  function setKey(k) { keyBad = false; stopFlow(); cloud = k ? mkCloud(k) : null; lamps.forEach(attach); }
  // beolvassa a fiók lámpáit, a már ismertekhez hozzápárosítja, a többit felveszi
  async function loadCloud(c) {
    const list = await c.lights(); let added = 0;
    list.forEach(d => {
      const free = lamps.filter(l => !l.info.cloud && C.modelOf(l.info.name) === d.sku);
      let l = lamps.find(l => l.info.cloud && l.info.cloud.device === d.device) || free.find(l => sameLamp(l.info.name, d)) || (free.length === 1 && list.filter(x => x.sku === d.sku).length === 1 ? free[0] : null);
      if (!l) { l = make({ id: 'w:' + d.device, name: d.sku, label: d.name }); store.lamps.push(l.info); added++; }
      l.info.cloud = { sku: d.sku, device: d.device }; if (/^H[0-9A-F]{4}( \d+)?$/.test(l.info.label || '')) l.info.label = d.name;
    });
    // ami Bluetooth-on már megvolt, de nem lett párja: a nevek kellenek a hibakereséshez
    lamps.filter(l => l.bid && !l.info.cloud).forEach(l => log(`nincs wifis párja: ${l.info.name}; a fiókban ilyen típus: ${list.filter(d => d.sku === C.modelOf(l.info.name)).map(d => `${d.name} …${d.device.replace(/:/g, '').slice(-4)}`).join(', ') || 'egy sincs'}`));
    save(); return { n: list.length, added };
  }
  // a Bluetooth-listából választott lámpa: meglévő, vagy egy eddig csak wifis lámpa párja
  function adopt(d) {
    let l = lamps.find(l => l.bid === d.id); if (l) return l;
    l = lamps.find(l => l.info.name === d.name && stuck(l)); if (l) { l.info.ble = d.id; save(); return l; } // más eszközről áthozott lista: ott más volt az azonosítója
    const free = lamps.filter(l => !l.bid && l.info.cloud && l.info.cloud.sku === C.modelOf(d.name)); l = free.find(l => sameLamp(d.name, l.info.cloud)) || (free.length === 1 ? free[0] : null);
    if (l) { l.info.ble = d.id; l.info.name = d.name; save(); } return l;
  }
  // a felhasználó maga mondja meg, hogy a választott Bluetooth-os lámpa ez a wifis; ha volt külön kártyája, beleolvad
  function pair(l, d) {
    const x = lamps.find(x => x.bid === d.id || x.info.name === d.name);
    if (l.bid || !l.info.cloud || (x && (x === l || x.info.cloud)) || l.info.cloud.sku !== C.modelOf(d.name)) return null;
    if (!confirm(`Ez a lámpa: ${d.name}\n\nBiztosan ez itt: ${label(l)}? A neve alapján nem tudom ellenőrizni.`)) return false;
    if (x) {
      x.close(); needPick.delete(x.id); lamps = lamps.filter(y => y !== x); store.lamps = store.lamps.filter(i => i.id !== x.id);
      const move = m => { if (m && m[x.id]) { if (!m[l.id]) m[l.id] = m[x.id]; delete m[x.id]; } }; store.scenes.forEach(s => { move(s.lamps); move(s.tracks); });
      store.groups.forEach(g => { g.lamps = [...new Set(g.lamps.map(i => i === x.id ? l.id : i))]; });
    }
    l.info.ble = d.id; l.info.name = d.name; save(); log(`kézzel párosítva: ${label(l)} = ${d.name}`); render(); return l;
  }
  function reopen(l) { needPick.delete(l.id); l.close(); l.fails = 0; l.open(); }
  async function pick(m) { try { return await link.send('pick', m); } catch (e) { log('kiválasztás hibája: ' + (e && e.message)); toast('A Bluetooth nem érhető el. Kapcsold be, és engedélyezd a böngészőnek.'); return null; } }
  async function repick(l) {
    const d = await pick({ name: l.info.name, have: [] }); if (!d) return sync(); let x = lamps.some(x => x !== l && x.info.cloud && !x.bid && sameLamp(d.name, x.info.cloud)) || (l.info.cloud && sameLamp(d.name, l.info.cloud)) ? null : pair(l, d); if (x === false) return sync(); x = x || adopt(d); // akkor is jó, ha egy másik saját lámpát választott
    if (!x) return toast('Ez nem az a lámpa. Új lámpát a + gombbal adhatsz hozzá.');
    reopen(x); sync();
  }
  // egymás után kéri be az összes hiányzó lámpát; ha a böngésző közben új koppintást kér, a gomb onnan folytatja
  // wifi mellett a Bluetooth csak akkor kell, ha mozgó hangulat vagy időzítés kérte
  const missing = () => hasBle ? lamps.filter(l => stuck(l) && ((wantBle && wantBle.has(l.id)) || !(l.net && l.net.state !== 'kulcs'))) : []; let joining = false;
  async function connectAll() {
    if (joining) return; joining = true; const todo = missing(), n = todo.length; let i = 0;
    for (const l of todo) {
      i++; if (!stuck(l)) continue; toast(`${i}/${n}: válaszd ki ezt: ${label(l)}`); let d;
      try { d = await link.send('pick', { name: l.bid ? l.info.name : null, exact: !!l.bid, sku: C.modelOf(l.info.name), have: lamps.filter(x => x.bid && !stuck(x)).map(x => x.bid) }); } catch (e) { log('összes csatlakoztatása megállt: ' + (e && e.name)); break; }
      if (!d) { if (i < n) toast('Megállítva. A gombbal bármikor folytathatod.'); break; }
      const x = adopt(d); if (x) reopen(x); else toast('Ez a lámpa nincs a listádban, kihagytam.'); sync();
    }
    joining = false; if (!missing().length) wantBle = null; sync(); if (!missing().length) toast('Kész, mindegyik csatlakozik.');
  }
  async function add() {
    if (!hasBle) return settings();
    const d = await pick({ have: lamps.map(l => l.bid) }); if (!d) return; const old = adopt(d);
    if (old) { reopen(old); return toast('Ez a lámpa már a listában van, csatlakoztatom.'); }
    const same = lamps.filter(l => C.modelOf(l.info.name) === C.modelOf(d.name)).length, info = { id: d.id, name: d.name, label: C.modelOf(d.name) + (same ? ' ' + (same + 1) : '') };
    store.lamps.push(info); save(); make(info).open(); render(); openLamp(byId(d.id), true);
  }
  function stopFlow() { if (flow) clearInterval(flow); flow = null; if (drift) drift.stop(); drift = null; }
  function run(s) {
    stopFlow(); active = s.id; s = C.expand(s, store.groups);
    if (!lamps.length) return toast('Előbb adj hozzá egy lámpát.');
    if (s.kind === 'fx') {
      const all = lamps.filter((l, n) => C.target(s, l.id, n)), can = all.filter(l => l.net && l.net.state !== 'kulcs' && s.fx.by[l.info.cloud.sku]);
      if (!can.length) { active = null; sync(); return toast(!cloud ? 'Az effektekhez wifi kell. Add meg a Govee-kulcsot a Beállításokban.' : 'Ezt az effektet egyik kiválasztott lámpa sem tudja.'); }
      can.forEach(l => l.set(C.target(s, l.id, 0))); if (can.length < all.length) toast(`Kimaradt, mert nem tudja: ${all.filter(l => !can.includes(l)).map(label).join(', ')}`); return sync();
    }
    lamps.forEach((l, n) => { const t = C.target(s, l.id, n); if (t) l.set(t); });
    if (s.kind === 'flow') {
      const moves = lamps.map((l, n) => ({ l, track: C.trackOf(s, l.id, n) })).filter(x => x.track && x.track.colors.length > 1), byWifi = l => l.net && l.net.state !== 'kulcs', far = moves.filter(x => x.l.state !== 'ready' && !byWifi(x.l));
      if (far.length) { wantBle = new Set(far.map(x => x.l.id)); toast(hasBle ? 'Van lámpa, ami nincs csatlakoztatva. Koppints a csatlakoztatás gombra.' : 'Van lámpa, ami nem megy wifin, az az első színen marad. Add meg a Govee-kulcsot, vagy használd Bluetooth-on.'); if (hasBle && tab !== 'home') { tab = 'home'; render(); } }
      const air = moves.filter(x => byWifi(x.l)).map(x => ({ net: x.l.net, track: x.track, skip: () => x.l.state === 'ready' }));
      if (air.length) {
        const d = drift = new Drift(cloud, air, { slowed: ms => log('Govee lassítást kért, új ütem: ' + ms + ' ms'), stopped: () => { log('wifis mozgás leállt: napi keret'); toast('Mára elfogyott vagy fogyóban van a Govee kerete, ezért wifin leállítottam a mozgást.'); } });
        if (!far.length && d.scale > 1.05) toast('Wifin lassabban úszik: a Govee korlátozza, milyen sűrűn válthat színt.');
      }
      // Bluetooth-on folyamatos; ha wifis lámpa is van, azok idejéhez igazodik, hogy együtt haladjanak
      const t0 = Date.now(), mine = drift; flow = setInterval(() => moves.forEach(({ l, track }) => { if (l.state === 'ready' && !l.want.col && l.view.on) l.set({ rgb: C.trackColor(track, mine ? mine.clock : (Date.now() - t0) / 1000, !!mine) }); }), 150);
    }
    sync();
  }
  const all = on => { stopFlow(); active = null; lamps.forEach(l => l.set({ on })); };
  // csoport: a tagjai együtt, kívülről úgy viselkedik, mint egy lámpa
  const members = g => g.lamps.map(byId).filter(Boolean);
  function groupView(g) {
    const m = members(g), lit = m.filter(l => l.view.on), known = m.filter(l => l.view.known), from = lit.length ? lit : known, v = from.length ? from[0].view : { bri: 100 };
    return { ...v, on: lit.length > 0, bri: from.length ? Math.round(from.reduce((a, l) => a + l.view.bri, 0) / from.length) : 100, known: known.length > 0, lit: lit.length };
  }
  // megszűnő csoport: a hangulatokban a tagjai megkapják, amit a csoport csinált
  function dissolve(g) {
    const k = 'g:' + g.id; store.scenes.forEach(s => ['tracks', 'lamps'].forEach(key => { const m = s[key]; if (!m || !m[k]) return; const full = C.expand({ kind: key === 'tracks' ? 'flow' : 'still', [key]: { [k]: m[k] } }, [g])[key]; delete m[k]; Object.keys(full).forEach(i => { if (!m[i] && byId(i)) m[i] = JSON.parse(JSON.stringify(full[i])); }); }));
    store.groups = store.groups.filter(x => x !== g);
  }
  function userGroup(g, p) { stopFlow(); active = null; members(g).forEach(l => l.set(p)); }

  // --- segédelemek ---
  const colorOf = v => v.rgb || [255, 200, 140];
  const paint = s => {
    if (s.kind === 'fx') return 'linear-gradient(110deg, #21b3e8, #6a5cf0 35%, #e0489b 68%, #ffa24a)';
    const c = s.kind === 'flow' ? (s.tracks ? Object.values(s.tracks).flatMap(t => t.colors).slice(0, 8) : s.colors) : [...Object.values(s.lamps || {}), ...(s.all ? [s.all] : [])].filter(t => t.on !== false).map(t => t.k ? C.kelvinRgb(t.k) : t.rgb || [255, 255, 255]);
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
    if (v.fx) return 'Effekt: ' + esc(v.fx) + via;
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
    el.onpointermove = e => { if (drag && e.pointerType === 'mouse' && !e.buttons) drag = null; if (!drag) return; if (!drag.moved && Math.abs(e.clientX - drag.x) < 5) return; if (!drag.moved) { drag.moved = true; try { el.setPointerCapture(e.pointerId); } catch (x) { } } show(at(e)); o.set(val); };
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
    document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => { if (sheet) closeSheet(); tab = b.dataset.t; render(); scrollTo(0, 0); });
    if (tab === 'home') home(p); if (tab === 'scenes') scenes(p); if (tab === 'timers') timers(p);
    if (demo) p.insertAdjacentHTML('afterbegin', `<div class="demo">Próbaüzem: szimulált lámpák. </div>`);
    sync();
  }
  function home(p) {
    p.innerHTML = head('Lámpák', '', `<button class="round" id="gear" aria-label="Beállítások">${I.gear}</button><button class="round" id="all" aria-label="Összes ki- vagy bekapcsolása">${I.power}</button>`)
      + (lamps.length ? `<div class="chips">${store.scenes.map(s => `<button class="chip" data-s="${s.id}"><i style="background:${paint(s)}"></i>${esc(s.name)}</button>`).join('')}</div><div class="card join" id="join" hidden><span class="bulb">${I.link}</span><div class="grow"><p class="name"></p><p class="dim">Sorban felajánlja őket, neked csak rá kell bökni.</p></div><button class="btn">Összes csatlakoztatása</button></div><div id="gs"></div><div class="grid" id="list"></div>`
        : `<div class="card empty"><h2>Még nincs lámpa</h2><p class="dim">Wifin a Govee-fiókod lámpái egyszerre jönnek be, és nem kell őket csatlakoztatni.</p><button class="btn" id="wf">Beállítás wifin</button>${hasBle ? '<button class="btn alt" id="add2" style="margin-top:10px">Hozzáadás Bluetooth-on</button>' : ''}</div>`);
    if ($('#wf')) $('#wf').onclick = settings;
    $('#gear').onclick = settings; if ($('#join')) $('#join .btn').onclick = connectAll; if ($('#add2')) $('#add2').onclick = add; $('#all').hidden = !lamps.length; $('#all').onclick = () => all(!lamps.some(l => l.view.on));
    p.querySelectorAll('.chip').forEach(b => b.onclick = () => run(store.scenes.find(s => s.id === b.dataset.s)));
    lamps.forEach(l => {
      const e = document.createElement('div'); e.className = 'card lamp';
      e.innerHTML = `<div class="top"><span class="bulb">${I.bulb}</span><button class="switch" role="switch"></button></div><button class="open"><span class="name"></span><span class="dim"></span></button><div></div>`;
      const sw = e.querySelector('.switch'), sl = slider(e.lastChild, { label: 'Fényerő, ' + label(l), text: v => v + '%', set: v => user(l, { bri: v }) });
      e.querySelector('.open').onclick = () => openLamp(l); sw.onclick = () => user(l, { on: !l.view.on }); sw.setAttribute('aria-label', label(l));
      cards[l.id] = { e, sw, sl, n: e.querySelector('.name'), s: e.querySelector('.dim') }; $('#list').append(e);
    });
    const tile = (box, id, icon, text, f) => { const b = document.createElement('button'); b.className = 'tile'; b.id = id; b.innerHTML = icon + text; b.onclick = f; box.append(b); };
    if (!lamps.length) return;
    tile($('#list'), 'add', I.plus, 'Új lámpa', add);
    if (!store.groups.length) { if (lamps.length > 1) tile($('#list'), 'addg', I.group, 'Új csoport', () => openGroup(null)); return; }
    $('#gs').innerHTML = '<h2>Csoportok</h2><div class="grid"></div><h2>Lámpák</h2>'; const box = $('#gs .grid');
    store.groups.forEach(g => {
      const e = document.createElement('div'); e.className = 'card lamp';
      e.innerHTML = `<div class="top"><span class="bulb">${I.group}</span><button class="switch" role="switch"></button></div><button class="open"><span class="name"></span><span class="dim"></span></button><div></div>`;
      const sw = e.querySelector('.switch'), sl = slider(e.lastChild, { label: 'Fényerő, ' + g.name, text: v => v + '%', set: v => userGroup(g, { bri: v }) });
      e.querySelector('.open').onclick = () => openGroup(g); sw.onclick = () => userGroup(g, { on: !groupView(g).on }); sw.setAttribute('aria-label', g.name);
      cards['g:' + g.id] = { e, sw, sl, n: e.querySelector('.name'), s: e.querySelector('.dim') }; box.append(e);
    });
    tile(box, 'addg', I.group, 'Új csoport', () => openGroup(null));
  }
  function sync() { // csak a változó részeket frissíti, húzás közben sem rajzol újra
    if (tab === 'home') {
      const on = lamps.filter(l => l.view.on).length, ok = lamps.filter(l => l.usable).length; if ($('#sub')) $('#sub').textContent = lamps.length ? `${on} világít${ok < lamps.length ? `, ${lamps.length - ok} nincs kapcsolatban` : ''}` : '';
      const j = $('#join'), m = missing().length; if (j) { j.hidden = !m; j.querySelector('.name').textContent = m + (wantBle ? ' lámpa Bluetooth-ra vár' : ' lámpa nincs csatlakoztatva'); j.querySelector('.btn').textContent = joining ? 'Válaszd ki a listából…' : m === 1 ? 'Csatlakoztatás' : 'Összes csatlakoztatása'; j.querySelector('.btn').disabled = joining; }
      lamps.forEach(l => { const c = cards[l.id]; if (!c) return; const v = l.view, col = css(colorOf(v)); c.e.classList.toggle('lit', v.on); c.e.classList.toggle('away', !l.usable); c.e.classList.toggle('blind', !v.known); c.e.style.setProperty('--glow', col); c.n.textContent = label(l); const s = status(l); if (c.st !== s) c.s.innerHTML = c.st = s; c.sw.setAttribute('aria-checked', v.on); c.sl.show(v.bri, col); });
    }
    if (tab === 'home') store.groups.forEach(g => { const c = cards['g:' + g.id]; if (!c) return; const v = groupView(g), m = members(g), col = css(colorOf(v)); c.e.classList.toggle('lit', v.on); c.e.classList.toggle('away', !m.some(l => l.usable)); c.e.classList.toggle('blind', !v.known); c.e.style.setProperty('--glow', col); c.n.textContent = g.name; c.s.textContent = `${m.length} lámpa, ${v.lit ? v.lit + ' világít' : 'kikapcsolva'}`; c.sw.setAttribute('aria-checked', v.on); c.sl.show(v.bri, col); });
    if (tab === 'timers' && !sheet) { const k = JSON.stringify(lamps.map(l => [l.slots, l.jobs.length, l.state])); if (k !== timerKey) { timerKey = k; timerList(); } }
    document.querySelectorAll('[data-s]').forEach(e => e.classList.toggle('active', e.dataset.s === active));
    if (sheet && sheet.sync) sheet.sync();
  }
  function scenes(p) {
    p.innerHTML = head('Hangulatok', 'Koppints rá, és azonnal beáll') + `<div class="grid">${store.scenes.map(s => `<div class="scene" data-s="${s.id}"><button class="go"><i class="${s.kind}" style="background:${paint(s)}"></i><div class="txt"><div class="name">${esc(s.name)}</div><div class="dim">${s.kind === 'flow' ? 'Mozgó színek' : s.kind === 'fx' ? 'Effekt: ' + esc(s.fx.n) : 'Álló fény'}</div></div></button><button class="more" aria-label="${esc(s.name)} szerkesztése">${I.pen}</button></div>`).join('')}</div>
      <button class="btn" id="snap">Mostani fények mentése</button><button class="btn alt" id="newflow">Új mozgó hangulat</button><button class="btn alt" id="newfx">Govee-effekt wifin</button>`;
    $('#newfx').onclick = () => cloud ? editFx({ name: '', kind: 'fx', bri: 60, fx: null }) : (toast('Az effektekhez wifi kell. Add meg a Govee-kulcsot.'), settings());
    p.querySelectorAll('.scene').forEach(e => { const s = store.scenes.find(x => x.id === e.dataset.s); e.querySelector('.go').onclick = () => run(s); e.querySelector('.more').onclick = () => editScene(s); });
    $('#snap').onclick = () => {
      const k = lamps.filter(l => l.view.known); if (!k.length) return toast('Nincs olyan lámpa, aminek ismerem az állapotát.');
      if (k.length < lamps.length) toast('Csak az elérhető lámpák kerülnek bele.');
      editScene({ name: '', kind: 'still', lamps: Object.fromEntries(k.map(l => { const v = l.view; return [l.id, v.on ? { on: true, bri: v.bri, ...(v.k ? { k: v.k } : { rgb: colorOf(v) }) } : { on: false }]; })) });
    };
    $('#newflow').onclick = () => editScene({ name: '', kind: 'flow', colors: [[255, 90, 0], [255, 0, 90]], bri: 60, sec: 4, hold: 2, lag: 2 });
  }

  // --- lapok ---
  function openSheet(title, body, o = {}) {
    if (sheet && sheet.closed) sheet.closed();
    sheet = o; document.body.classList.toggle('modal', !!o.modal); const e = $('#sheet'); e.innerHTML = `<header><div><h1>${esc(title)}</h1></div><button class="round" id="close" aria-label="Bezárás">${I.x}</button></header>${body}`; e.setAttribute('aria-label', title); e.scrollTop = 0;
    document.body.classList.add('open'); $('#close').onclick = closeSheet; return e;
  }
  function closeSheet() { const s = sheet; sheet = null; document.body.classList.remove('open'); if (document.activeElement) document.activeElement.blur(); if (s && s.closed) s.closed(); render(); }
  $('#shade').onclick = closeSheet; addEventListener('keydown', e => { if (e.key === 'Escape' && sheet) closeSheet(); });

  function settings() {
    openSheet('Beállítások', `<label>Wifi</label><p class="dim">Kulcsot a Govee appban kérhetsz: profil, beállítások, „Apply for API Key”. E-mailben jön meg. Csak ezen az eszközön tárolom, és csak a Govee-nak küldöm el.</p>
      <input type="password" id="key" placeholder="${cloud ? 'Kulcs elmentve. Csere: írd be az újat' : 'Govee API-kulcs'}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Govee API-kulcs"><button class="btn" id="ks">${cloud ? 'Lámpák újraolvasása' : 'Lámpák beolvasása'}</button><p class="dim" id="ki" role="status" style="margin-top:8px"></p>${cloud ? '<button class="btn del" id="kd" style="margin-top:0">Kulcs törlése</button>' : ''}
      <label>Megjelenés</label><div class="seg">${[['auto', 'Automatikus'], ['vilagos', 'Világos'], ['sotet', 'Sötét']].map(([k, n]) => `<button data-k="${k}">${n}</button>`).join('')}</div>
      <label>Átvitel másik eszközre</label><p class="dim">A lámpák, csoportok és hangulatok eszközönként külön tárolódnak. Másold ki itt, küldd át magadnak, és ott illeszd be. A Govee-kulcs nincs benne.</p><div class="two"><button class="btn alt" id="ex">Másolás</button><button class="btn alt" id="im">Beillesztés</button></div><div id="ib" hidden><textarea id="it" rows="3" aria-label="Átviteli kód" placeholder="Ide illeszd be a kódot"></textarea><button class="btn" id="io">Betöltés</button></div>
      <label>Kapcsolati napló</label><div id="log">${esc(logs.slice().reverse().join('\n')) || 'Még üres.'}</div><button class="btn alt" id="cp">Napló másolása</button><p class="dim" style="margin-top:14px">Verzió: ${VERSION}</p>`);
    const show = () => document.querySelectorAll('[data-k]').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === (localStorage.getItem('lampak-mod') || 'auto'))); show();
    document.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { localStorage.setItem('lampak-mod', b.dataset.k); setTheme(); show(); });
    $('#ks').onclick = async () => {
      const k = $('#key').value.trim(), info = $('#ki'), b = $('#ks'); if (!k && !cloud) { $('#key').focus(); info.textContent = 'Előbb írd be a kulcsot.'; return; }
      b.disabled = true; info.textContent = 'Lámpák keresése a fiókodban…';
      try {
        const c = k ? mkCloud(k) : cloud, r = await loadCloud(c);
        if (k) localStorage.setItem(KEYNAME, k); setKey(c.key); log(`wifi: ${r.n} lámpa a fiókban, ${r.added} új`);
        if (!r.n) { info.textContent = 'A kulcs jó, de a Govee ezen a fiókon nem ad vezérelhető lámpát.'; b.disabled = false; return; }
        closeSheet(); toast(`${r.n} lámpa megy wifin.`);
      } catch (e) { log(`wifi beállítás: ${e.kind || ''} ${e.message}`); b.disabled = false; info.textContent = e.kind === 'kulcs' ? 'A Govee nem fogadta el ezt a kulcsot. Másold be újra, szóköz nélkül.' : 'Nem sikerült: ' + (WHY[e.kind] || 'ismeretlen hiba') + '.'; }
    };
    if ($('#kd')) $('#kd').onclick = () => { if (!confirm('Törlöd a kulcsot erről az eszközről? A lámpák a listában maradnak.')) return; localStorage.removeItem(KEYNAME); setKey(null); closeSheet(); };
    const code = () => 'LAMPAK1:' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(store))));
    $('#ex').onclick = async () => { try { await navigator.clipboard.writeText(code()); toast('Kimásolva. Küldd át, és a másik eszközön illeszd be.'); } catch (e) { $('#ib').hidden = false; $('#it').value = code(); $('#it').select(); toast('Másold ki kézzel a mezőből.'); } };
    $('#im').onclick = () => { $('#ib').hidden = false; $('#it').value = ''; $('#it').focus(); };
    $('#io').onclick = () => {
      let d = null; try { d = C.clean(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(/LAMPAK1:([\w+/=]+)/.exec($('#it').value.replace(/\s/g, ''))[1]), c => c.charCodeAt(0))))); } catch (e) { }
      if (!d) return toast('Ez a kód nem jó. Másold ki újra az egészet.');
      if (!confirm(`Betöltöd? ${d.lamps.length} lámpa, ${d.groups.length} csoport, ${d.scenes.length} hangulat. Ez lecseréli, ami most ezen az eszközön van.`)) return;
      store = d; save(); location.reload();
    };
    $('#cp').onclick = async () => { try { await navigator.clipboard.writeText('Lámpák ' + VERSION + '\n' + navigator.userAgent + '\n' + logs.join('\n')); toast('Kimásolva.'); } catch (e) { toast('Nem sikerült. Jelöld ki kézzel a szöveget.'); } };
  }
  function openLamp(l, fresh) {
    const e = openSheet(fresh ? 'Hogy hívjuk?' : label(l), `<p class="dim" id="st"></p>${hasBle && !fresh && !l.net && l.state !== 'ready' ? '<button class="btn" id="bt" style="margin:12px 0">Csatlakozás Bluetooth-on</button>' : ''}<div class="rename">${I.pen}<input type="text" id="nm" maxlength="24" aria-label="A lámpa neve" enterkeyhint="done"></div>${fresh ? `<div class="ideas">${['Nappali', 'Hálószoba', 'Íróasztal', 'Állólámpa', 'Konyha'].map(n => `<button class="pick">${n}</button>`).join('')}</div>` : ''}<div id="pk"></div>${lamps.length > 1 ? '<button class="btn alt" id="copy">Ugyanez az összes lámpára</button>' : ''}<p class="dim" style="margin-top:14px;text-align:center">${esc(l.info.name)}${l.net ? ' · wifi' : ''}</p>${hasBle && l.net && l.state !== 'ready' ? '<button class="btn alt" id="bt">Csatlakozás Bluetooth-on is</button>' : ''}<button class="btn del" id="rm">Lámpa eltávolítása</button>`);
    const show = picker($('#pk'), () => l.view, p => user(l, p)); sheet.sync = () => { const s = status(l); if ($('#st').dataset.v !== s) { $('#st').innerHTML = s; $('#st').dataset.v = s; } show(); }; sheet.sync();
    const nm = $('#nm'), named = n => { n = n.trim(); if (n) { l.info.label = n; save(); e.querySelector('h1').textContent = n; } }; nm.value = label(l);
    nm.oninput = () => named(nm.value); nm.onblur = () => { nm.value = label(l); }; nm.onkeydown = ev => { if (ev.key === 'Enter') nm.blur(); };
    e.querySelectorAll('.ideas button').forEach(b => b.onclick = () => { nm.value = b.textContent; named(nm.value); });
    if ($('#bt')) $('#bt').onclick = () => { closeSheet(); repick(l); };
    if ($('#copy')) $('#copy').onclick = () => { const v = l.view; stopFlow(); active = null; lamps.forEach(x => { if (x !== l) x.set({ on: true, bri: v.bri, ...(v.k ? { k: v.k } : { rgb: colorOf(v) }) }); }); toast('Átvitte a többi lámpa is.'); };
    $('#rm').onclick = () => { if (!confirm(`Eltávolítod: ${label(l)}? A lámpa saját időzítései megmaradnak benne.`)) return; l.close(); needPick.delete(l.id); lamps = lamps.filter(x => x !== l); store.lamps = store.lamps.filter(x => x.id !== l.id); store.groups.forEach(g => { g.lamps = g.lamps.filter(i => i !== l.id); }); store.groups.filter(g => !g.lamps.length).forEach(dissolve); save(); closeSheet(); };
  }

  function openGroup(g) {
    const isNew = !g, d = g || { id: 'g' + Date.now(), name: '', lamps: [] };
    const e = openSheet(isNew ? 'Új csoport' : d.name, `<div class="rename">${I.pen}<input type="text" id="nm" maxlength="24" placeholder="Például: Nappali" aria-label="A csoport neve" enterkeyhint="done"></div><label>Lámpák a csoportban</label><div>${lamps.map(l => `<button class="pick" data-l="${esc(l.id)}">${esc(label(l))}</button>`).join('')}</div>${isNew ? '<button class="btn" id="ok">Létrehozás</button>' : '<div id="pk"></div><button class="btn del" id="rm">Csoport törlése</button>'}`);
    const nm = $('#nm'); nm.value = d.name; nm.onkeydown = ev => { if (ev.key === 'Enter') nm.blur(); };
    nm.oninput = () => { const n = nm.value.trim(); if (!n) return; d.name = n; if (!isNew) { save(); e.querySelector('h1').textContent = n; sync(); } };
    const picks = e.querySelectorAll('[data-l]'), show = () => picks.forEach(b => b.setAttribute('aria-pressed', d.lamps.includes(b.dataset.l))); show();
    picks.forEach(b => b.onclick = () => { const i = b.dataset.l, has = d.lamps.includes(i); if (has && !isNew && d.lamps.length === 1) return toast('Legalább egy lámpa kell bele.'); d.lamps = has ? d.lamps.filter(x => x !== i) : [...d.lamps, i]; if (!isNew) { save(); sync(); } show(); });
    if (isNew) $('#ok').onclick = () => { d.name = nm.value.trim(); if (!d.name) { nm.focus(); return toast('Adj neki nevet.'); } if (!d.lamps.length) return toast('Válassz legalább egy lámpát.'); store.groups.push(d); save(); closeSheet(); toast('Kész: ' + d.name); };
    else { sheet.sync = picker($('#pk'), () => groupView(d), p => userGroup(d, p)); $('#rm').onclick = () => { if (!confirm(`Törlöd a csoportot: ${d.name}? A lámpák megmaradnak.`)) return; dissolve(d); save(); closeSheet(); }; }
  }
  // --- a Govee saját mozgó effektjei: a lámpa futtatja, egy wifis paranccsal indul ---
  const fxCache = {};
  async function loadFx() {
    const one = {}; lamps.forEach(l => { const c = l.info.cloud; if (c && (!one[c.sku] || (l.net && l.net.ok))) one[c.sku] = c; }); const all = {}, skus = Object.keys(one);
    await Promise.all(skus.map(async k => { if (!fxCache[k] || fxCache[k].cloud !== cloud) { const c = cloud, list = await c.effects(one[k]); log(`effektek: ${k}: ${list.length}`); fxCache[k] = { cloud: c, list }; } }));
    skus.forEach(k => fxCache[k].list.forEach(e => { const id = (e.own ? '1' : '0') + e.n, x = all[id] = all[id] || { n: e.n, own: e.own, by: {} }; if (!x.by[k]) x.by[k] = { t: e.t, i: e.i, v: e.v }; }));
    return { skus, list: Object.values(all).sort((a, b) => b.own - a.own || Object.keys(b.by).length - Object.keys(a.by).length || a.n.localeCompare(b.n)) };
  }
  function editFx(src) {
    const s = JSON.parse(JSON.stringify(src)), isNew = !s.id; let data = null;
    const e = openSheet(isNew ? 'Govee-effekt' : 'Hangulat szerkesztése', `<p class="dim">A mozgást a lámpa maga futtatja: wifin indul, és bezárt app mellett is megy tovább.</p><label>Név</label><input type="text" id="nm" maxlength="24" placeholder="Például: Esti mozgás"><label>Effekt</label><input type="text" id="fq" placeholder="Keresés, például: fire" autocomplete="off" aria-label="Keresés az effektek között"><div id="fl" class="fxl" role="status"><p class="dim">Effektek lekérése a Govee-tól…</p></div><label>Fényerő</label><div id="fb"></div><label>Melyik lámpákon</label><div id="fw"></div><div class="two"><button class="btn alt" id="try">Kipróbálom</button><button class="btn" id="ok">Mentés</button></div>${isNew ? '' : '<button class="btn del" id="rm">Hangulat törlése</button>'}`, { modal: true });
    $('#nm').value = s.name; slider($('#fb'), { label: 'Fényerő', text: v => v + '%', set: v => { s.bri = v; } }).show(s.bri);
    const list = () => {
      if (!data || !$('#fl')) return; const q = $('#fq').value.trim().toLowerCase(), hit = data.list.filter(x => x.n.toLowerCase().includes(q));
      $('#fl').innerHTML = !data.list.length ? '<p class="dim">A Govee ezekhez a lámpákhoz nem ad wifin indítható effektet.</p>' : hit.length ? hit.map((x, i) => { const k = Object.keys(x.by); return `<button class="pick" data-f="${i}" aria-pressed="${!!s.fx && s.fx.n === x.n && JSON.stringify(s.fx.by) === JSON.stringify(x.by)}">${esc(x.n)}${x.own ? ' · saját' : ''}${k.length < data.skus.length ? ` · csak ${esc(k.join(', '))}` : ''}</button>`; }).join('') : '<p class="dim">Nincs ilyen nevű effekt.</p>';
      $('#fl').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { const x = hit[+b.dataset.f]; if (!$('#nm').value.trim() || (s.fx && $('#nm').value === s.fx.n)) $('#nm').value = x.n.slice(0, 24); s.fx = { n: x.n, by: x.by }; $('#fl').querySelectorAll('[data-f]').forEach(o => o.setAttribute('aria-pressed', o === b)); });
    };
    const where = () => {
      const w = lamps.filter(l => l.info.cloud), gs = store.groups.filter(g => members(g).some(l => l.info.cloud));
      $('#fw').innerHTML = [['', 'Mindegyik'], ...gs.map(g => ['g:' + g.id, g.name]), ...w.map(l => [l.id, label(l)])].map(([k, n]) => `<button class="pick" data-w="${esc(k)}" aria-pressed="${k ? !!(s.lamps && s.lamps[k]) : !s.lamps}">${esc(n)}</button>`).join('');
      $('#fw').querySelectorAll('[data-w]').forEach(b => b.onclick = () => { const k = b.dataset.w; if (!k) delete s.lamps; else { s.lamps = s.lamps || {}; if (s.lamps[k]) delete s.lamps[k]; else s.lamps[k] = { on: true }; if (!Object.keys(s.lamps).length) delete s.lamps; } where(); });
    };
    where(); $('#fq').oninput = list;
    if (cloud) loadFx().then(d => { data = d; list(); }, x => { log(`effektek: ${x.kind || ''} ${x.message}`); if ($('#fl') && $('#fq')) $('#fl').innerHTML = `<p class="dim">Nem sikerült lekérni: ${WHY[x.kind] || 'ismeretlen hiba'}.</p>`; }); else $('#fl').innerHTML = '<p class="dim">A lista lekéréséhez add meg a Govee-kulcsot a Beállításokban.</p>';
    $('#try').onclick = () => s.fx ? run({ ...s, id: s.id || 'proba' }) : toast('Válassz egy effektet.');
    $('#ok').onclick = () => {
      if (!s.fx) return toast('Válassz egy effektet.'); s.name = $('#nm').value.trim(); if (!s.name) { $('#nm').focus(); return toast('Adj neki nevet.'); }
      if (isNew) { s.id = 's' + Date.now(); store.scenes.unshift(s); } else store.scenes[store.scenes.findIndex(x => x.id === s.id)] = s; save(); closeSheet(); toast('Elmentve: ' + s.name);
    };
    if ($('#rm')) $('#rm').onclick = () => { if (!confirm(`Törlöd: ${s.name}?`)) return; if (active === s.id) active = null; store.scenes = store.scenes.filter(x => x.id !== s.id); save(); closeSheet(); };
  }
  function editScene(src) {
    if (src.kind === 'fx') return editFx(src);
    const s = JSON.parse(JSON.stringify(src)); s.kind = s.kind || 'still'; let sel = null;
    if (s.all) { s.lamps = Object.fromEntries(lamps.map(l => [l.id, (s.lamps && s.lamps[l.id]) || { on: true, ...s.all }])); }
    const isNew = !s.id, flowing = s.kind === 'flow';
    openSheet(isNew ? 'Új hangulat' : 'Hangulat szerkesztése', `<label>Név</label><input type="text" id="nm" maxlength="24" placeholder="Például: Filmezés"><div id="ed"></div><div class="two"><button class="btn alt" id="try">Kipróbálom</button><button class="btn" id="ok">Mentés</button></div>${isNew ? '' : '<button class="btn del" id="rm">Hangulat törlése</button>'}`, { modal: true });
    $('#nm').value = s.name; $('#nm').oninput = () => { s.name = $('#nm').value; }; const ed = $('#ed');
    // közös átmenet, vagy csoportonként / lámpánként külön sáv; az idővonal mindegyiknél élőben mutatja
    const gid = k => k && k.startsWith('g:') ? store.groups.find(g => 'g:' + g.id === k) : null, nameOf = k => { const g = gid(k); return g ? g.name : label(byId(k)); }, inGroup = id => store.groups.find(g => g.lamps.includes(id));
    let mode = !s.tracks ? '' : Object.keys(s.tracks).some(k => k.startsWith('g:')) ? 'g' : 'l';
    const units = () => mode === 'g' ? [...store.groups.map(g => 'g:' + g.id), ...lamps.filter(l => !inGroup(l.id) || s.tracks[l.id]).map(l => l.id)] : lamps.map(l => l.id);
    const sec = (v, zero) => v ? String(v).replace('.', ',') + ' mp' : zero; let own = null;
    function preview() {
      const box = $('#pv'); if (!box || sheet === null) return; const ks = units(), tr = ks.map((k, n) => C.trackOf(s, k, n)), T = C.clamp(Math.max(4, ...tr.filter(Boolean).map(t => C.stepOf(t) * t.colors.length)), 4, 120);
      box.innerHTML = ks.map((k, n) => { const t = tr[n], stops = t ? Array.from({ length: 49 }, (_, i) => css(C.trackColor(t, i / 48 * T))).join() : ''; return `<button class="strip" data-p="${esc(k)}" aria-pressed="${!!s.tracks && own === k}" ${s.tracks ? '' : 'tabindex="-1"'}><i></i><span>${esc(nameOf(k))}</span><em style="background:${t ? `linear-gradient(90deg, ${stops})` : 'var(--line)'}">${t ? '<b></b>' : 'kihagyva'}</em></button>`; }).join('') + `<p class="dim">Az idővonal ${sec(Math.round(T * 10) / 10)} hosszú${s.tracks ? '. Koppints egy sorra a szerkesztéshez.' : '.'}</p>`;
      box.querySelectorAll('.strip').forEach(b => { if (s.tracks) b.onclick = () => { own = own === b.dataset.p ? null : b.dataset.p; sel = null; drawFlow(); }; }); preview.T = T; preview.tr = tr;
    }
    function play() { const box = $('#pv'); if (!box || !preview.tr) return; const t = (Date.now() - born) / 1000; box.querySelectorAll('.strip').forEach((b, n) => { const tr = preview.tr[n]; b.firstChild.style.background = tr ? css(C.trackColor(tr, t)) : 'var(--off)'; const h = b.querySelector('em b'); if (h) h.style.left = (t % preview.T) / preview.T * 100 + '%'; }); }
    const born = Date.now(); if (flowing) { const pv = setInterval(play, 100); sheet.closed = () => clearInterval(pv); }
    // egy sáv szerkesztője: t a módosított objektum
    function trackUI(box, t, last) {
      box.innerHTML = `<label>Színek sorrendben (koppints rá a módosításhoz)</label><div class="dots" style="justify-content:flex-start;margin-top:0">${t.colors.map((c, i) => `<button class="dot ${i === sel ? 'sel' : ''}" data-i="${i}" style="background:${css(c)}" aria-label="${i + 1}. szín"></button>`).join('')}${t.colors.length < 8 ? '<button class="dot add" aria-label="Új szín">+</button>' : ''}</div><div class="pk"></div>${sel !== null && t.colors.length > 1 ? '<button class="btn del dc">Szín törlése</button>' : ''}
        ${t.colors.length > 1 ? '<label>Átúszás a következő színbe</label><div class="v1"></div><label>Kitartás egy színen</label><div class="v2"></div>' : '<p class="dim" style="margin-top:10px">Egy színnel állandó fény. Adj hozzá még egyet, és átúszik közöttük.</p>'}<label>Fényerő</label><div class="v3"></div>${t.colors.length > 1 ? `<label>${last.text}</label><div class="v4"></div>` : ''}`;
      const redo = () => { trackUI(box, t, last); preview(); }, q = c => box.querySelector(c);
      box.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { sel = sel === +b.dataset.i ? null : +b.dataset.i; redo(); });
      if (q('.add')) q('.add').onclick = () => { t.colors.push([255, 255, 255]); sel = t.colors.length - 1; redo(); };
      if (sel !== null && t.colors[sel]) picker(q('.pk'), () => ({ rgb: t.colors[sel] }), p => { t.colors[sel] = p.rgb; q('.dot.sel').style.background = css(p.rgb); preview(); }, true);
      if (q('.dc')) q('.dc').onclick = () => { t.colors.splice(sel, 1); sel = null; redo(); };
      const half = (el, name, get, set, max, zero) => { if (el) slider(el, { label: name, range: [0, max * 2], text: v => sec(v / 2, zero), set: v => { set(v / 2); preview(); } }).show(Math.min(max * 2, Math.round((get || 0) * 2))); };
      half(q('.v1'), 'Átúszás ideje', t.sec, v => { t.sec = v; }, 30, 'Ugrás'); half(q('.v2'), 'Kitartás ideje', t.hold, v => { t.hold = v; }, 30, 'Nincs');
      slider(q('.v3'), { label: 'Fényerő', text: v => v + '%', set: v => { t.bri = v; } }).show(t.bri); half(q('.v4'), last.text, t[last.key], v => { t[last.key] = v; }, 30, last.zero);
    }
    function drawFlow() {
      if (s.lag === undefined) s.lag = s.shift ? s.sec : 0; delete s.shift; const per = !!s.tracks, copy = t => JSON.parse(JSON.stringify(t));
      ed.innerHTML = `<label>Átmenet</label><div class="seg">${[['', 'Közös'], ['g', 'Csoportonként'], ['l', 'Lámpánként']].map(([v, n]) => `<button data-v="${v}" aria-pressed="${mode === v}">${n}</button>`).join('')}</div>${mode === 'g' && !store.groups.length ? '<p class="dim" style="margin-top:10px">Még nincs csoportod. A Lámpák oldalon, az „Új csoport” kártyával hozhatsz létre.</p>' : ''}<div id="pv"></div><div id="tu"></div><p class="dim" style="margin-top:14px">A mozgó hangulat addig fut, amíg az app nyitva van. Utána a lámpa az utolsó színen marad. Bluetooth-on folyamatosan úszik, wifin pár másodpercenként lép.</p>`;
      ed.querySelectorAll('.seg [data-v]').forEach(b => b.onclick = () => {
        const to = b.dataset.v; if (to === mode) return; sel = null; const flat = C.expand(s, store.groups), now = Object.fromEntries(lamps.map((l, n) => [l.id, C.trackOf(flat, l.id, n)]).filter(x => x[1]));
        kept[mode] = s.tracks; mode = to; if (!to) delete s.tracks;
        else if (kept[to]) s.tracks = kept[to];
        else { s.tracks = {}; units().forEach(k => { const g = gid(k), t = g ? now[g.lamps.find(i => now[i])] : now[k]; if (t) { s.tracks[k] = copy(t); delete s.tracks[k].lag; } }); }
        own = to ? units()[0] || null : null; drawFlow();
      });
      preview(); play(); const tu = $('#tu'); if (!per) return trackUI(tu, s, { key: 'lag', text: 'Csúsztatás: ennyivel később követi minden lámpa az előzőt', zero: 'Együtt' });
      if (!own || !units().includes(own)) return; const t = s.tracks[own], g = gid(own), others = units().filter(k => k !== own);
      const targets = mode === 'g' ? others.filter(gid).map(k => [k, [k]]) : store.groups.filter(g => g.lamps.some(i => i !== own)).map(g => ['g:' + g.id, g.lamps]);
      tu.innerHTML = `<div class="card sub"><div class="row"><div class="grow"><p class="name">${esc(nameOf(own))}</p>${g ? `<p class="dim">${esc(members(g).map(label).join(', '))}</p>` : ''}</div><button class="switch" role="switch" aria-checked="${!!t}" aria-label="${esc(nameOf(own))} részt vesz"></button></div><div class="ui"></div>${t && g && g.lamps.length > 1 && t.colors.length > 1 ? '<label>Csúsztatás a csoporton belül</label><div class="gl"></div>' : ''}${t && others.length ? `<label>Ennek a másolása ide</label><div class="cp"><button class="pick" data-c="">Mindegyikre</button>${targets.map(([k]) => `<button class="pick" data-c="${esc(k)}">${esc(nameOf(k))}</button>`).join('')}</div><button class="btn alt" id="solo" style="margin-top:10px">Csak ez szóljon, a többi kimarad</button>` : ''}</div>`;
      tu.querySelector('.switch').onclick = () => { sel = null; if (t) delete s.tracks[own]; else { const x = Object.values(s.tracks)[0]; s.tracks[own] = x ? copy(x) : { colors: copy(s.colors), bri: s.bri, sec: s.sec, hold: s.hold || 0, delay: 0 }; } drawFlow(); };
      if (t) trackUI(tu.querySelector('.ui'), t, { key: 'delay', text: 'Késleltetés: ennyivel később indul', zero: 'Nincs' });
      const gl = tu.querySelector('.gl'); if (gl) slider(gl, { label: 'Csúsztatás a csoporton belül', range: [0, 60], text: v => sec(v / 2, 'Együtt'), set: v => { t.lag = v / 2; } }).show(Math.round((t.lag || 0) * 2));
      if ($('#solo')) $('#solo').onclick = () => { s.tracks = { [own]: t }; preview(); toast('A többi kimarad.'); };
      tu.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { const x = targets.find(x => x[0] === b.dataset.c); (x ? x[1] : others).forEach(i => { if (i !== own) s.tracks[i] = copy(t); }); preview(); toast('Átmásolva. A késleltetést külön állíthatod.'); });
    }
    const kept = {};
    function drawStill() {
      s.lamps = s.lamps || {}; ed.innerHTML = '';
      const row = (k, name, g) => {
        const t = s.lamps[k], e = document.createElement('div'), boss = g ? null : store.groups.find(g => g.lamps.includes(k) && s.lamps['g:' + g.id]); e.className = 'card'; e.style.background = 'var(--bg)'; e.style.boxShadow = 'none';
        const eff = () => s.lamps[k] || (boss && s.lamps['g:' + boss.id]), say = t => t.on === false ? 'Kikapcsolja' : `${t.bri}%, ${t.k ? t.k + ' K' : 'szín'}`;
        const txt = () => s.lamps[k] ? say(s.lamps[k]) : boss ? 'A csoporttal: ' + boss.name : g && g.lamps.some(i => s.lamps[i]) ? 'Lámpánként állítva' : 'Nem nyúl hozzá', bg = () => { const t = eff(); return !t || t.on === false ? 'var(--off)' : css(t.k ? C.kelvinRgb(t.k) : t.rgb); };
        e.innerHTML = `<button class="row" style="width:100%"><span class="dot" style="background:${bg()}"></span><span class="grow"><span class="name" style="display:block">${esc(name)}</span><span class="dim">${esc(txt())}</span></span></button>`;
        e.firstChild.onclick = () => { sel = sel === k ? null : k; drawStill(); };
        if (sel === k) {
          e.insertAdjacentHTML('beforeend', `<div class="seg" style="background:var(--card)">${[['on', 'Világít'], ['off', 'Kikapcsol'], ['', boss ? 'Csoporttal' : 'Kihagy']].map(([v, n]) => `<button data-v="${v}" aria-pressed="${(t ? t.on === false ? 'off' : 'on' : '') === v}">${n}</button>`).join('')}</div>`);
          e.querySelectorAll('.seg [data-v]').forEach(b => b.onclick = () => {
            const v = b.dataset.v, base = t || (g ? g.lamps.map(i => s.lamps[i]).find(x => x && x.on !== false) : eff()) || {};
            if (g) g.lamps.forEach(i => delete s.lamps[i]); // a csoport beállítása a tagokéi helyére lép; utána egy-egy lámpa külön is állítható
            if (v === 'on') s.lamps[k] = { bri: 60, ...(base.rgb ? {} : { k: 2700 }), ...base, on: true }; else if (v) s.lamps[k] = { on: false }; else delete s.lamps[k]; delete s.all; drawStill();
          });
          if (t && t.on !== false) { const d = document.createElement('div'); e.append(d); const sh = picker(d, () => s.lamps[k], p => { const x = s.lamps[k]; if (p.rgb) { x.rgb = p.rgb; delete x.k; } if (p.k) { x.k = p.k; delete x.rgb; } if (p.bri) x.bri = p.bri; delete s.all; e.querySelector('.row .dim').textContent = txt(); e.querySelector('.row .dot').style.background = bg(); sh(); g ? userGroup(g, p) : user(byId(k), p); }); }
        }
        ed.append(e);
      };
      if (store.groups.length) { ed.insertAdjacentHTML('beforeend', '<label>Csoportok (minden tagjukra egyszerre)</label>'); store.groups.forEach(g => row('g:' + g.id, g.name, g)); }
      ed.insertAdjacentHTML('beforeend', '<label>Lámpák (koppints rá a szín és a fényerő állításához)</label>'); lamps.forEach(l => row(l.id, label(l)));
      if (!lamps.length) ed.insertAdjacentHTML('beforeend', '<p class="dim">Előbb adj hozzá lámpát, akkor állítható.</p>');
    }
    flowing ? drawFlow() : drawStill();
    $('#try').onclick = () => run({ ...s, id: s.id || 'proba' });
    $('#ok').onclick = () => {
      s.name = $('#nm').value.trim(); if (!s.name) { $('#nm').focus(); return toast('Adj neki nevet.'); }
      if (flowing && s.tracks && !Object.keys(s.tracks).length) return toast('Legalább egy sor vegyen részt benne.');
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
    if ($('#tj')) $('#tj').onclick = () => { wantBle = new Set(lamps.map(l => l.id)); connectAll(); };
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
  // máshol történt változások; félpercenként legfeljebb 4 lámpa, hogy a napi keretből maradjon, mozgó hangulat közben egy sem
  let turn = 0; setInterval(() => { const a = lamps.filter(l => l.net && l.state !== 'ready' && l.net.state !== 'kulcs'); if (document.hidden || (drift && drift.t) || !a.length) return; for (let i = 0; i < Math.min(4, a.length); i++) a[turn++ % a.length].net.refresh(); }, 30000);
  window.App = { lamps: () => lamps, link, store: () => store, VERSION };
})();
