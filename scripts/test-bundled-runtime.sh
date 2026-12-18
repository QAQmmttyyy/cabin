#!/bin/bash
# Use an empty store and metadata-only driver. Never open a VM or change the host install.
set -euo pipefail
umask 077
app=${1:?absolute path to signed Cabin.app}
[[ $app = /* && -d $app/Contents/Helpers/CabinRuntime.app ]]
t=$(mktemp -d /tmp/cb.XXXXXX)
trap 'rm -rf "$t"' EXIT
export HOME=$t CABIN_HOME=$t/.cabin TART_HOME=$t/store PATH=$t/.local/bin:$PATH
vm=$TART_HOME/vms/cabin-probe
mkdir -p "$vm" "$CABIN_HOME" "$HOME/Applications" "$HOME/.local/bin"
ditto "$app" "$HOME/Applications/Cabin.app"
helper=$HOME/Applications/Cabin.app/Contents/Helpers/cabin
cli=$HOME/.local/bin/cabin
install -m755 "$helper" "$cli"
printf '%s\n' '#!/bin/sh' 'case "$1" in' '--version) echo 2.43.0;;' 'get) echo "{}";;' 'list) echo "[]";;' '*) touch "$HOME/unexpected"; exit 1;;' 'esac' >"$HOME/.local/bin/tart"
chmod 700 "$HOME/.local/bin/tart"
jq -n '{version:1,os:"darwin",arch:"arm64",diskFormat:"raw"}' >"$vm/config.json"
jq -n '{version:1,cabins:{probe:{name:"probe",vm_name:"cabin-probe",cpu:2,memory_mb:4096,base_image:"test",blueprint:"macos-gui-audio",ssh_user:"admin",created_at:1}}}' >"$CABIN_HOME/registry.json"
for bin in "$helper" "$cli"; do
  "$bin" status probe --json | jq -e '.window_runtime and (.running|not) and (.detachable|not)' >/dev/null
  touch "$vm/overlay.asif"
  "$bin" status probe --json | jq -e '.window_runtime==false' >/dev/null
  rm "$vm/overlay.asif"
done
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"cabin://cabins"}}' | "$cli" mcp | jq -e '.result.contents[0].text|fromjson|any(.name=="probe" and .window_runtime)' >/dev/null
# An altered app must not be silently replaced by a standalone runtime or stock Tart.
printf 'invalid' >>"${helper%/*}/CabinRuntime.app/Contents/Resources/upstream-LICENSE"
printf '%s\n' '#!/bin/sh' 'exit 0' >"$HOME/.local/bin/scutil"
chmod 700 "$HOME/.local/bin/scutil"
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy CABIN_ALLOW_PROXY_RISK
if "$cli" start probe --wait 0 >"$t/result" 2>&1; then exit 1; fi
grep -q '内置接管引擎已被替换' "$t/result"
[[ ! -e $t/unexpected && ! -e $CABIN_HOME/runtime ]]
echo '✅ bundledRuntime：内置命令行、同步后的 CLI/MCP 免安装识别，堆叠盘兼容，篡改拒绝启动。'
