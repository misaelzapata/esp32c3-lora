#!/usr/bin/env bash
# Standalone Xcode project. No node_modules, provisioning files or per-user Xcode folders.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(cd .. && pwd)/build/ios"
stage="$(mktemp -d "$out/pack.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
project="$stage/LoRaPhone-Xcode"
mkdir -p "$project"
files=(
  App/AppDelegate.swift App/LocalSite.swift App/MIDIPort.swift App/PhoneController.swift App/RadioProtocol.swift
  App/Assets.xcassets/Contents.json App/Assets.xcassets/AppIcon.appiconset/Contents.json
  App/Assets.xcassets/AppIcon.appiconset/LoRaPhone.png
  Tests/RadioProtocolTests.swift Tests/WebViewTests.swift Generated/LoRaPhone.html Generated/Devices.html
  LoRaPhone.xcodeproj/project.pbxproj LoRaPhone.xcodeproj/xcshareddata/xcschemes/LoRaPhone.xcscheme
)
for source in "${files[@]}"; do
  mkdir -p "$project/$(dirname "$source")"
  cp "$source" "$project/$source"
done
cp ../LICENSE "$project/LICENSE"
cat > "$project/LEEME.txt" <<'END'
LoRaPhone para iPhone con adaptador USB MIDI LoRaPhone (ESP32-S3) y radio ESP32-C3

Este proyecto ya incluye la interfaz local. Podés abrirlo directamente en Xcode.

1. Abrí LoRaPhone.xcodeproj en una Mac.
2. Elegí el destino LoRaPhone y abrí Signing & Capabilities.
3. Elegí tu equipo personal. Si hace falta, usá un identificador de paquete disponible.
4. Seleccioná tu iPhone y ejecutá Run. La compilación para dispositivo necesita firma.
5. Alimentá la C3 aparte y conectá el adaptador S3 al teléfono por su USB nativo.
6. Para mensajería elegí A en un extremo y B en el otro. Usá el mismo código de sala y conectá por USB MIDI.

Para consultar sensores y manejar salidas, abrí Dispositivos e importá el código que te compartió su dueño.
Prepará la C3 de enlace y los nodos desde el navegador. Actualizá el adaptador S3 para que acepte las
consultas de dispositivos. Cada pantalla abre su propia conexión al cambiar entre Dispositivos y Mensajes.

La app requiere iOS 16 o posterior. Las pruebas con puerto simulado requieren iOS 17 o posterior.
La comunicación con el hardware físico sigue pendiente de verificación en un iPhone real.
END
ditto -c -k --norsrc --keepParent "$project" "$out/LoRaPhone-Xcode.zip"
unzip -tq "$out/LoRaPhone-Xcode.zip"
