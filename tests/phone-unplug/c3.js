// Injected before the page loads. Stands in for the Android LoRaDroid bridge
// (UsbBridge.java) and for the C3 firmware command loop (firmware/src/lora_peer.h),
// so unplug, timeout and backlog cases run without a board or a cable.
// Failure codes and texts follow RadioProtocol.Failure.
(() => {
  const capacity = 512;
  const c3 = window.c3 = {
    attached: true, permission: true, open: false, mute: 0, writeTimeouts: 0,
    inbox: [], seq: 0, log: [], seen: new Set(),
  };
  const event = value => window.loraNativeEvent?.(value);
  const lines = (...items) => items.forEach((line, i) => setTimeout(() => event({ line }), 2 * (i + 1)));

  function firmware(line) {
    if (c3.mute > 0) { c3.mute--; return; }
    if (line === '') return;
    if (line === 'LORA?') return lines('LORA 1 SF6 812500 2441400 8');
    if (line === 'LORAINBOX?') return lines('LORAINBOX 1');
    let match = /^LORAPULL ([0-9a-f]{8})$/.exec(line);
    if (match) {
      const cursor = parseInt(match[1], 16);
      const item = c3.inbox.slice(-capacity).find(frame => frame.seq > cursor);
      if (item) return lines('LORABUF ' + item.seq.toString(16).padStart(8, '0') + ' ' + item.hex);
      // An empty inbox listens for INBOX_WAIT_MS before answering. Shortened here.
      return setTimeout(() => lines('LORANONE'), 40);
    }
    match = /^LORAPING ([0-9a-f]{16}) 0$/.exec(line);
    if (match) return lines('TXFIXEND 32 cycles 532480 for 13312', 'LORAREADY', 'LORADATA ' + match[1], 'LORAEND 3 2 2 0');
    lines('ERR args');
  }

  const failures = {
    usb_no_device: 'No se encontró una C3 en el puerto USB.',
    usb_permission_required: 'Conectá la C3 para autorizar el acceso USB.',
    usb_not_connected: 'Conectá la C3 primero.',
    usb_write_timeout: 'La C3 no aceptó el mensaje a tiempo.',
    usb_detached: 'Se desconectó la C3.',
  };

  window.LoRaDroid = {
    postMessage(json) {
      const message = JSON.parse(json);
      c3.log.push(message.op + (message.line ? ' ' + message.line.trim() : ''));
      const reply = (ok, code) => setTimeout(() => event(ok ? { id: message.id, ok }
        : { id: message.id, ok, code, error: failures[code] }), 1);
      if (message.op === 'open' || message.op === 'resume') {
        // RadioProtocol.access: a silent resume never shows the permission prompt.
        if (!c3.attached) return reply(false, 'usb_no_device');
        if (!c3.permission && message.op === 'resume') return reply(false, 'usb_permission_required');
        c3.permission = true;
        c3.open = true;
        return reply(true);
      }
      if (message.op === 'close') { c3.open = false; return reply(true); }
      if (message.op === 'write') {
        if (!c3.open) return reply(false, 'usb_not_connected');
        // The port stays open after a write timeout.
        if (c3.writeTimeouts > 0) { c3.writeTimeouts--; return reply(false, 'usb_write_timeout'); }
        reply(true);
        firmware(message.line.replace(/\n$/, ''));
      }
    },
  };

  c3.unplug = () => {
    c3.attached = false;
    if (c3.open) { c3.open = false; event({ disconnected: true, code: 'usb_detached', error: failures.usb_detached }); }
  };
  // Without a USB device filter in the manifest, Android forgets the grant on replug.
  c3.plug = (keepPermission = false) => { c3.attached = true; c3.permission = keepPermission; };
  c3.say = line => event({ line });
  c3.deliver = async (text, from = 'B') => {
    const { CryptoBox } = await import('/room.js');
    const { encode, hex } = await import('/wire.js');
    const room = await CryptoBox.fromBytes(new Uint8Array(32).fill(7));
    const box = await room.seal(from, text);
    for (const frame of encode(from, box)) c3.inbox.push({ seq: ++c3.seq, hex: hex(frame) });
  };

  // Every chat text that ever reached the DOM, to tell "never shown" from "scrolled out".
  new MutationObserver(() => {
    for (const copy of document.querySelectorAll('#messages .message .copy')) c3.seen.add(copy.textContent);
  }).observe(document, { childList: true, subtree: true, characterData: true });
})();
