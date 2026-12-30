#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
sdk_dir="$(pwd)"
[ -s dist/core.wasm ] || { echo '请先运行 npm run build'; exit 1; }
case "$1" in
  android)
    : "${ANDROID_NDK_HOME:?请指定 Android NDK 目录}"
    case $(uname -s) in Darwin) system=darwin-x86_64;; Linux) system=linux-x86_64;; *) exit 1;; esac
    bin="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/$system/bin"
    for pair in aarch64-linux-android:arm64-v8a x86_64-linux-android:x86_64; do
      target=${pair%:*}; abi=${pair#*:}
      cc="$bin/${target}${ANDROID_MIN_SDK:-26}-clang"
      tag=$(echo "$target" | tr '-' '_' | tr '[:lower:]' '[:upper:]')
      export "CARGO_TARGET_${tag}_LINKER=$cc" TARGET_CC="$cc" TARGET_AR="$bin/llvm-ar"
      node scripts/cargo.mjs rustc --locked --release --manifest-path native/Cargo.toml --lib --target "$target" --crate-type cdylib -- -C link-arg=-Wl,-z,max-page-size=16384
      mkdir -p "dist/mobile/android/jni/$abi"
      cp "native/target/$target/release/libmagicchat_mobile.so" "dist/mobile/android/jni/$abi/"
    done
    ;;
  ios)
    for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
      node scripts/cargo.mjs rustc --locked --release --manifest-path native/Cargo.toml --lib --target "$target" --crate-type staticlib
      mkdir -p "dist/mobile/ios/$target"
      cp "native/target/$target/release/libmagicchat_mobile.a" "dist/mobile/ios/$target/"
    done
    cp -R native/ios/include dist/mobile/ios/
    ;;
  *) echo '参数：android 或 ios';exit 1;;
esac
