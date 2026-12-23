#!/usr/bin/env bash
# Apply the C3 overlay in a separate directory. The source checkout stays untouched.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
sdr="${ESP_SDR:-$root/build/vendor/esp-sdr}"
revision=$(cat firmware/upstream-commit.txt)
if [[ ! -d "$sdr" ]]; then
    mkdir -p "$(dirname "$sdr")"
    git clone --no-checkout https://github.com/ESPARGOS/esp-sdr.git "$sdr"
    git -C "$sdr" checkout --detach "$revision"
    git -C "$sdr" submodule update --init components/esp-dsp
fi
dsp=$(git -C "$sdr" rev-parse "$revision:components/esp-dsp")
out="$root/build/esp-sdr"
case "${1:-}" in
    "") ;;
    --sf5) out="$root/build/esp-sdr-sf5" ;;
    *) echo "Usage: tools/build.sh [--sf5]" >&2; exit 2 ;;
esac
mkdir -p "$out"
git -C "$sdr" archive "$revision" | tar -xf - -C "$out"
git -C "$sdr/components/esp-dsp" archive "$dsp" | tar -xf - -C "$out/components/esp-dsp"
patch -s -d "$out" -p1 < firmware/esp-sdr.patch
target="$out/main/targets/esp32c3"
cp firmware/src/* "$target/"
if [[ "${1:-}" == --sf5 ]]; then
    cp tests/sf5/{css5,bench}.h "$target/"
    printf '\ntarget_compile_definitions(${COMPONENT_LIB} PRIVATE C3_SF5_TEST=1)\n' >> "$out/main/CMakeLists.txt"
fi
cd "$out"
idf.py -DIDF_TARGET=esp32c3 build
echo "ESP32-C3 application image in $out/build/esp_sdr.bin"
