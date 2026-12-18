#!/bin/bash
# Public packages require a notarized Cabin signature. Local builds are explicit.
set -euo pipefail
app=${1:?usage: install-runtime.sh /path/to/CabinRuntime.app [--local-build]}
[[ $# == 1 || ( $# == 2 && $2 == --local-build ) ]] || exit 2
root=${CABIN_HOME:-$HOME/.cabin}/runtime
[[ ! -L $root ]] || exit 1
mkdir -p "$root"
root=$(cd "$root" && pwd -P)
work=$(mktemp -d "$root/.install.XXXXXX")
trap 'rm -rf "$work"' EXIT
ditto "$app" "$work/CabinRuntime.app"
app=$work/CabinRuntime.app
if [[ ${2:-} == --local-build ]]; then
  codesign --verify --deep --strict -R='identifier dev.cabin.runtime' "$app"
  [[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist") == dev.cabin.runtime ]]
else
  bash "$(dirname "$0")/check-runtime-bundle.sh" "$app"
fi
id=$(shasum -a 256 "$app/Contents/MacOS/tart" | cut -c1-16)
name=tart-2.43.0-$id
[[ ! -L $root/$name && ! -L $root/$name/CabinRuntime.app ]] || exit 1
if [[ ! -d $root/$name ]]; then
  mkdir "$root/$name"
  mv "$app" "$root/$name/"
else
  [[ -z $(find "$root/$name/CabinRuntime.app" -type l -print -quit) ]]
  diff -qr "$app" "$root/$name/CabinRuntime.app"
fi
[[ ! -e $root/current || -L $root/current ]]
ln -s "$name" "$work/current"
mv -fh "$work/current" "$root/current"
echo "下次启动使用 ${name}；运行中的计算舱保持不变。"
