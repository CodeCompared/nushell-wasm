#!/bin/sh
# Builds dist/nushell.wasm — the artifact the runtime, the demo page and the test
# suite all load.
set -eu

project_directory=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_directory"

# Homebrew's `rust` ships no wasm targets, and /opt/homebrew/bin comes before
# ~/.cargo/bin on a default macOS PATH — so even calling rustup's cargo by absolute
# path picks up Homebrew's rustc and fails with "can't find crate for `core`", which
# reads like a missing target rather than the PATH problem it is.
PATH="$HOME/.cargo/bin:$PATH"
export PATH

if ! command -v cargo > /dev/null; then
    echo "cargo is not on PATH; install rustup from https://rustup.rs" >&2
    exit 1
fi

if ! rustup target list --installed | grep -q '^wasm32-wasip1$'; then
    echo "adding the wasm32-wasip1 target"
    rustup target add wasm32-wasip1
fi

# `[patch.crates-io]` points at vendor/nu-command, which is generated — and until it
# exists cargo cannot even resolve this crate's manifest, so this has to come first.
if [ ! -d vendor/nu-command ]; then
    ./scripts/vendor-nu-command.sh
fi

# SQLite is C. `open data.db | query db "select …"` exists in the browser only
# because that C is compiled to WebAssembly alongside the Rust, and that needs two
# things Rust does not provide: a clang that can emit wasm, and a WASI sysroot
# holding the C headers and libc.a. Apple's /usr/bin/clang has neither — it cannot
# name wasm32 as a target at all — so both are located here and handed to the `cc`
# crate through the variables it reads for this target.
#
# Override either one by exporting WASM_CC or WASI_SYSROOT.
first_existing() {
    for candidate in "$@"; do
        if [ -e "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done
    return 1
}

if [ -z "${WASI_SYSROOT:-}" ]; then
    WASI_SYSROOT=$(first_existing \
        /opt/homebrew/opt/wasi-libc/share/wasi-sysroot \
        /usr/local/opt/wasi-libc/share/wasi-sysroot \
        /opt/wasi-sdk/share/wasi-sysroot \
        /opt/wasi-sysroot \
        /usr/share/wasi-sysroot || true)
fi

if [ -z "${WASM_CC:-}" ]; then
    WASM_CC=$(first_existing \
        /opt/homebrew/opt/llvm/bin/clang \
        /usr/local/opt/llvm/bin/clang || true)
    if [ -z "$WASM_CC" ]; then
        WASM_CC=$(command -v clang || true)
    fi
fi

# A one-line C file proves the pair works together, and says so now rather than
# eighty crates into a build.
probe=$(mktemp -d)
trap 'rm -rf "$probe"' EXIT
printf '#include <stdio.h>\nint probe(void) { return 0; }\n' > "$probe/probe.c"

if [ -z "$WASM_CC" ] || [ -z "$WASI_SYSROOT" ] || \
    ! "$WASM_CC" --target=wasm32-wasip1 --sysroot="$WASI_SYSROOT" \
        -c "$probe/probe.c" -o "$probe/probe.o" 2> "$probe/error"; then
    echo "cannot compile C for wasm32-wasip1, which SQLite needs." >&2
    echo >&2
    echo "  compiler: ${WASM_CC:-not found}" >&2
    echo "  sysroot:  ${WASI_SYSROOT:-not found}" >&2
    if [ -s "$probe/error" ]; then
        sed 's/^/  /' "$probe/error" >&2
    fi
    echo >&2
    echo "  macOS:  brew install llvm wasi-libc" >&2
    echo "  Debian: apt-get install clang, plus a sysroot from" >&2
    echo "          https://github.com/WebAssembly/wasi-sdk/releases" >&2
    echo >&2
    echo "Then re-run, or set WASM_CC and WASI_SYSROOT yourself." >&2
    exit 1
fi

# The `cc` crate spells the target with underscores. GNU ar cannot index wasm
# objects, so llvm-ar — which ships beside the clang that just passed the probe — is
# named explicitly.
wasm_ar=$(first_existing "$(dirname "$WASM_CC")/llvm-ar" || true)
if [ -z "$wasm_ar" ]; then
    wasm_ar=$(command -v llvm-ar || echo llvm-ar)
fi

CC_wasm32_wasip1="$WASM_CC"
AR_wasm32_wasip1="$wasm_ar"
CFLAGS_wasm32_wasip1="--sysroot=$WASI_SYSROOT"
export CC_wasm32_wasip1 AR_wasm32_wasip1 CFLAGS_wasm32_wasip1

cargo build --release

mkdir -p dist
built=target/wasm32-wasip1/release/nushell_wasm.wasm

# `wasm-opt -Os` takes the module from about 21 MB to 13 MB, and about 5.1 MB to
# 4.5 MB once gzipped. It is optional: without binaryen installed the build still
# produces a working, larger module.
if command -v wasm-opt > /dev/null; then
    wasm-opt -Os --enable-bulk-memory --enable-nontrapping-float-to-int \
        "$built" -o dist/nushell.wasm
else
    echo "wasm-opt is not installed (brew install binaryen); shipping the unoptimized module"
    cp "$built" dist/nushell.wasm
fi

gzip -9 -c dist/nushell.wasm > dist/nushell.wasm.gz

printf 'dist/nushell.wasm     %s bytes\n' "$(wc -c < dist/nushell.wasm | tr -d ' ')"
printf 'dist/nushell.wasm.gz  %s bytes\n' "$(wc -c < dist/nushell.wasm.gz | tr -d ' ')"
