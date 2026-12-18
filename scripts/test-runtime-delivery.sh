#!/bin/bash
# Candidate only: validate the archive we built ourselves; never run an untrusted download.
set -euo pipefail
cd "$(dirname "$0")/.."
zip=${1:?path to locally built runtime zip}
t=$(mktemp -d /tmp/cabin-runner-qa.XXXXXX)
trap 'rm -rf "$t"' EXIT
export CABIN_HOME=$t/home TART_HOME=$t/tart
root=$CABIN_HOME/runtime
ditto -x -k "$zip" "$t/files"
app=$t/files/CabinRuntime.app
bash scripts/check-runtime-bundle.sh "$app" --candidate
previous=$t/CabinRuntime.app
ditto "$app" "$previous"
codesign --force --sign - --entitlements runtime/tart/runtime.entitlements "$previous"
install_build() { bash scripts/install-runtime.sh "$1" --local-build >/dev/null; }
install_build "$previous"
old=$(readlink "$root/current")
# The default installer must not accept either the ad-hoc copy or the unstapled candidate.
for source in "$previous" "$app"; do
  if bash scripts/install-runtime.sh "$source" >"$t/refusal" 2>&1; then exit 1; fi
  [[ $(readlink "$root/current") == "$old" ]]
done
install_build "$app"
new=$(readlink "$root/current")
[[ $new != "$old" ]]
diff -qr "$app" "$root/current/CabinRuntime.app"
install_build "$root/$old/CabinRuntime.app"
[[ $(readlink "$root/current") == "$old" ]]
diff -qr "$previous" "$root/current/CabinRuntime.app"
mv "$root/$new" "$t/other"
ln -s "$t/other" "$root/$new"
if install_build "$app"; then exit 1; fi
[[ $(readlink "$root/current") == "$old" ]]
rm "$root/$new"
printf changed >> "$app/Contents/Resources/upstream-LICENSE"
if install_build "$app" 2>"$t/invalid"; then exit 1; fi
[[ $(readlink "$root/current") == "$old" && ! -e $root/$new ]]
echo '✅ runtimeRollback：默认拒绝自签和未装订候选；隔离安装、回退、目录替换及签名破坏保护通过。'
