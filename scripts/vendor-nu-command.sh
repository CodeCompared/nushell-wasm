#!/bin/sh
# Rebuilds vendor/nu-command from the crates.io source plus patches/.
#
# `Cargo.toml` points `[patch.crates-io]` at that directory, so nothing builds
# until this has run. The vendored tree is generated and gitignored; edit the
# patch, not the tree — and see the top of the patch for what it changes and why.
#
# To change the patch: run this, edit vendor/nu-command, then run this again with
# --regenerate to write the edits back out as the new patch.
set -eu

version=0.114.1
project_directory=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
vendor_directory="$project_directory/vendor/nu-command"
patch_file="$project_directory/patches/nu-command-$version-filesystem-feature.patch"

find_registry_source() {
    for candidate in "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/"nu-command-$version"; do
        if [ -d "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done
    return 1
}

pristine_copy() {
    destination=$1
    source_directory=$(find_registry_source) || {
        echo "nu-command $version is not in the cargo registry; run 'cargo fetch' first" >&2
        exit 1
    }

    rm -rf "$destination"
    cp -R "$source_directory" "$destination"
    chmod -R u+w "$destination"
    # The crate's own test suite is 2.2 MB of fixtures that need a real shell to
    # run; the patch drops the `[[test]]` target that would look for it.
    rm -rf "$destination/tests"
}

if [ "${1:-}" = "--regenerate" ]; then
    if [ ! -d "$vendor_directory" ]; then
        echo "nothing to regenerate from: $vendor_directory does not exist" >&2
        exit 1
    fi

    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    pristine_copy "$work/a"
    cp -R "$vendor_directory" "$work/b"
    rm -rf "$work/b/target"

    # Keep everything above the first "diff" line: that is the note explaining the
    # patch, and `patch` ignores it.
    sed -n '1,/^diff -ruN/p' "$patch_file" | sed '$d' > "$work/header"
    (cd "$work" && diff -ruN a b > "$work/body" || true)
    cat "$work/header" "$work/body" > "$patch_file"

    echo "regenerated $patch_file"
    exit 0
fi

pristine_copy "$vendor_directory"
(cd "$vendor_directory" && patch --strip=1 --quiet < "$patch_file")

echo "vendored nu-command $version into vendor/nu-command"
