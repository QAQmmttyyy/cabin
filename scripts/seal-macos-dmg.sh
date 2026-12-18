#!/bin/bash
# Pack an already signed application without ever re-signing its contents.
# This signs only the DMG. The disk itself still needs notarization and stapling.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:?absolute path to a new output directory}
app=${2:?absolute path to signed Cabin.app}
mode=${3:---release}
[[ $out = /* && $app = /* && ! -L $app && $# -le 3 && ( $mode == --release || $mode == --candidate ) ]]
version=$(plutil -extract version raw desktop/src-tauri/tauri.conf.json)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == "$version" ]]
helper=$app/Contents/Helpers/cabin
[[ -x $helper && ! -L $helper ]]
team='anchor apple generic and certificate leaf[subject.OU] = "KL987D7D2A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
codesign --verify --deep --strict -R="$team and identifier \"com.cabin.desktop\"" "$app"
codesign --verify --strict -R="$team and identifier \"com.cabin.cli\"" "$helper"
bash scripts/check-runtime-bundle.sh "$app/Contents/Helpers/CabinRuntime.app" "$mode"
if [[ $mode == --release ]]; then
  xcrun stapler validate "$app"
  codesign --verify --check-notarization "$helper"
  spctl -a -t exec -vv "$app"
fi
parent=$(cd "$(dirname "$out")" && pwd -P)
source_dir=$(cd "$app" && pwd -P)
[[ $parent != "$source_dir" && $parent != "$source_dir/"* ]]
mkdir "$out"
work=$(mktemp -d "$out/.seal.XXXXXX")
trap 'rm -rf "$work"' EXIT
vol=$work/volume
mkdir "$vol"
ditto "$app" "$vol/Cabin.app"
install -m755 "$helper" "$vol/cabin"
cp docs/INSTALL.txt "$vol/安装说明.txt"
ln -s /Applications "$vol/Applications"
cp desktop/src-tauri/icons/icon.icns "$vol/.VolumeIcon.icns"
hdiutil create -quiet -volname Cabin -fs HFS+ -format UDRW -srcfolder "$vol" "$work/build.dmg"
hdiutil attach -quiet -noautoopen -nobrowse -mountpoint "$work/mount" "$work/build.dmg"
trap 'hdiutil detach -quiet "$work/mount" && rm -rf "$work"' EXIT
SetFile -a C "$work/mount"
hdiutil detach -quiet "$work/mount"
trap 'rm -rf "$work"' EXIT
dmg="$work/Cabin-$version-macos-arm64.dmg"
hdiutil convert -quiet "$work/build.dmg" -format UDZO -o "$dmg"
id=$(security find-identity -v -p codesigning | awk '/Developer ID Application:.*\(KL987D7D2A\)/{print $2}')
[[ $id =~ ^[0-9A-F]{40}$ ]]
codesign --timestamp --sign "$id" "$dmg"
bash scripts/test-release-dmg.sh "$dmg" --candidate "$app"
mv "$dmg" "$out/"
shasum -a256 "$out/${dmg##*/}"
echo '仅封盘签名完成。公开前仍需公证、装订 DMG 并按正式模式重新验盘。'
