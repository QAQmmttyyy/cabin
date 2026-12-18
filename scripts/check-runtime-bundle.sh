#!/bin/bash
# The public artifact must pass the default checks. --candidate only skips Apple tickets.
set -euo pipefail
cd "$(dirname "$0")/.."
app=${1:?absolute path to CabinRuntime.app}
mode=${2:---release}
[[ $app = /* && ! -L $app && ( $mode == --release || $mode == --candidate ) && $# -le 2 ]]
res=$app/Contents/Resources
bin=$app/Contents/MacOS/tart
[[ $(lipo -archs "$bin") == arm64 && -z $(find "$app" -type l -print -quit) ]]
if LC_ALL=C grep -aEq '/Users/|/private/tmp/|/target/runtime/build\.' "$bin"; then
  echo '运行引擎含本机构建路径，不能封包。' >&2; exit 1
fi
cmp runtime/tart/Info.plist "$app/Contents/Info.plist"
cmp runtime/tart/LICENSE "$res/upstream-LICENSE"
cmp runtime/tart/upstream.lock "$res/upstream.lock"
cmp runtime/tart/CHANGES.txt "$res/CHANGES.txt"
cmp LICENSE "$res/Cabin-LICENSE"
while read -r name hash url; do
  [[ -n $name && $name != \#* ]] || continue
  [[ -s $res/$name-LICENSE ]]
done < runtime/tart/upstream.lock
grep -Fq 'The SwiftNIO Project' "$res/swift-nio-NOTICE"
grep -Fq 'Permission is hereby granted' "$res/llhttp-LICENSE"
grep -Fq 'WIDE Project' "$res/sha1-LICENSE"
codesign --verify --deep --strict -R='anchor apple generic and identifier "dev.cabin.runtime" and certificate leaf[subject.OU] = "KL987D7D2A" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
codesign -d --entitlements :- "$app" 2>/dev/null | plutil -convert json -o - - | jq -e '. == {"com.apple.security.virtualization":true}' >/dev/null
if [[ $mode == --release ]]; then
  xcrun stapler validate "$app"
  spctl -a -t exec -vv "$app"
fi
echo "✅ checkedRuntime：${mode}，签名、权限、许可、版本和路径检查通过"
