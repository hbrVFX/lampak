// Wifis vezérlés a Govee hivatalos felhőjén át (openapi.api.govee.com). A kulcs csak ezen a telefonon van, és csak a Govee-nak megy el.
(function (root) {
  const C = root.Core || require('./core.js'), API = 'https://openapi.api.govee.com/router/api/v1', sleep = ms => new Promise(r => setTimeout(r, ms));
  const CAP = { on: ['devices.capabilities.on_off', 'powerSwitch'], bri: ['devices.capabilities.range', 'brightness'], rgb: ['devices.capabilities.color_setting', 'colorRgb'], k: ['devices.capabilities.color_setting', 'colorTemperatureK'] };
  const fail = (kind, msg) => Object.assign(new Error(msg || kind), { kind }); // kind: kulcs | sok | nap | nincs | halozat | hiba

  class Cloud {
    constructor(key, o = {}) { this.key = key; this.fetch = o.fetch || ((u, p) => fetch(u, p)); this.pause = o.pause || 15000; this.until = 0; this.n = 0; let used = 0; this.tally = o.tally || { get: () => used, add: () => { used++; } }; } // tally: a mai kérések száma
    async call(path, body) {
      const w = this.until - Date.now(); if (w > 0) await sleep(w);
      this.tally.add(); const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000); let r, j;
      try {
        r = await this.fetch(API + path, { method: body ? 'POST' : 'GET', headers: { 'Govee-API-Key': this.key, 'Content-Type': 'application/json' }, body: body && JSON.stringify({ requestId: 'l' + Date.now() + '-' + ++this.n, payload: body }), signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        j = await r.json().catch(() => ({}));
      } catch (e) { throw fail('halozat'); } finally { clearTimeout(t); }
      const code = r.status !== 200 ? r.status : j && j.code !== undefined ? +j.code : 200, msg = String((j && (j.message || j.msg)) || '');
      if (code === 200) return j;
      if (code === 401 || code === 403) throw fail('kulcs', msg);
      if (code === 429) {
        const ms = +(r.headers && r.headers.get('Retry-After')) * 1000 || this.pause; if (ms > 600000 || /10,?000|24 hours|per day/i.test(msg)) throw fail('nap', msg); // elfogyott a napi keret: nincs mire várni
        this.until = Date.now() + ms; throw fail('sok', msg);
      }
      throw fail(/offline|not exist/i.test(msg) ? 'nincs' : 'hiba', code + ' ' + msg);
    }
    // csak a vezérelhető lámpák; a csoportokat és más eszközöket kihagyja
    async lights() {
      const j = await this.call('/user/devices');
      return (j.data || []).filter(d => /^H[0-9A-F]{4}$/i.test(d.sku) && d.device && (d.capabilities || []).some(c => c.instance === 'powerSwitch') && d.capabilities.some(c => c.instance === 'colorRgb' || c.instance === 'brightness')).map(d => ({ sku: d.sku, device: d.device, name: d.deviceName || d.sku }));
    }
  }

  // a típus mozgó effektjei: a Govee sajátjai és a Govee appban készített (DIY) effektek
  Cloud.prototype.effects = async function (dev) {
    const ask = async path => { for (let i = 0; ; i++) try { return await this.call(path, { sku: dev.sku, device: dev.device }); } catch (e) { if (e.kind !== 'sok' || i > 1) throw e; } };
    const list = (j, own) => ((j.payload && j.payload.capabilities) || []).flatMap(c => ((c.parameters && c.parameters.options) || []).filter(o => o && o.name && o.value !== undefined).map(o => ({ n: String(o.name).slice(0, 30), own, t: c.type, i: c.instance, v: o.value })));
    const diy = ask('/device/diy-scenes').then(j => list(j, true), e => { if (e.kind === 'kulcs' || e.kind === 'halozat') throw e; return []; }); // nem minden típusnál van
    const [a, b] = await Promise.all([ask('/device/scenes').then(j => list(j, false), e => { if (e.kind !== 'hiba') throw e; return []; }), diy]); return [...b, ...a];
  };

  // Egy lámpa a felhőn át: azonnal mutatja a kívánságot, és mindig csak a legutolsót küldi el.
  class Net {
    constructor(cloud, dev, changed, failed) { this.cloud = cloud; this.dev = { sku: dev.sku, device: dev.device }; this.changed = changed; this.failed = failed || (() => {}); this.real = {}; this.want = {}; this.state = 'uj'; this.busy = false; this.seq = 0; this.sentAt = 0; }
    get ok() { return this.state === 'jo'; }
    get pending() { return Object.keys(this.want).length > 0; }
    set(p) {
      this.want = C.merge(this.want, p); this.seq++; this.changed(); clearTimeout(this.t);
      this.t = setTimeout(() => this._pump(), p.on !== undefined && !p.bri ? 0 : 250); // húzás közben kivárja a végét
    }
    async _send(cap, value) {
      this.sentAt = Date.now(); const [type, instance] = CAP[cap];
      await this.cloud.call('/device/control', { ...this.dev, capability: { type, instance, value } }); this.sentAt = Date.now();
    }
    async _pump() {
      if (this.busy) return; this.busy = true; let tries = 0;
      while (this.pending) {
        const w = this.want, r = this.real;
        try {
          if (w.on === false) { if (r.on !== false) await this._send('on', 0); r.on = false; if (this.want === w) this.want = {}; }
          else if (w.on && !r.on) { await this._send('on', 1); r.on = true; if (this.want === w) delete w.on; }
          else if (w.fx) { const x = w.fx, o = x.by && x.by[this.dev.sku]; if (o) { this.sentAt = Date.now(); await this.cloud.call('/device/control', { ...this.dev, capability: { type: o.t, instance: o.i, value: o.v } }); this.sentAt = Date.now(); r.fx = x; if (w.bri) r.bri = undefined; r.rgb = null; r.k = 0; this.seen = null; } if (w.fx === x) delete w.fx; }
          else if (w.bri) { const v = w.bri; if (r.bri !== v) await this._send('bri', v); r.bri = v; if (w.bri === v) delete w.bri; }
          else if (w.col) { const c = w.col; if (!C.sameCol(r, c)) await (c.k ? this._send('k', c.k) : this._send('rgb', c.rgb[0] << 16 | c.rgb[1] << 8 | c.rgb[2])); r.rgb = c.rgb; r.k = c.k; r.fx = null; if (w.col === c) delete w.col; }
          else delete w.on;
          this.state = 'jo'; tries = 0; this.changed();
        } catch (e) {
          if (e.kind === 'sok' && ++tries < 5) { this.waiting = true; this.changed(); await sleep(50); continue; } // a call() kivárja a szünetet
          if (e.kind === 'halozat' && ++tries < 3) { await sleep(1000); continue; }
          this.want = {}; if (e.kind !== 'nap') this.state = e.kind; this.failed(e); this.changed(); // nem hajtjuk végre percekkel később, amikor már senki nem várja
        } finally { this.waiting = false; }
      }
      this.busy = false;
    }
    // mozgó hangulat egy lépése: csendben, újrapróbálás nélkül; a hiba fajtáját adja vissza
    async drift(rgb) {
      if (this.busy || this.pending) return; this.busy = true; const r = this.real;
      try { await this._send('rgb', rgb[0] << 16 | rgb[1] << 8 | rgb[2]); if (!this.want.col) { r.rgb = rgb; r.k = 0; r.fx = null; } this.changed(); }
      catch (e) { if (e.kind === 'nincs' || e.kind === 'kulcs') { this.state = e.kind; this.changed(); } return e.kind || 'hiba'; }
      finally { this.busy = false; if (this.pending) this._pump(); }
    }
    async refresh() {
      if (this.asking || this.pending || Date.now() - this.sentAt < 5000) return; // a felhő pár mp-ig még a régi állapotot adja vissza
      this.asking = true; const seq = this.seq;
      try {
        const j = await this.cloud.call('/device/state', this.dev), v = {}; ((j.payload && j.payload.capabilities) || []).forEach(c => { v[c.instance] = c.state && c.state.value; });
        if (seq !== this.seq) return;
        const num = x => typeof x === 'number' ? x : undefined, on = v.powerSwitch === true ? 1 : num(v.powerSwitch), r = this.real;
        this.state = v.online === false || on === undefined ? 'nincs' : 'jo';
        if (on !== undefined) r.on = on === 1; if (num(v.brightness) > 0) r.bri = v.brightness;
        const k = num(v.colorTemperatureK) || 0, c = num(v.colorRgb);
        // effekt közben a felhő egy állandó színt ad vissza; ha az megváltozik, máshol állítottak színt
        if (r.fx) { const now = k + '/' + c; if (!this.seen) this.seen = now; if (this.seen === now && r.on) return; r.fx = null; } r.k = k; r.rgb = k ? C.kelvinRgb(k) : c ? [c >> 16 & 255, c >> 8 & 255, c & 255] : null;
      } catch (e) { if (e.kind !== 'sok' && e.kind !== 'nap') { this.state = e.kind; if (e.kind === 'kulcs') this.failed(e); } } finally { this.asking = false; this.changed(); }
    }
  }

  // Saját mozgó színek wifin. A Govee korlátozza a kéréseket, ezért lámpánként csak pár mp-enként lép (minél több a lámpa, annál ritkábban),
  // azonos színnél nem küld, és ha a hangulat ennél gyorsabb volna, lelassítja, hogy egy szín se maradjon ki.
  // items: [{ net, track, skip?() }]; clock: a hangulat ideje mp-ben
  class Drift {
    constructor(cloud, items, o = {}) {
      Object.assign(this, { cloud, items, min: 1000, per: 250, limit: 9500, stopped: () => {}, slowed: () => {}, clock: 0, slow: 0 }, o);
      this.last = Date.now(); this.items.forEach((x, i) => { x.due = this.last + this.pace * (i + 1) / this.items.length; }); this.t = setInterval(() => this.tick(), o.every || 100);
    }
    get live() { return this.items.filter(x => x.net.ok && x.net.real.on && !(x.skip && x.skip())); }
    get pace() { return Math.max(Math.max(this.min, this.live.length * this.per) * (this.cloud.tally.get() > this.limit / 2 ? 2 : 1), this.slow); } // a napi keret felénél ritkít
    // egy átúszásra legalább 4 lépés jusson, különben ugrásnak látszik; a hosszan álló, gyorsan váltó hangulatnál elég, hogy egy szín se maradjon ki
    get scale() { const p = this.pace / 1000; return Math.max(1, ...this.live.map(({ track: t }) => Math.max(2 * p / C.stepOf(t), t.sec > 0 && t.sec * 4 >= (t.hold || 0) ? 4 * p / t.sec : 0))); }
    stop() { clearInterval(this.t); this.t = null; }
    tick() {
      const now = Date.now(), dt = Math.min(now - this.last, 1500); this.last = now;
      if (this.cloud.until > now) return; // szünetben az idő is áll, hogy utána ne ugorjon a szín
      this.clock += dt / 1000 / this.scale;
      if (this.cloud.tally.get() >= this.limit) { this.stop(); return this.stopped(); }
      const pace = this.pace;
      this.live.forEach(x => {
        if (x.due > now || x.net.busy || x.net.pending) return; const c = C.trackColor(x.track, this.clock, true), r = x.net.real, end = x.track.colors.some(k => k.every((v, i) => v === c[i]));
        if (r.rgb && !r.k && c.every((v, i) => Math.abs(v - r.rgb[i]) < (end ? 1 : 12))) return; // apró változásért nem küld, de a kitartott színt pontosan eléri
        x.due = Math.max(x.due + pace, now + pace / 2); // egyenletes ütem
        x.net.drift(c).then(e => { if (e === 'nap') { if (this.t) { this.stop(); this.stopped(); } } else if (e === 'sok') { this.slow = Math.min(15000, pace * 1.5); this.slowed(this.slow); } else if (e) x.due = Date.now() + 60000; });
      });
    }
  }

  // "GVH600D0003" és { sku:'H600D', device:'11:22:C0:EB:32:C1:00:03' } ugyanaz a lámpa: a név vége az azonosító vége (pár típusnál eggyel több)
  function same(name, dev) {
    if (!name || C.modelOf(name) !== dev.sku) return false; const end = /([0-9A-F]{4})$/i.exec(name), h = dev.device.replace(/:/g, '').slice(-4); if (!end || h.length < 4) return false;
    const d = parseInt(end[1], 16) - parseInt(h, 16); return d === 0 || d === 1;
  }
  Object.assign(root, { Cloud, Net, Drift, sameLamp: same }); if (typeof module !== 'undefined') module.exports = { Cloud, Net, Drift, same };
})(typeof window !== 'undefined' ? window : globalThis);
