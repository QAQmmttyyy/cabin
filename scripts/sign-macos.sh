#!/bin/bash
# Local release candidates. Sign the CLI first so both copies are byte-identical.
set -euo pipefail
cd "$(dirname "$0")/.."
app=desktop/src-tauri/target/release/bundle/macos/Cabin.app
cli=target/release/cabin
version=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")
[[ $version && $("$cli" --version) == "cabin $version" && -f "$app/Contents/MacOS/cabin-desktop" ]]
id=$(security find-identity -v -p codesigning | awk '/Developer ID Application:.*\(KL987D7D2A\)/{print $2}')
[[ $id =~ ^[0-9A-F]{40}$ ]] || { echo '需要唯一有效的 Cabin Developer ID 签名身份。' >&2; exit 1; }
stamp() {
  for n in 1 2 3; do
    codesign --force --options runtime --timestamp --sign "$id" "$@" && return 0
    sleep 2
  done
  return 1
}
stamp --identifier com.cabin.cli "$cli"
mkdir -p "$app/Contents/Helpers"
install -m755 "$cli" "$app/Contents/Helpers/cabin"
stamp --entitlements desktop/src-tauri/Entitlements.plist "$app"
for file in "$app" "$cli"; do
  codesign --verify --strict --deep -R='anchor apple generic and certificate leaf[subject.OU] = "KL987D7D2A"' "$file"
  codesign -dv --verbose=4 "$file" 2>&1 | grep -E '^(Identifier|Timestamp|CDHash)='
done
cmp "$cli" "$app/Contents/Helpers/cabin"
