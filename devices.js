import { Devices, kinds, pins, adcPins, relayPins } from './device-api.js';

const api = new Devices();
const el = id => document.getElementById(id);
const dialog = el('device-dialog');
const native = api.native;
const ios = native && Boolean(globalThis.webkit?.messageHandlers?.LoRaNative);
const roles = { owner:'Propietario', control:'Control', view:'Solo lectura' };
const boards = { gateway:'Mando y mensajes', forwarder:'Repetidor', output:'Relé o sensor', unconfigured:'C3 sin configurar' };
const icons = ['', 'power', 'contact', 'analog', 'temp', 'temp', 'light'];
const tints = ['', 'lime', 'green', 'green', 'blue', 'blue', 'amber'];
const kindName = id => kinds.find(k => k.id === id)?.label ?? 'Equipo';
const number = new Intl.NumberFormat('es-AR', {maximumFractionDigits:2});
const clock = new Intl.DateTimeFormat('es-AR', {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', second:'2-digit',hourCycle:'h23'});
const gateway = () => api.connected && api.board === 'gateway';
const freeSlot = d => [1,2,3,4].find(slot => !d.grants.some(g => g.slot === slot));
const canSet = d => d.kind === 1 && (d.role === 'owner' || d.role === 'control');
const responses = new Map();
let records = [], selected = null, revoking = null;
let ready = false, job = null, active = true, resumeWhenClosed = null;
let resuming = false;

function show(id, visible) {
  el(id).hidden = !visible;
}

function message(id, text = '', style) {
  const node = el(id);
  if (style) node.className = style;
  node.textContent = text;
  node.hidden = !text;
}

function reveal(id) {
  el(id).scrollIntoView({block:'nearest'});
}

function errorText(e) {
  if (e?.name === 'NotFoundError' || e?.name === 'AbortError') return 'Cancelaste la conexión. Volvé a elegir la C3 cuando quieras.';
  const msg = e instanceof Error ? e.message : '';
  if (!msg || msg.length > 320 || /[a-zA-Z0-9+/_=-]{40}/.test(msg)) {
    return 'No se pudo completar la operación. Revisá la conexión y el permiso del equipo.';
  }
  return msg;
}

function setBusy(value) {
  el('app').inert = value;
  el('panels').inert = value;
  el('dismiss').disabled = value;
  el('activity').textContent = '';
}

function progress(text) {
  if (!job) return;
  if (!dialog.open) el('activity').textContent = text;
  if (dialog.open) {
    message('panel-notice', text, 'note wait');
    reveal('panel-notice');
  } else if (job.row) {
    paint(job.row, {pending:text});
  } else {
    message('connection-alert', text, 'note wait');
  }
}

function failure(msg) {
  if (dialog.open) {
    const changingAccess = !el('grant').hidden || (!el('confirm').hidden && revoking !== null);
    if (!el('manage').hidden || (changingAccess && !gateway())) {
      openManage(selected);
    }
    message('panel-alert', msg);
    reveal('panel-alert');
  } else {
    message('connection-alert', msg, 'alert');
    reveal('connection-alert');
  }
}

// Only the foreground user action owns the radio. Never retry a missing
// confirmation here. The protocol handles delivery, including a routed retry.
async function run(text, perform, complete, row) {
  if (!active || job) return;
  const focus = document.activeElement;
  const current = job = {row};
  message('panel-alert');
  message('notice');
  message('connection-alert');
  setBusy(true);
  progress(text);
  let result, error;
  try {
    result = await perform();
  } catch (e) {
    error = errorText(e);
  }
  if (!active || current !== job) return;
  if (ready) {
    try {
      const list = await api.list();
      if (current !== job) return;
      records = list;
    } catch {
      error ||= 'No se pudo actualizar tu lista local. Volvé a abrir Dispositivos para comprobar el resultado.';
    }
  }
  if (current !== job) return;
  message('panel-notice');
  message('connection-alert');
  job = null;
  setBusy(false);
  if (row) responses.set(row.device.id, error ? {error} : {report:result});
  render();
  if (row) {
    // A refresh can reorder the list. Associate replies and focus with the same device.
    const card = el('device-' + records.findIndex(d => d.id === row.device.id));
    if (card) {
      el('activity').textContent = row.device.name + ' · ' + card.querySelector('.response').innerText;
      if (focus?.dataset.act) card.querySelector('[data-act="'+focus.dataset.act+'"]')?.focus({preventScroll:true});
    }
    return;
  }
  if (focus?.isConnected && focus.matches('button')) focus.focus({preventScroll:true});
  if (error) return failure(error);
  complete?.(result);
}

api.onProgress = progress;

async function query(device, op) {
  const report = await api.act(device.id,op);
  const {values,at,elapsedMs,hops} = report || {};
  if (![0,1,2].includes(hops) || !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
      !Number.isFinite(at) || !Number.isFinite(new Date(at).getTime()) ||
      !Array.isArray(values) || !Number.isFinite(values[0]) ||
      (device.kind <= 2 && ![0,1].includes(values[0])) ||
      ([4,5].includes(device.kind) && !Number.isFinite(values[1]))) {
    throw new Error('La C3 devolvió una respuesta incompleta. Revisá la placa y el cableado.');
  }
  return report;
}

function rowAction(row, op) {
  const {device:d} = row;
  if (job || !active || !gateway() || (op !== 'read' && !canSet(d))) return;
  responses.delete(d.id);
  run('Esperando a la C3…', () => query(d, op), null, row);
}

function reading(kind, values) {
  const [a,b] = values;
  switch (kind) {
    case 1: return a === 1 ? 'Salida encendida' : 'Salida apagada';
    case 2: return a === 1 ? 'Contacto activo' : 'Contacto inactivo';
    case 3: return number.format(a) + ' / 4095';
    case 4:
    case 5: return number.format(a) + ' °C  ·  ' + number.format(b) + ' % HR';
    case 6: return number.format(a) + ' lx';
    default: return 'Sin lectura';
  }
}

function paint({node,device}, state) {
  if (!node) return;
  const output = node.querySelector('.response');
  let title = 'Sin consultar', detail = '', css = 'unknown';
  if (state?.pending) {
    title = state.pending;
    css = 'wait';
  } else if (state?.error) {
    title = 'Sin confirmar';
    detail = state.error;
    if (canSet(device)) detail += ' Consultá la salida antes de repetir una orden.';
    css = 'unconfirmed';
  } else if (state?.report) {
    const {hops, values, elapsedMs, at} = state.report;
    const route = ['Directo', '1 repetidor', '2 repetidores'][hops];
    title = reading(device.kind, values);
    detail = 'Última respuesta · ' + clock.format(at) + ' · ' + route + ' · ' + number.format(elapsedMs / 1000) + ' s';
    css = 'measured';
  }
  output.className = 'response ' + css;
  output.querySelector('strong').textContent = title;
  output.querySelector('p').textContent = detail;
}

function renderList() {
  const list = el('device-list');
  show('empty', ready && !records.length);
  const items = records.map((device, index) => {
    const node = el('item').content.firstElementChild.cloneNode(true);
    const row = {node,device};
    node.id = 'device-' + index;
    const title = node.querySelector('h2');
    title.textContent = device.name;
    title.id = 'name-' + index;
    node.setAttribute('aria-labelledby',title.id);
    node.querySelector('.kind').textContent = kindName(device.kind) + ' · ' + roles[device.role];
    const icon = node.querySelector('.glyph');
    icon.dataset.tint = tints[device.kind];
    icon.querySelector('use').setAttribute('href', '#i-' + icons[device.kind]);
    const options = node.querySelector('.options');
    options.setAttribute('aria-label', 'Administrar ' + device.name);
    options.addEventListener('click', () => openManage(device.id));
    for (const action of node.querySelectorAll('[data-act]')) {
      const op = action.dataset.act;
      if (op !== 'read' && !canSet(device)) {
        action.remove();
        continue;
      }
      action.disabled = !gateway();
      action.setAttribute('aria-label', action.textContent + ' · ' + device.name);
      action.addEventListener('click', () => rowAction(row,op));
    }
    paint(row, responses.get(device.id));
    return node;
  });
  list.replaceChildren(...items);
}

function render() {
  const connected = api.connected;
  const available = ready && api.supported;
  let title = 'Conectá tu C3';
  let hint = ios ? 'Conectá el adaptador USB MIDI (ESP32-S3) al iPhone y alimentá la C3 de mando por separado.' :
    'Usá una C3 de mando para consultar y controlar tus equipos por radio.';
  if (!api.supported) {
    title = 'USB no disponible';
    hint = native ? 'Revisá el adaptador y los permisos de USB.' :
      'Abrí la página HTTPS en Chrome o Edge con acceso USB. En iPhone usá la app y el adaptador S3.';
  } else if (connected) {
    title = gateway() ? 'Mando conectado' : boards[api.board] || 'Placa conectada';
    hint = gateway() ? 'Si el equipo no responde, el mando prueba por repetidores. Una consulta puede tardar 30 s y un cambio hasta 1 min.' :
      'Para controlar los equipos, desconectá esta placa y conectá una C3 de mando.';
    if (api.board === 'unconfigured') {
      hint = native ? 'Prepará esta placa con el instalador web en una computadora.' :
        'Abrí Configurar por USB y elegí la función de esta placa.';
    }
  }
  document.querySelector('.station').classList.toggle('connected',connected);
  el('usb-state').textContent = connected ? 'USB conectado' : 'USB sin conectar';
  el('connection-state').textContent = title;
  el('connection-hint').textContent = hint;
  el('connect-gateway').disabled = !available && !connected;
  el('connect-gateway').querySelector('span').textContent = connected ? 'Desconectar C3' :
    (ios ? 'Conectar por USB MIDI' : 'Conectar C3 por USB');
  el('import-code').disabled = !ready;
  if (native) el('privacy-note').textContent = 'Esta lista queda en este teléfono. Solo ves tus equipos y los que te compartieron.';
  show('provision', !native);
  show('storage-note', ready && !api.persistent);
  el('configure').disabled = !available;
  if (native || !available) {
    el('intro').textContent = 'Importá un código de acceso o un respaldo. Podés preparar tus placas desde el instalador web en una computadora.';
    el('first').textContent = 'Ingresar código';
  }
  el('setup-connect').disabled = !available;
  el('setup-connect').textContent = connected ? 'Desconectar' : 'Conectar C3 por USB';
  el('setup-state').textContent = connected ? 'Placa actual · ' + boards[api.board] : 'Conectá solo la C3 que vas a preparar.';
  updateSave();
  renderList();
}

api.onDisconnect = () => {
  el('consent').checked = false;
  if (!ready || !active || job) return;
  render();
  const msg = 'Se desconectó la C3. Revisá el cable y volvé a conectarla por USB.';
  if (dialog.open && (!el('setup').hidden || !el('manage').hidden || !el('grant').hidden || (!el('confirm').hidden && revoking !== null))) {
    failure(msg);
  } else {
    message('connection-alert',msg,'alert');
  }
};

function connect() {
  const fromSetup = dialog.open && !el('setup').hidden;
  const after = () => {
    if (fromSetup) dialog.scrollTop = 0;
  };
  if (api.connected) {
    run('Liberando la placa…', () => api.close(),after);
  } else {
    run('Elegí la C3 y permití el acceso por USB…', () => api.connect(),after);
  }
}
el('connect-gateway').addEventListener('click',connect);
el('setup-connect').addEventListener('click', () => {
  el('consent').checked = false;
  connect();
});

function clearCredentials() {
  el('token').value = '';
  el('token').setCustomValidity('');
  el('code').value = '';
  el('copy-result').textContent = '';
}

function panel(name, title) {
  if (job || !active) return;
  clearCredentials();
  message('panel-alert');
  message('panel-notice');
  for (const section of el('panels').children) section.hidden = section.id !== name;
  el('dialog-title').textContent = title;
  if (!dialog.open) dialog.showModal();
  el('dialog-title').focus({preventScroll:true});
  dialog.scrollTop = 0;
}

function dismiss() {
  clearCredentials();
  el('guest').value = '';
  el('consent').checked = false;
  if (dialog.open) dialog.close();
}

el('dismiss').addEventListener('click', dismiss);
dialog.addEventListener('cancel', event => {
  if (job) event.preventDefault();
  else clearCredentials();
});
dialog.addEventListener('close', () => {
  if (!dialog.open) clearCredentials();
});
for (const b of document.querySelectorAll('[data-done]')) b.addEventListener('click', dismiss);
for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', () => openManage(selected));

function openJoin() {
  panel('join','Importar código');
}

el('import-code').addEventListener('click',openJoin);
el('token').addEventListener('input', () => el('token').setCustomValidity(''));
el('first').addEventListener('click', () => {
  if (native || !api.supported) openJoin();
  else openSetup();
});
el('import-form').addEventListener('submit', event => {
  event.preventDefault();
  const code = el('token').value.trim();
  if (!code) {
    el('token').setCustomValidity('Pegá el código completo para continuar.');
    el('token').reportValidity();
    return;
  }
  clearCredentials();
  run('Comprobando el código…', () => api.importCode(code), record => {
    dismiss();
    responses.delete(record.id);
    renderList();
    message('notice',record.name + ' se agregó a tu lista. Consultá el equipo para verificar el acceso.');
    reveal('notice');
  });
});

function gpioOptions(list, initial) {
  return list.map(n => new Option('GPIO ' + n, n, n === initial, n === initial));
}

function setKind() {
  const kind = Number(el('kind').value);
  const choices = kind === 1 ? relayPins : kind === 3 ? adcPins : pins;
  el('pin').replaceChildren(...gpioOptions(choices,3));
  el('pin-label').textContent = kind >= 4 ? 'Datos · SDA' : 'Puerto GPIO';
  el('aux-label').textContent = kind >= 4 ? 'Reloj · SCL' : 'Nivel activo';
  el('aux').replaceChildren(...(kind >= 4 ? gpioOptions(pins,4) :
    [new Option('Alto',1), new Option('Bajo',0)]));
  el('aux').disabled = kind === 3;
  show('aux-wrap',kind !== 3);
  updatePins();
}

function updatePins() {
  const kind = Number(el('kind').value);
  if (kind >= 4) {
    for (const option of el('aux').options) option.disabled = option.value === el('pin').value;
    if (el('aux').value === el('pin').value) el('aux').value = String(pins.find(pin => pin !== Number(el('pin').value)));
  }
  const high = el('aux').value === '1';
  let hint;
  if (kind === 1) {
    hint = 'Encender usa nivel ' + (high ? 'alto' : 'bajo') + '. Usá un módulo de relé con entrada de 3,3 V y una resistencia externa que lo mantenga apagado al arrancar.';
  } else if (kind === 2) {
    hint = 'El contacto se informa como activo al leer nivel ' + (high ? 'alto' : 'bajo') + '.';
  } else if (kind === 3) {
    hint = 'Lectura sin convertir del ADC1, entre 0 y 4095.';
  } else {
    hint = (kind === 6 ? 'Iluminación en lux' : 'Temperatura en °C y humedad relativa en %') + '. Elegí dos pines distintos para el bus I²C.';
  }
  el('pin-detail').textContent = hint;
}

function updateRole() {
  const role = el('role').value;
  const output = role === 'output';
  show('output-fields',output);
  for (const input of el('output-fields').querySelectorAll('select,input')) input.disabled = !output;
  if (output && Number(el('kind').value) === 3) el('aux').disabled = true;
  el('role-detail').textContent = {
    output:'Esta C3 queda en el equipo. Para manejarlo usá otra C3 de mando.',
    gateway:'Conectá esta C3 a tu teléfono o computadora para enviar mensajes y órdenes por radio.',
    forwarder:'Dejala alimentada en un lugar con señal. Reenvía paquetes de dispositivos cifrados sin leerlos. No retransmite el chat.'
  }[role];
}

function updateSave() {
  el('save').disabled = native || !api.connected || !el('consent').checked;
}

function openSetup() {
  if (native || !ready || !api.supported) return;
  el('setup-form').reset();
  el('name').setCustomValidity('');
  el('kind').replaceChildren(...kinds.map(k => new Option(k.label,k.id)));
  updateRole();
  setKind();
  updateSave();
  panel('setup','Configurar por USB');
}

el('configure').addEventListener('click',openSetup);
el('role').addEventListener('change',updateRole);
el('kind').addEventListener('change',setKind);
el('pin').addEventListener('change',updatePins);
el('aux').addEventListener('change',updatePins);
function requireConsent(e) {
  if (e.target !== el('consent')) el('consent').checked = false;
  el('name').setCustomValidity('');
  updateSave();
}
el('setup-form').addEventListener('input',requireConsent);
el('setup-form').addEventListener('change',requireConsent);

el('setup-form').addEventListener('submit', event => {
  event.preventDefault();
  if (native || !api.connected || !el('consent').checked) return;
  const board = el('role').value;
  const config = {board};
  if (board === 'output') {
    const name = el('name').value.trim();
    if (!name) {
      el('name').setCustomValidity('Elegí un nombre para el equipo.');
      el('name').reportValidity();
      return;
    }
    const kind = Number(el('kind').value);
    const pin = Number(el('pin').value);
    const aux = kind === 3 ? 0 : Number(el('aux').value);
    Object.assign(config,{name,kind,pin,aux});
  }
  el('consent').checked = false;
  updateSave();
  run('Guardando la configuración por USB…', () => api.configure(config), record => {
    selected = record?.id ?? null;
    show('saved-code',Boolean(record));
    el('saved-info').textContent = 'Soltá BOOT. ' + (record ?
      'Guardá tu respaldo privado. Para usar ' + record.name + ', dejá la placa alimentada y conectá una C3 de mando a este dispositivo.' :
      board === 'gateway' ? 'Tu C3 quedó lista para enviar órdenes y mensajes. Volvé a conectarla por USB si hace falta.' :
        'El repetidor funciona con alimentación. Ubicalo donde reciba señal de ambos extremos.');
    panel('saved',record ? 'Equipo guardado' : 'Configuración guardada');
  });
});

function current() {
  return records.find(item => item.id === selected);
}

function grantRow(g) {
  const li = document.createElement('li');
  li.className = 'grant-row';
  const name = document.createElement('span');
  name.dir = 'auto';
  const label = g.label || 'Acceso ' + g.slot;
  name.textContent = label;
  const meta = document.createElement('small');
  meta.textContent = roles[g.role] + ' · ' + g.slot + '/4';
  name.append(meta);
  li.append(name);
  function button(text, danger, handler) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.setAttribute('aria-label',text + ' · ' + label);
    if (danger) {
      b.className = 'text-danger';
      b.disabled = !gateway();
    }
    b.addEventListener('click',handler);
    li.append(b);
  }
  button('Ver código', false, () => {
    run('Buscando el código local…', () => api.invitation(selected,g.slot), code => showSecret(code,g.role));
  });
  button('Revocar', true, () => {
    revoking = g.slot;
    el('confirm-info').textContent = 'Todas las copias de este código perderán acceso cuando la C3 lo confirme. Quienes lo usaron conservan los datos que ya recibieron.';
    el('confirm-go').textContent = 'Revocar por radio';
    panel('confirm','¿Revocar ' + label + '?');
  });
  return li;
}

function openManage(id) {
  selected = id;
  revoking = null;
  const device = current();
  if (!device) return dismiss();
  const {name,kind,pin,aux,role,grants} = device;
  let info = kindName(kind) + ' · ' + roles[role];
  if (role === 'owner' && Number.isInteger(pin)) {
    if (kind >= 4) info += ' · SDA ' + pin + ' / SCL ' + aux;
    else info += ' · GPIO ' + pin + (kind === 3 ? '' : aux ? ' · Activo en alto' : ' · Activo en bajo');
  }
  if (kind === 1) info += '. El estado indica el nivel del pin. No verifica la carga conectada.';
  el('device-summary').textContent = info;
  show('owner',role === 'owner');
  el('grants').replaceChildren();
  if (role === 'owner') {
    el('grants').append(...grants.map(grantRow));
    el('permission-note').textContent = gateway() ?
      'Última lista guardada · ' + grants.length + ' de 4. Actualizá para comprobar los permisos por radio.' :
      'Lista local · ' + grants.length + ' de 4. Conectá una C3 de mando para verificar o cambiar los permisos.';
    el('refresh-grants').disabled = !gateway();
    el('add-grant').disabled = !gateway() || !freeSlot(device);
    el('add-grant').textContent = freeSlot(device) ? 'Crear invitación' : 'Cuatro accesos en uso';
  }
  panel('manage',name);
}

el('refresh-grants').addEventListener('click', () => {
  if (current()?.role !== 'owner' || !gateway()) return;
  run('Consultando los permisos por radio…', () => query(current(),'read'), report => {
    responses.set(selected,{report});
    renderList();
    openManage(selected);
    message('panel-notice','Permisos confirmados por radio.','note');
  });
});

function describePermission() {
  const d = current();
  el('scope').textContent = el('permission').value === 'view' ?
    'Podrá consultar ' + d.name + '. No podrá modificar el equipo ni administrar permisos.' :
    'Podrá encender, apagar y consultar ' + d.name + '. Los permisos los administrás vos.';
}

el('add-grant').addEventListener('click', () => {
  const d = current();
  if (!gateway() || d?.role !== 'owner' || !freeSlot(d)) return;
  el('guest').value = '';
  el('permission').value = 'view';
  el('permission').disabled = d.kind !== 1;
  describePermission();
  panel('grant','Compartir ' + d.name);
});
el('permission').addEventListener('change', describePermission);
el('grant-form').addEventListener('submit', event => {
  event.preventDefault();
  const d = current();
  if (!gateway() || d?.role !== 'owner' || !freeSlot(d)) return;
  const role = d.kind === 1 ? el('permission').value : 'view';
  const args = {slot:freeSlot(d), role, label:el('guest').value.trim()};
  run('Esperando la autorización de la C3…', () => api.grant(d.id,args), code => showSecret(code,role));
});

el('remove').addEventListener('click', () => {
  revoking = null;
  const d = current();
  if (!d) return;
  el('confirm-info').textContent = d.role === 'owner' ?
    'Guardá tu respaldo antes de quitar el equipo. Perderás la clave y las copias locales de invitaciones. La C3 y los permisos existentes seguirán activos.' :
    'Se elimina tu acceso de esta lista. El código mantiene su permiso hasta que lo revoque el propietario.';
  el('confirm-go').textContent = 'Quitar de mi lista';
  panel('confirm','¿Quitar ' + d.name + '?');
});

el('confirm-go').addEventListener('click', () => {
  const d = current();
  if (!d) return;
  if (revoking !== null) {
    if (!gateway() || d.role !== 'owner') return;
    run('Esperando que la C3 confirme la revocación…', () => api.revoke(d.id,revoking), () => {
      openManage(d.id);
      message('panel-notice','Acceso revocado por la C3.','note');
    });
  } else {
    run('Quitando el registro local…', () => api.remove(d.id), () => {
      responses.delete(d.id);
      dismiss();
      message('notice','Se quitó ' + d.name + ' de tu lista local.');
      reveal('notice');
    });
  }
});

function showSecret(code, role) {
  if (document.hidden) return dismiss();
  panel('secret',role ? 'Invitación · ' + roles[role] : 'Respaldo privado');
  el('secret-info').textContent = role ?
    'Compartí este código en privado. Cualquier persona que lo tenga podrá usar el permiso hasta que lo revoques.' :
    'Este código da control total del equipo y sus permisos. Guardalo en privado. Para compartir el acceso, creá una invitación.';
  el('code').value = code;
}
function backup() {
  if (current()?.role !== 'owner') return;
  run('Preparando tu respaldo local…', () => api.recover(selected), code => showSecret(code));
}
el('backup').addEventListener('click', backup);
el('saved-code').addEventListener('click', backup);
el('copy').addEventListener('click',async () => {
  const field = el('code');
  const code = field.value;
  if (!dialog.open || !code || el('secret').hidden) return;
  try {
    await navigator.clipboard.writeText(code);
    if (code === field.value) el('copy-result').textContent = 'Código copiado. Mantenelo en privado.';
  } catch {
    if (code !== field.value) return;
    field.focus();
    field.select();
    el('copy-result').textContent = 'Seleccionamos el código para que puedas copiarlo manualmente.';
  }
});

function suspend() {
  resuming = false;
  if (!active) return;
  active = false;
  job = null;
  setBusy(true);
  dismiss();
  responses.clear();
  records = [];
  renderList();
  resumeWhenClosed = api.close().catch(() => {});
}

async function resume() {
  if (active || resuming || !resumeWhenClosed) return;
  resuming = true;
  await resumeWhenClosed;
  if (!resuming || active) return;
  resuming = false;
  active = true;
  start(false);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (dialog.open && !el('secret').hidden) dismiss();
    clearCredentials();
  }
});
window.addEventListener('pagehide', suspend);
window.addEventListener('pageshow',resume);
window.addEventListener('loraphone-suspend',suspend);
window.addEventListener('loraphone-resume',resume);

function start(setup) {
  run('Abriendo tu lista local…',async () => {
    if (!ready) await api.init();
    ready = true;
  }, () => {
    if (setup && !native) openSetup();
  });
}

start(new URLSearchParams(location.search).get('setup') === '1');
// The installer can be the first visit, before the chat has prepared the offline shell.
if (!native && window.isSecureContext && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
