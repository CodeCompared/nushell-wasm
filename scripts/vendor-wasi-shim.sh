#!/bin/sh
# Copies @bjorn3/browser_wasi_shim out of node_modules and into runtime/vendor/,
# where the demo page and CodeCompared can serve it as plain ES modules with no
# bundler in the way. Run after `npm install` bumps the dependency.
set -eu

project_directory=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source_directory="$project_directory/node_modules/@bjorn3/browser_wasi_shim"
target_directory="$project_directory/runtime/vendor/browser_wasi_shim"

if [ ! -d "$source_directory" ]; then
    echo "browser_wasi_shim is not installed; run 'npm install' first" >&2
    exit 1
fi

version=$(node -p "require('$source_directory/package.json').version")

rm -rf "$target_directory"
mkdir -p "$target_directory"
cp "$source_directory"/dist/*.js "$target_directory/"
rm -f "$target_directory/tsconfig.tsbuildinfo"
cp "$source_directory/LICENSE-MIT" "$target_directory/" 2>/dev/null ||
    cp "$source_directory"/LICENSE* "$target_directory/" 2>/dev/null || true

{
    echo "@bjorn3/browser_wasi_shim $version"
    echo ""
    echo "Vendored by scripts/vendor-wasi-shim.sh from npm. Do not edit by hand."
    echo ""
    echo "sha256 of the copied files:"
    (cd "$target_directory" && shasum -a 256 ./*.js | sort -k2)
} > "$target_directory/VENDORED.md"

echo "vendored browser_wasi_shim $version into runtime/vendor/browser_wasi_shim"
