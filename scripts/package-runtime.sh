#!/bin/bash
# Build and sign only this checkout's optional runtime. Never install it or start a VM.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:?absolute path to a new candidate directory}
[[ $out = /* && $(uname -m) == arm64 ]]
mkdir "$out"
work=$(mktemp -d "$out/.runtime.XXXXXX")
trap 'rm -rf "$work"' EXIT
id=$(security find-identity -v -p codesigning | awk '/Developer ID Application:.*\(KL987D7D2A\)/{print $2}')
[[ $id =~ ^[0-9A-F]{40}$ ]]
bash scripts/build-runtime.sh | tee "$work/build.log"
app=$work/CabinRuntime.app
ditto "$(tail -1 "$work/build.log")" "$app"
codesign --force --options runtime --timestamp --sign "$id" --entitlements runtime/tart/runtime.entitlements "$app"
bash scripts/check-runtime-bundle.sh "$app" --candidate
version=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")
file="CabinRuntime-$version-macos-arm64.zip"
ditto -c -k --keepParent "$app" "$work/$file"
ditto -x -k "$work/$file" "$work/unpacked"
bash scripts/check-runtime-bundle.sh "$work/unpacked/CabinRuntime.app" --candidate
diff -qr "$app" "$work/unpacked/CabinRuntime.app"
mv "$work/$file" "$out/"
(cd "$out" && shasum -a256 "$file" >SHA256SUMS.txt)
echo '仅生成本地候选包；未经 Apple 公证，未安装、上传或切换运行引擎。'
