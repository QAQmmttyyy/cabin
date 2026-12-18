#!/bin/bash
# Non-visual real guest check. Never create, start, switch, stop or authorize a VM.
set -euo pipefail
bin=${1:?CLI path}
name=${2:?running cabin name}
state() {
  "$bin" status "$name" --json | jq -cer '. | select(.running and .instance_key and (has("vnc_password")|not)) | [.instance_key,.running_pid,.ip,.running_mode]'
}
initial=$(state)
# guestHostKey: optional independent check over the VM console, not via SSH.
if [[ ${3:-} == --verify-host ]]; then
  vm=$("$bin" status "$name" --json | jq -er '.vm_name')
  pin="${CABIN_HOME:-$HOME/.cabin}/known_hosts/$name"
  fingerprint=$(ssh-keygen -lf "$pin" | awk '{print $2}')
  [[ $fingerprint =~ ^SHA256:[a-zA-Z0-9+/]+$ ]]
  tart exec "$vm" /bin/sh -c 'for f in /etc/ssh/ssh_host_*_key.pub; do /usr/bin/ssh-keygen -lf "$f"; done' | awk '{print $2}' | grep -Fx "$fingerprint" >/dev/null
  echo '    ✅ guestHostKey：独立客体通道读取的 SSH 主机公钥指纹与本机登记一致'
fi
# freshLogin: no existing master or proxy tunnel can satisfy this verification.
login=$("$bin" login-check "$name" --json)
jq -e --arg user "$("$bin" status "$name" --json | jq -er .ssh_user)" '.user==$user and .verified==true and (keys==["user","verified"])' <<<"$login" >/dev/null
echo '    ✅ freshLogin：独立连接执行 id -un，核对实际账号，不返回密钥或命令原文'
proof="cabin-live-$$-$RANDOM"
"$bin" exec "$name" -- "printf '%s\\n' $proof" | grep -F "$proof" >/dev/null
{
  jq -nc '{jsonrpc:"2.0",id:1,method:"resources/read",params:{uri:"cabin://cabins"}}'
  jq -nc --arg n "$name" '{jsonrpc:"2.0",id:2,method:"resources/read",params:{uri:("cabin://cabin/"+$n+"/status")}}'
  jq -nc --arg n "$name" --arg cmd "echo $proof" '{jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"cabin_exec",arguments:{name:$n,command:$cmd,timeout_secs:6}}}'
} | "$bin" mcp | jq -es --arg name "$name" --arg proof "$proof" --argjson initial "$initial" '
  length==3 and (tostring|contains("vnc_password")|not) and
  (.[0].result.contents[0].text|fromjson|any(.name==$name and .instance_key==$initial[0])) and
  (.[1].result.contents[0].text|fromjson|.status.instance_key==$initial[0] and .network.online==true) and
  (.[2].result.content[0].text|fromjson|.exit_code==0 and (.stdout|rtrimstr("\n"))==$proof)' >/dev/null
test "$initial" = "$(state)"
echo '    ✅ liveConnection：既有实例 CLI、MCP 实际执行与网络通过，状态无密码，身份、地址与设备不变'
