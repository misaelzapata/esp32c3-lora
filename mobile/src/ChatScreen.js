import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Switch,
  Text, TextInput, useWindowDimensions, View,
} from 'react-native';
import {archiveLabel, BYTE_LIMIT, clock, delivery, draftInfo, quotePrefix} from './ChatContent';
import {ChatButton, ChatIcon, ChatMark, colors} from './ChatVisuals';
import ChatMessages from './ChatMessages';

function SidePicker({side, disabled, dispatch}) {
  return (
    <View style={s.picker} accessibilityRole="radiogroup" accessibilityLabel="Placa de este teléfono">
      {['A', 'B'].map(id => {
        const selected = id === side;
        return (
          <Pressable key={id} testID={'chat-side-' + id} accessibilityRole="radio"
            accessibilityLabel={'Usar la placa ' + id} accessibilityState={{checked: selected, disabled}}
            disabled={disabled} onPress={() => { if (!selected) dispatch('side', id); }}
            style={({pressed}) => [s.side, selected && s.chosen, pressed && s.pressed]}>
            <Text style={[s.sideText, selected && s.white]}>{id}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Pair({side, peer}) {
  return (
    <View style={s.pair} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={[s.avatar, s.sky]}><Text style={s.letter}>{side}</Text></View>
      <View style={s.pairLine} />
      <View style={s.padlock}><ChatIcon name="lock" size={20} /></View>
      <View style={s.pairLine} />
      <View style={[s.avatar, s.lime]}><Text style={s.letter}>{peer}</Text></View>
    </View>
  );
}

function EmptyChat({side, peer, linked, connected, connecting, inbox, locked, dispatch, go, connect, connectLabel}) {
  const heading = !linked ? 'Vinculá los dos teléfonos' :
    connecting ? 'Preparando la conexión' : connected ? 'Chat con la placa ' + peer : 'Conectá tu C3';
  const explanation = !linked ? 'Usá la misma sala en los dos teléfonos. Elegí una placa distinta en cada uno.' :
    connecting ? 'Si Android te pide permiso para usar el USB, aceptalo para continuar.' :
    !connected ? 'Conectá la placa ' + side + ' al teléfono con un cable USB de datos. Podés conversar sin Wi-Fi.' :
    inbox ? 'Tu C3 está escuchando. Escribí para iniciar la conversación.' :
    'Mantené la app abierta y la pantalla encendida para recibir mensajes.';
  return (
    <ScrollView style={s.history} contentContainerStyle={s.empty} keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag">
      <View style={s.welcome}>
        <Pair side={side} peer={peer} />
        <Text accessibilityRole="header" style={s.heading}>{heading}</Text>
        <Text style={s.body}>{explanation}</Text>
        {!linked ? (
          <>
            <View style={s.setupSide}>
              <Text style={s.setupLabel}>Tu placa</Text>
              <SidePicker side={side} disabled={locked} dispatch={dispatch} />
            </View>
            <ChatButton testID="chat-setup-room" title="Crear o vincular sala" icon="lock" tone="primary"
              disabled={locked} onPress={() => go('room')} style={s.full} />
            <ChatButton testID="chat-scan" title="Escanear código QR" icon="qr" tone="outline"
              disabled={locked} onPress={() => go('scan')} style={s.full} />
          </>
        ) : connecting ? <ActivityIndicator color={colors.green} style={s.loader} /> :
          !connected ? <ChatButton testID="chat-empty-connect" title={connectLabel + ' por USB'}
            tone="primary" disabled={locked} onPress={connect} style={[s.full, s.connectLarge]} /> : null}
      </View>
    </ScrollView>
  );
}

function ChatSheet({title, onClose, children}) {
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} visible>
      <View style={s.shade}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={s.sheet} accessibilityViewIsModal>
          <View style={s.sheetHead}>
            <Text style={s.sheetTitle} accessibilityRole="header">{title}</Text>
            <ChatButton testID="chat-close-sheet" label="Cerrar" icon="close" compact onPress={onClose} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.sheetContent}>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function Choice({title, icon, testID, onPress, disabled = false, danger = false}) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="button" accessibilityLabel={title}
      disabled={disabled} accessibilityState={{disabled}}
      style={({pressed}) => [s.choice, pressed && s.pressed, disabled && s.disabled]}>
      <ChatIcon name={icon} color={danger ? colors.danger : colors.green} />
      <Text style={[s.choiceText, danger && s.danger]}>{title}</Text>
      <ChatIcon name="next" size={16} color={colors.secondary} />
    </Pressable>
  );
}

function Conversation({state, dispatch}) {
  const {
    ready = false, side = 'A', linked = false, fingerprint = '', connected = false, connecting = false,
    inbox = false, busy = false, messages = [], draft = '', error = '', notice = '', storage = 'loading',
    echo = false, receiving = false, deviceLabel = '', rejected = 0, inboxDropped = 0,
    incomingProgress = 0, incomingParts = 0, receiptBusy = false, loadingInbox = false,
  } = state;
  const peer = side === 'A' ? 'B' : 'A';
  const locked = !ready || connecting || busy;
  const {width, height, fontScale} = useWindowDimensions();
  const narrow = width < 360 || fontScale > 1.15;
  const [keyboard, setKeyboard] = useState(false);
  const compact = linked && (height < 440 || (keyboard && height < 560));
  const [sheet, setSheet] = useState(null);
  const [quote, setQuote] = useState('');
  const [localWarning, setLocalWarning] = useState('');
  const [dismissed, setDismissed] = useState('');
  const [inputHeight, setInputHeight] = useState(46);
  const input = useRef(null);
  const focusNext = useRef(false);
  const sendTap = useRef(false);
  const wasConnected = useRef(connected);
  const selected = sheet?.type === 'message' ? messages.find(m => m.id === sheet.id) : null;
  const quoted = Boolean(quote && draft.startsWith(quote));
  const {bytes, excess, malformed, valid} = draftInfo(draft);
  const canSend = linked && connected && !locked && valid && (!quoted || Boolean(draft.slice(quote.length).trim()));
  const gap = inboxDropped > 0 ? 'Se perdieron partes del buzón de la C3. Pueden faltar mensajes.' : '';
  const alert = localWarning || error || gap || (rejected > 0 ? 'Se descartaron datos sin validar. Compará la huella de sala en ambos teléfonos.' : '') || notice;
  const alertError = Boolean(localWarning || error || gap || rejected > 0);
  const storageWarning = storage === 'error' || storage === 'temporary';
  const roomTitle = linked && fingerprint ? 'Sala ' + fingerprint.slice(0, 4) : 'Sala';
  const receiveLabel = incomingProgress && incomingParts ? 'Recibiendo ' + incomingProgress + '/' + incomingParts : 'Recibiendo…';
  const status = !ready ? 'Preparando…' : connecting ? 'Conectando…' :
    !linked ? 'Sin sala' : !connected ? 'Sin conexión USB' :
    loadingInbox ? 'Leyendo buzón…' : receiving ? receiveLabel : receiptBusy ? 'Confirmando…' :
    busy ? 'Enviando…' : 'C3 ' + side + ' conectada';
  const connectLabel = connecting ? 'Conectando…' : connected ? 'Desconectar' :
    wasConnected.current || error || messages.length ? 'Reconectar' : 'Conectar';
  const composerHint = malformed ? 'Revisá el último carácter' :
    excess > 0 ? 'Quitá ' + excess + (excess === 1 ? ' byte' : ' bytes') :
    connecting ? 'Conectando al USB…' : receiptBusy ? 'Confirmando recepción a ' + peer :
    busy ? 'Enviando. Podés seguir escribiendo.' :
    !connected ? 'Conectá la C3 para enviar' : storageWarning ? archiveLabel(storage) :
    receiving ? 'Recibiendo de ' + peer + '…' : quoted ? 'La cita viaja con tu respuesta' :
    draft ? 'Para la placa ' + peer : archiveLabel(storage);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboard(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    if (connected) wasConnected.current = true;
  }, [connected]);
  useEffect(() => { setDismissed(''); }, [alert]);
  useEffect(() => {
    if (sheet?.type === 'message' && !selected) setSheet(null);
  }, [sheet, selected]);
  useEffect(() => {
    if (sheet || !focusNext.current) return;
    const timer = setTimeout(() => {
      input.current?.focus();
      focusNext.current = false;
    }, 120);
    return () => clearTimeout(timer);
  }, [sheet, draft]);

  function go(action) {
    if (locked) return;
    Keyboard.dismiss();
    setSheet(null);
    dispatch(action);
  }
  function connect() {
    if (!linked || locked) return;
    dispatch(connected ? 'disconnect' : 'connect');
  }
  const selectMessage = useCallback(message => {
    Keyboard.dismiss();
    setSheet({type: 'message', id: message.id});
  }, []);
  function openMenu() {
    Keyboard.dismiss();
    setSheet({type: 'menu'});
  }
  function changeDraft(value) {
    if (quote && !value.startsWith(quote)) setQuote('');
    if (localWarning) setLocalWarning('');
    dispatch('draft', value);
  }
  // Keep row callbacks stable while typing. A change from an empty to a
  // nonempty draft matters to recovery. Further keystrokes do not.
  const hasDraft = Boolean(draft);
  const recover = useCallback(message => {
    if (message?.status !== 'failed' || message.from !== side) return;
    setSheet(null);
    if (hasDraft) {
      setLocalWarning('Ya tenés un borrador. Copiá o borrá ese texto antes de recuperar el mensaje.');
      return;
    }
    setQuote('');
    setLocalWarning('');
    focusNext.current = true;
    dispatch('restore', message.text);
  }, [dispatch, hasDraft, side]);
  function reply(message) {
    if (!message) return;
    const prefix = quotePrefix(message);
    const body = quoted ? draft.slice(quote.length) : draft;
    setQuote(prefix);
    setSheet(null);
    setLocalWarning('');
    focusNext.current = true;
    dispatch('draft', prefix + body);
  }
  function send() {
    if (!canSend || sendTap.current) return;
    sendTap.current = true;
    requestAnimationFrame(() => { sendTap.current = false; });
    setLocalWarning('');
    setQuote('');
    dispatch('send', draft);
  }

  return (
    <View style={s.screen} testID="chat-screen">
      <View style={s.header}>
        {!compact ? <View style={s.mast}>
          <ChatMark />
          <View style={s.grow}>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.86} style={s.brand}>LoRaPhone</Text>
            <View style={s.status} accessibilityLiveRegion="polite">
              <View style={[s.dot, connected && s.online, (busy || connecting) && s.active]} />
              <Text testID="chat-link-status" numberOfLines={1} style={s.statusText}>{status}</Text>
            </View>
          </View>
          <ChatButton testID="chat-devices" title={narrow ? undefined : 'Dispositivos'}
            label="Dispositivos" icon="devices" onPress={() => go('devices')} compact disabled={locked} />
          <ChatButton testID="chat-more" label="Opciones del chat" icon="more" compact
            disabled={!ready} onPress={openMenu} />
        </View> : null}
        {ready && linked ? <View style={[s.toolbar, compact && s.tightToolbar]}>
          <SidePicker side={side} disabled={locked || connected} dispatch={dispatch} />
          <ChatButton testID="chat-room" title={narrow ? 'Sala' : roomTitle}
            label={'Abrir ' + roomTitle} icon={compact && narrow ? undefined : 'lock'}
            disabled={locked} compact onPress={() => go('room')} style={s.room} />
          <ChatButton testID="chat-connect" title={connectLabel} label={connectLabel + ' C3 por USB'}
            onPress={connect} disabled={locked} tone={connected ? 'light' : 'primary'}
            compact style={[s.connect, compact && s.tightConnect]} />
          {compact ? <ChatButton testID="chat-more" label="Opciones del chat" icon="more" compact
            onPress={openMenu} /> : null}
        </View> : null}
        {ready && linked && side === 'B' && connected && (!compact || echo) ? (
          <View style={[s.echo, compact && s.tightEcho, echo && s.echoOn]}>
            <View style={s.grow}>
              <Text style={s.echoTitle}>{echo ? 'Eco de prueba activo' : 'Eco de prueba'}</Text>
              {!compact ? <Text style={s.small}>Responde a A con un extracto del mensaje.</Text> : null}
            </View>
            <Switch testID="chat-echo" value={echo} onValueChange={value => dispatch('echo', value)}
              accessibilityLabel="Eco de prueba en B. Responde a A automáticamente"
              disabled={!echo && locked} hitSlop={8} trackColor={{false: '#BDCEC2', true: '#7AC6AC'}}
              thumbColor={echo ? colors.green : colors.white} />
          </View>
        ) : null}
      </View>

      {ready && alert && alert !== dismissed ? (
        <View style={[s.banner, alertError && s.warning]}>
          <Text testID="chat-alert" accessibilityLiveRegion="polite" style={[s.bannerText, alertError && s.danger]}>{alert}</Text>
          <ChatButton testID="chat-dismiss" compact icon="close" label="Cerrar aviso" onPress={() => setDismissed(alert)} />
        </View>
      ) : null}

      {!ready ? <View style={s.loading}>
        <ActivityIndicator size="large" color={colors.green} />
        <Text style={s.body}>Abriendo el chat…</Text>
      </View> : linked && messages.length ? (
        <ChatMessages side={side} messages={messages} onSelect={selectMessage} onRestore={recover} />
      ) : (
        <EmptyChat side={side} peer={peer} linked={linked} connected={connected} connecting={connecting}
          inbox={inbox} locked={locked} dispatch={dispatch} go={go} connect={connect} connectLabel={connectLabel} />
      )}

      {ready && linked ? (
        <View style={[s.composer, compact && s.shortComposer]}>
          {quoted ? (
            <View style={s.quoteLine}>
              <Text style={s.quoteHint}>Respondiendo a la placa {quote[2]}</Text>
              <ChatButton testID="chat-unquote" title="Quitar cita" onPress={() => changeDraft(draft.slice(quote.length))} compact />
            </View>
          ) : null}
          <View style={s.draftRow}>
            <TextInput ref={input} testID="chat-draft" value={draft} onChangeText={changeDraft}
              style={[s.input, {height: draft ? Math.min(compact ? 84 : 132, inputHeight) : 46},
                (excess > 0 || malformed) && s.badInput]}
              multiline maxLength={1024} scrollEnabled submitBehavior="newline" textAlignVertical="center"
              placeholder={'Mensaje para ' + peer} placeholderTextColor={colors.dim}
              accessibilityLabel={'Mensaje para la placa ' + peer} accessibilityHint={composerHint}
              onContentSizeChange={event => setInputHeight(Math.max(46, Math.ceil(event.nativeEvent.contentSize.height)))}
              importantForAutofill="no" autoComplete="off" autoCorrect={false} />
            <Pressable testID="chat-send" accessibilityRole="button" accessibilityLabel={'Enviar mensaje a ' + peer}
              accessibilityState={{disabled: !canSend}} disabled={!canSend} onPress={send}
              style={({pressed}) => [s.send, !canSend && s.sendDisabled, pressed && s.pressed]}>
              <ChatIcon name="send" color={canSend ? colors.white : colors.secondary} size={23} />
            </Pressable>
          </View>
          <View style={s.footer}>
            <Text style={[s.hint, (excess > 0 || malformed) && s.danger]}>{composerHint}</Text>
            <Text testID="chat-bytes" style={[s.bytes, excess > 0 && s.danger]}>{bytes} / {BYTE_LIMIT} bytes</Text>
          </View>
        </View>
      ) : null}

      {sheet?.type === 'menu' ? (
        <ChatSheet title="Opciones del chat" onClose={() => setSheet(null)}>
          <View style={s.info}>
            <Text style={s.infoTitle}>Tu placa {side} · Destino {peer}</Text>
            <Text style={s.infoBody}>{status}{connected && deviceLabel ? ' · ' + deviceLabel : ''}</Text>
            {connected ? <Text style={s.infoBody}>
              {inbox ? 'La C3 puede guardar mensajes mientras siga alimentada.' :
                'Mantené la app abierta para recibir mensajes.'} Desconectá para cambiar de placa.
            </Text> : null}
          </View>
          <Choice testID="chat-menu-room" icon="lock" title={linked ? roomTitle : 'Crear o vincular sala'}
            disabled={locked} onPress={() => go('room')} />
          {!linked ? <Choice testID="chat-menu-scan" icon="qr" title="Escanear código QR" disabled={locked}
            onPress={() => go('scan')} /> : null}
          <Choice testID="chat-menu-devices" icon="devices" title="Dispositivos" disabled={locked} onPress={() => go('devices')} />
          {linked ? (
            <>
              <Text style={s.menuHeading}>{archiveLabel(storage)}</Text>
              {storageWarning ? (
                <Text style={[s.infoBody, s.danger]}>{storage === 'temporary'
                  ? 'Este chat dura solo esta sesión. No hay un archivo local para borrar.'
                  : 'El borrado está desactivado porque no se pudo acceder al historial local.'}</Text>
              ) : null}
              <Choice testID="chat-clear" icon="delete" title="Borrar chat y borrador" danger
                disabled={locked || storage !== 'saved' || (!messages.length && !draft)} onPress={() => go('clearHistory')} />
              <Text style={s.menuHeading}>Cómo leer los estados</Text>
              <Text style={s.infoBody}>«Enviado por radio» indica que la otra C3 devolvió un eco. «Recibido por la app» confirma que la otra app recibió el mensaje. Ninguno indica que alguien lo haya leído.</Text>
              <Text style={s.infoBody}>Tocá un mensaje para responder o copiar.</Text>
            </>
          ) : null}
        </ChatSheet>
      ) : null}
      {selected ? (
        <ChatSheet title={(selected.from === side ? 'Tu mensaje' : 'Placa ' + selected.from) + ' · ' + clock(selected.createdAt)}
          onClose={() => setSheet(null)}>
          <View style={s.info}>
            <Text style={s.preview} numberOfLines={5}>{selected.text}</Text>
            {selected.from === side ? <Text style={s.infoBody}>{delivery(selected).text}</Text> : null}
          </View>
          <Choice testID="chat-reply" icon="reply" title="Responder con cita" onPress={() => reply(selected)} />
          <Choice testID="chat-copy" icon="copy" title="Copiar texto" onPress={() => {
            setSheet(null);
            dispatch('copy', selected.text);
          }} />
          {selected.from === side && selected.status === 'failed' ?
            <Choice title="Volver a editar" icon="reply" onPress={() => recover(selected)} /> : null}
        </ChatSheet>
      ) : null}
    </View>
  );
}

export default function ChatScreen({state, dispatch}) {
  // Never carry an open message, quote, unread counter or scrolled position
  // from one room/endpoint to the next. The controller owns each draft.
  const key = [state.side || 'A', state.linked ? state.fingerprint : 'unlinked'].join('/');
  return <Conversation key={key} state={state} dispatch={dispatch} />;
}

const s = StyleSheet.create({
  screen: {flex: 1, minHeight: 0, backgroundColor: colors.paper},
  grow: {flex: 1, minWidth: 0},
  disabled: {opacity: .47},
  pressed: {opacity: .64},
  white: {color: colors.white},
  danger: {color: colors.danger},
  header: {backgroundColor: colors.white, borderBottomWidth: 1, borderColor: colors.line},
  mast: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingLeft: 15, paddingRight: 5,
    gap: 7, minHeight: 66,
  },
  brand: {fontSize: 20, color: colors.ink, fontWeight: '800', letterSpacing: -.9},
  status: {gap: 6, flexDirection: 'row', alignItems: 'center', marginTop: 2},
  dot: {height: 7, width: 7, borderRadius: 7, backgroundColor: '#809289'},
  online: {backgroundColor: '#12845E'},
  active: {backgroundColor: '#B16B18'},
  statusText: {fontSize: 12, color: colors.secondary, flexShrink: 1},
  toolbar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 5, paddingHorizontal: 11,
    paddingVertical: 7, backgroundColor: '#F8FAF6', borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line,
  },
  tightToolbar: {paddingVertical: 3, paddingHorizontal: 6, gap: 2},
  picker: {flexDirection: 'row', backgroundColor: '#E6EDE8', padding: 3, borderRadius: 15},
  side: {width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12},
  sideText: {fontWeight: '700', fontSize: 15, color: colors.secondary},
  chosen: {backgroundColor: colors.green},
  room: {flexShrink: 1, paddingHorizontal: 4},
  connect: {flexShrink: 1, minWidth: 82, paddingHorizontal: 11},
  tightConnect: {paddingHorizontal: 6},
  echo: {paddingVertical: 8, paddingHorizontal: 15, flexDirection: 'row', gap: 8, alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line},
  echoOn: {backgroundColor: colors.sand},
  tightEcho: {paddingVertical: 4, minHeight: 36},
  echoTitle: {fontSize: 13, color: colors.ink, fontWeight: '700'},
  small: {fontSize: 12, color: colors.secondary, lineHeight: 17},
  banner: {paddingLeft: 15, paddingRight: 6, flexDirection: 'row', alignItems: 'center', backgroundColor: '#D9F1E4'},
  warning: {backgroundColor: colors.peach},
  bannerText: {flex: 1, fontSize: 13, color: colors.dark, paddingVertical: 9, lineHeight: 18},
  history: {flex: 1},
  loading: {flex: 1, gap: 16, alignItems: 'center', justifyContent: 'center'},
  empty: {flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 18},
  welcome: {width: '100%', maxWidth: 352, alignItems: 'center', paddingHorizontal: 5, gap: 10},
  pair: {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginBottom: 10},
  pairLine: {width: 18, height: 2, backgroundColor: '#91B8A3'},
  avatar: {width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center'},
  letter: {color: colors.dark, fontWeight: '800', fontSize: 24},
  sky: {backgroundColor: colors.sky},
  lime: {backgroundColor: colors.lime},
  padlock: {width: 36, height: 36, borderRadius: 18, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center'},
  heading: {fontSize: 23, color: colors.ink, fontWeight: '700', textAlign: 'center', letterSpacing: -.7},
  body: {fontSize: 15, lineHeight: 22, color: colors.secondary, textAlign: 'center', maxWidth: 330},
  setupSide: {
    width: '100%', marginVertical: 6, padding: 9, paddingLeft: 16, backgroundColor: colors.white, borderWidth: 1,
    borderColor: colors.line, borderRadius: 19, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  },
  setupLabel: {fontSize: 15, color: colors.ink, fontWeight: '600', flexShrink: 1},
  full: {width: '100%'},
  connectLarge: {marginTop: 7},
  loader: {marginVertical: 12},
  composer: {borderTopWidth: 1, borderColor: colors.line, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: colors.white},
  shortComposer: {paddingVertical: 5},
  quoteLine: {flexDirection: 'row', alignItems: 'center', gap: 6},
  quoteHint: {fontSize: 13, color: colors.green, flex: 1},
  draftRow: {flexDirection: 'row', alignItems: 'flex-end', gap: 8},
  input: {
    flex: 1, minWidth: 0, paddingHorizontal: 15, paddingVertical: 10, backgroundColor: '#F2F6F2',
    borderWidth: 1, borderColor: colors.line, borderRadius: 22, fontSize: 16, lineHeight: 22, color: colors.ink,
  },
  badInput: {borderColor: colors.danger, backgroundColor: colors.peach},
  send: {width: 46, height: 46, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center', borderRadius: 23},
  sendDisabled: {backgroundColor: '#E0EBE3'},
  footer: {flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginTop: 5, paddingHorizontal: 5, gap: 8},
  hint: {color: colors.secondary, fontSize: 12, lineHeight: 17, flex: 1},
  bytes: {fontSize: 12, lineHeight: 17, color: colors.secondary, fontVariant: ['tabular-nums']},
  shade: {flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(8,32,25,.43)'},
  sheet: {
    maxHeight: '90%', width: '100%', maxWidth: 560, alignSelf: 'center', backgroundColor: colors.white,
    borderTopLeftRadius: 25, borderTopRightRadius: 25, paddingTop: 10, paddingHorizontal: 19,
  },
  sheetHead: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 8},
  sheetTitle: {fontSize: 20, fontWeight: '700', color: colors.ink, flex: 1, letterSpacing: -.5},
  sheetContent: {paddingBottom: 23},
  info: {padding: 14, borderRadius: 14, backgroundColor: colors.muted, marginBottom: 7, gap: 4},
  infoTitle: {fontSize: 15, color: colors.ink, fontWeight: '700'},
  preview: {fontSize: 16, lineHeight: 22, color: colors.ink},
  infoBody: {fontSize: 14, color: colors.secondary, lineHeight: 20},
  menuHeading: {fontSize: 15, fontWeight: '700', color: colors.ink, marginTop: 18, marginBottom: 4},
  choice: {
    flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line,
  },
  choiceText: {fontSize: 15, fontWeight: '600', color: colors.green, flex: 1},
});
