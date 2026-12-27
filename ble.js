// Web Bluetooth-kapcsolat (iPhone-on a Bluefy böngésző, PC-n és Androidon a Chrome).
// A lámpa azonosítója a neve (pl. GVH600D0003), mert az minden telefonon ugyanaz.
// Az iPhone kényes: egyszerre csak egy lámpához csatlakozunk, a bontást megvárjuk, és minden lépésnek van időkorlátja.
(function (root) {
  const SVC = '00010203-0405-0607-0809-0a0b0c0d1910', NTF = '00010203-0405-0607-0809-0a0b0c0d2b10', CTL = '00010203-0405-0607-0809-0a0b0c0d2b11';
  const PRE = ['GVH', 'ihoment_', 'Govee_', 'GBK_'].map(namePrefix => ({ namePrefix }));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const limit = (p, ms, what) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error('időtúllépés: ' + what)), ms); p.then(v => { clearTimeout(t); ok(v); }, e => { clearTimeout(t); no(e); }); });
  root.WebBle = function (o) {
    const T = Object.assign({ connect: 10000, step: 8000 }, o), dev = {}, live = {}, want = {}, closing = {};
    let cb = () => {}, queue = Promise.resolve();
    const known = navigator.bluetooth.getDevices ? navigator.bluetooth.getDevices().then(a => a.forEach(d => { if (d.name) dev[d.name] = d; }), () => {}) : Promise.resolve();
    function drop(id, why) {
      const c = live[id]; if (!c) return; delete live[id]; c.dead = true;
      if (c.ntf) c.ntf.removeEventListener('characteristicvaluechanged', c.onData);
      c.d.removeEventListener('gattserverdisconnected', c.onGone);
      if (c.d.gatt.connected || !c.up) closing[id] = new Promise(done => { // megvárja a bontás jelzését, hogy az ne az új kapcsolatot érje
        const end = () => { c.d.removeEventListener('gattserverdisconnected', end); clearTimeout(t); done(); }, t = setTimeout(end, 1500);
        c.d.addEventListener('gattserverdisconnected', end); try { c.d.gatt.disconnect(); } catch (e) { } if (!c.up) setTimeout(end, 300);
      });
      if (why) cb({ ev: 'disconnected', id, why });
    }
    async function attempt(id, tok) {
      await known; const d = dev[id];
      if (!d) { delete want[id]; return cb({ ev: 'needpick', id }); }
      if (closing[id]) { await closing[id]; delete closing[id]; }
      if (want[id] !== tok) return;
      const c = live[id] = { d, chain: Promise.resolve() };
      c.onGone = () => { if (!c.dead && !d.gatt.connected) drop(id, 'a kapcsolat megszakadt'); };
      c.onData = e => { const v = e.target.value; if (!c.dead) cb({ ev: 'data', id, hex: Core.hex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) }); };
      d.addEventListener('gattserverdisconnected', c.onGone);
      try {
        const g = d.gatt.connect(); g.then(() => { if (c.dead && !live[id]) d.gatt.disconnect(); }, () => {}); // elkésett siker: elengedi
        const s = await limit((await limit(g, T.connect, 'csatlakozás')).getPrimaryService(SVC), T.step, 'szolgáltatás');
        const ctl = await limit(s.getCharacteristic(CTL), T.step, 'csatorna'), n = await limit(s.getCharacteristic(NTF), T.step, 'csatorna');
        n.addEventListener('characteristicvaluechanged', c.onData); c.ntf = n;
        await limit(n.startNotifications(), T.step, 'értesítés'); if (c.dead) return;
        c.ctl = ctl; c.up = true; cb({ ev: 'connected', id });
      } catch (e) { if (!c.dead) drop(id, (e && e.message) || 'hiba'); }
    }
    return {
      on(f) { cb = f; },
      release() { Object.keys(live).forEach(id => { delete want[id]; drop(id); }); }, // bezáráskor, hogy a lámpa újra látható legyen
      async send(op, m) {
        if (op === 'connect') { const tok = want[m.id] = {}; drop(m.id); queue = queue.then(() => want[m.id] === tok && attempt(m.id, tok)).catch(() => {}); }
        if (op === 'disconnect') { delete want[m.id]; drop(m.id); }
        if (op === 'write') {
          const c = live[m.id]; if (!c || !c.ctl) return; const b = Core.unhex(m.hex);
          // egyszerre csak egy írás mehet; a hibát a visszaigazolás hiánya jelzi a vezérlőmagnak
          c.chain = c.chain.then(() => c.dead ? 0 : limit(c.ctl.writeValueWithoutResponse ? c.ctl.writeValueWithoutResponse(b) : c.ctl.writeValue(b), 2000, 'írás')).catch(() => {});
        }
        if (op === 'pick') { // a böngésző saját listáját nyitja meg; csak koppintásból hívható
          try { const d = await navigator.bluetooth.requestDevice({ filters: m.exact ? [{ namePrefix: m.name }] : m.sku ? ['GV', 'ihoment_', 'Govee_', 'GBK_'].map(p => ({ namePrefix: p + m.sku })) : PRE, optionalServices: [SVC] }); if (!d || !d.name) return null; dev[d.name] = d; return { id: d.name, name: d.name }; }
          catch (e) { if (e && (e.name === 'NotFoundError' || e.name === 'AbortError')) return null; throw e; } // bezárta a listát
        }
      }
    };
  };
})(window);
