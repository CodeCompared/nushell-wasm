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
