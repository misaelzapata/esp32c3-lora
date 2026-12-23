import {Installer} from './installer.js'
import {FLASH, InstallError, loadFiles} from './images.js'

const el = id => document.getElementById(id)
const show = (id,visible) => { el(id).hidden = !visible }
const text = (id,value) => { el(id).textContent = value }
const kib = bytes => (bytes/1024).toFixed(1).replace('.',',')+' KiB'

export function mount({support,select,manifest}) {
  // Choose between two internal destinations only. Never follow a supplied URL.
  const devices = new URLSearchParams(location.search).get('next') === 'devices'
  if (devices) {
    el('home').setAttribute('href','./devices.html')
    text('home-label','Dispositivos')
    el('open').setAttribute('href','./devices.html?setup=1')
    text('open','Configurar por USB')
    el('alternate').setAttribute('href','./index.html?usb=1')
    text('alternate','Abrir mensajes')
  }
  let state = 'loading'
  let files, loader, installer, board, download
  let writing = false
  const available = support.secure && (support.serial || support.usb)
  const status = (title,detail = '',type = '') => {
    text('status-title',title)
    text('status-detail',detail)
    el('status').className = type
  }

  function update(next) {
    state = next
    const ready = state === 'ready'
    const selected = state === 'selected'
    const busy = ['loading','connecting','saving','writing'].includes(state)
    const complete = state === 'complete'
    show('choose',ready || state === 'connecting')
    show('selection',selected || state === 'saving')
    show('again',state === 'error' || complete)
    show('open',complete)
    show('alternate',complete)
    show('bar',busy)
    el('confirm').disabled = !selected
    el('install').disabled = !selected || !el('confirm').checked
    el('save').disabled = !selected
    el('connect').disabled = !ready
    el('connection').disabled = !ready
    el('release').disabled = !selected
    el('home').inert = writing
    document.body.dataset.state = state
    const step = complete ? 3 : selected || state === 'saving' || state === 'writing' ? 2 : 1
    for (const li of document.querySelectorAll('[data-step]')) {
      const i = Number(li.dataset.step)
      li.classList.toggle('done',i < step || complete)
      if (i === step) li.setAttribute('aria-current','step')
      else li.removeAttribute('aria-current')
    }
  }

  function progress(title,fraction) {
    text('status-title',title)
    if (Number.isFinite(fraction)) {
      el('bar').value = fraction
      text('percentage',Math.round(fraction*100)+' %')
    } else {
      el('bar').removeAttribute('value')
      text('percentage','')
    }
  }

  function clearBackup() {
    if (download) URL.revokeObjectURL(download)
    download = null
    el('download').removeAttribute('href')
    show('backup-file',false)
    show('save',true)
    text('backup-sha','')
  }

  async function release(reset) {
    let restarted = false
    if (loader) {
      if (reset) {
        try { await loader.after('hard_reset'); restarted = true } catch { /* physical reset may be needed */ }
      }
      try { await loader.transport.disconnect() } catch { restarted = false }
    }
    loader = installer = board = null
    el('confirm').checked = false
    clearBackup()
    return restarted
  }

  async function failure(error) {
    const interrupted = writing
    const canceled = error?.name === 'NotFoundError' || error?.name === 'AbortError'
    const detail = error instanceof InstallError ? error.message :
      interrupted ? 'El proceso se interrumpió. No se pudo confirmar la escritura. Revisá el cable y el respaldo antes de reintentar.' :
      state === 'loading' ? 'No se pudo verificar la descarga. Revisá tu conexión y recargá la página.' :
      'Cerrá cualquier aplicación que use el puerto y volvé a intentar. Si hace falta, usá el botón BOOT.'
    await release(!interrupted && !!board)
    writing = false
    text('percentage','')
    if (canceled && !interrupted && state === 'connecting') {
      status('Selección cancelada','Elegí la placa cuando estés listo.')
      update('ready')
      return
    }
    status(interrupted ? 'Instalación sin confirmar' : 'No se escribió en la placa',detail,'error')
    text('again','Volver a intentar')
    update('error')
  }

  async function start() {
    el('confirm').checked = false
    text('integrity','')
    if (!available) {
      status('USB no disponible', support.secure ?
        'Abrí el instalador en Chrome o Edge con acceso a USB. En Android necesitás un cable de datos OTG compatible.' :
        'Abrí la versión HTTPS del instalador o usá localhost para acceder a USB.','error')
      update('unsupported')
      return
    }
    update('loading')
    status('Verificando el firmware','Comprobamos los archivos antes de abrir el puerto USB.')
    progress('Verificando el firmware')
    try {
      files = await loadFiles(manifest)
      text('integrity','SHA-256 verificado')
      status('Firmware verificado','Desconectá las cargas, conectá una sola C3 por USB y cerrá los programas que usen el puerto. Al elegirla se reinicia para revisar su memoria.','ok')
      update('ready')
    } catch (error) { await failure(error) }
  }

  el('connect').addEventListener('click',async () => {
    if (state !== 'ready') return
    update('connecting')
    status('Esperando la placa','Elegí el puerto USB de Espressif en el selector del navegador.')
    progress('Esperando la placa')
    try {
      loader = await select(el('connection').value)
      status('Comprobando la C3','Leemos el modelo, las protecciones y las particiones. La memoria permanece intacta.')
      installer = new Installer(loader,manifest,files,progress)
      board = await installer.inspect()
      const initial = board.layout === 'empty'
      text('board','ESP32-C3 '+board.label+' · '+board.size.replace('MB',' MB'))
      text('percentage','')
      status(initial ? 'Instalación inicial' : 'Actualización de aplicación',initial ?
        'Las zonas de arranque, tabla y aplicación están vacías. Se instalarán los tres archivos.' :
        'La tabla de fábrica es compatible. Solo se reemplazará la aplicación en 0x10000.','ok')
      show('backup',!initial)
      text('confirm-label', initial ?
        'Desconecté las cargas y quiero instalar el cargador, la tabla y LoRaPhone en esta C3 vacía.' :
        'Desconecté las cargas y quiero reemplazar la aplicación actual por LoRaPhone.')
      text('install', initial ? 'Instalar en placa vacía' : 'Actualizar aplicación')
      el('confirm').checked = false
      update('selected')
    } catch (error) { await failure(error) }
  })

  el('confirm').addEventListener('change',() => update(state))
  el('save').addEventListener('click',async () => {
    if (state !== 'selected' || board.layout !== 'update') return
    el('confirm').checked = false
    update('saving')
    status('Preparando respaldo','La copia permanece en el navegador.')
    try {
      const {data,sha256} = await installer.backup()
      download = URL.createObjectURL(new Blob([data],{type:'application/octet-stream'}))
      el('download').href = download
      el('download').download = 'respaldo-c3-0x10000-'+sha256.slice(0,12)+'.bin'
      text('backup-sha',sha256)
      show('backup-file',true)
      show('save',false)
      text('percentage','')
      status('Copia preparada','Descargá el archivo y guardalo en privado antes de actualizar.','ok')
      update('selected')
    } catch (error) { await failure(error) }
  })

  el('release').addEventListener('click',async () => {
    if (state !== 'selected') return
    update('connecting')
    progress('Liberando el puerto')
    const reset = await release(true)
    status('Placa desconectada',reset ? 'Podés elegir otra C3.' : 'Reconectá el USB para iniciar la placa.')
    update('ready')
  })
  el('again').addEventListener('click',start)
  el('install').addEventListener('click',async () => {
    if (state !== 'selected' || !el('confirm').checked) return
    writing = true
    update('writing')
    status('Instalando','Mantené la página abierta y el cable conectado hasta el final.')
    try {
      await installer.install({confirmed:el('confirm').checked,layout:board.layout})
      progress('Reiniciando la C3')
      const reset = await release(true)
      writing = false
      const next = devices ? 'Elegí la función de la placa en Configurar por USB.' :
        'Abrí el chat o configurá la función de la placa.'
      const restart = reset ? '' : 'Desconectá y reconectá el USB. '
      status('Instalación verificada',restart +
        'Se conservó la configuración guardada en NVS. Una C3 nueva arranca como mando. ' + next,'ok')
      text('again','Preparar otra placa')
      update('complete')
    } catch (error) { await failure(error) }
  })

  window.addEventListener('beforeunload',event => {
    if (!writing) return
    event.preventDefault()
    event.returnValue = true
  })
  window.addEventListener('pagehide',() => {
    if (!writing) release(!!board)
  })
  window.addEventListener('pageshow',event => { if (event.persisted) location.reload() })

  show('connection-label',support.serial && support.usb)
  el('connection').value = support.serial ? 'serial' : 'usb'
  const usbGuidance = () => show('usb-info',available && el('connection').value === 'usb')
  el('connection').addEventListener('change',usbGuidance)
  usbGuidance()
  for (const [id,{name,address}] of Object.entries(FLASH)) {
    const item = document.createElement('li')
    const label = document.createElement('span')
    label.textContent = name+' · 0x'+address.toString(16)+' · '+kib(manifest[id].bytes)
    const hash = document.createElement('code')
    hash.textContent = manifest[id].sha256
    item.append(label,hash)
    el('digests').append(item)
  }
  text('release-date',manifest.date.slice(0,10))
  start()
}
