#!/bin/bash
# Foreground canary. Never creates, starts, stops, or switches a VM.
set -euo pipefail
name=${1:?usage: test-takeover-live.sh window-qa-NAME --allow-foreground}
[[ $name =~ ^window-qa-[a-z0-9-]+$ && ${2:-} == --allow-foreground ]] || exit 2
root=$(cd "$(dirname "$0")/.." && pwd)
cli="$root/target/release/cabin"
cmp "$cli" "$(command -v cabin)"
status() { "$cli" status "$name" --json | jq -ce 'select(.running and .detachable and .ip and .running_pid and .running_mode.isolate_audio and .running_mode.isolate_clipboard) | {running_pid,instance_key,ip,running_mode,artifacts_dir}'; }
before=$(status)
pid=$(jq -er .running_pid <<<"$before")
work=$(mktemp -d /tmp/cabin-live.XXXXXX)
share=$(mktemp -d "$(jq -er .artifacts_dir <<<"$before")/window-test.XXXXXX")
job=''
trap 'touch "$share/end"; if [[ -n $job ]]; then kill "$job" 2>/dev/null || true; fi; rm -rf "$work" "$share"' EXIT
swiftc "$root/scripts/check-takeover.swift" -o "$work/check"
"$work/check" "$pid" idle
# Keep ONE SSH command and guest shell alive throughout all window operations.
"$cli" exec "$name" -- "cd '/Volumes/My Shared Files/inbox/${share##*/}' || exit 1; for i in {1..480}; do echo \$\$ >> beats; if [[ -f end ]]; then echo completed; exit 0; fi; sleep .2; done; exit 1" >"$work/result" &
job=$!
for i in {1..50}; do [[ -s $share/beats ]] && break; sleep .1; done
[[ -s $share/beats ]]
start=$(wc -l < "$share/beats")
for i in {1..30}; do
  "$cli" open "$name" --json | jq -e '.opened=="native"' >/dev/null
  if [[ $i == 1 ]]; then "$cli" open "$name" >/dev/null; fi
  "$work/check" "$pid" close
  kill -0 "$job"
done
for action in cmd-w cmd-q mini close full; do
  "$cli" open "$name" --json | jq -e '.opened=="native"' >/dev/null
  "$work/check" "$pid" "$action"
  kill -0 "$job"
  echo "✓ $action"
done
touch "$share/end"
wait "$job"; job=''
grep -Fxq completed "$work/result"
[[ $(wc -l < "$share/beats") -gt $start && $(sort -u "$share/beats" | wc -l) -eq 1 ]]
[[ $(status) == "$before" ]]
echo '✓ 30 次前台接管、红钮关窗，单窗口、进程、IP、隔离和持续任务通过'
