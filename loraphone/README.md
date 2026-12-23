# LoRaPhone

Mensajes cifrados entre dos ESP32-C3. Cada mensaje admite de 1 a 233 bytes de texto UTF-8. Un emoji o una letra acentuada puede ocupar varios bytes. El contador indica cuánto espacio usaste.

## Antes de salir sin Wi-Fi

1. Con conexión, abrí la app por HTTPS y elegí **Preparar C3**. Hacelo una vez para cada placa. En la app nativa las placas se preparan por separado desde la web.
2. Elegí **A** en un teléfono y **B** en el otro. En el navegador, esperá a que aparezca **Lista sin Wi-Fi**. Ese aviso comprueba que están guardados los archivos de la app, incluidos los módulos de USB. El firmware y su instalador requieren conexión.
3. Tocá **Vincular sala** en uno de los teléfonos y creá un código. Compartilo en privado con el otro teléfono y conservá una copia. Después de cerrar la ventana, el código ya no se muestra.
4. En el segundo teléfono elegí **Ya tengo un código**. Ingresalo y compará la huella completa desde el botón **Sala** en ambos teléfonos.
5. En cada teléfono, conectá el equipo que corresponda según la tabla. Después de autorizarlo ya podés apagar el Wi-Fi y los datos móviles.

| Equipo | Conexión local |
| --- | --- |
| [Android nativo](../android/README.md) | Conectá el USB nativo de una ESP32-C3 al teléfono mediante un cable de datos u OTG. Tocá **Conectar C3 por USB** y aceptá el permiso. |
| [iPhone nativo](../ios/README.md) | Usá el [adaptador LoRaPhone USB MIDI](../adapter/README.md) con una ESP32-S3 y una C3 alimentada por separado. Conectá la S3 al iPhone y tocá **Conectar por USB MIDI**. Esta ruta necesita validación física. |
| [Terminal de Node.js](../cli/README.md) | Elegí la C3 por su puerto USB e ingresá el código de sala en privado. |
| Navegador con Web Serial o WebUSB | Tocá **Conectar C3 por USB** y elegí tu C3. El navegador puede volver a pedirte elegir la placa cuando reabras la app. |

## Al bloquear y volver a abrir

La app recuerda tu placa. Para cambiarla, tocá **Desconectar** y elegí A o B. La app nativa intenta recuperar el enlace cuando volvés si la sala está guardada y el sistema ya permite el acceso. Si tocaste **Desconectar**, esperará hasta que la conectes manualmente.

- **Escuchando con la C3** aparece cuando la placa confirma que tiene memoria de recepción. Si el teléfono sigue alimentándola, la C3 puede seguir escuchando con la pantalla bloqueada. Al volver, la app busca lo que quedó en la memoria temporal. La capacidad es limitada. Apagar o reiniciar la placa borra lo pendiente.
- Si sólo aparece **C3 conectada**, mantené la app abierta y la pantalla encendida para recibir. Actualizá el firmware de la C3 para disponer de la memoria de recepción.
- Esperá a que termine un envío antes de bloquear la pantalla. Un corte puede dejarlo sin confirmar. Los mensajes descifrados quedan en la memoria de la app abierta. No hay historial local permanente ni notificaciones en segundo plano.

## Otros modos

Si el navegador no permite USB directo, abrí el enlace del puente en la misma red local que la computadora. En este modo la computadora tiene las dos C3 conectadas por USB. La red local debe seguir disponible. Usá HTTP únicamente en una red de confianza.

| Modo | Cómo abrirlo | Alcance |
| --- | --- | --- |
| USB directo | GitHub Pages o `?usb=1` | Una C3 por teléfono, con navegador compatible o app nativa |
| Puente | Enlace del servidor local, con `?side=A` o `?side=B` | Dos C3 conectadas a la computadora |
| Demo | `?demo=1` | Conversación simulada en memoria. Los mensajes de ejemplo desaparecen al salir |

## Qué confirma la pantalla

- **Enviando** muestra las partes transmitidas y una estimación redondeada. El cálculo usa unos 0,45 segundos por parte. Un mensaje de 233 bytes usa 55 partes y puede llevar medio minuto o más si hay reintentos.
- **Enviado sin confirmar** indica que hubo respuesta a los fragmentos. Falta confirmación del mensaje completo.
- **Entregado** corresponde al mensaje que recibió y verificó el extremo de destino. La app no comprueba que una persona lo haya leído.
- **Sin confirmar** permite volver a editar el mensaje. Ante un corte, revisá el chat antes de intentar otro envío. No hay reenvíos automáticos de la app.

## Clave de la sala

La app genera una clave aleatoria de 32 bytes. Cada mensaje usa AES-256-GCM con una etiqueta de 16 bytes, un IV aleatorio de 12 bytes y tres bytes de datos autenticados que identifican la versión y la dirección. El formato se basa en los [parámetros AES-GCM de Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams).

La versión 2 codifica el texto con los campos de `meshtastic.Data` para mensajes de texto antes de cifrarlo. El transporte y el cifrado son propios de LoRaPhone. Se necesitan dos extremos LoRaPhone. Para recibir, se conserva la lectura del formato anterior de 160 bytes.

El puente recibe la versión, el IV y el mensaje cifrado con su etiqueta en el campo `box`, codificado en base64url sin relleno. Puede ver metadatos como el sentido, el momento y el largo del envío. La app descarta los mensajes que no se autentican con la clave de esa sala.

Cuando Web Crypto e IndexedDB están disponibles, se guarda una [clave importada como no extraíble](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/importKey) y su huella. En HTTP local sin Web Crypto, la implementación portátil usa la clave sólo en memoria. En ese caso, volvé a ingresar el código al recargar. **Olvidar sala** quita la clave guardada y los borradores de esta sesión. El historial cifrado del puente se gestiona por separado.

## Pruebas locales

En esta carpeta, con Node.js 22 o posterior, ejecutá `node --test tests/*.test.js`. La suite usa datos sintéticos y no accede a los puertos USB. Para probar la vista con una conversación ficticia podés servir este directorio con un servidor HTTP local y abrir `?demo=1`.

El service worker sólo guarda archivos de interfaz y transporte. Si cambiás su contenido, incrementá la versión de `CACHE` en `sw.js` para renovar la copia guardada.
