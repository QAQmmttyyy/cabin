#!/bin/bash
# Signed viewer + synthetic loopback display. No real VM, desktop, credential or permission change.
set -euo pipefail
app=${1:?signed Cabin.app}; out=${2:?evidence directory}
root=$(cd "$(dirname "$0")/.." && pwd)
umask 077
t=$(mktemp -d /tmp/cabin-view.XXXXXX); pid=''; peer=''
cleanup() {
  if [[ $pid && $(ps -p "$pid" -o comm=) == *"$t/Cabin.app/Contents/MacOS/cabin-desktop" ]]; then kill -TERM "$pid"; fi
  if [[ $peer ]]; then kill "$peer" 2>/dev/null || true; wait "$peer" 2>/dev/null || true; fi
  rm -rf "$t"
}
trap cleanup EXIT
mkdir -p "$t/.cabin/logs" "$t/store" "$out"
ditto "$app" "$t/Cabin.app"; codesign --verify --deep --strict "$t/Cabin.app"
(cd "$root/scripts/ssh-fixture" && go build -mod=readonly -o "$t/guest" .)
openssl rand 32 > "$t/a.seed"; touch "$t/a.png" "$t/.cabin/logs/view.log"
cat > "$t/tart" <<'DRIVER'
#!/bin/sh
case $1 in
  list) echo '[{"Name":"cabin-view","Running":true}]';;
  get) echo '{"Running":true}';;
  ip) echo 127.0.0.1;;
  --version) echo 2.43.0;;
  *) touch "$HOME/blocked"; exit 1;;
esac
DRIVER
cat > "$t/ssh" <<'SSH'
#!/bin/sh
case "$*" in
  *kickstart*|*sudo*|*screencapture*) touch "$HOME/blocked"; exit 1;;
  *google.com*) echo 'HTTP/2 200'; exit 0;;
esac
exec /usr/bin/ssh -o "ProxyCommand=$HOME/guest $HOME/a" -o ControlPersist=no -o IdentityAgent=none "$@"
SSH
printf '%s\n' '#!/bin/sh' 'touch "$HOME/blocked"; exit 1' > "$t/open"
printf '%s\n' '#!/bin/sh' 'exit 0' > "$t/scutil"
chmod 700 "$t"/{tart,ssh,scutil,open}
printf '{"tart_bin":"%s/tart"}\n' "$t" > "$t/.cabin/config.json"
printf '%s\n' '{"version":1,"cabins":{"view":{"name":"view","vm_name":"cabin-view","blueprint":"macos-dev","base_image":"fixture","cpu":2,"memory_mb":4096,"ssh_user":"admin","vnc_password":"demo-only","created_at":1}}}' > "$t/.cabin/registry.json"
# Refuse to proceed if the port is already in use. The first probe sees sharing disabled.
perl -MIO::Socket::INET - "$t" <<'PEER' &
use strict; use warnings;
alarm 105; chdir shift or die; $SIG{PIPE}='IGNORE';
my $server=IO::Socket::INET->new(LocalAddr=>'127.0.0.1',LocalPort=>5900,Listen=>4,ReuseAddr=>1) or die "loopback 5900 unavailable";
sub mark {open(my $f, '>>', $_[0]) or die; print $f "1\n"; close $f;}
mark('ready');
while(my $c=$server->accept()) {
  unless(-e 'enabled') { print $c "OFF\n"; next; }
  print $c "RFB 003.008\n";
  next unless (read($c,my $version,12) // 0)==12;
  print $c "\x01\x01"; read($c,my $auth,1)==1 or next;
  print $c pack('N',0); read($c,my $shared,1)==1 or next;
  print $c pack('nnCCCCnnnCCCxxxN',64,64,32,24,0,1,255,255,255,16,8,0,4),'view';
  print $c pack('CCnnnnnN',0,0,1,0,0,64,64,0), ("\x00\xb0\x00\x00" x 4096);
  mark('connected'); while(sysread($c,my $buf,4096)) {} mark('closed');
}
PEER
peer=$!
for _ in {1..25}; do [[ -e $t/ready ]] && break; sleep .1; done
test -e "$t/ready"; kill -0 "$peer"
export HOME=$t CABIN_HOME=$t/.cabin TART_HOME=$t/store
safe_path=$t:/bin:/usr/bin:/usr/sbin:/sbin
# noImplicitGrant: requesting a view must never run guest privilege or sharing setup commands.
if PATH=$safe_path "$t/Cabin.app/Contents/Helpers/cabin" open view --vnc > "$t/error" 2>&1; then exit 1; fi
[[ ! -e $t/blocked ]] || { echo '❌ noImplicitGrant：未开启屏幕共享却尝试提权或启动客户端'; exit 1; }
grep -q '屏幕共享' "$t/error"
open -gn "$t/Cabin.app" --env "HOME=$t" --env "CABIN_HOME=$CABIN_HOME" --env "TART_HOME=$TART_HOME" --env "PATH=$safe_path"
for _ in {1..35}; do
  pid=$(ps -axo pid,comm | awk -v exe="$t/Cabin.app/Contents/MacOS/cabin-desktop" 'index($0,exe){print $1}')
  if [[ $pid =~ ^[0-9]+$ ]] && wid=$(agent-desktop list-windows --app Cabin | jq -er --argjson p "$pid" 'first(.data[]|select(.pid==$p and .visible)|.id)'); then break; fi
  sleep .2
done
expect() {
  for _ in {1..14}; do
    if agent-desktop snapshot --window-id "${wid:?}" --compact --timeout-ms 5000 > "$t/ax" && jq -e --arg q "$1" 'any(..|objects;(.name//"")|contains($q))' "$t/ax" >/dev/null; then return 0; fi
    sleep .25
  done
  echo "未找到：$1" >&2; return 1
}
press() {
  local ref; expect "$1"
  ref=$(jq -er --arg q "$1" 'first(..|objects|select(.role=="button" and (.name==$q or (.name|startswith($q+" "))))|.ref_id)' "$t/ax")
  agent-desktop click "$ref" >/dev/null
}
wait_count() {
  for _ in {1..40}; do [[ -s $t/$1 && $(wc -l < "$t/$1") -eq $2 ]] && return 0; sleep .1; done
  echo "未收到画面事件：$1 $2" >&2; return 1
}
press '实时画面'; expect '尚未开启屏幕共享'; test ! -e "$t/blocked"
if grep -q '参数错误' "$t/ax"; then exit 1; fi
touch "$t/enabled"; press '实时画面'; wait_count connected 1; expect '退出实时画面'
if grep -Eq '开启实时画面失败|尚未开启屏幕共享' "$t/ax"; then echo '❌ 重试成功后仍显示失败'; exit 1; fi
swiftc -parse-as-library "$root/scripts/check_proxy_dialog.swift" -o "$t/capture"
"$t/capture" "${wid#w-}" "$pid" "$out/live-view.png" --window-only
# signedLiveView: same-name replacement, explicit exit, and navigation all close the guest stream.
jq '.cabins.view.created_at+=1' "$t/.cabin/registry.json" > "$t/new"; mv "$t/new" "$t/.cabin/registry.json"
wait_count closed 1; press '实时画面'; wait_count connected 2; press '退出实时画面'; wait_count closed 2
press '实时画面'; wait_count connected 3; press '宿主机环境'; wait_count closed 3
press view; expect '实时画面'
if grep -Eq '退出实时画面|demo-only' "$t/ax"; then exit 1; fi
[[ $(wc -l < "$t/connected") -eq 3 && ! -e $t/blocked ]]
press '实时画面'; wait_count connected 4
swift - "$pid" "$out/live-view.png" <<'CHECK'
import AppKit
import ApplicationServices
alarm(10)
let pid = Int32(CommandLine.arguments[1])!
let app = AXUIElementCreateApplication(pid)
func get(_ el: AXUIElement, _ key: String) -> CFTypeRef? {
  var value: CFTypeRef?; AXUIElementCopyAttributeValue(el, key as CFString, &value); return value
}
guard NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.cabin.desktop",
      let windows = get(app, "AXWindows") as? [AXUIElement], windows.count == 1,
      let close = get(windows[0], "AXCloseButton"),
      AXUIElementPerformAction(close as! AXUIElement, "AXPress" as CFString) == .success else { exit(1) }
let img = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])))!
var count = 0
for y in stride(from: 0, to: img.pixelsHigh, by: 8) {
  for x in stride(from: 0, to: img.pixelsWide, by: 8) {
    if let p = img.colorAt(x: x, y: y)?.usingColorSpace(.sRGB), p.greenComponent > 0.60 && p.greenComponent < 0.8 && p.redComponent < 0.30 && p.blueComponent < 0.30 { count += 1 }
  }
}
print("RFB green samples:", count); guard count > 1000 else { exit(2) }
CHECK
wait_count closed 4; kill -0 "$pid"; test ! -e "$t/blocked"
echo '    ✅ signedLiveView：未授权时不提权，四次实际画面连接均关闭，同名重建与返回不自动重连，关窗不断舱'
