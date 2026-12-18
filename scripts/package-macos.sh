#!/bin/bash
# Run in a clean export after locked builds. Only creates a local, pre-notarization DMG.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:?absolute path to a new output directory}
runtime=${2:?absolute path to the signed CabinRuntime.app built from this source}
[[ $out = /* && $(uname -m) == arm64 && $# == 2 ]]
bash scripts/check-runtime-bundle.sh "$runtime" --candidate
mkdir "$out"
work=$(mktemp -d "$out/.package.XXXXXX")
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
vol=$work/volume
mkdir "$vol"
ditto "$app" "$vol/Cabin.app"
install -m755 target/release/cabin "$vol/cabin"
cp docs/INSTALL.txt "$vol/安装说明.txt"
ln -s /Applications "$vol/Applications"
cp desktop/src-tauri/icons/icon.icns "$vol/.VolumeIcon.icns"
hdiutil create -quiet -volname Cabin -fs HFS+ -format UDRW -srcfolder "$vol" "$work/build.dmg"
hdiutil attach -quiet -noautoopen -nobrowse -mountpoint "$work/mount" "$work/build.dmg"
trap 'hdiutil detach -quiet "$work/mount" && rm -rf "$work"' EXIT
SetFile -a C "$work/mount"
hdiutil detach -quiet "$work/mount"
trap 'rm -rf "$work"' EXIT
dmg="$out/Cabin-$version-macos-arm64.dmg"
hdiutil convert -quiet "$work/build.dmg" -format UDZO -o "$dmg"
id=$(security find-identity -v -p codesigning | awk '/Developer ID Application:.*\(KL987D7D2A\)/{print $2}')
[[ $id =~ ^[0-9A-F]{40}$ ]]
codesign --timestamp --sign "$id" "$dmg"
bash scripts/test-release-dmg.sh "$dmg" --candidate
shasum -a256 "$dmg"
