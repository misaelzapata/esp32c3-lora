#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { CryptoBox, createCode, MAX_BYTES, validText } from '../loraphone/room.js';
import { Direct } from '../loraphone/direct.js';
import { listC3, NodePort, PortError } from './port.js';
import { Terminal } from './terminal.js';

const usage = [
  'LoRaPhone · Nodo de terminal',
  '  node cli/chat.js --list',
  '  node cli/chat.js --port PUERTO --side A --new',
  '  node cli/chat.js --port PUERTO --side B',
  'Agregá --receipts en ambas puntas para confirmar la recepción por la app.',
  'Elegí A o B. Usá --new en una sola punta. El código se ingresa en privado.',
].join('\n');
const commands = '/estado · /ayuda · /salir   |   Enter envía el texto que escribiste.';
class UserError extends Error {}

export function options(argv) {
  if (argv.length === 0 || (argv.length === 1 && ['--help', '-h'].includes(argv[0]))) return { help: true };
  if (argv.length === 1 && argv[0] === '--list') return { list: true };
  const args = {};
  for (let i = 0; i < argv.length; ++i) {
    const option = argv[i];
    if (option === '--new' && !args.create) args.create = true;
    else if (option === '--receipts' && !args.receipts) args.receipts = true;
    else if (option === '--port' && !args.path) args.path = argv[++i];
    else if (option === '--side' && !args.side) args.side = argv[++i];
    else throw new UserError(usage);
  }
  if (!['A', 'B'].includes(args.side) || !args.path || args.path.startsWith('-') ||
      /[\p{Cc}\p{Cf}]/u.test(args.path)) throw new UserError(usage);
  return args;
}

// Never allow a received control byte or a bidi override to alter the terminal.
export function visible(text) {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    c => '\\u' + c.codePointAt(0).toString(16).padStart(4, '0'));
}

async function chooseRoom(view, create) {
  if (create) {
    const code = await createCode();
    view.say('Código privado de la sala. Compartilo por un canal privado y guardalo en un lugar seguro.');
    view.say(code);
    const answer = await view.ask('Presioná Enter para ocultarlo y continuar. ', true);
    view.clear();
    return answer === null ? null : CryptoBox.fromCode(code);
  }
  for (;;) {
    const code = await view.ask('Pegá el código privado de la sala y presioná Enter. La entrada está oculta. ', true);
    if (code === null) return null;
    try { return await CryptoBox.fromCode(code); }
    catch { view.say('Código inválido. Volvé a pegarlo o salí con Ctrl+C.'); }
  }
}

function showStatus(view, { side, path }, room, state) {
  const inbox = state.inbox ? 'buzón activo' : 'recepción sólo con la sesión abierta';
  view.say('Nodo ' + side + ' · USB ' + visible(path) + ' · ' + inbox + (state.busy ? ' · ocupado' : ' · libre'));
  view.say('Huella de la sala  ' + room.fingerprint + '   |   Comparala con la otra punta.');
}

function reporter(view, side) {
  let lastIncoming = 0, rejected = 0;
  const outgoing = new Map();
  return state => {
    if (state.rejected > rejected) {
      rejected = state.rejected;
      view.say('Se descartaron datos incompletos o de otra sala.');
    }
    for (const m of state.messages) {
      if (m.from !== side && m.status === 'delivered' && m.id > lastIncoming) {
        view.say('[' + m.from + '] ' + visible(m.text));
        lastIncoming = m.id;
      }
      if (m.from !== side) continue;
      const stamp = m.progress + '/' + m.status;
      if (outgoing.get(m.id) === stamp) continue;
      outgoing.set(m.id,stamp);
      if (outgoing.size > 50) outgoing.delete(outgoing.keys().next().value);
      if (m.status === 'sending') view.say('Enviando ' + m.progress + '/' + m.parts);
      if (m.status === 'sent') view.say('Enviado. La otra C3 respondió a las partes. Lectura sin confirmar.');
      if (m.status === 'delivered') view.say('Entregado #' + m.id + '. La app de destino confirmó el texto. Lectura sin confirmar.');
      if (m.status === 'failed') view.say('Envío sin confirmar. No se volverá a enviar automáticamente.');
    }
  };
}

export async function chat(args, view, port = new NodePort(args.path), pollMs = 150) {
  const room = await chooseRoom(view, args.create);
  if (!room) return;
  const node = new Direct(args.side, room, port);
  let timer, closing = false, lost = false;
  try {
    view.say('Comprobando la C3 por USB…');
    await node.connect({receipts:args.receipts === true});
    const report = reporter(view, args.side);
    const refresh = async () => {
      const state = await node.snapshot();
      if (!closing) report(state);
    };
    node.onChange = refresh;
    node.run.then(() => {
      if (closing) return;
      lost = true;
      view.stop();
    });
    showStatus(view, args, room, await node.snapshot());
    view.say('Hasta ' + MAX_BYTES + ' bytes UTF-8. ' + commands);
    timer = setInterval(refresh, pollMs);
    while (node.connected) {
      const line = await view.ask('[' + args.side + '] ');
      if (line === null || line === '/salir') break;
      if (line === '/estado') showStatus(view, args, room, await node.snapshot());
      else if (line.startsWith('/')) view.say(commands);
      else if (!line.trim()) continue;
      else if (line.includes('LP1.')) view.say('No envíes códigos de sala por el chat.');
      else if (!validText(line)) view.say('El mensaje supera ' + MAX_BYTES + ' bytes UTF-8.');
      else if ((await node.snapshot()).busy) view.say('Todavía hay un envío en curso. El nuevo texto quedó sin enviar.');
      else {
        try {
          await node.send(args.side, line);
          await refresh();
        } catch { view.say('No se pudo preparar el envío.'); }
      }
    }
    if (lost) throw new PortError('Se perdió la conexión con la C3.');
  } finally {
    closing = true;
    clearInterval(timer);
    await node.close().catch(() => {});
    room.destroy();
  }
}

export async function main(argv, input = process.stdin, output = process.stdout) {
  const args = options(argv);
  if (args.help) return output.write(usage + '\n');
  if (args.list) {
    const paths = await listC3();
    return output.write((paths.length ? paths.join('\n') : 'No se encontraron puertos USB 303a:1001.') + '\n');
  }
  if (!input.isTTY || !output.isTTY) throw new UserError('Usá una terminal interactiva sin redirigir la entrada ni la salida.');
  const view = new Terminal(input, output);
  const stop = () => view.stop();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, stop);
  try { await chat(args, view); }
  finally {
    for (const signal of signals) process.off(signal, stop);
    view.dispose();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    const expected = error instanceof UserError || error instanceof PortError;
    process.stderr.write((expected ? error.message : 'No se pudo iniciar el nodo. Revisá la C3 y la instalación.') + '\n');
    process.exitCode = 1;
  });
}
