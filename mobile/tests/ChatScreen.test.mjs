import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {compileFunction} from 'node:vm';
import React, {act} from 'react';
import Renderer from 'react-test-renderer';

// Compile the same JSX and dependencies as the app, substituting only the
// native host views. React itself handles hooks, updates and effects here.
const require = createRequire(import.meta.url);
const expo = createRequire(require.resolve('expo/package.json'));
const {transformFileSync} = require('@babel/core');
const compiled = new Map();
const keyboardEvents = new Map();
let onState;
const requests = [];
const engine = {
  start: () => requests.push(['start']),
  post: (...args) => requests.push(args),
  restart: () => requests.push(['restart']),
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
const native = {
  NativeModules: {LoRaEngine: engine},
  NativeEventEmitter: class {
    constructor(module) { assert.equal(module, engine); }
    addListener(name, listener) {
      assert.equal(name,'LoRaState');
      onState = listener;
      return { remove: () => { onState = null; } };
    }
  },
  AppState: {addEventListener: () => ({remove() {}})},
  ...Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'ScrollView', 'Switch', 'Text', 'TextInput', 'View']
    .map(key => [key, key])),
  StyleSheet: {create: value => value, hairlineWidth: 1},
  Keyboard: {
    addListener: (name, callback) => {
      keyboardEvents.set(name, callback);
      return {remove: () => keyboardEvents.delete(name)};
    },
    dismiss() {},
  },
  useWindowDimensions: () => ({width: 320, height: 520, fontScale: 1}),
  FlatList: props => React.createElement('FlatList', props,
    props.data.map((item, index) => React.createElement(React.Fragment, {key: props.keyExtractor(item)},
      props.renderItem({item, index})))),
};

function load(name) {
  if (name === 'react-native') return native;
  if (name === 'react-native-safe-area-context') return {SafeAreaProvider: 'Provider', SafeAreaView: 'SafeArea'};
  if (name === 'expo-status-bar') return {StatusBar: 'StatusBar'};
  if (name === 'expo-clipboard') return {};
  if (name === 'expo-camera') return {CameraView: 'CameraView', useCameraPermissions: () => [{granted:true}, () => {}]};
  if (name === 'react-native-svg') return {__esModule:true,default:'Svg',Path:'Path'};
  if (!/^\.\/(Chat[A-Za-z]+|App|RoomPanel)$/.test(name)) return require(name);
  if (!compiled.has(name)) {
    const filename = fileURLToPath(new URL('../src/' + name + '.js', import.meta.url));
    const {code} = transformFileSync(filename, {
      configFile: false, babelrc: false, presets: [expo.resolve('babel-preset-expo')],
      caller: {name: 'metro', platform: 'android', engine: 'hermes', supportsStaticESM: false},
    });
    const exports = {};
    compileFunction(code, ['require', 'exports'], {filename})(load, exports);
    compiled.set(name, exports);
  }
  return compiled.get(name);
}
const ChatScreen = load('./ChatScreen').default;
const {archiveLabel, BYTE_LIMIT, calendar, clock, delivery, draftInfo, newIncoming, quotePrefix} = load('./ChatContent');

const inbound = {id: '1', from: 'B', to: 'A', text: '¿Llegaste?', status: 'delivered', createdAt: '2026-03-02T18:30:00Z'};
const failed = {...inbound, id: '2', from: 'A', to: 'B', text: 'Sí, ya llegué.', status: 'failed'};

test('UTF-8 limit counts actual bytes including emoji, combined marks and line breaks', () => {
  assert.equal(BYTE_LIMIT, 233);
  for (const value of ['t', 'ñ', '€', '🐦', '👩🏾‍💻', 'hola\nsí', '🌞'.repeat(58) + '!']) {
    assert.equal(draftInfo(value).bytes, Buffer.byteLength(value, 'utf8'));
    assert.equal(draftInfo(value).valid, true);
  }
  assert.deepEqual(draftInfo('x'.repeat(231) + 'ñ'), {bytes: 233, excess: 0, malformed: false, valid: true});
  assert.deepEqual(draftInfo('🌞'.repeat(59)), {bytes: 236, excess: 3, malformed: false, valid: false});
  for (const value of ['', '\t\n ', '\uD83D', 'a\uDFFF']) assert.equal(draftInfo(value).valid, false);
});

test('quoted text is visible, counted and never splits an emoji', () => {
  assert.equal(quotePrefix(inbound), '> B · ¿Llegaste?\n');
  assert.equal(quotePrefix({...failed, text: '  Uno\n dos  '}), '> A · Uno dos\n');
  const prefix = quotePrefix({...inbound, text: 'a'.repeat(59) + '😊 y algunos más'});
  assert.equal(prefix, '> B · ' + 'a'.repeat(59) + '…\n');
  assert.equal(draftInfo(prefix + 'Respuesta').malformed, false);
  assert.equal(draftInfo(prefix + 'x'.repeat(200)).valid, false);
});

test('local calendar labels group days across year boundaries', () => {
  const now = new Date(2026, 0, 1, 4, 3);
  const yesterday = new Date(2025, 11, 31, 23, 55).toISOString();
  const older = new Date(2025, 11, 30, 23, 55).toISOString();
  assert.equal(clock(now.toISOString()), '04:03');
  assert.equal(clock('bad-date'), '—');
  assert.equal(calendar(now.toISOString(), yesterday, now), 'Hoy');
  assert.equal(calendar(yesterday, older, now), 'Ayer');
  assert.equal(calendar(older, undefined, now), '30 dic 2025');
  assert.equal(calendar(older, older, now), '');
  assert.equal(calendar('bad-date', undefined, now), '');
});

test('radio progress and delivery do not imply a read receipt', () => {
  assert.deepEqual(delivery({status: 'sending', progress: 2, parts: 4}), {text: 'Enviando 2/4', current: 2, total: 4});
  assert.equal(delivery({status: 'sending', progress: 8, parts: 4}).current, 4);
  assert.equal(delivery({status: 'sending', progress: -1, parts: 4}).current, 0);
  assert.equal(delivery({status: 'sending'}).text, 'Enviando…');
  assert.equal(delivery({status: 'sent'}).text, 'Enviado por radio');
  assert.equal(delivery(inbound).text, 'Recibido por la app');
  assert.equal(delivery(failed).text, 'Sin confirmar');
  assert.equal(delivery({}).text, 'Sin confirmar');
});

test('new message count ignores self, status updates and replaced local histories', () => {
  const rows = [inbound, failed, {...inbound, id: '3'}, {...inbound, id: '4'}];
  assert.equal(newIncoming(rows, '1', 'B'), 2);
  assert.equal(newIncoming(rows, '1', 'A'), 1);
  assert.equal(newIncoming(rows, '4', 'B'), 0);
  assert.equal(newIncoming(rows, null, 'B'), 0);
  assert.equal(newIncoming(rows, 'old', 'B'), 0);
  assert.equal(newIncoming([], '4', 'B'), 0);
});

test('temporary history never claims durable storage', () => {
  assert.match(archiveLabel('saved'), /guardado/);
  assert.match(archiveLabel('temporary'), /temporal/);
  assert.match(archiveLabel('error'), /No se pudo guardar/);
  assert.match(archiveLabel('loading'), /Cargando/);
});

function mount(t, initial = {}) {
  const calls = [];
  const scrolls = [];
  let state = {ready: true, linked: true, connected: true, side: 'A', storage: 'saved', ...initial};
  const dispatch = (...args) => calls.push(args);
  const screen = () => React.createElement(ChatScreen, {state, dispatch});
  const createNodeMock = element => element.type === 'FlatList'
    ? {scrollToOffset: options => scrolls.push(options)}
    : element.type === 'TextInput' ? {focus() {}} : null;
  let tree;
  act(() => { tree = Renderer.create(screen(), {createNodeMock}); });
  t.after(() => act(() => tree.unmount()));
  function update(patch) {
    state = {...state, ...patch};
    act(() => tree.update(screen()));
  }
  const find = id => tree.root.findAll(node => typeof node.type === 'string' && node.props.testID === 'chat-' + id);
  function get(id) {
    const matches = find(id);
    assert.equal(matches.length, 1, 'expected one chat-' + id);
    return matches[0].props;
  }
  function fire(id, prop = 'onPress', value) {
    const item = get(id);
    assert.ok(!item.disabled, 'chat-' + id + ' must be interactive');
    act(() => { item[prop](value); });
  }
  return {calls, get, fire, update, scrolls, has: id => find(id).length > 0};
}

test('a gap in board frames warns about missing messages without inventing a message count', t => {
  const ui = mount(t, {inboxDropped: 19});
  const text = ui.get('alert').children;
  assert.match(text, /Pueden faltar mensajes/);
  assert.doesNotMatch(text, /19/);
  ui.fire('dismiss');
  assert.equal(ui.has('alert'), false);
  ui.update({error: 'USB desconectado'});
  assert.equal(ui.get('alert').children, 'USB desconectado');
});

test('first run, side selection, room, QR and private devices are available without sending', t => {
  const ui = mount(t, {ready: false, linked: false, connected: false});
  assert.equal(ui.has('draft'), false);
  assert.equal(ui.has('setup-room'), false);
  ui.update({ready: true});
  assert.equal(ui.get('side-A').accessibilityState.checked, true);
  ui.fire('side-B');
  ui.fire('setup-room');
  ui.fire('scan');
  ui.fire('devices');
  assert.deepEqual(ui.calls, [['side', 'B'], ['room'], ['scan'], ['devices']]);
});

test('USB connection, retry, disconnect and input remain under user control', t => {
  const ui = mount(t, {connected: false, draft: 'Hola'});
  assert.equal(ui.get('send').disabled, true);
  ui.fire('connect');
  ui.update({connecting: true});
  for (const id of ['send', 'side-B', 'devices', 'connect', 'room']) assert.equal(ui.get(id).disabled, true);
  ui.fire('draft', 'onChangeText', 'Hola B');
  ui.update({connecting: false, connected: true});
  assert.equal(ui.get('side-B').disabled, true);
  assert.equal(ui.get('send').disabled, false);
  ui.fire('connect');
  ui.update({connected: false, error: 'La C3 se desconectó'});
  assert.match(ui.get('connect').accessibilityLabel, /Reconectar/);
  ui.fire('dismiss');
  ui.fire('empty-connect');
  assert.deepEqual(ui.calls, [['connect'], ['draft', 'Hola B'], ['disconnect'], ['connect']]);
});

test('only explicitly submitted, valid text is sent, even during reception or a double tap', t => {
  const ui = mount(t, {receiving: true});
  for (const draft of [' \n', 'a'.repeat(234), '\uD800']) {
    ui.update({draft});
    assert.equal(ui.get('send').disabled, true);
  }
  const draft = '🌞'.repeat(58) + '.';
  ui.update({draft});
  assert.equal(ui.get('bytes').children.join(''), '233 / 233 bytes');
  assert.equal(ui.get('draft').submitBehavior, 'newline');
  ui.fire('send');
  ui.fire('send');
  ui.update({busy: true});
  for (const id of ['connect', 'send', 'room', 'devices']) assert.equal(ui.get(id).disabled, true);
  ui.fire('draft', 'onChangeText', 'Otro mensaje');
  assert.deepEqual(ui.calls, [['send', draft], ['draft', 'Otro mensaje']]);
});

test('messages use actual text for copy and reply and preserve the existing draft', t => {
  const ui = mount(t, {messages: [inbound], draft: 'Sí'});
  ui.fire('message-0');
  ui.fire('copy');
  ui.fire('message-0', 'onLongPress');
  ui.fire('reply');
  const draft = '> B · ¿Llegaste?\nSí';
  assert.deepEqual(ui.calls, [['copy', inbound.text], ['draft', draft]]);
  ui.update({draft});
  ui.fire('unquote');
  assert.deepEqual(ui.calls.at(-1), ['draft', 'Sí']);
  ui.update({draft: ''});
  ui.fire('message-0');
  ui.fire('reply');
  ui.update({draft: quotePrefix(inbound)});
  assert.equal(ui.get('send').disabled, true);
  ui.update({draft});
  ui.fire('send');
  assert.deepEqual(ui.calls.at(-1), ['send', draft]);
});

test('failed messages can be restored but never overwrite or automatically resend', t => {
  const ui = mount(t, {messages: [inbound, failed], draft: 'Pendiente'});
  assert.equal(ui.has('restore-1'), false);
  ui.fire('restore-0');
  assert.equal(ui.calls.length, 0);
  ui.update({draft: ''});
  ui.fire('restore-0');
  assert.deepEqual(ui.calls, [['restore', failed.text]]);
  ui.update({messages: [inbound, {...failed, status: 'delivered'}]});
  assert.equal(ui.has('restore-0'), false);
  assert.match(ui.get('message-0').accessibilityLabel, /Recibido por la app/);
});

test('echo is opt-in and specific to connected B, clear delegates confirmation to App', t => {
  const ui = mount(t, {draft: 'Borrador'});
  assert.equal(ui.has('echo'), false);
  ui.update({side: 'B', connected: false});
  assert.equal(ui.has('echo'), false);
  ui.update({connected: true});
  assert.equal(ui.get('echo').value, false);
  assert.equal(ui.calls.length, 0);
  ui.fire('echo', 'onValueChange', true);
  ui.update({echo: true, busy: true});
  ui.fire('echo', 'onValueChange', false);
  ui.update({echo: false, busy: false});
  ui.fire('more');
  ui.fire('clear');
  assert.deepEqual(ui.calls, [['echo', true], ['echo', false], ['clearHistory']]);
});

test('history anchoring preserves reading position and counts only new incoming messages', t => {
  const ui = mount(t, {messages: [inbound, failed]});
  assert.equal(ui.get('messages').inverted, true);
  ui.fire('messages', 'onScroll', {nativeEvent: {contentOffset: {y: 162}}});
  ui.update({messages: [inbound, failed, {...inbound, id: '3'}]});
  ui.fire('messages', 'onContentSizeChange');
  ui.fire('messages', 'onLayout');
  assert.equal(ui.scrolls.length, 0);
  assert.equal(ui.get('latest').accessibilityLabel, '1 mensaje nuevo');
  ui.fire('latest');
  assert.deepEqual(ui.scrolls, [{offset: 0, animated: true}]);
  ui.fire('messages', 'onScroll', {nativeEvent: {contentOffset: {y: 0}}});
  assert.equal(ui.has('latest'), false);
  ui.fire('messages', 'onContentSizeChange');
  assert.deepEqual(ui.scrolls.at(-1), {offset: 0, animated: false});
});

test('changing rooms clears selected messages and quote state', t => {
  const ui = mount(t, {fingerprint: '1234567890ABCDEF', messages: [inbound]});
  ui.fire('message-0');
  assert.equal(ui.has('reply'), true);
  ui.update({fingerprint: 'FEDCBA0987654321', messages: []});
  assert.equal(ui.has('reply'), false);
  assert.equal(ui.has('message-0'), false);
  assert.deepEqual(ui.calls, []);
});


test('clearing requires durable, accessible storage and something to remove', t => {
  const ui = mount(t, {messages: [inbound]});
  ui.fire('more');
  for (const storage of ['temporary', 'error', 'loading']) {
    ui.update({storage});
    assert.equal(ui.get('clear').disabled, true);
  }
  ui.update({storage: 'saved', messages: []});
  assert.equal(ui.get('clear').disabled, true);
  ui.update({draft: 'Mensaje pendiente'});
  assert.equal(ui.get('clear').disabled, false);
  assert.deepEqual(ui.calls, []);
});


test('compact keyboard layout retains access to devices, room and composer', t => {
  const ui = mount(t, {messages: [inbound], draft: 'Texto'});
  assert.equal(ui.has('devices'), true);
  act(() => { keyboardEvents.get('keyboardDidShow')(); });
  assert.equal(ui.has('devices'), false);
  assert.equal(ui.get('draft').value, 'Texto');
  assert.equal(ui.get('send').disabled, false);
  ui.fire('more');
  ui.fire('menu-devices');
  ui.fire('room');
  act(() => { keyboardEvents.get('keyboardDidHide')(); });
  assert.equal(ui.has('devices'), true);
  assert.deepEqual(ui.calls, [['devices'], ['room']]);
});

test('an updated version of a failed row loses its restore action and announces real progress', t => {
  const ui = mount(t, {messages: [failed]});
  assert.equal(ui.has('restore-0'), true);
  ui.update({busy: true, messages: [{...failed, status: 'sending', progress: 2, parts: 7}]});
  assert.equal(ui.has('restore-0'), false);
  assert.match(ui.get('message-0').accessibilityLabel, /Enviando 2\/7/);
  ui.update({busy: false, messages: [{...failed, status: 'sent'}]});
  assert.match(ui.get('message-0').accessibilityLabel, /Enviado por radio/);
  ui.update({messages: [{...failed, status: 'delivered'}]});
  assert.match(ui.get('message-0').accessibilityLabel, /Recibido por la app/);
  assert.deepEqual(ui.calls, []);
});


test('Expo root bridges QR, edits, incoming USB messages and renderer recovery to the visible screen', async t => {
  requests.length = 0;
  const App = load('./App').default;
  let tree;
  act(() => { tree = Renderer.create(React.createElement(App)); });
  t.after(() => act(() => tree.unmount()));
  assert.deepEqual(requests,[['start']]);
  const props = id => {
    const nodes = tree.root.findAll(n=>typeof n.type==='string' && n.props.testID===id);
    assert.equal(nodes.length,1,'missing '+id);
    return nodes[0].props;
  };
  const state = {ready:true,linked:false,draft:'',messages:[],side:'A',editSeq:0,storage:'saved'};
  const emit = patch => act(() => onState(JSON.stringify(Object.assign(state,patch))));
  emit({restart:true});
  await act(async()=>props('chat-scan').onPress());
  const scanner = tree.root.findByType('CameraView').props;
  const sample = ['LP1','A'.repeat(43),'00000000'].join('.');
  act(()=>{
    scanner.onBarcodeScanned({data:sample});
    scanner.onBarcodeScanned({data:sample});
  });
  assert.deepEqual(requests.slice(1),[['join',sample]]);
  emit({linked:true,connected:true,restart:false});
  assert.equal(tree.root.findAllByType('CameraView').length,0);
  act(()=>props('chat-draft').onChangeText('nuevo'));
  const [op,body] = requests.at(-1);
  assert.equal(op,'draft');
  assert.deepEqual(JSON.parse(body),{seq:1,text:'nuevo'});
  emit({messages:[inbound]});
  assert.match(props('chat-message-0').accessibilityLabel,/¿Llegaste\?/);
  assert.equal(props('chat-draft').value,'nuevo','an older radio update cannot erase an edit');
  emit({editSeq:1,draft:'nuevo'});
  act(()=>props('chat-send').onPress());
  assert.deepEqual(requests.at(-1),['send','nuevo']);
  emit({connected:false,messages:[inbound,failed],draft:'',error:'USB desconectado'});
  assert.equal(props('chat-alert').children,'USB desconectado');
  assert.equal(props('chat-draft').value,'');
  emit({restart:true,editSeq:0,draft:'recuperado',error:''});
  assert.equal(props('chat-draft').value,'recuperado');
  assert.equal(requests.filter(([action])=>action==='send').length,1);
});

test('inbound radio progress, inbox recovery and returning a receipt have distinct labels',t=>{
  const ui=mount(t,{loadingInbox:true});
  const label=()=>ui.get('link-status').children;
  assert.equal(label(),'Leyendo buzón…');
  ui.update({loadingInbox:false,receiving:true,incomingProgress:3,incomingParts:12});
  assert.equal(label(),'Recibiendo 3/12');
  ui.update({receiving:false,receiptBusy:true});
  assert.equal(label(),'Confirmando…');
  ui.update({connected:false,receiptBusy:false});
  assert.equal(label(),'Sin conexión USB');
});
