#!/bin/bash
# Signed WKWebView with an empty HOME. No access to project VM storage, user credentials or clipboard.
set -euo pipefail
app=${1:-/Applications/Cabin.app}
root=$(cd "$(dirname "$0")/.." && pwd)
out=${2:-/tmp/cabin-ui-verify}
t=$(mktemp -d /tmp/cabin-welcome.XXXXXX)
pid='' holder=''
cleanup() {
  if [[ $holder && $(ps -p "$holder" -o comm=) == *"$t/tart" ]]; then kill -TERM "$holder"; fi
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
  local started=$SECONDS attempts=0
  while (( attempts < 14 || SECONDS - started < ${2:-0} )); do
    attempts=$((attempts+1)); snap && has "$1" && return 0; sleep .2
  done
  echo "未找到：$1" >&2; jq -r '.error.code // ([..|objects|.name? // empty]|unique[:40][])' "$t/ax" >&2; return 1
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
  press '检查更新'; expect "公开版 ${url##*/v}" 16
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
if [[ ${4:-} == --plan-image ]]; then
  # realImagePlan: real GHCR manifest and real empty Tart inventory; do not fetch disk layers.
  press '查看下载大小'; expect '确认下载' 30; has 'GiB'; has '不会清理'
  shot plan
  press '取消'; expect '查看下载大小'
  test -z "$(find "$t/store" -name 'disk.img' -print -quit)"
  echo '    ✅ realImagePlan：真实仓库清单、目标卷空间与取消；未拉取磁盘层'
fi
if [[ ${5:-} == --exercise-pull ]]; then
  # signedPreparation: real process/IPC/cancellation, controlled driver for the large download only.
  mv "$t/.local/bin/tart" "$t/.local/bin/real-tart"
  tee "$t/.local/bin/tart" >/dev/null <<'DRIVER'
#!/bin/bash
set -eu
image=ghcr.io/cirruslabs/macos-sequoia-base:latest
case "$1" in
  pull)
    [[ $# == 2 && $2 == "$image" && ${TART_NO_AUTO_PRUNE:-} == 1 ]] || exit 2
    echo $$ >> "$HOME/pulls"
    echo 'PRIVATE_TEST_DETAIL'
    if [[ -f $HOME/fail ]]; then exit 1; fi
    if [[ -f $HOME/empty ]]; then exit 0; fi
    if [[ -f $HOME/success ]]; then touch "$HOME/done"; exit 0; fi
    # The parent accepts SIGINT; a worker ignores it and must not survive cancellation.
    trap 'exit 1' INT
    (trap '' INT; exec /bin/sleep 45) & echo $! > "$HOME/worker"
    printf '37%%\n'; wait;;
  list)
    if [[ -f $HOME/done ]]; then printf '[{"Name":"%s","Source":"OCI","State":"stopped"}]\n' "$image"; exit 0; fi;;
  --version) ;;
  *) exit 4;;
esac
exec "$HOME/.local/bin/real-tart" "$@"
DRIVER
  chmod 700 "$t/.local/bin/tart"
  run_pull() { press '查看下载大小'; expect '确认下载' 30; press '确认下载'; }
  run_pull; expect '37%'; shot downloading; press '取消准备'; expect '已取消准备'
  if kill -0 "$(head -1 "$t/pulls")" 2>/dev/null; then exit 1; fi
  if kill -0 "$(<"$t/worker")" 2>/dev/null; then echo '❌ cancelledWorker：下载子进程仍在运行'; exit 1; fi
  touch "$t/fail"; run_pull; expect '下载未完成'; rm "$t/fail"
  if has 'PRIVATE_TEST_DETAIL' || has '新建计算舱'; then exit 1; fi
  touch "$t/empty"; run_pull; expect '尚未检测到目标镜像'; rm "$t/empty"
  if has '新建计算舱'; then exit 1; fi
  touch "$t/success"; run_pull; expect '可以创建计算舱'; has '新建计算舱'
  test "$(wc -l < "$t/pulls" | xargs)" = 4
  rm "$t/done" "$t/.local/bin/tart"; mv "$t/.local/bin/real-tart" "$t/.local/bin/tart"
  press '查看环境检查'; expect '一键初始化环境'; press '重新检测'; expect '尚未准备 macOS 系统镜像'
  press '开始使用 Cabin'; expect '准备 macOS 系统镜像'
  echo '    ✅ signedPreparation：受控下载进程进度、取消回收、错误脱敏、空成功拒绝、重试与创建门禁'
fi
# signedDigest: actual local metadata, never show raw commands, hidden files or links.
mkdir -p "$t/.cabin/artifacts/demo"
mkfile 4k "$t/.cabin/artifacts/demo/qa-result.dmg"
touch "$t/.cabin/artifacts/demo/.ignored"
ln -s qa-result.dmg "$t/.cabin/artifacts/demo/ignored-link"
printf '%s\n' '{"ts":1749999999,"caller":"mcp","cabin":"demo","ok":true,"action":"cabin_exec","summary":"$ HISTORICAL_SECRET (exit=124)","duration_ms":1010}' '{"ts":1750000000,"caller":"cli","cabin":"demo","ok":false,"action":"exec","summary":"PRIVATE_BODY","duration_ms":7}' >> "$t/.cabin/logs/events.jsonl"
# A stopped fixture exercises the explicit Tauri credential path, not screen sharing.
printf '%s\n' '{"version":1,"cabins":{"demo":{"name":"demo","vm_name":"cabin-demo","blueprint":"macos-dev","base_image":"test","cpu":2,"memory_mb":4096,"ssh_user":"admin","vnc_password":"qa-only","created_at":1}}}' > "$t/.cabin/registry.json"
press '重新检测'
expect '显示密码'
expect 'qa-result.dmg'
has '4 KiB'; has '调用失败'
if has 'qa-only' || has 'ignored' || has 'PRIVATE_BODY'; then exit 1; fi
jq -e '[..|objects|select(.role=="button" and (.name=="查看日志" or .name=="在访达中查看"))|.bounds]|sort_by(.x)|length==2 and .[0].y==.[1].y and .[0].x+.[0].width<.[1].x' "$t/ax" >/dev/null
shot digest
# signedLoginKey: never return a sibling .pub file or the local key comment.
key=$(ssh-keygen -y -P '' -f "$t/.cabin/id_ed25519" | awk '{print $1,$2}')
printf 'PRIVATE_KEY_SENTINEL\n' > "$t/.cabin/id_ed25519.pub"
if has "$key" || has 'PRIVATE_KEY_SENTINEL'; then exit 1; fi
jq -e 'any(..|objects; .role=="button" and .name=="验证登录")|not' "$t/ax" >/dev/null
press '查看登录公钥'; expect '复制公钥'; has "$key"; has 'authorized_keys'
if has 'PRIVATE_KEY_SENTINEL' || has 'BEGIN OPENSSH'; then exit 1; fi
shot login; press '收起公钥'; expect '查看登录公钥'
if has "$key"; then exit 1; fi
# signedExecutionPrivacy: legacy command bodies stay hidden even in activity details.
press '查看日志'; expect 'PRIVATE_BODY'; has '退出码 124'
if has 'HISTORICAL_SECRET'; then exit 1; fi
press '概览'; expect '显示密码'
press '显示密码'; expect 'qa-only'; press '隐藏密码'; expect '显示密码'
if has 'qa-only'; then exit 1; fi
# signedCredentialExpiry: verify the real WebView timer, not a simulated clock.
if [[ ${6:-} == --check-expiry ]]; then
  press '显示密码'; expect 'qa-only'; shown=$SECONDS
  sleep 24; snap; has 'qa-only'
  expect '显示密码' 12
  (( SECONDS - shown >= 28 && SECONDS - shown < 39 ))
  if has 'qa-only'; then exit 1; fi
  echo "    ✅ signedCredentialExpiry：实窗 $((SECONDS-shown)) 秒后自动隐藏测试密码"
fi
echo '    ✅ signedFirstRun：缺少运行环境 → 恢复与重检 → 初始化 → 待授权镜像，显式显示、隐藏测试凭据通过'

# signedSwitch: real process identity and disk lock, no VM. All driver writes stay inside $t.
mkdir -p "$t/store/vms/cabin-old"
clang -x c -o "$t/tart" - <<'C'
#include <fcntl.h>
#include <unistd.h>
int main(void) {
  alarm(80);
  int fd = open("config.json", O_CREAT|O_RDWR, 0600);
  if (fd < 0 || lockf(fd, F_TLOCK, 0)) return 1;
  while (access("release", F_OK)) usleep(20000);
  close(fd);
  close(creat("released", 0600));
}
C
(cd "$t/store/vms/cabin-old"; exec "$t/tart" run --no-graphics cabin-old) & holder=$!
rm "$t/.local/bin/tart"
tee "$t/.local/bin/tart" >/dev/null <<'DRIVER'
#!/bin/bash
set -eu
cd "$HOME"
case $1 in
  --version) echo '2.43.0-test';;
  list) running=true; if [[ -e released ]]; then running=false; fi
    printf '[{"Name":"cabin-old","Running":%s},{"Name":"cabin-demo","Running":false}]\n' "$running";;
  get) if [[ $2 == cabin-old && ! -e released ]]; then echo '{"Running":true}'; else echo '{}'; fi;;
  stop) [[ $2 == cabin-old ]] || exit 2; echo "$2" >> stops
    [[ ! -e fail-stop ]] || { echo 'STOP_REFUSED' >&2; exit 1; }
    if [[ -e allow-stop ]]; then
      touch store/vms/cabin-old/release
      for _ in {1..30}; do [[ -e store/vms/cabin-old/released ]] && break; sleep .05; done
      test -e store/vms/cabin-old/released && touch released
    fi;;
  run) echo "${!#}" >> starts; exit 1;;
  *) exit 3;;
esac
DRIVER
chmod 700 "$t/.local/bin/tart"
reg="$t/.cabin/registry.json"
jq --argjson pid "$holder" '.cabins.old=(.cabins.demo+{name:"old",vm_name:"cabin-old",daemon_pid:$pid})' "$reg" > "$reg.new"; mv "$reg.new" "$reg"
printf '{"max_active_cabins":1,"tart_bin":"%s"}\n' "$t/.local/bin/tart" > "$t/.cabin/config.json"
open_switch() {
  expect '切换并启动'; press '切换并启动'; expect '启动并接管'; press '启动并接管'
  expect '停止旧舱并启动'; has '「old」'; has '中断'
}
open_switch; shot switch; press '取消'; expect '切换并启动'; test ! -f "$t/stops"
open_switch
jq '.cabins.old.created_at+=1' "$reg" > "$reg.new"; mv "$reg.new" "$reg"
press '停止旧舱并启动'; expect '无法确认要停止'; test ! -f "$t/stops"; test ! -f "$t/starts"
touch "$t/fail-stop"; open_switch; press '停止旧舱并启动'; expect 'STOP_REFUSED'; test ! -f "$t/starts"
rm "$t/fail-stop"; open_switch; press '停止旧舱并启动'; expect '尚未确认原计算舱已停止'; test ! -f "$t/starts"
touch "$t/allow-stop"; open_switch; press '停止旧舱并启动'
for _ in {1..30}; do [[ -s $t/starts ]] && break; sleep .2; done
[[ $(<"$t/starts") == cabin-demo && $(sort -u "$t/stops") == cabin-old && $(wc -l < "$t/stops") -eq 3 ]]
jq -e '.cabins.old.daemon_pid==null' "$reg" >/dev/null
echo '    ✅ signedSwitch：取消、同名重建、停止失败和未释放配额均不启动；仅确认的单舱释放后允许启动'
