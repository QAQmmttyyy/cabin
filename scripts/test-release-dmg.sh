#!/bin/bash
# Offline candidate validation is explicit. Release mode also requires Apple tickets.
set -euo pipefail
cd "$(dirname "$0")/.."
dmg=${1:?absolute path to the signed Cabin disk image}
mode=${2:---release}
[[ $dmg = /* && ( $mode == --candidate || $mode == --release ) && $# -le 3 ]]
if [[ $# == 3 ]]; then [[ $3 = /* && -d $3 && ! -L $3 ]]; fi
version=$(plutil -extract version raw desktop/src-tauri/tauri.conf.json)
work=$(mktemp -d /tmp/cabin-dmg.XXXXXX)
mnt=$work/volume
trap 'rmdir "$work"' EXIT
team='anchor apple generic and certificate leaf[subject.OU] = "KL987D7D2A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
hdiutil verify -quiet "$dmg"
codesign --verify --strict -R="$team" "$dmg"
hdiutil attach -quiet -readonly -noautoopen -nobrowse -mountpoint "$mnt" "$dmg"
trap 'hdiutil detach -quiet "$mnt"; rmdir "$work"' EXIT
app=$mnt/Cabin.app
cli=$mnt/cabin
helper=$app/Contents/Helpers/cabin
res=$app/Contents/Resources
[[ $(readlink "$mnt/Applications") == /Applications && ! -L $app && ! -L $cli && ! -L $helper ]]
[[ -x $helper ]] || { echo '缺少内置签名命令行，不能从应用安装或同步。' >&2; exit 1; }
cmp "$helper" "$cli"
if [[ $# == 3 ]]; then
  diff -qr "$3" "$app"
  echo '✅ sealedPayload：只读安装盘内应用、接管引擎及两份命令行与封盘前逐文件一致。'
fi
codesign --verify --deep --strict -R="$team and identifier \"com.cabin.desktop\"" "$app"
codesign --verify --strict -R="$team and identifier \"com.cabin.cli\"" "$cli"
for bin in "$app/Contents/MacOS/cabin-desktop" "$cli"; do
  [[ $(lipo -archs "$bin") == arm64 ]]
  if LC_ALL=C grep -aEq '/Users/[^/< ]+/|/private/tmp/cabpublic\.|github_pat_|BEGIN (RSA |OPENSSH )?PRIVATE KEY' "$bin"; then
    echo '构建产物包含本机私有路径或密钥标记。' >&2; exit 1
  fi
done
[[ $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == "$version" ]]
[[ $("$cli" --version) == "cabin $version" ]]
runtime=$app/Contents/Helpers/CabinRuntime.app
[[ -d $runtime ]] || { echo '缺少内置接管引擎，首次安装后不能直接接管。' >&2; exit 1; }
bash scripts/check-runtime-bundle.sh "$runtime" "$mode"
[[ $(find "$mnt" -iname tart) == "$runtime/Contents/MacOS/tart" ]]
[[ $(find "$mnt" -iname CabinRuntime.app) == "$runtime" ]]
[[ -z $(find "$mnt" \( -iname '*.img' -o -iname '*.pem' -o -iname 'registry.json' \) -print -quit) ]]
cmp LICENSE "$res/LICENSE.txt"
cmp "$mnt/安装说明.txt" docs/INSTALL.txt
grep -Fq "Cabin $version" "$mnt/安装说明.txt"
for text in 'https://registry.npmjs.org/@novnc/novnc/' 'Mozilla Public License' 'Widget Workshop' 'MIT License' 'https://crates.io/api/v1/crates/tauri/' 'Unicode-3.0'; do
  grep -Fq "$text" "$res/THIRD-PARTY.txt"
done
bash scripts/test-first-run.sh "$cli"
bash scripts/test-bundled-runtime.sh "$app"
echo '✅ signedDiskImage：只读挂载、签名身份、版本、双份 CLI、许可、空目录首装通过。'
if [[ $mode == --release ]]; then
  xcrun stapler validate "$app"
  xcrun stapler validate "$dmg"
  codesign --verify --check-notarization "$cli"
  spctl -a -t exec -vv "$app"
  spctl -a -t open --context context:primary-signature -vv "$dmg"
  echo '✅ Apple 公证、装订及 Gatekeeper 通过。'
else
  echo '仅候选包检查，未验证公证，不可作为正式发布凭据。'
fi
