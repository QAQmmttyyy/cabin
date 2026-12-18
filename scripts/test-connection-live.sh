#!/bin/bash
# Non-visual real guest check. Never create, start, switch, stop or authorize a VM.
set -euo pipefail
bin=${1:?CLI path}
name=${2:?running cabin name}
state() {
  "$bin" status "$name" --json | jq -cer '. | select(.running and .instance_key and (has("vnc_password")|not)) | [.instance_key,.running_pid,.ip,.running_mode]'
}
initial=$(state)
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
