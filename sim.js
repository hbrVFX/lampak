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
        if (op === 'pick') { const x = lamps.find(x => !m.have.includes(x.id) && (!m.name || x.name === m.name)); if (x) picked.add(x.id); return Promise.resolve(x ? { id: x.id, name: x.name } : null); }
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
