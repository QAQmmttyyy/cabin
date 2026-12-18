#!/bin/bash
# Run in a clean export after locked builds. Only creates a local, pre-notarization DMG.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:?absolute path to a new output directory}
runtime=${2:?absolute path to the signed CabinRuntime.app built from this source}
[[ $out = /* && ! -e $out && ! -L $out && $(uname -m) == arm64 && $# == 2 ]]
bash scripts/check-runtime-bundle.sh "$runtime" --candidate
work=$(mktemp -d /tmp/cabin-package.XXXXXX)
trap 'rm -rf "$work"' EXIT
app=desktop/src-tauri/target/release/bundle/macos/Cabin.app
res=$app/Contents/Resources
version=$(plutil -extract version raw desktop/src-tauri/tauri.conf.json)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && -d $res ]]
[[ $(target/release/cabin --version) == "cabin $version" ]]
[[ $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == "$version" ]]
for manifest in Cargo.toml desktop/src-tauri/Cargo.toml; do
  cargo metadata --manifest-path "$manifest" --locked --offline --filter-platform aarch64-apple-darwin --format-version 1 >"$work/${manifest//\//-}.json"
done
node scripts/release-notices.mjs "$work"/*.json >"$work/THIRD-PARTY.txt"
install -m644 LICENSE "$res/LICENSE.txt"
install -m644 "$work/THIRD-PARTY.txt" "$res/THIRD-PARTY.txt"
embedded=$app/Contents/Helpers/CabinRuntime.app
[[ ! -e $embedded && ! -L $embedded ]]
ditto "$runtime" "$embedded"
bash scripts/sign-macos.sh
diff -qr "$runtime" "$embedded"
bash scripts/seal-macos-dmg.sh "$out" "$PWD/$app" --candidate
