import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Alert, NativeEventEmitter, NativeModules,
  StyleSheet, Text, ToastAndroid, View} from 'react-native';
import {SafeAreaProvider, SafeAreaView} from 'react-native-safe-area-context';
import {StatusBar} from 'expo-status-bar';
import * as Clipboard from 'expo-clipboard';
import ChatScreen from './ChatScreen';
import {ChatButton, ChatMark, colors} from './ChatVisuals';
import RoomPanel from './RoomPanel';

const engine = NativeModules.LoRaEngine;
const initial = {ready:false,side:'A',draft:'',messages:[],storage:'loading',linked:false};

function Phone() {
  const [state,setState] = useState(initial);
  const [panel,setPanel] = useState(null);
  const [stalled,setStalled] = useState(false);
  const edit = useRef(0);
  const seen = useRef(false);
  const linked = useRef(false);
  const recovery = useRef(null);
  const retry = useCallback(() => {
    seen.current = false;
    setStalled(false);
    setState(initial);
    setPanel(null);
    clearTimeout(recovery.current);
    recovery.current=setTimeout(()=>{if (!seen.current) setStalled(true);},9500);
    engine?.restart();
  }, []);
  useEffect(() => {
    if (!engine) return;
    const bus = new NativeEventEmitter(engine);
    const listener = bus.addListener('LoRaState', payload => {
      let next;
      try { next=JSON.parse(payload); } catch { return; }
      if (typeof next?.ready !== 'boolean') return;
      if (!Array.isArray(next.messages)) { setStalled(true); return; }
      seen.current = true;
      setStalled(false);
      if (linked.current !== next.linked) { setPanel(null); linked.current=next.linked; }
      if (next.restart) edit.current=0;
      setState(prev => ({
        ...next,
        draft: next.side===prev.side && (next.editSeq || 0) < edit.current ? prev.draft : next.draft,
      }));
    });
    const timer = setTimeout(() => { if (!seen.current) setStalled(true); }, 9500);
    engine.start();
    return () => { clearTimeout(timer); clearTimeout(recovery.current); listener.remove(); };
  }, []);
  const dispatch = useCallback((action,value='') => {
    if (action === 'room' || action === 'scan') { setPanel(action); return; }
    if (action === 'dismiss') {
      setPanel(null);
      engine.post('cancelCode','');
      return;
    }
    if (action === 'draft') {
      const seq = ++edit.current;
      setState(prev => ({...prev,draft:value}));
      engine.post(action,JSON.stringify({seq,text:value}));
      return;
    }
    if (action === 'copy') {
      Clipboard.setStringAsync(value).then(() => {
        ToastAndroid.show('Copiado',ToastAndroid.SHORT);
      }).catch(()=> Alert.alert('No se pudo copiar','Volvé a intentarlo.'));
      return;
    }
    if (action === 'clearHistory') {
      Alert.alert('¿Borrar el chat de la placa '+state.side+'?',
        'Se quitarán los mensajes y el borrador de este lado en el teléfono. Conservás la sala. Si hay una C3 conectada, se desconectará.', [
          {text:'Cancelar',style:'cancel'},
          {text:'Borrar chat',style:'destructive',onPress:()=>engine.post('clearHistory','')},
        ]);
      return;
    }
    engine.post(action,String(value));
  }, [state.side]);

  if (!engine || stalled) return (
    <View style={styles.fallback}>
      <ChatMark size={56}/>
      <Text style={styles.title}>LoRaPhone</Text>
      <Text style={styles.copy}>{engine ? 'El chat local no respondió. Podés volver a abrirlo sin borrar los datos.' :
        'Para usar el puerto USB instalá la APK de LoRaPhone con el controlador de la C3.'}</Text>
      {engine ? <ChatButton title="Reabrir el chat" tone="primary" onPress={retry}/> : null}
    </View>
  );
  return <>
    <ChatScreen state={state} dispatch={dispatch}/>
    {panel && <RoomPanel state={state} dispatch={dispatch} scan={panel==='scan'}/>}
  </>;
}

export default function App() {
  return <SafeAreaProvider>
    <SafeAreaView style={styles.safe} edges={['top','left','right','bottom']}>
      <StatusBar style="dark"/>
      <Phone/>
    </SafeAreaView>
  </SafeAreaProvider>;
}
const styles = StyleSheet.create({
  safe:{flex:1,backgroundColor:colors.white},
  fallback:{flex:1,justifyContent:'center',alignItems:'center',padding:28,gap:16},
  title:{fontSize:24,fontWeight:'800',color:colors.ink},
  copy:{fontSize:16,color:colors.secondary,textAlign:'center',lineHeight:23},
});
