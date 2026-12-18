#!/bin/bash
# Validate the signed runner against a disposable configuration. Never boot a VM.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
app=${1:?usage: test-runtime.sh /path/to/CabinRuntime.app /path/to/stopped-mac-vm}
fixture=${2:?provide stopped VM directory}
tmp=$(mktemp -d /tmp/cabin-runtime.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
export CABIN_HOME=$tmp/cabin TART_HOME=$tmp/tart
vm=$TART_HOME/vms/cabin-probe
mkdir -p "$vm" "$tmp/inbox"
cp "$fixture/config.json" "$fixture/nvram.bin" "$vm/"
mkfile -n 50g "$vm/disk.img"
bash "$root/scripts/install-runtime.sh" "$app" --local-build
runner=$CABIN_HOME/runtime/current/CabinRuntime.app/Contents/MacOS/tart
cmp "$runner" "$app/Contents/MacOS/tart"
args=(validate --cabin-window --no-graphics --no-usb-accessories --no-audio --no-clipboard "--dir=inbox:$tmp/inbox" cabin-probe)
"$runner" "${args[@]}" | grep -F 'configuration valid; no boot; 30 hidden native view cycles'
jq -n '{version:1,cabins:{probe:{name:"probe",vm_name:"cabin-probe",cpu:2,memory_mb:4096,base_image:"demo-gold",blueprint:"macos-gui-audio",ssh_user:"admin",created_at:1}}}' > "$CABIN_HOME/registry.json"
cli=$root/target/release/cabin
"$cli" status probe --json | jq -e '.window_runtime and (.running == false) and (.detachable == false)' >/dev/null
if "$cli" open probe >/dev/null 2>&1; then exit 1; fi
"$cli" status probe --json | jq -e '.running == false' >/dev/null
jq -n --arg tart "$(command -v tart)" '{tart_bin:$tart}' > "$CABIN_HOME/config.json"
"$cli" status probe --json | jq -e '.window_runtime == false' >/dev/null
rm "$CABIN_HOME/config.json"
for marker in state.vzvmsave overlay.asif manifest.json; do
  touch "$vm/$marker"
  if "$runner" "${args[@]}" >"$tmp/result" 2>&1; then echo "Accepted $marker" >&2; exit 1; fi
  grep -q '需要已停止的独立' "$tmp/result"
  rm "$vm/$marker"
done
[[ ! -e $vm/view.sock && ! -e $vm/control.sock ]]
echo '✓ Signed runner, standalone disk, suspended/stacked refusal, no boot'
