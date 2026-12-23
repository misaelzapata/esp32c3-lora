# LoRaPhone · Chrome ↔ firmware

```sh
node tests/device-integration/browser.cjs
```

Con Playwright global / With a global Playwright installation

```sh
NODE_PATH="$(npm root -g)" node tests/device-integration/browser.cjs
```

## Español

Desde la raíz del repositorio, usá Node 22+, Playwright con soporte para routeWebSocket, Google Chrome y las dependencias del [host C](../device-host/README.md). La prueba recompila `build/device-integration/host`. Podés exigir ASan y UBSan con `SANITIZE=1`.

Chrome carga los archivos de `loraphone/` desde disco en un origen local interceptado por Playwright. El puerto Web Serial de prueba usa flujos de bytes y envía cada comando al firmware C local. Dos perfiles temporales interactúan con la interfaz real como propietario e invitado. La prueba usa credenciales descartables, sin placas físicas, Internet, portapapeles ni servicios externos.

Se prueban BOOT, las tres funciones de la placa, persistencia, lectura y control directos y por repetidores, invitaciones, revocación, reutilización del permiso y los cinco tipos de entrada. El alta por USB entrega la clave inicial al dispositivo. Se comprueba que las credenciales no aparezcan en claro en el almacenamiento de la web, las solicitudes HTTP ni los mensajes de radio. No se evalúan radiofrecuencia, USB físico ni el modo sin conexión del service worker.

## English

From the repository root use Node 22+, Playwright with routeWebSocket support, Google Chrome and the [C host prerequisites](../device-host/README.md). The test rebuilds `build/device-integration/host`. Set `SANITIZE=1` to require ASan and UBSan.

Playwright serves the production `loraphone/` files from disk on an intercepted loopback origin. A Web Serial test port uses byte streams and passes each command to the local C firmware host. Separate temporary Chrome profiles operate the real owner and guest UI with disposable credentials. The test needs no boards, Internet, clipboard or external services.

Coverage includes BOOT, all three board roles, persistence, direct and relayed control and reads, invitations, revocation, slot reuse and all five input types. USB provisioning sends the initial key to the device. The test checks for plaintext credentials in web storage, HTTP requests and radio messages. Physical RF, USB and service worker offline operation are outside this test.
