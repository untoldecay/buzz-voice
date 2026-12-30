#!/bin/sh
# Rebuilds scribe/vendor/scribe-asr*.wasm: our own wasm32 build of TinyASR, never upstream's prebuilt one.
# The source is cloned at the pinned commit; the build runs offline in a hardened container.
# Usage, from the repository root: sh scribe/asr/build.sh
set -e
COMMIT=c2e03f26442ab2e4b9e14c3919a85eede2f86d84
A=$(cd "$(dirname "$0")" && pwd)
if [ ! -d "$A/.tinyasr" ]; then
  git clone -q --filter=blob:none --no-checkout https://github.com/dkaraush/tinyasr "$A/.tinyasr"
  git -C "$A/.tinyasr" sparse-checkout set --no-cone /Cargo.toml /LICENSE /src/ /include/
  git -C "$A/.tinyasr" checkout -q "$COMMIT"
fi
[ "$(git -C "$A/.tinyasr" rev-parse HEAD)" = "$COMMIT" ]
docker build -q -t scribe-rust-wasm:1.100.0 "$A" >/dev/null
mkdir -p "$A/.build" && chmod 777 "$A/.build"
docker run --network none --user 65534:65534 --cap-drop ALL --security-opt no-new-privileges --read-only \
  --tmpfs /tmp --memory 4g --cpus 2 --pids-limit 256 --rm \
  -v "$A/.tinyasr":/src/tinyasr:ro -v "$A":/crate:ro -v "$A/.build":/build \
  -e HOME=/tmp -e CARGO_HOME=/tmp/cargo -e CARGO_TARGET_DIR=/build \
  scribe-rust-wasm:1.100.0 sh -ec '
    mkdir /tmp/crate && cp -r /crate/Cargo.toml /crate/src /tmp/crate/
    R="--remap-path-prefix=/src/tinyasr=tinyasr --remap-path-prefix=/tmp/crate=scribe-asr --remap-path-prefix=/usr/local/rustup=rustup"
    RUSTFLAGS="-C target-feature=+simd128 $R" cargo build --release --offline --target wasm32-unknown-unknown --manifest-path /tmp/crate/Cargo.toml
    cp /build/wasm32-unknown-unknown/release/scribe_asr.wasm /build/scribe-asr.wasm
    RUSTFLAGS="-C target-feature=+simd128,+relaxed-simd $R" CARGO_TARGET_DIR=/build/relaxed cargo build --release --offline --target wasm32-unknown-unknown --manifest-path /tmp/crate/Cargo.toml
    cp /build/relaxed/wasm32-unknown-unknown/release/scribe_asr.wasm /build/scribe-asr-relaxed.wasm
  '
cp "$A/.build/scribe-asr.wasm" "$A/.build/scribe-asr-relaxed.wasm" "$A/../vendor/"
sha256sum "$A/../vendor/"*.wasm
