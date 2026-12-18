#!/usr/bin/env bash
# Tier 3 桌面 UI 自动化冒烟与 WKWebView 多视图视觉取证门禁
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
APP="/Applications/Cabin.app"
OUT_DIR="/tmp/cabin-ui-verify"
mkdir -p "$OUT_DIR"

echo "==> [UI-1] 校验 /Applications/Cabin.app 签名与包体完整性"
[ -d "$APP" ] || { echo "❌ 未找到 $APP"; exit 1; }
codesign --verify --deep --strict "$APP"
echo "    ✅ codesign 签名校验通过"

# Signed WKWebView, real proxy assessment, disposable registry. Even a failed
# preflight must never start the selected VM or change the user's proxy.
check_proxy_dialog() (
  root=$(cd "$(dirname "$0")/.." && pwd)
  cli="$root/target/release/cabin"
  cmp "$root/desktop/src-tauri/target/release/bundle/macos/Cabin.app/Contents/MacOS/cabin-desktop" "$APP/Contents/MacOS/cabin-desktop"
  tmp=$(mktemp -d /tmp/cabin-dialog.XXXXXX)
  pid=''
  trap 'if [[ -n "$pid" && "$(ps -p "$pid" -o comm=)" == "$APP/Contents/MacOS/cabin-desktop" ]]; then kill -TERM "$pid"; fi; rm -rf "$tmp"' EXIT
  # Only this sandbox sees an unavailable proxy. Never disconnect a real one.
  printf '%s\n' '#!/bin/sh' 'if test -f "$CABIN_HOME/healthy"; then exec /usr/sbin/scutil "$@"; fi' 'echo HTTPSEnable : 1' 'echo HTTPSProxy : 127.0.0.1' 'echo HTTPSPort : 1' > "$tmp/scutil"
  chmod 700 "$tmp/scutil"
  unset CABIN_ALLOW_PROXY_RISK
  risk=$(CABIN_HOME="$tmp" PATH="$tmp:$PATH" "$cli" proxy-check --json) || [[ $? == 1 ]]
  jq -e '.blocked and (.snapshot.reachable|not) and .snapshot.proxy.port==1' <<<"$risk" >/dev/null
  "$cli" list --json | jq -e 'first(.[]|select(.running==false)) | {version:1,cabins:{(.name):{name,vm_name,cpu,memory_mb,base_image,blueprint,ssh_user,created_at:1}}}' > "$tmp/registry.json"
  name=$(jq -er '.cabins|keys[0]' "$tmp/registry.json")
  # A real active VM must neither exhaust the sandbox quota nor be switchable.
  cat > "$tmp/read-only" <<'DRIVER'
#!/bin/sh
echo "$PPID" > "$CABIN_HOME/pid"
case "$1" in
  list) tart "$@" | jq 'map(select(.Running == false))' ;;
  get|--version) exec tart "$@" ;;
  *) echo "$1" >> "$CABIN_HOME/blocked"; exit 1 ;;
esac
DRIVER
  chmod 700 "$tmp/read-only"
  if [[ ${1:-} == --window-only ]]; then
    # bundledDesktop: the installed app must offer takeover with no standalone
    # runtime in this profile. No disk or NVRAM; the driver is read-only.
    bash "$root/scripts/check-runtime-bundle.sh" "$APP/Contents/Helpers/CabinRuntime.app" --candidate
    [[ ! -e $tmp/runtime && ! -L $tmp/runtime ]]
    mkdir -p "$tmp/store/vms/cabin-$name"
    jq -n '{version:1,os:"darwin",arch:"arm64",diskFormat:"raw"}' > "$tmp/store/vms/cabin-$name/config.json"
    # The desktop now counts external VMs too. Keep the live project VM outside
    # this synthetic empty-quota scenario just like the read-only driver above.
    printf '%s\n' '#!/bin/sh' 'echo "$PPID" > "$CABIN_HOME/pid"' 'unset TART_HOME' 'case "$1" in list) "$REAL_TART" "$@" | jq "map(select(.Running == false))";; get|--version) exec "$REAL_TART" "$@";; *) touch "$CABIN_HOME/blocked"; exit 1;; esac' > "$tmp/tart"
    chmod 700 "$tmp/tart"
    open -gn "$APP" --env "CABIN_HOME=$tmp" --env "PATH=$tmp:$PATH" --env "REAL_TART=$(command -v tart)" --env "TART_HOME=$tmp/store"
  else
    jq -n --arg bin "$tmp/read-only" '{tart_bin:$bin}' > "$tmp/config.json"
    open -gn "$APP" --env "CABIN_HOME=$tmp" --env "PATH=$tmp:$PATH"
  fi
  for _ in {1..40}; do [[ -s "$tmp/pid" ]] && break; sleep .2; done
  pid=$(<"$tmp/pid")
  [[ "$(ps -p "$pid" -o comm=)" == "$APP/Contents/MacOS/cabin-desktop" ]] || exit 1
  wid=$(agent-desktop list-windows --app Cabin | jq -er --argjson pid "$pid" 'first(.data[]|select(.pid==$pid and .visible)|.id)')
  snapshot() { agent-desktop snapshot --window-id "$wid" --compact --include-bounds --timeout-ms 5000; }
  press_button() {
    local ref
    ref=$(snapshot | jq -er --arg label "$1" 'first(..|objects|select(.role=="button" and (.name==$label or (.name//""|startswith($label+" "))))|.ref_id)')
    agent-desktop click "$ref" >/dev/null
    sleep .5
  }
  press_button "$name"
  if [[ ${1:-} == --window-only ]]; then
    snapshot | jq -e '[..|objects|.name? // empty]|join("")|contains("启动后") and contains("接管") and contains("共享声音") and contains("共享剪贴板") and (contains("打开窗口")|not)' >/dev/null
  fi
  press_button '启动计算舱'
  if [[ ${1:-} != --window-only ]]; then press_button '启动并接管'; fi
  for _ in {1..15}; do snapshot | jq -e 'any(..|objects; .name=="仍要启动")' >/dev/null && break; sleep .2; done
  snapshot | jq -e --arg name "$name" '
    [..|objects|select(.role=="statictext" or .role=="button")] as $nodes |
    ($nodes|map(.name)|join("")) as $text |
    ($text|contains($name) and contains("暂时无法连接") and contains("127.0.0.1:1") and contains("不会更改") and contains("仍要启动") and (contains("断网")|not)) and
    ([$nodes[]|select(.name|contains("继续启动"))|.bounds.width] | any(. > 0 and . <= 430))' >/dev/null
  swiftc -parse-as-library "$root/scripts/check_proxy_dialog.swift" -o "$tmp/check-dialog"
  "$tmp/check-dialog" "${wid#w-}" "$pid" "$OUT_DIR/proxy-dialog.png"
  press_button '取消'
  snapshot | jq -e 'any(..|objects; .name=="仍要启动")|not' >/dev/null
  [[ ! -e "$tmp/blocked" && ! -e "$tmp/logs/$name.log" ]]
  if [[ ${1:-} == --window-only ]]; then
    [[ ! -e $tmp/runtime && ! -L $tmp/runtime ]]
    echo '    ✅ bundledDesktop：无独立引擎目录，签名应用直接支持接管。'
  fi
  echo '    ✅ 签名应用：代理持续不可达的确认、像素及取消通过，未执行启动'
  # The driver refuses every mutation. Verify a healthy local listener reaches
  # the actual run boundary without a second confirmation or proxy override.
  if [[ ${1:-} == --proxy-only ]] && "$cli" proxy-check --json | jq -e '.snapshot.is_loopback and .snapshot.reachable and (.blocked|not)' >/dev/null; then
    touch "$tmp/healthy"
    press_button '启动计算舱'
    press_button '启动并接管'
    for _ in {1..20}; do [[ -s "$tmp/blocked" ]] && break; sleep .2; done
    [[ $(head -1 "$tmp/blocked") == run ]]
    jq -e '.had_active_proxy == true' "$tmp/logs/$name-proxy-guard.json" >/dev/null
    snapshot | jq -e 'any(..|objects; .name=="仍要启动")|not' >/dev/null
    echo '    ✅ 本机真实可达代理：无弹窗、保留代理基线，启动由只读驱动截停'
  fi
)
if [[ "${1:-}" == --proxy-only || "${1:-}" == --window-only ]]; then check_proxy_dialog "$1"; exit 0; fi

# 真实签名包 + 运行舱，隔离缓存与 SSH 边界，不申请舱内录屏权限。
# 先让截图失败作为计数正对照，再返回已知图像，检查 WKWebView 实际解码尺寸。
check_manual_preview() (
  root=$(cd "$(dirname "$0")/.." && pwd)
  candidate="$root/desktop/src-tauri/target/release/bundle/macos/Cabin.app"
  codesign --verify --deep --strict "$candidate"
  cmp "$candidate/Contents/MacOS/cabin-desktop" "$APP/Contents/MacOS/cabin-desktop"
  newer=$(find "$root/desktop/src" "$root/desktop/src-tauri/src" "$root/crates/cabin-core/src" -type f -newer "$candidate/Contents/MacOS/cabin-desktop" -print -quit)
  [[ -z "$newer" ]] || { echo '❌ 候选包早于源码，请重新构建安装'; exit 1; }
  if ioreg -n Root -d1 | grep 'CGSSessionScreenIsLocked"=Yes' >/dev/null; then
    echo '❌ 宿主机已锁屏，无法通过无障碍接口验收 Cabin；请解锁后重试。' >&2
    exit 1
  fi
  cli="$root/target/release/cabin"
  target=$("$cli" list --json | jq -er 'map(select(.running))[0].name // empty')
  # Keep the actual OpenSSH control socket below macOS sun_path limits.
  tmp=$(mktemp -d /tmp/cabin-ui.XXXXXX)
  home="$tmp/cabin"
  master=''
  jpg="$home/previews/.managed-$target.jpg"
  png="$home/previews/.managed-$target.png"
  pid=''
  trap 'rc=$?; if [[ -n "$master" ]]; then kill "$master" 2>/dev/null || true; fi; if [[ -n "$pid" && "$(ps -p "$pid" -o comm=)" == "$APP/Contents/MacOS/cabin-desktop" ]]; then kill -CONT "$pid"; kill -TERM "$pid"; fi; chmod 700 "$tmp/cabin/previews" "$tmp/cabin/logs" 2>/dev/null || true; rm -rf "$tmp"; exit "$rc"' EXIT
  (cd "$root/scripts/ssh-fixture" && go build -mod=readonly -o "$tmp/ssh-guest" .)
  cache_state() {
    test -r "$home/previews" && test -x "$home/previews" || exit 1
    for file in "$home/previews/$target.jpg" "$home/previews/$target.png" "$jpg" "$png"; do
      if [[ -e "$file" ]]; then
        stat -f '%N %i %m %z' "$file" || exit 1
        shasum -a 256 "$file" || exit 1
      else echo "missing $file"; fi
    done
  }
  mkdir -p "$home/previews" "$home/logs" "$home/artifacts/$target"
  created=$(stat -f %B "$home/artifacts/$target")
  record_create() {
    jq -cn --arg name "$target" --argjson ts "$created" '{ts:$ts,caller:"cli",action:"create",cabin:$name,ok:true,duration_ms:1,summary:"create"}' >> "$home/logs/events.jsonl"
  }
  record_create
  # Both pre-upgrade and current Tart launches append to this instance log.
  touch "$home/logs/$target.log"
  "$cli" skill show > "$tmp/skill.md"
  cmp "$tmp/skill.md" "$root/skills/cabin/SKILL.md"
  "$cli" skill install --dir "$tmp/installed" >/dev/null
  cmp "$tmp/skill.md" "$tmp/installed/SKILL.md"
  # get_skill_markdown and install_cabin_skill both ship this exact literal.
  perl -0777 -e 'alarm 5; my $skill = <>; my $app = <>; exit(index($app, $skill) < 0 ? 1 : 0)' "$tmp/skill.md" "$APP/Contents/MacOS/cabin-desktop"
  "$cli" list --json | jq -e --arg name "$target" --argjson created "$created" 'first(.[] | select(.name==$name and .running)) | {version:1,cabins:{($name):{name,vm_name,cpu,memory_mb,base_image,blueprint,ssh_user,created_at:$created}}}' > "$home/registry.json"
  sips -s format jpeg "$root/desktop/src-tauri/icons/32x32.png" --out "$tmp/fixture.jpg" >/dev/null
  cp "$root/desktop/src-tauri/icons/128x128.png" "$tmp/fixture.png"
  sips -z 48 48 "$tmp/fixture.png" --out "$tmp/old.png" >/dev/null
  sips -s format jpeg "$tmp/old.png" --out "$tmp/old.jpg" >/dev/null
  cp "$tmp/fixture.jpg" "$tmp/small.jpg"
  cp "$tmp/fixture.png" "$tmp/small.png"
  python3 "$root/scripts/preview_boundary.py" "$tmp/fixture.jpg" $((1536 << 10))
  python3 "$root/scripts/preview_boundary.py" "$tmp/fixture.png" $((9 << 20))
  before=$(cache_state)
  openssl rand 32 > "$tmp/fixture.seed"
  openssl rand 32 > "$tmp/old.seed"
  tee "$tmp/ssh" >/dev/null <<'SH'
#!/bin/sh
log=${0%/*}
printf '%s\n' "$PPID" > "$log/pid"
printf '%s\n' "$CABIN_HOME" > "$log/home"
if test -e "$log/other-peer"; then
  exec /usr/bin/ssh -o "ProxyCommand=$log/ssh-guest $log/old" -o ControlPersist=no "$@"
fi
case "$*" in
  *StrictHostKeyChecking=accept-new*)
    exec /usr/bin/ssh -o "ProxyCommand=$log/ssh-guest $log/fixture" "$@";;
  *screencapture*)
    echo attempt >> "$log/attempts"
    test -e "$log/success" || exit 1
    if test -f "$log/mux"; then
      exec /usr/bin/ssh -F "$log/redirect.conf" -o IdentityAgent=none -o "ProxyCommand=$log/peer %h" "$@"
    fi
    case "$*" in *'-t jpg'*) ext=jpg;; *'-t png'*) ext=png;; *) exit 2;; esac
    exec /usr/bin/base64 -i "$log/fixture.$ext";;
  *'nc -z -w 1 127.0.0.1'*) echo OK;;
  *google.com*) echo 'HTTP/2 200';;
esac
SH
  # Also exercise installed pre-upgrade binaries that transfer via SCP.
  tee "$tmp/scp" >/dev/null <<'SH'
#!/bin/sh
set -eu
for dest do :; done
case "$dest" in
  "$CABIN_HOME"/previews/*.jpg) ext=jpg;;
  "$CABIN_HOME"/previews/*.png) ext=png;;
  *) exit 1;;
esac
dd if="${0%/*}/old.$ext" of="$dest" bs=65536 2>/dev/null
SH
  chmod 700 "$tmp/ssh" "$tmp/scp"
  : > "$tmp/attempts"
  open -gn "$APP" --env "CABIN_HOME=$home" --env "PATH=$tmp:$PATH"
  for _ in {1..50}; do [[ -s "$tmp/home" ]] && break; sleep .2; done
  pid=$(<"$tmp/pid")
  [[ "$(<"$tmp/home")" == "$home" && "$(ps -p "$pid" -o comm=)" == "$APP/Contents/MacOS/cabin-desktop" ]]
  wid=$(agent-desktop list-windows --app Cabin | jq -er --argjson pid "$pid" 'first(.data[]|select(.pid==$pid and .visible)|.id)')
  snapshot() { agent-desktop snapshot --window-id "$wid" -i --compact; }
  tab=''
  for _ in {1..12}; do
    if tab=$(snapshot | jq -er --arg name "$target" 'first(..|objects|select(.role=="button" and ((.name//"")|split(" ")[0]==$name)) | .ref_id)'); then break; fi
    sleep .25
  done
  [[ -n "$tab" ]] || { echo '❌ 未找到运行舱标签'; exit 1; }
  agent-desktop click "$tab" >/dev/null
  sleep 10
  if "$cli" status "$target" --json | jq -e '.detachable == true or .running_mode.native == true' >/dev/null; then
    agent-desktop snapshot --window-id "$wid" --compact | jq -e '
      ([..|objects|select(.role=="button" and .name=="接管")]|length)==1 and
      any(..|strings;contains("最近活动")) and any(..|strings;contains("收件箱 · 最近修改")) and
      (any(..|strings;contains("原生窗口") or contains("Tart 原生"))|not)' >/dev/null
  fi
  if [[ -s "$tmp/attempts" ]]; then echo '❌ 空闲或启动时尝试了舱内截图'; exit 1; fi
  after=$(cache_state)
  [[ "$before" == "$after" ]]
  # signedHostIdentity: the second SSH peer cannot trigger a reconnect or replace the first pin.
  local pin="$home/known_hosts/$target" before_pin retry
  before_pin=$(shasum -a256 "$pin")
  touch "$tmp/other-peer" "$home/registry.json"
  agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新检查' --wait-timeout 6000 >/dev/null
  agent-desktop snapshot --window-id "$wid" --compact --include-bounds > "$tmp/blocked-identity"
  jq -e 'any(..|strings;contains("已阻止新的 SSH 连接")) and any(..|strings;contains("核对主机密钥")) and (any(..|objects;.name=="重新连接")|not)' "$tmp/blocked-identity" >/dev/null
  jq -e 'first(..|objects|select(.role=="button" and .name=="重新检查")|.bounds) as $btn | first(..|objects|select(.role=="statictext" and ((.name//"")|contains("核对主机密钥")))|.bounds) as $hint | $hint.width>0 and $hint.x+$hint.width<=$btn.x and $btn.width>=48 and $btn.height>=20' "$tmp/blocked-identity" >/dev/null
  swiftc -parse-as-library "$root/scripts/check_proxy_dialog.swift" -o "$tmp/capture-identity"
  "$tmp/capture-identity" "${wid#w-}" "$pid" "$OUT_DIR/host-identity.png" --window-only
  # Compiling and capturing can outlive an AX reference; resolve again before clicking.
  retry=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="重新检查")|.ref_id)')
  rm "$tmp/other-peer"
  agent-desktop click "$retry" > "$tmp/recheck" || { jq -r '.error.code' "$tmp/recheck" >&2; exit 1; }
  sleep 1
  agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("外网正常")) and (any(..|strings;contains("已阻止新的 SSH 连接"))|not)' >/dev/null
  [[ $(shasum -a256 "$pin") == "$before_pin" && ! -s "$tmp/attempts" && ! -e "$home/logs/$target-proxy.pid" ]]
  echo '    ✅ signedHostIdentity：不同 SSH 主机被拒绝，恢复后原密钥重检通过，未重建隧道或截图'
  # 正对照：即使没有生成文件，也必须捕获这次短命的失败调用。
  shot=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="截图一次") | .ref_id)')
  agent-desktop click "$shot" >/dev/null
  for _ in {1..25}; do [[ -s "$tmp/attempts" ]] && break; sleep .2; done
  [[ "$(<"$tmp/attempts")" == attempt ]]
  wait_image() {
    local started
    for _ in {1..15}; do
      started=$SECONDS
      agent-desktop snapshot --window-id "$wid" --compact > "$tmp/image-view.json"
      if jq -e --arg label "$target 上次截图 $1" --arg notice "${2:-}" 'any(..|objects; .name==$label or .value==$label) and ($notice=="" or any(..|strings;contains($notice)))' "$tmp/image-view.json" >/dev/null; then return 0; fi
      # Time from the last proven absence of the notice, not the unrelated
      # 3-second metadata retry. Never start a clock after it was visible.
      if [[ -n ${2:-} ]] && jq -e --arg notice "$2" '.ok and (any(..|strings;contains($notice))|not)' "$tmp/image-view.json" >/dev/null; then
        restored_at=$started
      fi
      sleep .3
    done
    echo "❌ 工作台未解码预期尺寸 $1" >&2
    return 1
  }
  touch "$tmp/success"
  agent-desktop snapshot --window-id "$wid" --wait-for 'button:截图一次' --wait-timeout 5000 >/dev/null
  shot=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="截图一次") | .ref_id)')
  agent-desktop click "$shot" >/dev/null
  wait_image '32×32'
  if "$cli" status "$target" --json | jq -e '.detachable == true or .running_mode.native == true' >/dev/null; then
    jq -e '([..|objects|select(.role=="button" and .name=="接管")]|length)==2' "$tmp/image-view.json" >/dev/null
  fi
  cmp "$tmp/fixture.jpg" "$jpg"
  touch -t 203712312359 "$jpg"
  published=$(CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" screen "$target" --json | jq -er .preview_path)
  cmp "$tmp/fixture.png" "$published"
  # Image publication and the watcher notice are asynchronous. Require both in one snapshot.
  wait_image '128×128' "CLI 刚刚同步 · $target 截图"
  cmp "$tmp/fixture.png" "$png"
  jq -e --arg msg "CLI 刚刚同步 · $target 截图" 'any(..|strings; contains($msg))' "$tmp/image-view.json" >/dev/null
  selection() { CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" status "$target" --json | jq -cer '[.preview_path,.preview_id]'; }
  verify_order() {
    local previous="$1" active="$2" size="$3" selected
    selected=$(selection)
    jq -e --arg expected "$active" '.[0]==$expected and .[1]!=null' <<<"$selected" >/dev/null
    touch -t 203601010101 "$previous"
    touch "$home/registry.json"
    sleep 1
    [[ $(selection) == "$selected" ]]
    wait_image "$size"
  }
  verify_order "$jpg" "$png" '128×128'
  dismiss_failure() {
    local ref count
    count=$(wc -l < "$tmp/attempts")
    ref=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="关闭提示") | .ref_id)')
    agent-desktop click "$ref" >/dev/null
    touch "$home/registry.json"
    sleep 1
    agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("重新读取") or contains("上次截图"))|not' >/dev/null
    [[ $(wc -l < "$tmp/attempts") -eq $count ]]
    # Changing the failed version should show a new error, not suppress it forever.
    touch "$png" "$home/registry.json"
    agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新读取' --wait-timeout 5000 >/dev/null
  }
  # Corrupt the published file in place, keeping its instance and order tags.
  perl -e 'alarm 3; truncate($ARGV[0], 64*1024*1024) or die $!' "$png"
  touch "$home/registry.json"
  agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新读取' --wait-timeout 5000 >/dev/null
  dismiss_failure
  retry=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="重新读取") | .ref_id)')
  agent-desktop click "$retry" >/dev/null
  dd if="$tmp/fixture.png" of="$png" bs=65536 2>/dev/null
  wait_image '128×128'
  [[ $(wc -l < "$tmp/attempts") -eq 3 ]]
  metadata_failure() {
    local ref
    chmod 600 "$home/previews"
    touch "$home/registry.json"
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" status "$target" --json | jq -e '.preview_unreadable and .preview_id==null and .preview_path==null' >/dev/null
    agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新读取' --wait-timeout 5000 >/dev/null
    ref=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="关闭提示") | .ref_id)')
    agent-desktop click "$ref" >/dev/null
    for i in 1 2 3; do
      touch "$home/registry.json"
      printf '%s\n' '{"ts":1,"caller":"cli","action":"exec","ok":true,"duration_ms":1,"summary":"refresh"}' >> "$home/logs/events.jsonl"
      sleep 1
      agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("重新读取") or contains("上次截图"))|not' >/dev/null
    done
    chmod 700 "$home/previews"
    touch "$home/registry.json"
    wait_image '128×128'
    [[ $(wc -l < "$tmp/attempts") -eq 3 ]]
  }
  metadata_failure
  metadata_failure
  identity_failure() {
    local ref
    chmod 600 "$home/logs"
    touch "$home/registry.json"
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" status "$target" --json | jq -e '.preview_unreadable and .preview_id==null and .preview_path==null' >/dev/null
    agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新读取' --wait-timeout 5000 >/dev/null
    ref=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="关闭提示") | .ref_id)')
    agent-desktop click "$ref" >/dev/null
    for i in 1 2; do
      touch "$home/registry.json"
      sleep 1
      agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("重新读取") or contains("上次截图"))|not' >/dev/null
    done
    chmod 700 "$home/logs"
    wait_image '128×128'
    mv "$home/logs/$target.log" "$tmp/missing.log"
    touch "$home/registry.json"
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" status "$target" --json | jq -e '(.preview_unreadable|not) and .preview_path==null' >/dev/null
    sleep 1
    agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("升级 CLI")) and (any(..|strings;contains("上次截图") or contains("重新读取"))|not)' >/dev/null
    mv "$tmp/missing.log" "$home/logs/$target.log"
    touch "$home/registry.json"
    wait_image '128×128'
    [[ $(wc -l < "$tmp/attempts") -eq 3 ]]
  }
  identity_failure
  mv "$tmp/small.jpg" "$tmp/fixture.jpg"
  mv "$tmp/small.png" "$tmp/fixture.png"
  # Same resolution as resolve_cabin_bin. Never contact the guest in this test.
  installed="$HOME/.local/bin/cabin"
  [[ -x "$installed" ]] || installed=$(command -v cabin)
  # Execute the actual generated prompt commands against an isolated HOME.
  (cd "$root/desktop" && node --input-type=module - "$installed" "$cli" "$tmp" <<'NODE'
import ts from 'typescript';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
setTimeout(() => process.exit(124), 15000).unref();
const [installed,candidate,tmp] = process.argv.slice(2);
const src = fs.readFileSync('src/utils.ts','utf8');
const code = ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const utils = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const expected = fs.readFileSync(tmp+'/skill.md','utf8');
for (const bin of [installed,candidate]) {
  for (const build of [utils.buildSkillSetupPrompt,utils.buildAgentSetupPrompt]) {
    const prompt = build(bin);
    const cmd = prompt.split('`').find(s => s.includes('skill install'));
    assert.ok(cmd && prompt.includes('preview_path'));
    const home = fs.mkdtempSync(tmp+'/prompt-');
    const opts = {timeout:3000,killSignal:'SIGKILL',encoding:'utf8',env:{...process.env, HOME:home, CABIN_HOME:home+'/.cabin'}};
    const current = spawnSync(bin,['skill','show'],opts).stdout === expected;
    const result = spawnSync('/bin/sh',['-c',cmd],opts);
    assert.equal(result.status === 0, current);
    for (const dir of ['.agents/skills','.claude/skills','.pi/agent/skills']) {
      const file = home+'/'+dir+'/cabin/SKILL.md';
      if (current) assert.equal(fs.readFileSync(file,'utf8'),expected);
      else assert.ok(!fs.existsSync(file));
    }
    console.log('    ✅',build.name,bin,current?'三处安装内容一致':'已阻止旧版安装');
  }
}
process.exit(0);
NODE
  )
  # Compare the actual status contract, not build hashes or signing identity.
  is_current() {
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$1" status "$target" --json | jq -e '.preview_isolated and has("preview_unreadable") and has("preview_id")' >/dev/null
  }
  is_legacy() { [[ -x $1 ]] && "$1" skill show | grep -F 'previews/<name>.png' >/dev/null; }
  choose_clients() {
    current="$cli"
    if is_current "$1"; then current="$1"; fi
    for old in "${CABIN_LEGACY_BIN:-}" "$1" "$root/target/legacy/debug/cabin"; do
      if is_legacy "$old"; then legacy="$old"; return 0; fi
    done
    echo '❌ 缺少旧版 CLI 对照，请先执行 verify.sh 或指定 CABIN_LEGACY_BIN' >&2
    return 1
  }
  choose_clients "$installed"
  baseline="$legacy"
  cp "$cli" "$tmp/resigned"
  codesign --force -s - --identifier cabin.smoke.resigned "$tmp/resigned"
  ! cmp -s "$tmp/resigned" "$cli" || exit 1
  for variant in "$baseline" "$cli" "$tmp/resigned"; do
    choose_clients "$variant"
    if [[ $variant == "$baseline" ]]; then [[ $current == "$cli" ]]; else [[ $current == "$variant" ]]; fi
    is_legacy "$legacy"
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" status "$target" --json | jq -e --arg path "$png" '.preview_path==$path and .preview_id!=null' >/dev/null
  done
  choose_clients "$installed"
  request_shots() {
    jq -cn --arg name "$target" '{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"cabin_screenshot",arguments:{name:$name}}}' | CABIN_HOME="$home" PATH="$tmp:$PATH" "$1" mcp | jq -e '.result.content[0].type == "image"' >/dev/null
  }
  recover_publication() {
    local source=$1 size=$2 before_count selected
    before_count=$(wc -l < "$tmp/attempts")
    # Pause only our isolated desktop so the real event cannot be consumed
    # before the metadata fault. Keep the activity log accessible throughout.
    [[ $(ps -p "$pid" -o comm=) == "$APP/Contents/MacOS/cabin-desktop" ]]
    kill -STOP "$pid"
    if [[ $source == MCP ]]; then
      # Refill the same inode beyond its previous end before the next poll.
      : > "$home/logs/events.jsonl"
      request_shots "$current"
      perl -e 'print "\n" x 8192' >> "$home/logs/events.jsonl"
    else CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" screen "$target" >/dev/null; fi
    selected=$(selection)
    jq -e '.[1] != null' <<<"$selected" >/dev/null
    chmod 600 "$home/previews"
    kill -CONT "$pid"
    agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新读取' --wait-timeout 5000 >/dev/null
    agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("刚刚同步") or contains("上次截图"))|not' >/dev/null
    # No registry touch, focus or event after recovery: only natural retry.
    local restored_at=$SECONDS
    chmod 700 "$home/previews"
    wait_image "$size" "$source 刚刚同步 · $target 截图"
    [[ $(selection) == "$selected" && $(wc -l < "$tmp/attempts") -eq $((before_count + 1)) ]]
    if [[ $source == MCP || $source == CLI ]]; then
      rm "$tmp/success"
      kill -STOP "$pid"
      if [[ $source == MCP ]]; then
        : > "$home/logs/events.jsonl"
        jq -cn --arg name "$target" '{jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"cabin_screenshot",arguments:{name:$name}}}' | CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" mcp | jq -e '.result.isError == true' >/dev/null
        cp "$home/logs/events.jsonl" "$tmp/failed-attempt"
        jq -e '.ok==false and .action=="cabin_screenshot" and (.attempt_id|length)>0' "$tmp/failed-attempt" >/dev/null
      else
        if CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" screen "$target" --json >/dev/null 2>&1; then exit 1; fi
        tail -1 "$home/logs/events.jsonl" | jq -e '.caller=="cli" and .action=="screen" and .ok==false and (.attempt_id|length)>0' >/dev/null
        tail -1 "$home/logs/events.jsonl" >> "$tmp/failed-attempt"
      fi
      perl -e 'print "\n" x 16384' >> "$home/logs/events.jsonl"
      kill -CONT "$pid"
      touch "$tmp/success"
      sleep .6
      agent-desktop snapshot --window-id "$wid" --compact | jq -e --arg label "$target 上次截图 $size" 'any(..|strings;contains($label)) and (any(..|strings;contains("刚刚同步 · "+($label|split(" ")[0])+" 截图"))|not)' >/dev/null
      # Earlier than 6.5s notice expiry even allowing for SECONDS rounding.
      [[ $((SECONDS-restored_at)) -le 5 && $(selection) == "$selected" && $(wc -l < "$tmp/attempts") -eq $((before_count + 2)) ]]
    fi
  }
  recover_publication MCP '32×32'
  cmp "$tmp/fixture.jpg" "$jpg"
  verify_order "$png" "$jpg" '32×32'
  recover_publication CLI '128×128'
  cmp "$tmp/fixture.png" "$png"
  [[ $(wc -l < "$tmp/attempts") -eq 7 ]]
  retained_publication() {
    local journal="$home/logs/events.jsonl" old inode mode
    old=$(selection)
    inode=$(stat -f %i "$journal")
    grep '"action":"screen".*"ok":true' "$journal" | tail -1 > "$tmp/retained"
    jq -e --argjson old "$old" '.preview_id==$old[1]' "$tmp/retained" >/dev/null
    # Let the original notice expire. Rewrite only the activity tail while
    # preserving the exact published record, then keep that record alone.
    sleep 7
    for mode in B C longer only; do
      cp "$tmp/retained" "$tmp/refill"
      if [[ $mode != only ]]; then
        jq -cn --arg text "$mode" '{ts:1,caller:"cli",action:"exec",ok:true,duration_ms:1,summary:$text}' >> "$tmp/refill"
      fi
      kill -STOP "$pid"
      dd if="$tmp/refill" of="$journal" bs=65536 2>/dev/null
      kill -CONT "$pid"
      sleep 1
      [[ $(stat -f %i "$journal") == "$inode" && $(selection) == "$old" && $(wc -l < "$tmp/attempts") -eq 7 ]]
      agent-desktop snapshot --window-id "$wid" --compact | jq -e --arg msg "刚刚同步 · $target 截图" 'any(..|strings;contains("上次截图 128×128")) and (any(..|strings;contains($msg))|not)' >/dev/null
    done
    # Keep the app running, including during the empty-file poll. Recreate
    # the same publication first on the old inode, then on a new one.
    for mode in empty restored replaced; do
      case "$mode" in
        empty) : > "$journal" ;;
        restored) dd if="$tmp/retained" of="$journal" bs=65536 2>/dev/null ;;
        replaced) cp "$tmp/retained" "$journal.new"; mv "$journal.new" "$journal" ;;
      esac
      sleep 1.2
      if [[ $mode == replaced ]]; then [[ $(stat -f %i "$journal") != "$inode" ]]; else [[ $(stat -f %i "$journal") == "$inode" ]]; fi
      [[ $(selection) == "$old" && $(wc -l < "$tmp/attempts") -eq 7 ]]
      agent-desktop snapshot --window-id "$wid" --compact | jq -e --arg msg "刚刚同步 · $target 截图" 'any(..|strings;contains("上次截图 128×128")) and (any(..|strings;contains($msg))|not)' >/dev/null
    done
    kill -STOP "$pid"
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" screen "$target" >/dev/null
    cp "$tmp/failed-attempt" "$tmp/history"
    tail -1 "$journal" >> "$tmp/history"
    jq -cn '{ts:1,caller:"mcp",action:"cabin_status",ok:true,duration_ms:1,summary:"trailing-activity"}' >> "$journal"
    kill -CONT "$pid"
    sleep .7
    [[ $(selection) != "$old" && $(wc -l < "$tmp/attempts") -eq 8 ]]
    agent-desktop snapshot --window-id "$wid" --compact | jq -e --arg msg "CLI 刚刚同步 · $target 截图" 'any(..|strings;contains("上次截图 128×128")) and any(..|strings;contains($msg))' >/dev/null
    # Replay a genuine failure followed by that same success. A replayed
    # failure must not retract the visible confirmation of this version.
    : > "$journal"
    sleep .6
    mv "$tmp/history" "$journal"
    sleep .7
    agent-desktop snapshot --window-id "$wid" --compact | jq -e --arg msg "CLI 刚刚同步 · $target 截图" 'any(..|strings;contains("上次截图 128×128")) and any(..|strings;contains($msg))' >/dev/null
    [[ $(wc -l < "$tmp/attempts") -eq 8 ]]
  }
  retained_publication
  selected=$(selection)
  request_shots "$legacy"
  cmp "$tmp/old.jpg" "$home/previews/$target.jpg"
  CABIN_HOME="$home" PATH="$tmp:$PATH" "$legacy" screen "$target" >/dev/null
  cmp "$tmp/old.png" "$home/previews/$target.png"
  touch "$home/registry.json"
  sleep 1
  [[ $(selection) == "$selected" && $(wc -l < "$tmp/attempts") -eq 10 ]]
  wait_image '128×128'
  # A different valid PNG at the same inode is not a new publication.
  for writer in legacy pull in_place; do
    inode=$(stat -f %i "$png")
    case "$writer" in
      legacy) CABIN_HOME="$home" PATH="$tmp:$PATH" "$legacy" screen "$target" --out "$png" >/dev/null;;
      pull) CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" pull "$target" /tmp/old.png --out "$png" >/dev/null;;
      in_place) dd if="$tmp/old.png" of="$png" bs=65536 2>/dev/null;;
    esac
    cmp "$tmp/old.png" "$png"
    [[ $(stat -f %i "$png") == "$inode" && $(selection) == '[null,null]' ]]
    touch "$home/registry.json"
    agent-desktop snapshot --window-id "$wid" --wait-for 'button:重新读取' --wait-timeout 5000 >/dev/null
    agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("上次截图"))|not' >/dev/null
    if [[ $writer == in_place ]]; then dismiss_failure; fi
    retry=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="重新读取") | .ref_id)')
    agent-desktop click "$retry" >/dev/null
    dd if="$tmp/fixture.png" of="$png" bs=65536 2>/dev/null
    wait_image '128×128'
  done
  # Two real SSH peers, no network or guest recording: only ProxyCommand
  # selects the endpoint. A reused master bypasses it and returns old pixels.
  stale_master() {
    local sock="$home/sockets/$target.sock"
    mkdir -p "$home/sockets"
    /usr/bin/ssh -F /dev/null -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o "ProxyCommand=$tmp/ssh-guest $tmp/old" -MN -S "$sock" demo@192.0.2.1 &
    master=$!
    for _ in {1..30}; do [[ -S $sock ]] && break; sleep .1; done
    /usr/bin/ssh -F /dev/null -S "$sock" -O check demo@192.0.2.1
    /usr/bin/ssh -F /dev/null -o "ProxyCommand=$tmp/ssh-guest $tmp/fixture" -o ControlMaster=auto -o "ControlPath=$sock" demo@192.0.2.2 probe | /usr/bin/base64 -D | cmp - "$tmp/old.png"
    redirected_host
    touch "$tmp/mux"
  }
  redirected_host() {
    printf 'Host *\n  HostName 192.0.2.1\n' > "$tmp/redirect.conf"
    tart ip "cabin-$target" > "$tmp/current-ip"
    tee "$tmp/peer" >/dev/null <<'PEER'
#!/bin/sh
set -eu
root=${0%/*}
if [ "$1" = 192.0.2.1 ]; then exec "$root/ssh-guest" "$root/old"; fi
[ "$1" = "$(head -1 "$root/current-ip")" ] && [ ! -e "$root/offline" ] || exit 1
exec "$root/ssh-guest" "$root/fixture"
PEER
    chmod 700 "$tmp/peer"
    # Even with the socket disabled the redirected config alone returns old pixels.
    /usr/bin/ssh -F "$tmp/redirect.conf" -S none -o ControlMaster=no -o IdentityAgent=none -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o "ProxyCommand=$tmp/peer %h" "demo@$(<"$tmp/current-ip")" probe | /usr/bin/base64 -D | cmp - "$tmp/old.png"
  }
  stale_master
  mkdir -p "$tmp/alternate/vms/cabin-$target" "$tmp/bin"
  printf '%s\n' '#!/bin/sh' 'if [ "$1" = ip ]; then echo 192.0.2.1; exit; fi' 'unset TART_HOME' 'exec "$REAL_TART" "$@"' > "$tmp/bin/tart"
  chmod 700 "$tmp/bin/tart"
  # A different SSH key must now be refused before the preview layer sees any bytes.
  local previous_selection
  previous_selection=$(selection)
  if REAL_TART=$(command -v tart) TART_HOME="$tmp/alternate" CABIN_HOME="$home" PATH="$tmp/bin:$tmp:$PATH" "$current" screen "$target" --json >"$tmp/refused" 2>"$tmp/key-error"; then exit 1; fi
  grep -q '主机身份' "$tmp/key-error"
  [[ $(selection) == "$previous_selection" && $(shasum -a256 "$pin") == "$before_pin" ]]
  cmp "$tmp/fixture.png" "$png"
  # A cloned disk can share a host key. Keep the pre-existing alternate-VM
  # assertions with identical test-only host keys but different pixels/inodes.
  cp "$tmp/fixture.seed" "$tmp/old.seed"
  REAL_TART=$(command -v tart) TART_HOME="$tmp/alternate" CABIN_HOME="$home" PATH="$tmp/bin:$tmp:$PATH" "$current" screen "$target" --json | jq -e --arg path "$png" '.preview_path==$path' >/dev/null
  # Replace both formats for the alternate identity, leaving the log in place.
  cmp "$tmp/old.png" "$png"
  REAL_TART=$(command -v tart) TART_HOME="$tmp/alternate" PATH="$tmp/bin:$PATH" request_shots "$current"
  cmp "$tmp/old.jpg" "$jpg"
  touch "$home/registry.json"
  sleep 1
  [[ $(selection) == '[null,null]' ]]
  agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("上次截图"))|not' >/dev/null
  CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" screen "$target" >/dev/null
  wait_image '128×128'
  cmp "$tmp/fixture.png" "$png"
  # The old endpoint still answers, but an unreachable current target must
  # fail closed on all three interfaces, without publishing even once.
  local preserved count
  preserved=$(selection)
  count=$(wc -l < "$tmp/attempts")
  touch "$tmp/offline"
  if CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" screen "$target" >/dev/null 2>&1; then exit 1; fi
  jq -cn --arg name "$target" '{jsonrpc:"2.0",id:4,method:"tools/call",params:{name:"cabin_screenshot",arguments:{name:$name}}}' | CABIN_HOME="$home" PATH="$tmp:$PATH" "$current" mcp | jq -e '.result.isError and all(.result.content[];.type!="image")' >/dev/null
  shot=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="截图一次") | .ref_id)')
  agent-desktop click "$shot" >/dev/null
  agent-desktop snapshot --window-id "$wid" --wait-for 'button:关闭提示' --wait-timeout 5000 >/dev/null
  [[ $(selection) == "$preserved" && $(wc -l < "$tmp/attempts") -eq $((count + 3)) ]]
  cmp "$tmp/fixture.png" "$png"
  cmp "$tmp/old.jpg" "$jpg"
  wait_image '128×128'
  rm "$tmp/offline"
  request_shots "$current"
  wait_image '32×32'
  cmp "$tmp/fixture.jpg" "$jpg"
  local prior
  prior=$(selection)
  shot=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="截图一次") | .ref_id)')
  agent-desktop click "$shot" >/dev/null
  for _ in {1..25}; do [[ $(selection) != "$prior" ]] && break; sleep .2; done
  [[ $(selection) != "$prior" ]]
  wait_image '32×32'
  cmp "$tmp/fixture.jpg" "$jpg"
  /usr/bin/ssh -F /dev/null -S "$home/sockets/$target.sock" -O check demo@192.0.2.1
  kill "$master"; wait "$master" || true; master=''
  rm "$tmp/mux"
  # Model legacy delete + recreate in this isolated home, never delete a real VM.
  mv "$home/logs/$target.log" "$tmp/first.log"
  touch "$home/logs/$target.log"
  cp "$tmp/fixture.jpg" "$home/previews/$target.jpg"
  touch "$home/registry.json"
  sleep 1
  agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("升级 CLI")) and (any(..|strings;contains("上次截图"))|not)' >/dev/null
  # Re-run first upgrade *after* a same-second legacy recreation. Both old
  # transfers create brand-new files only after the new manager initializes.
  record_create
  [[ ! -e "$home/legacy-preview-instances.json" ]]
  CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" status "$target" --json | jq -e '.preview_isolated and .preview_path == null' >/dev/null
  for ext in png jpg; do
    mv "$home/previews/$target.$ext" "$tmp/original.$ext"
    cp "$tmp/fixture.$ext" "$home/previews/$target.$ext"
    touch "$home/registry.json"
    sleep 1
    agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("升级 CLI")) and (any(..|strings;contains("上次截图"))|not)' >/dev/null
  done
  # Only a successful deletion and the second creation remain readable.
  journal="$home/logs/events.jsonl"
  for damage in missing corrupt cli-missing cli-clean; do
    if [[ $damage == corrupt ]]; then printf '{"partial":\n' > "$journal"; else : > "$journal"; fi
    if [[ $damage == cli-clean ]]; then
      rmdir "$home/artifacts/$target"
      mkdir "$home/artifacts/$target"
      created=$(stat -f %B "$home/artifacts/$target")
      jq --arg name "$target" --argjson ts "$created" '.cabins[$name].created_at=$ts' "$home/registry.json" > "$tmp/rebound.json"
      mv "$tmp/rebound.json" "$home/registry.json"
    elif [[ $damage == cli-missing ]]; then
      # The original inbox predates the live VM. Reproduce colliding seconds
      # without touching Tart's real files or retaining a deletion event.
      touch -t 200001010000 "$home/artifacts/$target"
      created=$(stat -f %B "$home/artifacts/$target")
      [[ $created -lt 1000000000 ]]
      jq --arg name "$target" --argjson ts "$created" '.cabins[$name].created_at=$ts' "$home/registry.json" > "$tmp/rebound.json"
      mv "$tmp/rebound.json" "$home/registry.json"
    else
      jq -cn --arg name "$target" --argjson ts "$created" '{ts:$ts,caller:"mcp",action:"cabin_delete",cabin:$name,ok:true,duration_ms:1,summary:"deleted"}' >> "$journal"
    fi
    record_create
    [[ ! -e "$home/legacy-preview-instances.json" ]]
    CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" status "$target" --json | jq -e '.preview_isolated and .preview_path == null and .preview_id == null' >/dev/null
    for ext in jpg png; do
      mv "$home/previews/$target.$ext" "$tmp/$damage.$ext"
      cp "$tmp/fixture.$ext" "$home/previews/$target.$ext"
      touch "$home/registry.json"
      sleep 1
      agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("升级 CLI")) and (any(..|strings;contains("上次截图"))|not)' >/dev/null
    done
  done
  # A new capture binds the managed image to this registration. An old
  # delete/recreate loses the token, but leaves both files on disk.
  CABIN_HOME="$home" PATH="$tmp:$PATH" "$cli" screen "$target" --json | jq -e '.preview_path != null' >/dev/null
  wait_image '128×128'
  cp "$tmp/fixture.jpg" "$home/previews/$target.jpg"
  touch "$home/registry.json"
  sleep 1
  wait_image '128×128'
  post_commit_failure() {
    local old new count
    old=$(selection)
    count=$(wc -l < "$tmp/attempts")
    # RLIMIT_FSIZE permits the small JPEG and opening the existing log, but
    # the kernel rejects the append after rename. Only the MCP child is capped.
    perl -e 'print "\n" x 65536' >> "$journal"
    cp "$journal" "$tmp/audit-before"
    jq -cn --arg name "$target" '{jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"cabin_screenshot",arguments:{name:$name}}}' | (
      ulimit -f 32
      CABIN_HOME="$home" PATH="$tmp:$PATH" exec perl -e '$SIG{XFSZ}="IGNORE"; exec @ARGV' "$current" mcp
    ) 2>"$tmp/limited.err" > "$tmp/limited.json"
    jq -e '(.result.isError != true) and .result.content[0].type=="image" and (.result.content[1].text|contains("活动日志通知写入失败，无需重新截图"))' "$tmp/limited.json" >/dev/null
    jq -r '.result.content[0].data' "$tmp/limited.json" | /usr/bin/base64 -D | cmp - "$jpg"
    cmp "$tmp/fixture.jpg" "$jpg"
    new=$(selection)
    jq -e --argjson old "$old" --arg path "$jpg" '.[0]==$path and .[1]!=null and .[1]!=$old[1]' <<<"$new" >/dev/null
    wait_image '32×32'
    cmp "$tmp/audit-before" "$journal"
    [[ $(selection) == "$new" && $(wc -l < "$tmp/attempts") -eq $((count + 1)) ]]
  }
  post_commit_failure
  mv "$home/logs/$target.log" "$tmp/second.log"
  touch "$home/logs/$target.log" "$home/registry.json"
  sleep 1
  agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("升级 CLI")) and (any(..|strings;contains("上次截图"))|not)' >/dev/null
  # The desktop activity list must survive invalid UTF-8 between valid events.
  journal="$home/logs/events.jsonl"
  for text in before-gap after-gap; do
    jq -cn --arg name "$target" --arg text "$text" '{ts:1,caller:"cli",action:"exec",cabin:$name,ok:true,duration_ms:1,summary:$text}' >> "$journal"
    if [[ "$text" == before-gap ]]; then printf '{"summary":"\344\270\n' >> "$journal"; fi
  done
  activity=$(snapshot | jq -er 'first(..|objects|select(.role=="button" and .name=="活动日志")|.ref_id)')
  agent-desktop click "$activity" >/dev/null
  sleep 1
  agent-desktop snapshot --window-id "$wid" --compact | jq -e 'any(..|strings;contains("before-gap")) and any(..|strings;contains("after-gap"))' >/dev/null
  [[ $(wc -l < "$tmp/attempts") -eq 22 ]]
  echo "    ✅ ${target}：启动和空闲 10 秒零截图尝试；手动失败对照、JPEG/PNG 双向顺序、旧客户端隔离、新版 CLI/MCP 与活动日志通过"
)

check_manual_preview
if [[ "${1:-}" == --preview-only ]]; then exit 0; fi

echo "==> [UI-2] 确认 Cabin 窗口前台存活并遍历核心界面（实机 WKWebView 取证）"
open "$APP"
sleep 1.2
osascript -e 'tell application "System Events" to set frontmost of (first application process whose name is "Cabin" or name contains "cabin-desktop") to true' >/dev/null 2>&1 || true
sleep 0.4

WID="$(swift -e '
import CoreGraphics
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
for w in list {
    let owner = (w[kCGWindowOwnerName as String] as? String ?? "").lowercased()
    let layer = w[kCGWindowLayer as String] as? Int ?? -1
    let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let width = b["Width"] as? Double ?? 0
    if owner.contains("cabin") && layer == 0 && width > 500 {
        print(w[kCGWindowNumber as String] as? Int ?? 0)
        break
    }
}
' | head -n 1)"

find_ref() {
  python3 - "$1" "$2" <<'PY'
import json, sys
d = json.loads(sys.argv[1]); prefix = sys.argv[2]
def walk(n):
    if str(n.get("name","")).startswith(prefix): return n["ref_id"]
    for c in n.get("children", []):
        r = walk(c)
        if r: return r
print(walk(d["data"]["tree"]) or "")
PY
}

SNAP="$(agent-desktop snapshot --app Cabin)"
python3 - "$SNAP" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
assert d.get("ok"), f"snapshot failed: {d}"
names = []
def walk(n):
    for k in ("name", "value"):
        if n.get(k):
            names.append(str(n[k]))
    for c in n.get("children", []):
        walk(c)
walk(d["data"]["tree"])
joined = " | ".join(names)
assert "直接接管" not in joined, f"发现已废弃的内嵌直接接管残留文案: {joined}"
for expected in ["新建计算舱", "Agent 与 MCP", "宿主机环境", "屏幕共享账号与密码", "使用指南", "手动接管", "剪贴板", "共享声音", "共享剪贴板"]:
    assert expected in joined, f"missing expected UI element '{expected}' in: {joined}"
if "随时接管" in joined or "启动后点「接管」" in joined or "下次启动后可直接点「接管」" in joined:
    assert "打开窗口" not in joined and "启动并接管" not in joined, joined
else:
    assert "打开窗口" in joined, joined
print(f"    ✅ WKWebView 无障碍树存活，共检测 {len(names)} 个控件（含接管凭据与分层使用指南）")
PY

if [ -n "$WID" ]; then
  # 1. 主概览
  screencapture -x -l "$WID" "$OUT_DIR/main.png"

  # 2. 终端页（检验暗色滚动条与路径提示符）
  TERM_REF="$(find_ref "$SNAP" "终端")"
  if [ -n "$TERM_REF" ]; then
    agent-desktop click "$TERM_REF" >/dev/null && sleep 0.4
    screencapture -x -l "$WID" "$OUT_DIR/terminal.png"
  fi

  # 3. Agent 与 MCP + Skill 页
  MCP_REF="$(find_ref "$SNAP" "Agent 与 MCP")"
  if [ -n "$MCP_REF" ]; then
    agent-desktop click "$MCP_REF" >/dev/null && sleep 0.4
    screencapture -x -l "$WID" "$OUT_DIR/agent_mcp.png"
  fi

  # 4. 宿主机环境页
  ENV_REF="$(find_ref "$SNAP" "宿主机环境")"
  if [ -n "$ENV_REF" ]; then
    agent-desktop click "$ENV_REF" >/dev/null && sleep 0.4
    screencapture -x -l "$WID" "$OUT_DIR/host_env.png"
  fi

  # 5. 新建弹窗（并展开高级设置验收自研 CabinSelect）
  NEW_REF="$(find_ref "$SNAP" "新建计算舱")"
  if [ -n "$NEW_REF" ]; then
    agent-desktop click "$NEW_REF" >/dev/null && sleep 0.4
    SNAP_M="$(agent-desktop snapshot --app Cabin -i)"
    ADV_REF="$(find_ref "$SNAP_M" "高级设置")"
    [ -n "$ADV_REF" ] && agent-desktop click "$ADV_REF" >/dev/null && sleep 0.3
    screencapture -x -l "$WID" "$OUT_DIR/create_modal.png"
    SNAP_M2="$(agent-desktop snapshot --app Cabin -i)"
    CANCEL_REF="$(find_ref "$SNAP_M2" "取消")"
    [ -n "$CANCEL_REF" ] && agent-desktop click "$CANCEL_REF" >/dev/null && sleep 0.3
  fi

  # 切回默认计算舱概览
  SNAP_END="$(agent-desktop snapshot --app Cabin -i)"
  C_REF="$(find_ref "$SNAP_END" "chatfly-dev")"
  [ -n "$C_REF" ] && agent-desktop click "$C_REF" >/dev/null && sleep 0.3

  echo "    ✅ 已完成 WKWebView 五视图截图取证：$OUT_DIR/{main,terminal,agent_mcp,host_env,create_modal}.png"
fi
