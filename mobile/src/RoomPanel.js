import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Alert, AppState, Keyboard, Modal, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {CameraView, useCameraPermissions} from 'expo-camera';
import Svg, {Path} from 'react-native-svg';
import qrcode from 'qrcode-generator';
import {ChatButton, ChatMark, colors as c} from './ChatVisuals';

function PrivateQR({code}) {
  const graphic = useMemo(() => {
    const symbol = qrcode(0,'M');
    symbol.addData(code,'Byte');
    symbol.make();
    const n = symbol.getModuleCount();
    let path = '';
    for (let y=0;y<n;y++) for (let x=0;x<n;x++) {
      if (symbol.isDark(y,x)) path+='M'+(x+4)+' '+(y+4)+'h1v1h-1z';
    }
    return {size:n+8,path};
  },[code]);
  return <View accessible accessibilityLabel="QR privado de la sala" style={s.qr}>
    <Svg width="100%" height="100%" viewBox={'0 0 '+graphic.size+' '+graphic.size}>
      <Path d={graphic.path} fill={c.ink}/>
    </Svg>
  </View>;
}

export default function RoomPanel({state,dispatch,scan}) {
  const {linked,connected,fingerprint,generatedCode,roomError,busy,connecting,storage} = state;
  const [code,setCode] = useState('');
  const [camera,setCamera] = useState(false);
  const [warning,setWarning] = useState('');
  const [permission,request] = useCameraPermissions();
  const started = useRef(false);
  const scanning = useRef(false);
  const live = useRef(true);
  function close() {
    scanning.current=false;
    setCamera(false);
    dispatch('dismiss');
  }
  function join(input) {
    const value=input.trim();
    if (!/^LP1\.[\w-]{43}\.[A-F0-9]{8}$/.test(value)) {
      setWarning('Usá el QR privado de la sala de LoRaPhone o pegá el código completo.');
      return;
    }
    Keyboard.dismiss();
    setWarning('');
    dispatch('join',value);
  }
  async function begin() {
    Keyboard.dismiss();
    setWarning('');
    const access = permission?.granted ? permission : await request().catch(()=>null);
    if (!live.current) return;
    if (!access?.granted) {
      setWarning('Para escanear, permití la cámara en los ajustes de LoRaPhone. También podés pegar el código.');
      return;
    }
    scanning.current=true;
    setCamera(true);
  }
  function stop() { scanning.current=false; setCamera(false); }
  useEffect(()=>{
    live.current=true;
    if (scan && !linked && !started.current) { started.current=true; begin(); }
    const app = AppState.addEventListener('change',status=>{
      if (status !== 'active') stop();
    });
    return ()=>{live.current=false;app.remove();};
  },[]);
  useEffect(()=>{
    if (!camera) return;
    const timeout=setTimeout(stop,90000);
    return ()=>clearTimeout(timeout);
  },[camera]);
  const title=linked?'Tu sala':camera?'Escanear QR':generatedCode?'Compartir sala':'Vincular sala';
  return <Modal visible onRequestClose={camera?stop:close} animationType="slide">
    <SafeAreaView style={s.safe}>
      <View style={s.top}>
        <ChatMark size={32}/>
        <Text style={s.heading}>{title}</Text>
        <ChatButton title="Cerrar" compact onPress={close} testID="room-close"/>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.inner}>
        {linked ? <>
          <Text style={s.copy}>Compará estos 16 caracteres con el otro equipo. Deben coincidir para intercambiar mensajes.</Text>
          <View style={s.info}>
            <Text style={s.small}>HUELLA DE LA SALA</Text>
            <Text adjustsFontSizeToFit numberOfLines={1} selectable style={s.key}>{fingerprint?.match(/.{4}/g)?.join(' ')}</Text>
          </View>
          <Text style={s.copy}>{storage==='saved'?'Se guardan cifrados en este teléfono los últimos 200 mensajes y el borrador de cada lado.':'Revisá el aviso de almacenamiento en el chat antes de salir.'}</Text>
          <Text style={s.copy}>Conservá el código original en privado. La app no puede volver a mostrarlo.</Text>
          <ChatButton title="Olvidar sala" tone="danger" disabled={connected||connecting||busy}
            onPress={()=>Alert.alert('¿Olvidar esta sala?', 'Se quitarán la clave, ambos historiales y los borradores de este teléfono. Necesitarás el código original para volver.',[
              {text:'Cancelar',style:'cancel'},{text:'Olvidar',style:'destructive',onPress:()=>dispatch('forget')},
            ])}/>
          {connected?<Text style={s.copy}>Desconectá la C3 antes de olvidar una sala.</Text>:null}
        </> : camera ? <>
          <Text style={s.copy}>Centrá el QR de la sala en el recuadro.</Text>
          <View style={s.viewfinder}>
            <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{barcodeTypes:['qr']}}
              onMountError={()=>{stop();setWarning('No se pudo abrir la cámara. Podés pegar el código de sala.');}}
              onBarcodeScanned={({data})=>{if (scanning.current && typeof data==='string') {stop();join(data);}}}/>
            <View pointerEvents="none" style={s.frame}/>
          </View>
          <ChatButton title="Cancelar escaneo" tone="light" onPress={stop}/>
        </> : generatedCode ? <>
          <Text style={s.copy}>En el otro equipo elegí Escanear QR. Guardá una copia privada del código antes de cerrar.</Text>
          <PrivateQR code={generatedCode}/>
          <Text selectable style={s.code}>{generatedCode}</Text>
          <ChatButton title="Copiar código" tone="light" onPress={()=>dispatch('copy',generatedCode)}/>
          <ChatButton title="Ya lo guardé" tone="primary" onPress={()=>join(generatedCode)}/>
        </> : <>
          <Text style={s.copy}>Creá la sala en un equipo. En el otro, escaneá el QR o pegá el código privado.</Text>
          <ChatButton title="Escanear QR" tone="primary" icon="scan" onPress={begin} testID="room-scan"/>
          <ChatButton title="Crear código de sala" tone="light" onPress={()=>dispatch('generate')} testID="room-create"/>
          <Text style={s.label}>Ya tengo un código</Text>
          <TextInput secureTextEntry autoComplete="off" autoCorrect={false} autoCapitalize="none"
            maxLength={72} value={code} onChangeText={setCode} returnKeyType="go"
            style={s.input} onSubmitEditing={()=>join(code)} placeholderTextColor={c.dim}
            accessibilityLabel="Código privado de sala" placeholder="Pegá el código completo" testID="room-code"/>
          <ChatButton title="Usar código" tone="primary" disabled={!code.trim()} onPress={()=>join(code)} testID="room-join"/>
        </>}
        {!camera && (warning||roomError) ? <Text accessibilityRole="alert" style={s.warning}>{warning||roomError}</Text>:null}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}

const s=StyleSheet.create({
  safe:{flex:1,backgroundColor:c.white},
  top:{padding:15,flexDirection:'row',alignItems:'center',gap:10,borderBottomWidth:1,borderColor:c.line},
  heading:{flex:1,fontSize:20,fontWeight:'800',color:c.ink},
  inner:{padding:20,gap:14,maxWidth:560,alignSelf:'center',width:'100%'},
  info:{backgroundColor:c.mint,padding:18,borderRadius:17,gap:8},
  small:{fontSize:12,fontWeight:'700',letterSpacing:1,color:c.green},
  key:{fontFamily:'monospace',fontSize:21,fontWeight:'700',color:c.dark},
  copy:{fontSize:16,lineHeight:24,color:c.secondary},
  code:{fontSize:16,lineHeight:24,color:c.ink,fontFamily:'monospace'},
  input:{borderWidth:1,borderColor:c.line,borderRadius:14,backgroundColor:c.paper,fontSize:16,padding:14,color:c.ink},
  label:{fontSize:16,fontWeight:'700',marginTop:10,color:c.ink},
  viewfinder:{aspectRatio:1,width:'100%',overflow:'hidden',backgroundColor:c.dark,borderRadius:22},
  frame:{position:'absolute',inset:'8%',borderRadius:18,borderColor:c.lime,borderWidth:2},
  qr:{width:'100%',maxWidth:280,aspectRatio:1,alignSelf:'center',backgroundColor:'#fff'},
  warning:{backgroundColor:c.sand,color:c.warning,padding:12,borderRadius:14,fontSize:15,lineHeight:21},
});
