#!/bin/bash
# Signed WKWebView, two real releases and an isolated, long-lived stdio client.
set -euo pipefail
app=${1:?Cabin.app}; old=${2:?previous signed Cabin CLI}; out=${3:-/tmp/cabin-ui-verify}
root=$(cd "$(dirname "$0")/.." && pwd)
t=$(mktemp -d /tmp/cabin-delivery.XXXXXX); pid=''; server=''
cleanup() {
  if [[ $server ]]; then exec 3>&-; kill "$server" 2>/dev/null || true; fi
  if [[ $pid && $(ps -p "$pid" -o comm=) == *"$t/Cabin.app/Contents/MacOS/cabin-desktop" ]]; then kill -TERM "$pid"; fi
  rm -rf "$t"
}
trap cleanup EXIT
bin=$t/.local/bin/cabin; backup=$t/.local/bin/.cabin-previous
mkdir -p "$out" "${bin%/*}" "$t/store" "$t/.cabin" "$t/.flyagent/skills/cabin"
ditto "$app" "$t/Cabin.app"
codesign --verify --strict --deep "$t/Cabin.app"
codesign --verify --strict -R='identifier "com.cabin.cli" and anchor apple generic and certificate leaf[subject.OU] = "KL987D7D2A"' "$old"
export HOME=$t CABIN_HOME=$t/.cabin TART_HOME=$t/store
printf 'custom\n' > "$t/.flyagent/skills/cabin/SKILL.md"
printf '{}\n' > "$t/.flyagent/skills/cabin/mcp.json"
shasum -a256 "$t/.flyagent/skills/cabin/"* > "$t/keep"
ln -s "$(command -v tart)" "$t/.local/bin/tart"
open -gn "$t/Cabin.app" --env "HOME=$t" --env "CABIN_HOME=$CABIN_HOME" --env "TART_HOME=$TART_HOME" --env "PATH=$t/.local/bin:$t/external:/bin:/usr/bin:/usr/sbin:/sbin"
for _ in {1..30}; do
  pid=$(ps -axo pid,comm | awk -v exe="$t/Cabin.app/Contents/MacOS/cabin-desktop" 'index($0,exe){print $1}')
  if [[ $pid =~ ^[0-9]+$ ]] && wid=$(agent-desktop list-windows --app Cabin | jq -er --argjson p "$pid" 'first(.data[]|select(.pid==$p and .visible)|.id)'); then break; fi
  sleep .2
done
expect() {
  local since=$SECONDS attempts=0
  while (( attempts < 12 || SECONDS - since < ${2:-0} )); do
    attempts=$((attempts+1))
    if ! agent-desktop snapshot --window-id "${wid:?}" --compact --include-bounds --timeout-ms 4000 > "$t/ax"; then
      # Retry only an observation deadline, never replay a click or use stale refs.
      jq -e '.error.code=="TIMEOUT" and .error.recovery.retryable==true' "$t/ax" >/dev/null || return 1
      sleep .25; continue
    fi
    jq -e --arg text "$1" 'any(..|objects;(.name//"")|contains($text))' "$t/ax" >/dev/null && return 0
    sleep .15
  done
  echo "缺少预期状态：$1" >&2; return 1
}
press() {
  local ref; expect "$1"
  ref=$(jq -er --arg q "$1" 'first(..|objects|select(.role=="button" and .name==$q)|.ref_id)' "$t/ax")
  agent-desktop click "$ref" >/dev/null
}
press 'Agent 与 MCP 配置'
press '安装命令行'
expect '命令行已同步'
helper=$t/Cabin.app/Contents/Helpers/cabin
cmp "$helper" "$bin"; test ! -e "$backup"
press '测试 MCP 通信'; expect '17 工具'; expect "Cabin $(plutil -extract CFBundleShortVersionString raw "$t/Cabin.app/Contents/Info.plist") ·"
# A manually installed non-Cabin executable must not be run just to display its version.
rm "$bin"; printf '#!/bin/sh\ntouch "%s"\n' "$t/untrusted-ran" > "$bin"; chmod 755 "$bin"
# staleProbe: an executable replaced after the check must not inherit the previous trust.
press '测试 MCP 通信'; expect '重新检查版本'; test ! -e "$t/untrusted-ran"
press '检查版本'; expect '不会覆盖'; test ! -e "$t/untrusted-ran"
rm "$bin"; ln -s "$old" "$bin"; press '检查版本'; expect '不会覆盖'; test -L "$bin"
rm "$bin"; install -m755 "$old" "$bin"
mkfifo "$t/in"; "$bin" mcp <"$t/in" >"$t/replies" & server=$!; exec 3>"$t/in"
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}' >&3
press '检查版本'; press '同步命令行'; press '取消'; cmp "$bin" "$old"; test ! -e "$backup"
press '同步命令行'; press '确认同步'; expect '1 个 MCP 进程仍在使用其他构建'
cmp "$helper" "$bin"; cmp "$backup" "$old"; kill -0 "$server"
expect '回退命令行'
jq -e '[..|objects|select(.role=="statictext" and ((.name//"")|contains("1 个 MCP 进程仍在使用其他构建")))|.bounds]|length==1 and .[0].width>100 and .[0].height>10' "$t/ax" >/dev/null
jq -e '[..|objects|select(.role=="button" and (.name=="检查版本" or .name=="回退命令行"))|.bounds]|sort_by(.x)|length==2 and .[0].x+.[0].width<.[1].x' "$t/ax" >/dev/null
swiftc -parse-as-library "$root/scripts/check_proxy_dialog.swift" -o "$t/capture"
"$t/capture" "${wid#w-}" "$pid" "$out/delivery.png" --window-only
press '回退命令行'; expect '确认回退'
"$t/capture" "${wid#w-}" "$pid" "$out/rollback.png" --window-only
press '确认回退'; expect '同步命令行'; cmp "$bin" "$old"; cmp "$backup" "$helper"
printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' >&3
exec 3>&-; wait "$server"; server=''
jq -se 'any(.[];.id==1 and .result.serverInfo.version!=null) and any(.[];.id==2 and (.result.tools|length)>0)' "$t/replies" >/dev/null
press '同步命令行'; expect '确认同步'; mv "$bin" "$t/original"; ln -s "$helper" "$bin"; press '确认同步'
expect '重新检查'; test -L "$bin"; cmp "$t/original" "$old"; cmp "$backup" "$helper"
# boundedProbe: use a disposable externally managed entry, not the user's client.
rm "$bin"; mkdir "$t/external"
cat > "$t/external/cabin" <<'PEER'
#!/bin/sh
[ "$1" = mcp ] || exit 1
case "$(cat "$HOME/scenario")" in
  partial) "$HOME/Cabin.app/Contents/Helpers/cabin" mcp | /usr/bin/perl -ne '$|=1; print; exit if $. == 2' ;;
  failed) "$HOME/Cabin.app/Contents/Helpers/cabin" mcp; exit 7 ;;
  retained) sleep 16 & echo $! > "$HOME/worker"; exit 0 ;;
  healthy) exec "$HOME/Cabin.app/Contents/Helpers/cabin" mcp ;;
esac
PEER
chmod 700 "$t/external/cabin"
press '检查版本'; expect "$t/external/cabin"
for scenario in partial failed; do
  echo "$scenario" > "$t/scenario"; press '测试 MCP 通信'; expect 'MCP 握手响应不完整'
done
echo retained > "$t/scenario"; press '测试 MCP 通信'; started=$SECONDS
expect 'MCP 连接测试超时' 9
(( SECONDS - started < 12 )); test -s "$t/worker"
for _ in {1..10}; do kill -0 "$(<"$t/worker")" 2>/dev/null || break; sleep .1; done
if kill -0 "$(<"$t/worker")" 2>/dev/null; then echo '❌ MCP 测连子进程未回收'; exit 1; fi
"$t/capture" "${wid#w-}" "$pid" "$out/probe-timeout.png" --window-only
echo healthy > "$t/scenario"; press '测试 MCP 通信'; expect '17 工具'
test ! -e "$bin"; cmp "$backup" "$helper"
echo '    ✅ boundedProbe：不完整、非零退出及超时均不报成功，回收临时进程后同窗重试通过'
shasum -a256 -c "$t/keep"
echo '    ✅ signedDelivery：首装、真实握手、拒绝未知文件与链接、取消、升级、常驻 MCP 识别和继续工作、回退及过期确认保护'
