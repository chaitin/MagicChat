#!/bin/sh
set -eu
cd "$(dirname "$0")"
sdk=$(cd ../../../../sdk && pwd)
export CARGO_HOME="$sdk/.build/cargo" CARGO_NET_OFFLINE=true PATH="$sdk/.build/rust/bin:$PATH"
: "${CARGO_TARGET_DIR:?请提供独立的构建目录}"
: "${ANDROID_NDK_HOME:?请提供本机 Android NDK 路径}"
test -s "$sdk/dist/core.wasm"
cargo build --offline --locked --release
bin="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin"
for target in aarch64-linux-android x86_64-linux-android; do
    cc="$bin/${target}26-clang"
    tag=$(echo "$target" | tr '-' '_' | tr '[:lower:]' '[:upper:]')
    export "CARGO_TARGET_${tag}_LINKER=$cc" TARGET_CC="$cc" TARGET_AR="$bin/llvm-ar"
    cargo rustc --locked --offline --release --target "$target" --lib --crate-type cdylib -- -C link-arg=-Wl,-z,max-page-size=16384
done
