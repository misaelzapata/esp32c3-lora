#!/bin/sh
# Build from any working directory. Set SANITIZE=0 to opt out or 1 to require.
set -eu
mesh=0
if [ "${1-}" = --mesh ]; then
    mesh=1
    shift
fi
if [ "$#" -ne 1 ]; then
    echo "Usage: $0 [--mesh] path/to/executable" >&2
    exit 2
fi
out=$1
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
src="$here/../../firmware/src"
mkdir -p "$(dirname -- "$out")"
cc=${CC:-cc}
set -- -std=c11 -Wall -Wextra -Werror -pedantic -O1 -g -fno-omit-frame-pointer \
    -I"$src" -I"$here" -I"$here/../device_io"
case ${SANITIZE:-auto} in
    0) ;;
    1) set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all ;;
    auto)
        if printf 'int main(void){return 0;}\n' | "$cc" -x c - -fsanitize=address,undefined \
            -fno-sanitize-recover=all -o /dev/null >/dev/null 2>&1; then
            set -- "$@" -fsanitize=address,undefined -fno-sanitize-recover=all
        fi ;;
    *) echo "SANITIZE must be auto, 0 or 1" >&2; exit 2 ;;
esac
if [ "$mesh" = 1 ]; then
    exec "$cc" "$@" "$here/mesh.c" -o "$out"
fi
set -- "$@" "$here/host.c" "$here/crypto.c" "$here/peripherals.c" "$src/device_io.c"
if command -v pkg-config >/dev/null && pkg-config --exists libcrypto; then
    # pkg-config emits a list of compiler/linker flags.
    # shellcheck disable=SC2046
    set -- "$@" $(pkg-config --cflags --libs libcrypto)
elif command -v brew >/dev/null && prefix=$(brew --prefix openssl 2>/dev/null); then
    set -- "$@" -I"$prefix/include" -L"$prefix/lib" -lcrypto
else
    set -- "$@" -lcrypto
fi
exec "$cc" "$@" -o "$out"
