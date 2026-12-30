#!/bin/sh
set -eu
sdk_dir="$(cd "$PODS_TARGET_SRCROOT/../../../../integrations" && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"
[ -s "$sdk_dir/dist/integrations.wasm" ] || { echo 'Run the shared SDK build before building the app'; exit 1; }
sdk_arches="${ARCHS:-${CURRENT_ARCH:-arm64}}"
for sdk_arch in $sdk_arches; do
 case "$PLATFORM_NAME:$sdk_arch" in
  iphonesimulator:arm64) sdk_target=aarch64-apple-ios-sim ;;
  iphonesimulator:x86_64) sdk_target=x86_64-apple-ios ;;
  iphoneos:arm64) sdk_target=aarch64-apple-ios ;;
  *) echo "Unsupported SDK platform: $PLATFORM_NAME:$sdk_arch"; exit 1 ;;
 esac
 (cd "${TMPDIR:-/tmp}" && cargo rustc --locked --release --manifest-path "$sdk_dir/native/Cargo.toml" --lib --target "$sdk_target" --crate-type staticlib)
done
# CocoaPods gives each pod a different BUILT_PRODUCTS_DIR from the app target.
# Use the shared configuration directory so the app linker sees the same archive.
sdk_output_dir="$PODS_CONFIGURATION_BUILD_DIR/MagicChatIntegrationsCore"
mkdir -p "$sdk_output_dir"
# Xcode paths are supplied as an argument vector, including checkout paths with spaces.
set --
for sdk_arch in $sdk_arches; do
 case "$PLATFORM_NAME:$sdk_arch" in
  iphonesimulator:arm64) sdk_target=aarch64-apple-ios-sim ;;
  iphonesimulator:x86_64) sdk_target=x86_64-apple-ios ;;
  iphoneos:arm64) sdk_target=aarch64-apple-ios ;;
 esac
 set -- "$@" "$sdk_dir/native/target/$sdk_target/release/libmagicchat_integrations_native.a"
done
if [ "$#" -eq 1 ]; then cp "$1" "$sdk_output_dir/libmagicchat_integrations_native.a";
else xcrun lipo -create "$@" -output "$sdk_output_dir/libmagicchat_integrations_native.a"; fi
