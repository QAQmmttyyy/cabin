#!/bin/bash
# Real OpenSSH on isolated stdio peers. No listening socket or host login.
set -euo pipefail
cli=${1:?absolute CLI path}
root=$(cd "$(dirname "$0")/.." && pwd)
t=$(mktemp -d /tmp/cabin-trust.XXXXXX)
trap 'rm -rf "$t"' EXIT
umask 077
(cd "$root/scripts/ssh-fixture" && go build -mod=readonly -o "$t/guest" .)
export HOME="$t" CABIN_HOME="$t/test home" TART_HOME="$t/store" PATH="$t:$PATH"
unset SSH_AUTH_SOCK
mkdir -p "$CABIN_HOME" "$HOME/.ssh"
printf 'untouched\n' > "$HOME/.ssh/known_hosts"
for peer in a b; do
  openssl rand 32 > "$t/$peer.seed"
  printf '%s' "$peer" > "$t/$peer.png"
done
printf '%s\n' '#!/bin/sh' 'case "$1" in --version) echo 2.43.0;; ip) echo "${ADDRESS:-192.0.2.1}";; get) echo "{\"Running\":true}";; *) exit 1;; esac' > "$t/tart"
printf '%s\n' '#!/bin/sh' 'exec "$HOME/guest" "$HOME/$PEER"' > "$t/peer"
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$@" >> "$HOME/args"' 'exec /usr/bin/ssh -o "ProxyCommand=$HOME/peer" -o ControlPersist=no -o IdentityAgent=none "$@"' > "$t/ssh"
printf '%s\n' '#!/bin/sh' 'exec /usr/bin/scp -S "$HOME/ssh" "$@"' > "$t/scp"
printf '%s\n' '#!/bin/sh' 'echo HTTPSEnable : 1' 'echo HTTPSProxy : 127.0.0.1' 'echo HTTPSPort : 7890' > "$t/scutil"
chmod +x "$t"/{peer,tart,ssh,scp,scutil}
printf '{"tart_bin":"%s/tart"}\n' "$t" > "$CABIN_HOME/config.json"
jq -n '{version:1,cabins:(["one","two"]|map({key:.,value:{name:.,vm_name:("cabin-"+.),blueprint:"macos-dev",base_image:"test",cpu:2,memory_mb:4096,ssh_user:"admin",created_at:1}})|from_entries)}' > "$CABIN_HOME/registry.json"
export PEER=a
run() { "$cli" exec "$1" -- true; }
test "$(run one)" = YQ==
test "$("$cli" dispatch one hello)" = YQ==
# executionPrivacy: actual CLI and MCP must keep input out of the shared journal.
journal="$CABIN_HOME/logs/events.jsonl"
jq -es 'map(.action)==["exec","dispatch"] and all(.[]; .caller=="cli" and .ok and .summary=="退出码 0")' "$journal" >/dev/null
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"cabin_dispatch","arguments":{"name":"one","prompt":"PRIVATE_PROMPT"}}}' | "$cli" mcp | jq -e '.result.content[0].text|fromjson|.exit_code==0' >/dev/null
test "$(stat -f '%Lp' "$journal")" = 600
if grep -Eq 'PRIVATE_PROMPT|hello|YQ==' "$journal"; then exit 1; fi
# privateRotation: upgrade a full legacy journal without rewriting its contents.
perl -e 'print "\n" x (2*1024*1024)' >> "$journal"
cp "$journal" "$journal.1"; chmod 644 "$journal" "$journal.1"
cp "$journal" "$t/original"
test "$(run one)" = YQ==
for file in "$journal.1" "$journal.2"; do
  cmp "$file" "$t/original"
  [[ $(stat -f '%Lp' "$file") == 600 ]] || { echo '❌ privateRotation：历史日志仍可被其他用户读取'; exit 1; }
done
# Never read through an archive link or chmod its target.
printf '%s\n' '{"ts":1,"caller":"cli","action":"start","ok":true,"duration_ms":1,"summary":"UNRELATED"}' > "$t/foreign"
chmod 644 "$t/foreign"
for kind in symlink hardlink fifo; do
  case $kind in
    symlink) ln -s "$t/foreign" "$journal.3" ;;
    hardlink) ln "$t/foreign" "$journal.3" ;;
    fifo) mkfifo "$journal.3" ;;
  esac
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"cabin://events"}}' | "$cli" mcp | jq -e '.result.contents[0].text|fromjson|.[0].summary=="退出码 0" and all(.[];.summary!="UNRELATED")' >/dev/null
  test "$(stat -f '%Lp' "$t/foreign")" = 644
  rm "$journal.3"
done
echo '    ✅ privateRotation：历史段内容不变、权限收紧，拒绝链接与管道，当前日志可读'
if grep -qx -- '-A' "$t/args"; then exit 1; fi
test "$("$cli" exec one -A -- true)" = YQ==
grep -qx -- '-A' "$t/args"
export ADDRESS=192.0.2.2
test "$(run one)" = YQ==
export PEER=b
if run one > "$t/unexpected" 2> "$t/message"; then echo '❌ changedHost：已登记计算舱错误接受了不同主机密钥'; exit 1; fi
test ! -s "$t/unexpected"
grep -q '主机身份' "$t/message"
pin="$CABIN_HOME/known_hosts/one"
test "$(stat -f '%Lp' "$pin")" = 600
sha=$(shasum -a256 "$pin")
test "$(run two)" = Yg==
# A rejected peer must not receive files or displace an existing tunnel.
blocked() {
  if "$cli" "$@" > "$t/unexpected" 2> "$t/message"; then exit 1; fi
  grep -q '主机身份' "$t/message" || { head -2 "$t/message" >&2; exit 1; }
}
ssh-keygen -q -t ed25519 -N '' -f "$CABIN_HOME/id_ed25519"
blocked login-check one
blocked push one "$t/a.png" /tmp/inert
blocked pull one /tmp/inert --out "$t/out"
test ! -e "$t/out"
printf 'absent' > "$CABIN_HOME/logs/one-proxy.pid"
blocked net-sync one
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"cabin_net_sync","arguments":{"name":"one"}}}' | "$cli" mcp | jq -e '.result.content[0].text|fromjson|.mode=="identity" and .online==false' >/dev/null
test "$(<"$CABIN_HOME/logs/one-proxy.pid")" = absent
if grep -Eq '^-N$|^-R$' "$t/args"; then exit 1; fi
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"cabin_exec","arguments":{"name":"one","command":"true","timeout_secs":5}}}' | "$cli" mcp | jq -e '.result.isError and (.result.content[0].text|contains("主机身份"))' >/dev/null
test "$sha" = "$(shasum -a256 "$pin")"
PEER=a; test "$(run one)" = YQ==
# loginMismatch: real SSH transport and success exit code do not prove the login account.
if "$cli" login-check one > "$t/unexpected" 2> "$t/message"; then exit 1; fi
test ! -s "$t/unexpected"; grep -q '未能核实登录账号' "$t/message"
if grep -q 'YQ==' "$t/message"; then exit 1; fi
grep -qx '/usr/bin/id -un' "$t/args"; grep -qx 'ControlMaster=no' "$t/args"
test "$(<"$HOME/.ssh/known_hosts")" = untouched
grep -q '^StrictHostKeyChecking=yes$' "$t/args"
grep -q '^IdentitiesOnly=yes$' "$t/args"
test "$(grep -F 'ControlPath=' "$t/args" |grep -F 'one.verified.' |sort -u|wc -l)" -ge 2
if grep -Eq 'StrictHostKeyChecking=no|UserKnownHostsFile=/dev/null|/one\.sock$' "$t/args"; then exit 1; fi
printf 'broken\n' > "$pin"
if run one >/dev/null 2>&1; then exit 1; fi
test "$(<"$pin")" = broken
rm "$pin"; ln -s "$CABIN_HOME/known_hosts/two" "$pin"
PEER=b
if run one >/dev/null 2>&1; then exit 1; fi
echo '    ✅ changedHost：真实 SSH 首次记录、换址、换钥拒绝、跨舱隔离、恢复、损坏及符号链接保护通过'
