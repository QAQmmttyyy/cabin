#!/bin/bash
# Build an immutable local candidate. Selecting it never replaces the system Tart.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
src=$root/runtime/tart
out=$root/target/runtime
cache=$out/archives
mkdir -p "$cache"
work=$(mktemp -d "$out/build.XXXXXX")
trap 'rm -rf "$work"' EXIT
app=$work/CabinRuntime.app
mkdir -p "$app/Contents/"{MacOS,Resources} "$work/Sources"
cd "$work"
while read -r name hash url; do
  [[ -n $name && $name != \#* ]] || continue
  archive="$cache/$hash.tgz"
  if [[ ! -f $archive ]]; then
    curl --proto '=https' -fsSL --connect-timeout 8 --max-time 45 "$url" -o download
    echo "$hash  download" | shasum -a 256 -c -
    mv download "$archive"
  fi
  echo "$hash  $archive" | shasum -a 256 -c -
  mkdir "$name"
  tar xzf "$archive" -C "$name" --strip-components 1
  cp "$name"/LICENSE* "$app/Contents/Resources/$name-LICENSE"
done < "$src/upstream.lock"
cmp "$src/LICENSE" upstream/LICENSE
res=$app/Contents/Resources
cp "$root/LICENSE" "$res/Cabin-LICENSE"
cp "$src"/{upstream.lock,CHANGES.txt} "$res/"
cp swift-nio/NOTICE.txt "$res/swift-nio-NOTICE"
cp swift-nio/Sources/CNIOLLHTTP/LICENSE "$res/llhttp-LICENSE"
awk '/SPDX-License-Identifier: BSD-3-Clause/{copy=1} copy{print} copy && /\*\//{exit}' swift-nio/Sources/CNIOSHA1/c_nio_sha1.c > "$res/sha1-LICENSE"
s=upstream/Sources/tart
cp "$s"/{ControlSocket,VM,PIDLock,FileLock,VMConfig,DiskImageFormat,Config,VMDirectory}.swift \
   "$s"/Platform/*.swift "$s"/Network/{NetworkShared,Network}.swift Sources/
# Apply outside the checkout so git never targets the parent repository.
git init -q .
git apply "$src/patches/runner.patch"
cp "$src/Package.swift" .
cp "$src"/{Runner,Window}.swift Sources/
export SWIFTCI_USE_LOCAL_DEPS=1
swift build --disable-automatic-resolution -c release -Xswiftc -DCABIN_RUNNER -j 4 \
  -Xswiftc -file-prefix-map -Xswiftc "$(pwd -P)=/src" -Xcc "-ffile-prefix-map=$(pwd -P)=/src" -Xlinker -S
cp .build/release/CabinRuntime "$app/Contents/MacOS/tart"
cp "$src/Info.plist" "$app/Contents/"
codesign --force --sign - --entitlements "$src/runtime.entitlements" "$app"
codesign --verify --strict --deep "$app"
id=$(shasum -a 256 "$app/Contents/MacOS/tart" | cut -c1-16)
folder="$out/tart-2.43.0-$id"
if mkdir "$folder" 2>/dev/null; then
  mv "$app" "$folder/"
else
  diff -qr "$app" "$folder/CabinRuntime.app"
fi
echo "$folder/CabinRuntime.app"
