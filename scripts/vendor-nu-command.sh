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

version=0.115.1
# sha256 of nu-command-0.115.1.crate, which is what cargo verified against the
# crates.io index when it populated the registry cache. To confirm it yourself:
#     shasum -a 256 ~/.cargo/registry/cache/*/nu-command-0.115.1.crate
# Cargo.lock cannot be the source of truth here — it records no checksum for a
# package that `[patch.crates-io]` replaces with a path.
checksum=80f4b14ed27ecebd6116468167cc87bd31d0ef2b7cbdbfb3f8ed8e00ca9ce2b6

project_directory=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
vendor_directory="$project_directory/vendor/nu-command"
patch_file="$project_directory/patches/nu-command-$version-browser.patch"

find_registry_source() {
    for candidate in "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/"nu-command-$version"; do
        if [ -d "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done
    return 1
}

# On a fresh checkout the registry is empty and cargo cannot fill it: resolving this
# crate's manifest means resolving `[patch.crates-io]`, which points at the directory
# this script is here to create. So fetch the crate straight from crates.io instead,
# and verify it against the pinned digest above.
download_source() {
    destination=$1
    parent=$(dirname "$destination")
    archive="$parent/nu-command-$version.crate"

    echo "downloading nu-command $version from crates.io"
    curl --location --fail --silent --show-error \
        --output "$archive" \
        "https://static.crates.io/crates/nu-command/nu-command-$version.crate"

    downloaded=$(shasum -a 256 "$archive" | cut -d ' ' -f 1)
    if [ "$downloaded" != "$checksum" ]; then
        echo "checksum mismatch for nu-command $version" >&2
        echo "  expected:   $checksum" >&2
        echo "  downloaded: $downloaded" >&2
        rm -f "$archive"
        return 1
    fi

    tar --extract --gzip --file "$archive" --directory "$parent"
    rm -f "$archive"
    mv "$parent/nu-command-$version" "$destination"
}

pristine_copy() {
    destination=$1
    mkdir -p "$(dirname "$destination")"
    rm -rf "$destination" "$(dirname "$destination")/nu-command-$version"

    if source_directory=$(find_registry_source); then
        cp -R "$source_directory" "$destination"
    else
        download_source "$destination"
    fi

    chmod -R u+w "$destination"
    # The crate's own test suite is 2.2 MB of fixtures that need a real shell to
    # run; the patch drops the `[[test]]` target that would look for it.
    rm -rf "$destination/tests"
    # Cargo's extraction marker. Dropping it is what makes the registry path and
    # the download path produce byte-identical trees.
    rm -f "$destination/.cargo-ok"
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
