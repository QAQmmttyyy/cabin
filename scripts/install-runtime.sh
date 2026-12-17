#!/bin/bash
# Install a locally built, verified candidate or reselect a previous version.
set -euo pipefail
app=${1:?usage: install-runtime.sh /path/to/CabinRuntime.app}
root=${CABIN_HOME:-$HOME/.cabin}/runtime
mkdir -p "$root"
work=$(mktemp -d "$root/.install.XXXXXX")
trap 'rm -rf "$work"' EXIT
ditto "$app" "$work/CabinRuntime.app"
app=$work/CabinRuntime.app
codesign --verify --deep --strict "$app"
[[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist") == dev.cabin.runtime ]]
id=$(shasum -a 256 "$app/Contents/MacOS/tart" | cut -c1-16)
name=tart-2.43.0-$id
if [[ ! -d $root/$name ]]; then
  mkdir "$root/$name"
  mv "$app" "$root/$name/"
else
  diff -qr "$app" "$root/$name/CabinRuntime.app"
fi
[[ ! -e $root/current || -L $root/current ]]
ln -s "$name" "$work/current"
mv -fh "$work/current" "$root/current"
echo "下次启动使用 ${name}；运行中的计算舱保持不变。"
