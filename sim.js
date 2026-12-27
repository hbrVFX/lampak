// Szimulált lámpák: ugyanazt az üzenetformát tudják, mint az iPhone-os rész, így a felület a PC-n is kipróbálható.
(function (root) {
  function Sim(o) {
    o = Object.assign({ loss: 0, delay: 60, connect: 900 }, o); const C = root.Core || require('./core.js');
    const mk = (id, name, rssi, on, bri, rgb) => ({ id, name, rssi, on, bri, rgb, k: 0, up: false, off: false, t: [0, 0, 0, 0x80, 0, 0, 0, 0x80, 0, 0, 0, 0x80, 0, 0, 0, 0x80] });
    const lamps = o.lamps || [mk('s1', 'ihoment_H6004_0001', -80, true, 60, [255, 127, 0]), mk('s2', 'GVH600D0002', -88, true, 50, [0, 180, 255]), mk('s3', 'GVH600D0003', -74, false, 40, [255, 60, 60]), mk('s4', 'GVH60080004', -93, false, 80, [255, 255, 255])];
    let cb = () => {}; /* forget: újranyitáskor minden lámpát újra ki kell választani, mint a Bluefyban */ const picked = new Set(); const by = id => lamps.find(l => l.id === id), later = (f, ms) => setTimeout(f, ms);
    const say = (l, ...b) => { if (Math.random() >= o.loss) later(() => l.up && cb({ ev: 'data', id: l.id, hex: C.hex(C.frame(...b)) }), o.delay); };
    const self = {
      lamps, log: [], on(f) { cb = f; }, emit: m => cb(m),
      send(op, m = {}) {
        const l = by(m.id);
        if (op === 'pick') { const x = lamps.find(x => !m.have.includes(x.id) && (!m.name || x.name === m.name) && (!m.sku || x.name.includes(m.sku))); if (x) picked.add(x.id); return Promise.resolve(x ? { id: x.id, name: x.name } : null); }
        if (op === 'connect' && !l) later(() => cb({ ev: 'needpick', id: m.id }), 0);
        if (op === 'connect' && l) later(() => { if (o.forget && !picked.has(l.id)) return cb({ ev: 'needpick', id: l.id }); if (l.off) return cb({ ev: 'disconnected', id: l.id, why: 'nem található' }); l.up = true; cb({ ev: 'connected', id: l.id }); }, o.connect);
        if (op === 'disconnect' && l) l.up = false;
        if (op === 'write' && l && l.up && !l.off) {
          const b = C.unhex(m.hex); self.log.push([l.id, m.hex]);
          if (Math.random() < o.loss) return;
          if (b[0] === 0xAA) { if (b[1] === 1) say(l, 0xAA, 1, l.on ? 1 : 0); if (b[1] === 4) say(l, 0xAA, 4, l.bri); if (b[1] === 0x23) say(l, 0xAA, 0x23, 0xFF, ...l.t); if (b[1] === 5) say(l, 0xAA, 5, 0x0D, ...l.rgb, l.k >> 8, l.k & 255); return; }
          if (b[1] === 1) l.on = b[2] === 1;
          if (b[1] === 4) { l.bri = b[2]; l.on = true; }
          if (b[1] === 5) { l.rgb = [b[3], b[4], b[5]]; l.k = b[6] << 8 | b[7]; l.on = true; }
          if (b[1] === 0x23) l.t.splice(b[2] * 4, 4, ...b.slice(3, 7));
          say(l, 0x33, b[1]);
        }
      },
      drop(id) { const l = by(id); l.up = false; cb({ ev: 'disconnected', id }); }
    };
    return self;
  }
  root.Sim = Sim; if (typeof module !== 'undefined') module.exports = Sim;
})(typeof window !== 'undefined' ? window : globalThis);

// Szimulált Govee-felhő: a fetch helyére tehető.
(function (root) {
  root.SimCloud = function (o) {
    o = Object.assign({ delay: 150, key: 'jo', limit: 100 }, o); const cap = (type, instance) => ({ type: 'devices.capabilities.' + type, instance });
    const mk = (sku, device, deviceName, on, brightness, colorRgb) => ({ sku, device, deviceName, type: 'devices.types.light', online: true, v: { powerSwitch: on, brightness, colorRgb, colorTemperatureK: 0 }, capabilities: [cap('on_off', 'powerSwitch'), cap('range', 'brightness'), cap('color_setting', 'colorRgb'), cap('color_setting', 'colorTemperatureK')] });
    const devs = [mk('H6004', '11:22:C0:EB:32:C1:00:01', 'Nappali lámpa', 1, 60, 0xFF7F00), mk('H600D', '11:22:C0:EB:32:C1:00:02', 'Állólámpa', 1, 50, 0x00B4FF), mk('H600D', '11:22:C0:EB:32:C1:00:03', 'Íróasztal', 0, 40, 0xFF3C3C),
      { sku: 'BaseGroup', device: '123', deviceName: 'Csoport', capabilities: [cap('on_off', 'powerSwitch')] }, { sku: 'H5179', device: '1:2:3:4:5:6:7:8', deviceName: 'Hőmérő', capabilities: [cap('property', 'sensorTemperature')] }];
    const f = async (url, p) => {
      await new Promise(r => setTimeout(r, o.delay)); if (f.down) throw new TypeError('Failed to fetch'); f.calls.push(url.split('/').pop());
      const send = (status, j) => ({ status, json: async () => j, headers: { get: () => null } });
      if (p.headers['Govee-API-Key'] !== o.key) return send(401, { message: 'Unauthorized' });
      if (f.day) return send(429, { message: 'rate limited! the limit is 10000 requests every 24 hours.' }); if (f.block > 0) { f.block--; return send(429, {}); }
      if (/user\/devices$/.test(url)) return send(200, { code: 200, message: 'success', data: devs });
      const q = JSON.parse(p.body).payload, d = devs.find(d => d.device === q.device && d.sku === q.sku); if (!d) return send(400, { code: 400, msg: 'devices not exist' });
      if (/scenes$/.test(url)) {
        const own = /diy/.test(url), names = own ? (d.sku === 'H600D' ? ['Saját láva'] : []) : d.sku === 'H600D' ? ['Sunrise', 'Aurora', 'Fire', 'Ocean', 'Forest', 'Candlelight', 'Rainbow', 'Meteor'] : ['Sunrise', 'Aurora', 'Candlelight', 'Romantic'];
        return send(200, { code: 200, msg: 'success', payload: { capabilities: names.length ? [{ type: own ? 'devices.capabilities.diy_color_setting' : 'devices.capabilities.dynamic_scene', instance: own ? 'diyScene' : 'lightScene', parameters: { options: names.map((name, i) => ({ name, value: own ? 900 + i : { paramId: 4000 + i + (d.sku === 'H600D' ? 100 : 0), id: 3000 + i } })) } }] : [] } });
      }
      if (/state$/.test(url)) return send(200, { code: 200, msg: 'success', payload: { capabilities: [{ instance: 'online', state: { value: d.online } }, ...Object.entries(d.v).map(([instance, value]) => ({ instance, state: { value } }))] } });
      if (!d.online) return send(200, { code: 400, msg: 'device offline' });
      const c = q.capability; d.v[c.instance] = c.value; if (c.instance === 'colorRgb') d.v.colorTemperatureK = 0; f.sent.push([d.device.slice(-2), c.instance, c.value]); return send(200, { code: 200, msg: 'success' });
    };
    return Object.assign(f, { devs, calls: [], sent: [], block: 0, down: false });
  }; if (typeof module !== 'undefined') module.exports.SimCloud = root.SimCloud;
})(typeof window !== 'undefined' ? window : globalThis);
