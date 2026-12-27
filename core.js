// Vezérlőmag: Govee-keretek, lámpánkénti állapotgép, hangulatok. Böngészőben és Node alatt is fut.
// Elv: a felület azonnal reagál, de késznek csak azt tekinti, amit a lámpa visszaigazolt; mindig csak a legutolsó kívánság számít.
(function (root) {
  'use strict';
  const PREFIXES = ['GVH', 'ihoment_', 'Govee_', 'GBK_'];
  const isGovee = n => !!n && PREFIXES.some(p => n.startsWith(p));
  const modelOf = n => (/H[0-9A-F]{4}/.exec(n || '') || ['Govee'])[0];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function frame(...head) {
    const f = new Uint8Array(20); f.set(head);
    let x = 0; for (let i = 0; i < 19; i++) x ^= f[i];
    f[19] = x; return f;
  }
  const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  const unhex = s => Uint8Array.from(s.match(/../g) || [], x => parseInt(x, 16));

  function kelvinRgb(k) {
    const t = k / 100; let r = 255, g, b;
    if (t <= 66) { g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
    else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); b = 255; }
    return [r, g, b].map(v => Math.round(clamp(v, 0, 255)));
  }
  const F = {
    askOn: () => frame(0xAA, 1), askBri: () => frame(0xAA, 4), askCol: () => frame(0xAA, 5, 1),
    // a lámpa saját időzítője: 4 hely, helyi idő szerint kapcsol, telefon nélkül is
    askTimers: () => frame(0xAA, 0x23, 0xFF),
    timer: (i, t) => frame(0x33, 0x23, i, (t.enabled ? 0x80 : 0) | (t.on ? 1 : 0), t.h, t.m, t.days || 0x80),
    on: v => frame(0x33, 1, v ? 1 : 0),
    bri: v => frame(0x33, 4, clamp(Math.round(v), 1, 100)),
    // csak a kíméletes, átúszó 0x0D színparancs; a zenei mód (0x33 05 05) beragaszthatja a H6004-et
    rgb: c => frame(0x33, 5, 0x0D, c[0], c[1], c[2]),
    k: k => { const c = kelvinRgb(k); return frame(0x33, 5, 0x0D, ...c, k >> 8, k & 255, ...c); }
  };
  const colFrame = s => s.k ? F.k(s.k) : F.rgb(s.rgb);
  const sameCol = (a, b) => !!a && !!b && (a.k || 0) === (b.k || 0) && (a.k ? true : !!a.rgb && !!b.rgb && a.rgb.every((v, i) => v === b.rgb[i]));

  // új kívánság a régire: a kikapcsolás mindent felülír, a fényerő és a szín bekapcsol
  function merge(want, p) {
    if (p.on === false) return { on: false };
    const w = want.on === false ? {} : want;
    if (p.on) w.on = true;
    if (p.bri) w.bri = clamp(Math.round(p.bri), 1, 100);
    if (p.k) w.col = { k: Math.round(p.k), rgb: kelvinRgb(p.k) }; else if (p.rgb) w.col = { rgb: p.rgb.slice(), k: 0 };
    if (p.k || p.rgb) delete w.fx; else if (p.fx) { w.fx = p.fx; delete w.col; } // Govee-effekt: csak a felhő tudja indítani
    if (p.bri || p.k || p.rgb || p.fx) w.on = true; // a lámpa ezektől magától is bekapcsol
    return w;
  }
  // Egy lámpa: Bluetooth, ha él a kapcsolat, különben a felhő (net), ha van.
  class Lamp {
    constructor(info, link, changed) {
      this.info = info; this.link = link; this.changed = changed;
      this.real = {}; this.want = {}; this.slots = null; this.jobs = []; this.state = 'idle'; // idle | connecting | ready | lost
      this.wait = null; this.fails = 0; this.keep = false; this.busy = false; this.timers = {};
      this.lastTune = 0; // a H6004 azonnal visszaigazol, de lassan hajtja végre, sűrű parancsoknál sorban állnak nála
    }
    get id() { return this.info.id; }
    get gap() { return modelOf(this.info.name) === 'H6004' ? 350 : 80; }
    get bid() { return this.info.ble || (this.info.id.startsWith('w:') ? null : this.info.id); } // Bluetooth-név; csak wifis lámpánál nincs
    get wifi() { return this.state !== 'ready' && !!this.net && this.net.ok; }
    get usable() { return this.state === 'ready' || this.wifi; }
    // amit a felület mutat: a kívánság, amíg úton van, különben a lámpa valós állapota
    get view() {
      const s = this.state !== 'ready' && this.net && (this.net.ok || this.net.pending) ? this.net : this, w = s.want, r = s.real, c = w.col || r, fx = w.col ? null : w.fx || r.fx || null;
      return { on: w.on !== undefined ? w.on : !!r.on, bri: w.bri || r.bri || 100, rgb: fx ? null : c.rgb, k: fx ? 0 : c.k, fx: fx && fx.n, known: r.on !== undefined };
    }
    get pending() { return Object.keys(this.want).length > 0 || (this.wifi && this.net.pending); }

    open() { if (!this.bid) return; this.keep = true; if (this.state === 'idle' || this.state === 'lost') this._connect(); }
    // visszatérés a háttérből: azonnal újrapróbál, az élőnek látszó kapcsolatot pedig ellenőrzi
    wake() { if (this.net && this.state !== 'ready') this.net.refresh(); if (!this.bid) return; this.fails = 0; this.keep = true; if (this.state === 'ready') this._refresh(); else if (this.state !== 'connecting') { clearTimeout(this.timers.re); this._connect(); } }
    close() {
      this.keep = false; clearTimeout(this.timers.re); clearTimeout(this.timers.con); clearInterval(this.timers.poll);
      if (this.state !== 'idle') this.link.send('disconnect', { id: this.bid });
      this._drop('idle');
    }
    _connect() {
      this.state = 'connecting'; this.link.send('connect', { id: this.bid }); this.changed(this);
      clearTimeout(this.timers.con); this.timers.con = setTimeout(() => this._lost(), 60000);
    }
    _drop(state) { this.state = state; this.gen = (this.gen || 0) + 1; if (this.wait) { const w = this.wait; this.wait = null; w(null); } this.busy = false; this.changed(this); }
    _lost() {
      clearTimeout(this.timers.con); clearInterval(this.timers.poll);
      this.link.send('disconnect', { id: this.bid }); this._drop('lost'); this.fails++;
      if (this.net && this.net.ok && Object.keys(this.want).length) { const w = this.want; this.want = {}; this.net.set({ on: w.on, bri: w.bri, ...(w.col || {}) }); } // a félbemaradt kérést a wifi viszi tovább
      clearTimeout(this.timers.re);
      if (this.keep) this.timers.re = setTimeout(() => this._connect(), Math.min(this.fails * 700, 5000));
    }
    onConnected() {
      if (!this.keep) return this.link.send('disconnect', { id: this.bid });
      if (this.state === 'ready') return;
      this.sync = true;
      clearTimeout(this.timers.con); this.state = 'ready'; this.changed(this);
      clearInterval(this.timers.poll); this.timers.poll = setInterval(() => this._refresh(), 4000);
      this._refresh();
    }
    onDisconnected() { if (this.state === 'ready' || this.state === 'connecting') this._lost(); }
    onData(b) {
      if (b[0] === 0xAA) {
        if (b[1] === 1) this.real.on = b[2] === 1;
        if (b[1] === 4 && b[2] > 0 && b[2] <= 100) this.real.bri = b[2];
        if (b[1] === 5 && b[2] === 0x0D) { this.real.k = (b[6] << 8 | b[7]) || 0; this.real.rgb = this.real.k ? kelvinRgb(this.real.k) : [b[3], b[4], b[5]]; }
        else if (b[1] === 5) { this.real.k = 0; this.real.rgb = null; } // a Govee appban indított effekt fut
      }
      if (b[0] === 0xAA && b[1] === 0x23 && b[2] === 0xFF) this.slots = [0, 1, 2, 3].map(i => {
        const [f, h, m, d] = b.slice(3 + i * 4, 7 + i * 4), empty = !f && !h && !m && !(d & 127);
        return empty ? null : { enabled: !!(f & 0x80), on: !!(f & 1), h, m, days: d & 127 };
      });
      if (this.wait && b[0] === this.key[0] && b[1] === this.key[1]) { const w = this.wait; this.wait = null; w(b); }
      if (b[0] === 0xAA) this.changed(this);
    }
    // elküldi és megvárja a visszaigazolást; gyenge jelnél is kitart kb. 6 mp-ig, mert az újracsatlakozás lassabb
    async _ask(f) {
      const gen = this.gen;
      for (let i = 0; i < 7; i++) {
        const got = await new Promise(res => {
          this.key = f; const t = setTimeout(() => { if (this.wait === done) { this.wait = null; res(null); } }, 900);
          const done = v => { clearTimeout(t); res(v); };
          this.wait = done; this.link.send('write', { id: this.bid, hex: hex(f) });
        });
        if (this.gen !== gen || this.state !== 'ready') return false;
        if (got) return true;
      }
      this._lost(); return false;
    }
    // i. hely írása; t = null törli
    setTimer(i, t) {
      this.jobs = this.jobs.filter(j => j.i !== i); this.jobs.push({ i, t });
      if (this.slots) this.slots[i] = t; this.changed(this); this._pump();
    }
    _refresh() { this.ask = true; this._pump(); }

    set(p) {
      if (this.state !== 'ready' && this.net && this.net.state !== 'kulcs') { this.want = {}; return this.net.set(p); }
      if (p.fx) { // Bluetooth-kapcsolat mellett is a felhő indítja
        if (!this.net || this.net.state === 'kulcs') return;
        this.want = {}; this.net.real.on = this.real.on; this.net.real.bri = undefined; return this.net.set(p);
      }
      this.want = merge(this.want, p);
      this.changed(this); this._pump();
      if (this.state === 'lost' && this.keep) { clearTimeout(this.timers.re); this._connect(); }
    }
    // vár, amíg a lámpa az előző állítást végrehajtotta; hamis, ha közben új kívánság jött
    async _turn(still) {
      const d = this.gap - (Date.now() - this.lastTune); if (d > 0) await new Promise(s => setTimeout(s, d));
      if (!still()) return false; this.lastTune = Date.now(); return true;
    }
    async _pump() {
      if (this.busy || this.state !== 'ready') return;
      this.busy = true; const gen = this.gen = this.gen || 0;
      const alive = () => this.gen === gen;
      try {
        while (alive()) {
          const w = this.want, r = this.real;
          if (r.on === undefined || this.ask) {
            this.ask = false;
            if (!await this._ask(F.askOn()) || !await this._ask(F.askBri()) || !await this._ask(F.askCol())) return;
            this.fails = 0; continue;
          }
          if (w.on === undefined && !w.bri && !w.col) {
            if (this.sync) { if (!await this._ask(F.askTimers())) return; this.sync = false; continue; }
            const j = this.jobs[0]; if (!j) return;
            if (!await this._ask(F.timer(j.i, j.t || { h: 0, m: 0 }))) return;
            this.jobs = this.jobs.filter(x => x !== j); if (!this.jobs.length && !await this._ask(F.askTimers())) return; this.changed(this); continue;
          }
          if (w.on === false) {
            if (r.on) { if (!await this._turn(() => alive() && this.want === w)) continue; if (!await this._ask(F.on(false))) return; }
            r.on = false; if (this.want === w) this.want = {}; this.changed(this); continue;
          }
          if (w.bri) {
            const v = w.bri;
            if (r.bri !== v || !r.on) { if (!await this._turn(() => alive() && this.want === w && w.bri === v)) continue; if (!await this._ask(F.bri(v))) return; r.bri = v; r.on = true; }
            if (this.want === w && w.bri === v) delete w.bri; this.changed(this); continue;
          }
          if (w.col) {
            const c = w.col;
            if (!sameCol(r, c) || !r.on) {
              if (!await this._turn(() => alive() && this.want === w && w.col === c)) continue;
              if (!await this._ask(colFrame(c))) return; r.rgb = c.rgb; r.k = c.k; r.on = true;
            }
            if (this.want === w && w.col === c) delete w.col; this.changed(this); continue;
          }
          if (w.on) { if (!r.on && !await this._ask(F.on(true))) return; r.on = true; if (this.want === w) delete w.on; this.changed(this); continue; }
          return;
        }
      } finally { if (alive()) this.busy = false; }
    }
  }

  // --- hangulatok ---
  // álló:  { id, name, kind:'still', all?:{on,bri,rgb|k}, lamps?:{ lampId:{on,bri,rgb|k} } }
  // mozgó: { id, name, kind:'flow', colors:[[r,g,b]...], bri, sec, hold, lag }  lag: ennyi mp-cel jár mindegyik lámpa az előző után
  // effekt: { id, name, kind:'fx', bri, fx:{ n:név, by:{ típus:{ t,i,v } } }, lamps?:{ lampId vagy 'g:'+csoport:{on} } }  a Govee saját effektje, wifin; lamps nélkül mindre szól
  //        vagy lámpánként: { ..., tracks:{ lampId:{ colors, bri, sec, hold, delay } } }  akinek nincs sávja, ahhoz nem nyúl
  // sáv: hold mp-ig áll egy színen, aztán sec mp alatt átúszik a következőbe; egy szín = állandó fény
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  function trackOf(s, id, n) {
    if (s.tracks) return s.tracks[id] || null;
    const lag = s.lag !== undefined ? s.lag : s.shift ? s.sec : 0;
    return { colors: s.colors, bri: s.bri, sec: s.sec, hold: s.hold || 0, delay: n * lag };
  }
  // a tracks és a lamps kulcsa lehet csoport is ('g:' + csoport id): ezt bontja lámpákra; a lámpa saját beállítása erősebb a csoporténál
  // csoportsáv: lag mp-cel jár a csoport minden tagja az előző után
  function expand(s, groups) {
    const key = s.kind === 'flow' ? 'tracks' : 'lamps', m = s[key]; if (!m || !Object.keys(m).some(k => k.startsWith('g:'))) return s;
    const out = {}; (groups || []).forEach(g => { const t = m['g:' + g.id]; if (t) g.lamps.forEach((id, i) => { if (!out[id]) out[id] = key === 'tracks' ? { ...t, delay: (t.delay || 0) + i * (t.lag || 0) } : t; }); });
    Object.keys(m).forEach(k => { if (!k.startsWith('g:')) out[k] = m[k]; }); return { ...s, [key]: out };
  }
  const stepOf = t => Math.max(.2, t.sec + (t.hold || 0));
  function trackColor(t, time, even) { // even: egyenletes átúszás lágyítás nélkül (wifin így egyformák a lépések)
    const L = t.colors.length; if (L < 2) return t.colors[0];
    const step = stepOf(t), hold = t.hold || 0, p = (((time - (t.delay || 0)) / step) % L + L) % L, i = Math.floor(p) % L, x = (p - Math.floor(p)) * step, u = x < hold || !t.sec ? 0 : clamp((x - hold) / t.sec, 0, 1);
    return mix(t.colors[i], t.colors[(i + 1) % L], even ? u : u * u * (3 - 2 * u));
  }
  const flowColor = (s, n, sec) => trackColor(trackOf(s, null, n), sec);
  function target(s, id, n) {
    if (s.kind === 'fx') return !s.lamps || s.lamps[id] ? { on: true, bri: s.bri, fx: s.fx } : null;
    if (s.kind !== 'flow') return (s.lamps && s.lamps[id]) || s.all || null;
    const t = trackOf(s, id, n); return t && { on: true, bri: t.bri, rgb: trackColor(t, 0) };
  }

  // másik eszközről beillesztett adat: csak a várt mezők, a várt formában
  function clean(o) {
    const id = v => String(v).replace(/[^\w:.-]/g, '').slice(0, 60), str = v => String(v || '').slice(0, 30), num = (v, a, b, d) => Number.isFinite(+v) && v !== null ? clamp(+v, a, b) : d;
    const rgb = c => Array.isArray(c) && c.length === 3 ? c.map(v => Math.round(num(v, 0, 255, 0))) : [255, 255, 255], cols = a => (Array.isArray(a) && a.length ? a.slice(0, 8) : [[255, 255, 255]]).map(rgb);
    const light = t => t.on === false ? { on: false } : { on: true, bri: Math.round(num(t.bri, 1, 100, 100)), ...(t.k ? { k: Math.round(num(t.k, 2000, 9000, 2700)) } : { rgb: rgb(t.rgb) }) };
    const track = t => ({ colors: cols(t.colors), bri: Math.round(num(t.bri, 1, 100, 60)), sec: num(t.sec, 0, 120, 5), hold: num(t.hold, 0, 120, 0), delay: num(t.delay, 0, 120, 0), ...(t.lag ? { lag: num(t.lag, 0, 120, 0) } : {}) });
    const map = (m, f) => Object.fromEntries(Object.entries(m || {}).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => [id(k), f(v)]));
    const val = v => typeof v === 'number' ? v : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 6).filter(([, x]) => typeof x === 'number').map(([k, x]) => [id(k), x])) : 0;
    const effect = s => ({ kind: 'fx', bri: Math.round(num(s.bri, 1, 100, 60)), fx: { n: str(s.fx && s.fx.n), by: map(s.fx && s.fx.by, x => ({ t: id(x.t), i: id(x.i), v: val(x.v) })) }, ...(s.lamps ? { lamps: map(s.lamps, () => ({ on: true })) } : {}) });
    if (!o || !Array.isArray(o.lamps) || !Array.isArray(o.scenes)) return null;
    return {
      lamps: o.lamps.filter(l => l && l.id).map(l => ({ id: id(l.id), name: id(l.name), label: str(l.label), ...(l.ble ? { ble: id(l.ble) } : {}), ...(l.cloud ? { cloud: { sku: id(l.cloud.sku), device: id(l.cloud.device) } } : {}) })),
      scenes: o.scenes.filter(s => s && s.id).map(s => ({ id: id(s.id), name: str(s.name), ...(s.kind === 'fx' ? effect(s) : s.kind === 'flow' ? (({ delay, ...t }) => ({ kind: 'flow', ...t, lag: num(s.lag, 0, 120, s.shift ? t.sec : 0) }))(track(s)) : { kind: 'still' }), ...(s.kind === 'flow' && s.tracks ? { tracks: map(s.tracks, track) } : {}), ...(s.kind !== 'flow' && s.kind !== 'fx' && s.all ? { all: light(s.all) } : {}), ...(s.kind !== 'flow' && s.kind !== 'fx' && s.lamps ? { lamps: map(s.lamps, light) } : {}) })),
      groups: (Array.isArray(o.groups) ? o.groups : []).filter(g => g && g.id && Array.isArray(g.lamps)).map(g => ({ id: id(g.id), name: str(g.name), lamps: g.lamps.map(id) }))
    };
  }

  root.Core = { Lamp, merge, F, frame, hex, unhex, kelvinRgb, isGovee, modelOf, clamp, flowColor, trackOf, trackColor, expand, stepOf, clean, target, sameCol };
  if (typeof module !== 'undefined') module.exports = root.Core;
})(typeof window !== 'undefined' ? window : globalThis);
