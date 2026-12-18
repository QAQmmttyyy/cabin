#!/bin/bash
# Only use an authorized, disposable test image. No switch, permission changes or screenshots.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
cli=${1:?absolute CLI path}; base=${2:?local test image}; key=${3:?authorized SSH key path}
[[ ${4:-} == --allow-cold-boot && $# -le 5 && $cli = /* && -x $cli && $key = /* && -f $key ]]
[[ $base =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ && $base != cabin-* && -z ${CABIN_ALLOW_PROXY_RISK:-} ]]
export TART_HOME=${TART_HOME:-$HOME/.tart} TART_NO_AUTO_PRUNE=1
[[ $TART_HOME = /* ]]
tart list --format json | jq -e --arg base "$base" 'all(.[];.Running==false) and any(.[];.Name==$base and .Source=="local")' >/dev/null
p=$(mktemp -d /tmp/cx.XXXXXX)
export HOME=$p CABIN_HOME=$p/.cabin
name=cold-$(openssl rand -hex 4)
vm=$TART_HOME/vms/cabin-$name
[[ ! -e $vm && ! -L $vm ]]
node=''; pid=''
cleanup() {
  if [[ -n $node ]]; then
    [[ ! -L $vm && $(stat -f '%d:%i' "$vm") == "$node" ]] || return 1
    jq -e --arg n "$name" --arg b "$base" '.cabins|length==1 and .[$n].vm_name==("cabin-"+$n) and .[$n].base_image==$b and .[$n].snapshots==[]' "$CABIN_HOME/registry.json" >/dev/null
    if [[ -n $pid ]]; then
      "$cli" status "$name" --json | jq -e --argjson pid "$pid" '.running_pid==$pid' >/dev/null
      "$cli" stop "$name" --json | jq -e '.running==false' >/dev/null
    fi
    tart list --format json | jq -e --arg n "$name" 'any(.[];.Name==("cabin-"+$n) and .Running==false)' >/dev/null
    "$cli" delete "$name" --json | jq -e --arg n "$name" '.deleted==$n' >/dev/null
  fi
  [[ ! -e $vm && ! -L $vm ]] || return 1
  rm -rf "$p"
}
# macOS Bash 3.2 can report $?=0 on a nounset expansion in an EXIT trap.
# Only the explicit success path below may return zero. Never retry a failed cleanup.
trap 'rc=$?; trap - EXIT; cleanup; exit "$((rc == 0 ? 1 : rc))"' EXIT
echo "临时验收舱：$name · 隔离目录：$p"
"$cli" setup --json | jq -e '.ok' >/dev/null
[[ -s $CABIN_HOME/id_ed25519 && ! -e $CABIN_HOME/known_hosts/$name ]]
window=false
if [[ $# == 5 ]]; then
  if [[ $5 == --bundled ]]; then
    # Exercise the installed CLI/MCP path in a fresh home, not a preselected runtime.
    app=${cli%/Contents/Helpers/cabin}
    [[ $app != "$cli" && ! -e $CABIN_HOME/runtime ]]
    codesign --verify --deep --strict "$app"
    bash scripts/check-runtime-bundle.sh "$app/Contents/Helpers/CabinRuntime.app" --candidate
    mkdir -p "$HOME/Applications" "$HOME/.local/bin"
    ditto "$app" "$HOME/Applications/Cabin.app"
    install -m755 "$cli" "$HOME/.local/bin/cabin"
    cli=$HOME/.local/bin/cabin
  else
    bash scripts/check-runtime-bundle.sh "$5" --candidate
    bash scripts/install-runtime.sh "$5" --local-build
  fi
  window=true
  mkdir "$p/bin"
  printf '%s\n' '#!/bin/bash' \
    'if [[ -f $HOME/refuse ]]; then' \
    '  if [[ $1 == -N ]]; then touch "$HOME/refused"; exit 255; fi' \
    '  if [[ ${!#} == *networksetup* ]]; then touch "$HOME/unwanted-write"; exit 255; fi' \
    'fi' \
    'case "${!#}" in *"nc -z -w 1 127.0.0.1"*) if mkdir "$HOME/interrupted" 2>/dev/null; then exit 255; fi;; esac' \
    'exec /usr/bin/ssh "$@"' >"$p/bin/ssh"
  chmod 700 "$p/bin/ssh"
  export PATH="$p/bin:$PATH"
fi
"$cli" proxy-check --json | jq -e '.blocked==false' >/dev/null
"$cli" create "$name" --base "$base" --ssh-key "$key" --blueprint macos-gui-audio --cpu 2 --memory 4096 --json >"$p/created"
node=$(stat -f '%d:%i' "$vm")
jq -e --argjson w "$window" '.running==false and .window_runtime==$w and (has("vnc_password")|not)' "$p/created" >/dev/null
start=$SECONDS
"$cli" start "$name" --wait 75 --json >"$p/started"
pid=$(jq -er '.running_pid|select(.>0)' "$p/started")
jq -e --argjson w "$window" '.running and .detachable==$w and (.running_mode|.native==false and .isolate_audio and .isolate_clipboard)' "$p/started" >/dev/null
if [[ ${5:-} == --bundled ]]; then
  expected=$HOME/Applications/Cabin.app/Contents/Helpers/CabinRuntime.app/Contents/MacOS/tart
  [[ $(ps -p "$pid" -o comm=) -ef $expected && ! -e $CABIN_HOME/runtime ]]
  echo '✅ bundledBoot：空目录首装的命令行启动了应用内的接管引擎。'
fi
if [[ $window == true ]]; then [[ -d $p/interrupted && -s $CABIN_HOME/logs/$name-proxy.pid ]]; fi
"$cli" login-check "$name" --json | jq -e '.verified and .user=="admin"' >/dev/null
"$cli" exec "$name" -- /usr/bin/sw_vers -productVersion | grep -E '^[0-9]+\.[0-9]+(\.[0-9]+)?$'
echo "首次执行耗时 $((SECONDS-start)) 秒，独立窗口：${window}"
bash scripts/test-connection-live.sh "$cli" "$name" --verify-host
if [[ $window == true ]]; then
  # deniedTunnel: exercise a real replacement after first use. Never execute
  # an unexpected setup command, even on the pre-fix build.
  touch "$p/refuse"
  "$cli" net-sync "$name" --json >"$p/refused.json"
  [[ -f $p/refused ]]
  [[ ! -e $p/unwanted-write ]] || { echo '❌ deniedTunnel：隧道失败后仍尝试修改舱内代理'; exit 1; }
  jq -e '.tunnel_started==false and .system_proxy_applied==false and .outer_net_ok==false and (.detail|contains("未更改"))' "$p/refused.json" >/dev/null
  [[ ! -e $CABIN_HOME/logs/$name-proxy.pid ]]
  rm "$p/refuse"
  "$cli" net-sync "$name" --json | jq -e '.tunnel_started and .system_proxy_applied and .outer_net_ok' >/dev/null
  bash scripts/test-connection-live.sh "$cli" "$name" --verify-host
  echo '✅ deniedTunnel：拒绝转发未触发代理设置，恢复后同一实例重新联网。'
fi
trap - EXIT
cleanup
echo '✅ signedColdStart：新建、冷启动、首次命令、独立登录、主机身份、MCP、联网和清理通过。'
