#!/bin/bash
# Signed WKWebView with an empty HOME. No access to project VM storage, user credentials or clipboard.
set -euo pipefail
app=${1:-/Applications/Cabin.app}
root=$(cd "$(dirname "$0")/.." && pwd)
out=${2:-/tmp/cabin-ui-verify}
t=$(mktemp -d /tmp/cabin-welcome.XXXXXX)
pid=''
cleanup() {
  if [[ $pid && $(ps -p "$pid" -o comm=) == *"$t/Cabin.app/Contents/MacOS/cabin-desktop" ]]; then kill -TERM "$pid"; fi
  rm -rf "$t"
}
trap cleanup EXIT
mkdir -p "$t/.local/bin" "$t/store" "$t/.cabin" "$out"
ditto "$app" "$t/Cabin.app"
codesign --verify --strict --deep "$t/Cabin.app"
ln -s "$root/target/release/cabin" "$t/.local/bin/cabin"
# A deliberately missing override prevents any fallback to Homebrew on a prepared Mac.
printf '{"tart_bin":"%s"}\n' "$t/.local/bin/tart" > "$t/.cabin/config.json"
open -gn "$t/Cabin.app" --env "HOME=$t" --env "CABIN_HOME=$t/.cabin" --env "TART_HOME=$t/store" --env "PATH=$t/.local/bin:/bin:/usr/bin:/usr/sbin:/sbin"
for _ in {1..30}; do
  pid=$(ps -axo pid,comm | awk -v exe="$t/Cabin.app/Contents/MacOS/cabin-desktop" 'index($0,exe){print $1}')
  if [[ $pid =~ ^[0-9]+$ ]] && wid=$(agent-desktop list-windows --app Cabin | jq -er --argjson p "$pid" 'first(.data[]|select(.pid==$p and .visible)|.id)'); then break; fi
  sleep .2
done
snap() { agent-desktop snapshot --window-id "${wid:?}" --compact --include-bounds --timeout-ms 4000 > "$t/ax"; }
has() { jq -e --arg q "$1" '[..|objects|.name? // empty]|join("")|contains($q)' "$t/ax" >/dev/null; }
expect() {
  for _ in {1..14}; do snap && has "$1" && return 0; sleep .2; done
  echo "未找到：$1" >&2; jq -r '[..|objects|.name? // empty]|unique[]' "$t/ax" | head -40 >&2; return 1
}
press() {
  local ref
  ref=$(jq -er --arg q "$1" 'first(..|objects|select(.role=="button" and .name==$q)|.ref_id)' "$t/ax")
  agent-desktop click "$ref" >/dev/null
}
shot() {
  "$t/capture" "${wid#w-}" "$pid" "$out/welcome-$1.png" --window-only
  sips -Z 1050 "$out/welcome-$1.png" --out "$out/welcome-$1-small.png" >/dev/null
}
swiftc -parse-as-library "$root/scripts/check_proxy_dialog.swift" -o "$t/capture"
expect '未找到可用的 Tart'
if has '新建计算舱' || has '待拉取系统镜像' || has '0/0'; then exit 1; fi
shot missing
press '查看环境检查'
expect '待运行环境就绪后检查'
has '未找到可用的 Tart'
jq -e '[..|objects|select(.role=="button" and (.name=="重新检测" or .name=="一键初始化环境"))|.bounds]|sort_by(.x)|length==2 and .[0].y==.[1].y and .[0].x+.[0].width<.[1].x' "$t/ax" >/dev/null
shot checks
# liveUpdate: optional real public endpoint. Do not open a browser or download the disk image.
if [[ ${3:-} == --check-update ]]; then
  url=$(/usr/bin/curl -q -fsSI --max-time 10 -o /dev/null -w '%{redirect_url}' https://github.com/QAQmmttyyy/cabin/releases/latest)
  [[ $url == https://github.com/QAQmmttyyy/cabin/releases/tag/v* ]]
  press '检查更新'; expect "公开版 ${url##*/v}"
  shot update
fi
ln -s "$(command -v tart)" "$t/.local/bin/tart"
press '重新检测'
expect 'tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest'
press '一键初始化环境'
expect '本机准备完成'
test -s "$t/.cabin/id_ed25519"; test -s "$t/.agents/skills/cabin/SKILL.md"
press '开始使用 Cabin'
expect '准备 macOS 系统镜像'
has '尚未检测到已配置的 MCP 客户端'
if has '新建计算舱' || has '已接 0 个客户端'; then exit 1; fi
shot image
# signedDigest: actual local metadata, never show raw commands, hidden files or links.
mkdir -p "$t/.cabin/artifacts/demo"
mkfile 4k "$t/.cabin/artifacts/demo/qa-result.dmg"
touch "$t/.cabin/artifacts/demo/.ignored"
ln -s qa-result.dmg "$t/.cabin/artifacts/demo/ignored-link"
printf '%s\n' '{"ts":1750000000,"caller":"cli","cabin":"demo","ok":false,"action":"exec","summary":"PRIVATE_BODY","duration_ms":7}' >> "$t/.cabin/logs/events.jsonl"
# A stopped fixture exercises the explicit Tauri credential path, not screen sharing.
printf '%s\n' '{"version":1,"cabins":{"demo":{"name":"demo","vm_name":"cabin-demo","blueprint":"macos-dev","base_image":"test","cpu":2,"memory_mb":4096,"ssh_user":"admin","vnc_password":"qa-only","created_at":1}}}' > "$t/.cabin/registry.json"
press '重新检测'
expect '显示密码'
expect 'qa-result.dmg'
has '4 KiB'; has '调用失败'
if has 'qa-only' || has 'ignored' || has 'PRIVATE_BODY'; then exit 1; fi
jq -e '[..|objects|select(.role=="button" and (.name=="查看日志" or .name=="在访达中查看"))|.bounds]|sort_by(.x)|length==2 and .[0].y==.[1].y and .[0].x+.[0].width<.[1].x' "$t/ax" >/dev/null
shot digest
press '查看日志'; expect 'PRIVATE_BODY'; press '概览'; expect '显示密码'
press '显示密码'; expect 'qa-only'; press '隐藏密码'; expect '显示密码'
if has 'qa-only'; then exit 1; fi
echo '    ✅ signedFirstRun：缺少运行环境 → 恢复与重检 → 初始化 → 待授权镜像，显式显示、隐藏测试凭据通过'
