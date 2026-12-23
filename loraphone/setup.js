import { createCode, CryptoBox } from './room.js';

const el = id => document.getElementById(id);

// The code exists only while the share dialog is open. A saved CryptoKey cannot be exported.
export async function setupRoom(changed, canForget, { direct = false, onRestoreError, onForget } = {}) {
  const dialog = el('room-dialog');
  const note = el('room-alert');
  const generated = el('new-code');
  const input = el('room-input');
  const video = el('scan-video');
  const qr = el('room-qr');
  const scan = el('scan-room');
  const hint = el('share-hint').textContent;
  let camera = null;
  scan.hidden = !window.isSecureContext || !navigator.mediaDevices?.getUserMedia;
  if (direct) {
    el('forget-confirm').querySelector('p').textContent =
      'Vas a borrar la clave, los mensajes y los borradores de ambos lados de esta sala en este dispositivo. Para volver a vincularla necesitás el código original.';
  }
  let key = null;
  try {
    key = await CryptoBox.restore();
    if (direct && !globalThis.indexedDB) onRestoreError?.();
  } catch {
    if (direct) onRestoreError?.();
  }
  let saved = Boolean(key);
  let working = false;
  el('room-note').hidden = Boolean(crypto.subtle);

  function stopScan() {
    const session = camera;
    if (!session) return;
    camera = null;
    session.end?.();
    clearTimeout(session.timeout);
    for (const track of session.stream?.getTracks() ?? []) track.stop();
    video.pause();
    video.srcObject = null;
    el('scan-panel').hidden = true;
    el('join-panel').hidden = Boolean(key);
    el('room-title').textContent = 'Vincular sala';
  }

  function reset() {
    stopScan();
    qr.hidden = true;
    qr.width = qr.height = 0;
    el('share-hint').textContent = hint;
    generated.value = input.value = note.textContent = '';
    el('forget-confirm').hidden = true;
    el('forget').hidden = false;
    el('share-panel').hidden = true;
    el('room-panel').hidden = !key;
    el('join-panel').hidden = Boolean(key);
    el('room-title').textContent = key ? 'Sala vinculada' : 'Vincular sala';
    el('fingerprint').textContent = key ? key.fingerprint.match(/.{4}/g).join(' ') : '';
    el('key-state').textContent = saved
      ? 'La clave está guardada en este dispositivo. Conservá el código por si borrás los datos.'
      : 'Clave temporal. Al recargar, tenés que ingresar el código de nuevo.';
  }

  function open() {
    reset();
    dialog.showModal();
  }

  async function action(callback, failure) {
    if (working) return;
    working = true;
    note.textContent = '';
    try {
      await callback();
    } catch {
      note.textContent = failure;
    } finally {
      working = false;
    }
  }

  function use(value) {
    return action(async () => {
      key = await CryptoBox.fromCode(value);
      saved = await key.remember().catch(() => false);
      await changed(key);
      reset();
      dialog.close();
    }, 'No se pudo usar ese código. Revisá que esté completo y que coincidan mayúsculas y minúsculas.');
  }

  scan.addEventListener('click', async () => {
    if (working || key || camera || !dialog.open || document.hidden) return;
    const session = camera = {};
    note.textContent = input.value = '';
    el('room-title').textContent = 'Escanear QR';
    el('scan-note').textContent = 'Esperando acceso a la cámara…';
    el('join-panel').hidden = true;
    el('scan-panel').hidden = false;
    el('stop-scan').focus({preventScroll:true});
    dialog.scrollTop = 0;
    function fail(message) {
      if (camera !== session) return;
      stopScan();
      note.textContent = message;
      scan.focus();
    }
    const failed = () => fail('No se pudo leer la cámara. Podés reintentar o pegar el código de sala.');
    session.timeout = setTimeout(() => fail('Se cerró la cámara. Tocá Escanear QR para reintentar.'), 90000);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio:false, video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}
      });
      if (session !== camera || !dialog.open || document.hidden) {
        stream.getTracks().forEach(track => track.stop());
        if (camera === session) stopScan();
        return;
      }
      session.stream = stream;
      stream.getVideoTracks()[0].addEventListener('ended',failed,{once:true});
      video.srcObject = stream;
      video.muted = true;
      const [module] = await Promise.all([import('./qr.js'),video.play()]);
      if (camera !== session) return;
      el('scan-note').textContent = 'Centrá el QR privado de la sala en el recuadro.';
      session.end = module.watchQR(video, code => {
        if (camera !== session || !dialog.open || document.hidden) return;
        stopScan();
        if (!/^LP1\.[\w-]{43}\.[A-F0-9]{8}$/.test(code)) {
          note.textContent = 'Ese QR no corresponde a una sala de LoRaPhone. Usá el QR de Crear código de sala.';
          scan.focus();
          return;
        }
        use(code);
      },failed);
    } catch (e) {
      if (e?.name === 'NotAllowedError') {
        fail('Permití la cámara en los ajustes de LoRaPhone para escanear. También podés pegar el código.');
      } else failed();
    }
  });
  el('stop-scan').addEventListener('click', () => { stopScan(); scan.focus(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopScan(); });
  window.addEventListener('loraphone-suspend', stopScan);
  el('open-room').addEventListener('click', open);
  el('start-room').addEventListener('click', open);
  el('known-code').addEventListener('click', () => { open(); input.focus(); });
  el('close-room').addEventListener('click', () => {
    if (!working) { stopScan(); dialog.close(); }
  });
  dialog.addEventListener('close', reset);
  dialog.addEventListener('cancel', e => { if (working) e.preventDefault(); });
  el('generate').addEventListener('click', () => action(async () => {
    const code = await createCode();
    if (!dialog.open) return;
    generated.value = code;
    el('join-panel').hidden = true;
    el('share-panel').hidden = false;
    try {
      const { drawQR } = await import('./qr.js');
      if (!dialog.open || generated.value !== code) return;
      drawQR(qr,code);
      qr.hidden = false;
      el('share-hint').textContent = 'En el otro equipo tocá Escanear QR. Guardá este código en privado antes de cerrar.';
    } catch { /* The text code also works on older local bridges. */ }
    el('copy-code').focus({preventScroll:true});
    dialog.scrollTop = 0;
  }, 'No se pudo generar la clave en este dispositivo.'));
  el('join-form').addEventListener('submit', event => {
    event.preventDefault();
    use(input.value);
  });
  el('copy-code').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(generated.value);
      note.textContent = 'Código copiado.';
    } catch {
      generated.focus();
      generated.select();
      note.textContent = 'Copiá el código seleccionado con el menú del teléfono.';
    }
  });
  el('accept-code').addEventListener('click', () => use(generated.value));
  el('forget').addEventListener('click', () => {
    if (!canForget()) {
      note.textContent = 'Terminá el envío y desconectá la C3 antes de cambiar de sala.';
      return;
    }
    el('forget').hidden = true;
    el('forget-confirm').hidden = false;
  });
  el('confirm-forget').addEventListener('click', () => action(async () => {
    if (!canForget()) {
      note.textContent = 'Terminá el envío y desconectá la C3 directa antes de quitar la clave.';
      return;
    }
    if (saved) await CryptoBox.forget(key);
    onForget?.(key);
    key.destroy();
    key = null;
    saved = false;
    await changed(null);
    reset();
    dialog.close();
  }, 'No se pudo quitar la clave guardada.'));
  window.addEventListener('pagehide', () => { dialog.close(); reset(); });
  return key;
}

let deferredInstall;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstall = event;
  el('install-app').hidden = false;
});
window.addEventListener('appinstalled', () => { el('install-app').hidden = true; });

// Only advertise offline use when the active worker has every file required for direct USB.
async function cached(worker) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = success => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(Boolean(success));
    };
    const timer = setTimeout(() => finish(false), 4000);
    channel.port1.onmessage = event => finish(event.data?.offline);
    worker.postMessage('check-offline', [channel.port2]);
  });
}

export async function setupOffline(direct, supported) {
  const label = el('offline');
  const info = el('install-info');
  el('install-app').onclick = async () => {
    if (!deferredInstall) return;
    const event = deferredInstall;
    deferredInstall = null;
    el('install-app').hidden = true;
    await event.prompt();
  };
  if (!window.isSecureContext || !('serviceWorker' in navigator)) {
    label.textContent = 'Instalación';
    info.textContent = 'Para instalar la app y usar USB directo, abrila desde HTTPS o localhost. El puente por red local necesita una conexión a esa red.';
    return;
  }

  label.textContent = direct ? 'Preparando…' : 'Instalación';
  info.textContent = 'Para enviar sin Wi-Fi, prepará tu C3 una vez con conexión y usá USB directo.';
  try {
    await navigator.serviceWorker.register('./sw.js');
    const worker = await Promise.race([
      navigator.serviceWorker.ready.then(registration => registration.active),
      new Promise(resolve => setTimeout(() => resolve(null), 9000)),
    ]);
    if (!worker || !await cached(worker)) throw new Error();
    if (direct && supported) label.textContent = 'Lista sin Wi-Fi';
    else label.textContent = 'Instalación';
    info.textContent = (supported
      ? 'La app está guardada. Prepará la placa con conexión y añadí la app a la pantalla de inicio. Con USB directo podés enviar sin Wi-Fi ni datos móviles.'
      : 'La app está guardada. El envío sin Wi-Fi requiere un navegador con Web Serial o WebUSB y una C3 preparada.')
      + (direct ? '' : ' El puente necesita la red local.');
  } catch {
    label.textContent = direct ? 'Ver instalación' : 'Instalación';
    info.textContent = 'Todavía no se guardaron todos los archivos. Volvé a abrir la app con conexión antes de apagar el Wi-Fi.';
  }
}
