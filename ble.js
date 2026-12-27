// Web Bluetooth-kapcsolat (iPhone-on a Bluefy böngésző, PC-n és Androidon a Chrome).
// A lámpa azonosítója a neve (pl. GVH600D0003), mert az minden telefonon ugyanaz.
(function (root) {
  const SVC = '00010203-0405-0607-0809-0a0b0c0d1910', NTF = '00010203-0405-0607-0809-0a0b0c0d2b10', CTL = '00010203-0405-0607-0809-0a0b0c0d2b11';
  root.WebBle = function () {
    const dev = {}, live = {}; let cb = () => {};
    const known = navigator.bluetooth.getDevices ? navigator.bluetooth.getDevices().then(a => a.forEach(d => { if (d.name) dev[d.name] = d; }), () => {}) : Promise.resolve();
    function drop(id, tell) {
      const c = live[id]; if (!c) return; delete live[id]; c.dead = true;
      if (c.ntf) c.ntf.removeEventListener('characteristicvaluechanged', c.onData);
      c.d.removeEventListener('gattserverdisconnected', c.onGone);
      try { c.d.gatt.disconnect(); } catch (e) { }
      if (tell) cb({ ev: 'disconnected', id });
    }
    async function connect(id) {
      await known; const d = dev[id];
      if (!d) return cb({ ev: 'needpick', id });
      drop(id); const c = live[id] = { d, chain: Promise.resolve() };
      c.onGone = () => { if (!c.dead) drop(id, true); };
      c.onData = e => { const v = e.target.value; if (!c.dead) cb({ ev: 'data', id, hex: Core.hex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) }); };
      d.addEventListener('gattserverdisconnected', c.onGone);
      try {
        const g = await d.gatt.connect(); if (c.dead) return;
        const s = await g.getPrimaryService(SVC);
        c.ctl = await s.getCharacteristic(CTL); const n = await s.getCharacteristic(NTF);
        await n.startNotifications(); if (c.dead) return;
        c.ntf = n; n.addEventListener('characteristicvaluechanged', c.onData);
        cb({ ev: 'connected', id });
      } catch (e) { if (!c.dead) drop(id, true); }
    }
    return {
      on(f) { cb = f; },
      async send(op, m) {
        if (op === 'connect') connect(m.id);
        if (op === 'disconnect') drop(m.id);
        if (op === 'write') {
          const c = live[m.id]; if (!c || !c.ctl) return; const b = Core.unhex(m.hex);
          // egyszerre csak egy írás mehet; a hibát a visszaigazolás hiánya jelzi a vezérlőmagnak
          c.chain = c.chain.then(() => c.dead ? 0 : c.ctl.writeValueWithoutResponse ? c.ctl.writeValueWithoutResponse(b) : c.ctl.writeValue(b)).catch(() => {});
        }
        if (op === 'pick') { // a böngésző saját listáját nyitja meg; csak koppintásból hívható
          const filters = m.name ? [{ name: m.name }] : ['GVH', 'ihoment_', 'Govee_', 'GBK_'].map(namePrefix => ({ namePrefix }));
          try { const d = await navigator.bluetooth.requestDevice({ filters, optionalServices: [SVC] }); if (!d.name) return null; dev[d.name] = d; return { id: d.name, name: d.name }; }
          catch (e) { if (e && e.name === 'NotFoundError') return null; throw e; } // bezárta a listát
        }
      }
    };
  };
})(window);
