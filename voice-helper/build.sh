#!/bin/bash
# Builds dojo-voice, the Mac's own voice, for Apple silicon and Intel in one file, with its licence texts.
# Rust stays in the ignored toolchain/ folder: nothing system-wide, no change to a shell profile.
set -euo pipefail

cd "$(dirname "$0")"
HERE="$(pwd -P)"
RUST=1.100.1
RUSTUP=1.29.4
RUSTUP_SHA256=217d1f3386b158fa54c14e234bf59b060abfb955d511e2603e94ace0467796f8
export CARGO_HOME="$HERE/toolchain/cargo" RUSTUP_HOME="$HERE/toolchain/rustup" CARGO_TARGET_DIR="$HERE/target"
export RUSTUP_TOOLCHAIN="$RUST-aarch64-apple-darwin" MACOSX_DEPLOYMENT_TARGET=13.0
CARGO="$CARGO_HOME/bin/cargo"
rm -rf build && mkdir -p build toolchain

if ! "$CARGO" --version 2>/dev/null | grep -qF "$RUST"; then
    curl -fsSL "https://static.rust-lang.org/rustup/archive/$RUSTUP/aarch64-apple-darwin/rustup-init" -o toolchain/rustup-init
    echo "$RUSTUP_SHA256  toolchain/rustup-init" | shasum -a 256 -c -
    chmod +x toolchain/rustup-init
    toolchain/rustup-init -y --no-modify-path --profile minimal --default-toolchain "$RUST" --target x86_64-apple-darwin
fi

# The compiler writes source paths into the program: without the remap they name the user of this Mac.
for half in aarch64:apple-m1 x86_64:x86-64-v3; do
    CARGO_ENCODED_RUSTFLAGS="-Ctarget-cpu=${half#*:}"$'\x1f'"--remap-path-prefix=$HERE=/dojo-voice" \
        "$CARGO" build --release --locked -j6 --target "${half%:*}-apple-darwin"
done
lipo -create -output build/dojo-voice target/{aarch64,x86_64}-apple-darwin/release/dojo-voice
codesign -s - -f build/dojo-voice

# The credits, then every library in the program with its licence text.
{
    cat CREDITS.txt
    for half in aarch64 x86_64; do
        "$CARGO" tree --locked -e normal,no-proc-macro --prefix none -f '{p}|{l}' --target "$half-apple-darwin"
    done | sed 's/ (\*)$//' | grep -v '^dojo-voice ' | sort -u | while IFS='|' read -r crate licence; do
        printf '\n======== %s (%s)\n' "$crate" "$licence"
        find "$CARGO_HOME"/registry/src/*/"${crate/ v/-}" -maxdepth 1 -type f \
            \( -iname 'licen[cs]e*' -o -iname 'copying*' -o -iname 'notice*' \) -exec cat {} +
    done
} > build/CREDITS.txt
cp "$RUSTUP_HOME/toolchains/$RUSTUP_TOOLCHAIN"/share/doc/rust/COPYRIGHT-library.html build/
