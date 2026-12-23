#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out="../build/ios/parser"
mkdir -p "$out"
xcrun --sdk macosx clang -std=c11 -Wall -Wextra -Werror -c ../adapter/main/protocol.c -o "$out/protocol.o"
xcrun --sdk macosx swiftc -import-objc-header ../adapter/main/protocol.h \
  App/RadioProtocol.swift App/MIDIPort.swift Scripts/AdapterTest.swift "$out/protocol.o" -o "$out/check"
"$out/check"
