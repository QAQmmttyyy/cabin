#!/bin/bash
# Only an authorized test base. Independent APFS copies, no shared VM library or session.
set -euo pipefail
umask 077
cli=${1:?absolute path to Cabin.app/Contents/Helpers/cabin}
base=${2:?local test image}; key=${3:?authorized SSH key path}
[[ $cli = /*/Contents/Helpers/cabin && -x $cli && $key = /* && -f $key ]]
[[ $# == 4 && $4 == --allow-snapshot-boot && -z ${CABIN_ALLOW_PROXY_RISK:-} ]]
[[ $base =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ && $base != cabin-* ]]
app=${cli%/Contents/Helpers/cabin}
codesign --verify --deep --strict "$app"
store=${TART_HOME:-$HOME/.tart}; source=$store/vms/$base
[[ $store = /* && -d $source && ! -L $source && ! -e $source/state.vzvmsave && ! -e $source/manifest.json ]]
idle() {
  TART_HOME=$store tart list --format json | jq -e --arg b "$base" 'all(.[];.Running==false) and any(.[];.Name==$b and .Source=="local" and .State=="stopped")' >/dev/null
}
idle
p=$(mktemp -d /tmp/cs.XXXXXX); echo "隔离目录：$p"
export HOME=$p TART_HOME=$p/store CABIN_HOME=$p/profile TART_NO_AUTO_PRUNE=1
name=save-$(openssl rand -hex 4); vm=cabin-$name
node=$(stat -f '%d:%i' "$p")
cleanup() {
  [[ ! -L $p && $p == /tmp/cs.?????? && $(stat -f '%d:%i' "$p") == "$node" ]] || return 1
  if [[ -d $TART_HOME ]]; then
    tart list --format json | jq -e 'all(.[];.Running==false)' >/dev/null || return 1
  fi
  rm -rf "$p"
}
trap 'rc=$?; trap - EXIT; cleanup; exit "$((rc == 0 ? 1 : rc))"' EXIT
mkdir -p "$TART_HOME/vms/test-base"
for f in config.json disk.img nvram.bin; do
  [[ -f $source/$f && ! -L $source/$f && $(stat -f %d "$source/$f") == $(stat -f %d "$p") ]]
  /bin/cp -c "$source/$f" "$TART_HOME/vms/test-base/"
  [[ ! $source/$f -ef $TART_HOME/vms/test-base/$f ]]
done
"$cli" setup --json | jq -e '.ok' >/dev/null
"$cli" create "$name" --base test-base --ssh-key "$key" --cpu 2 --memory 4096 --json | jq -e '.running==false and .window_runtime' >/dev/null
running() {
  local pid
  pid=$("$cli" status "$name" --json | jq -er --arg vm "$vm" 'select(.vm_name==$vm and .running and .detachable and .running_mode.isolate_audio and .running_mode.isolate_clipboard and .running_mode.native==false)|.running_pid|select(.>0)') || return 1
  [[ $(ps -p "$pid" -o comm=) -ef $app/Contents/Helpers/CabinRuntime.app/Contents/MacOS/tart ]] || return 1
  echo "$pid"
}
boot() {
  idle
  "$cli" proxy-check --json | jq -e '.blocked==false' >/dev/null
  "$cli" start "$name" --wait 75 --json | jq -e '.running' >/dev/null
}
boot
first=$(running); echo "首次启动：$first"
file=/Users/admin/.cabin-proof-$name
"$cli" exec "$name" -- "set -C; echo before > $file && sync && head -1 $file" | grep -Fx before
pin=$CABIN_HOME/known_hosts/$name
cp "$pin" "$p/pin"
old=$(stat -f '%d:%i' "$TART_HOME/vms/$vm")
idle
"$cli" snapshot "$name" saved --json | jq -e '.tag=="saved"' >/dev/null
second=$(running); [[ $first != "$second" ]]; echo "快照后恢复运行：$second"
"$cli" exec "$name" -- "echo after > $file && sync && head -1 $file" | grep -Fx after
[[ $(running) == "$second" ]]
"$cli" rollback "$name" saved --json | jq -e '.running==false and (.snapshots|length)==1' >/dev/null
[[ $old != "$(stat -f '%d:%i' "$TART_HOME/vms/$vm")" ]]
boot
last=$(running); echo "回滚后启动：$last"
"$cli" exec "$name" -- "head -1 $file" | grep -Fx before
cmp "$p/pin" "$pin"
bash scripts/test-connection-live.sh "$cli" "$name" --verify-host
[[ $(running) == "$last" ]]
"$cli" stop "$name" --json | jq -e '.running==false' >/dev/null
"$cli" delete "$name" --json | jq -e --arg n "$name" '.deleted==$n' >/dev/null
tart list --format json | jq -e 'map(.Name)==["test-base"]' >/dev/null
trap - EXIT
cleanup
echo '✅ snapshotBoot：真实客体文件 before → after → before，快照恢复运行、回滚重启、SSH 身份、MCP、联网及清理通过。'
