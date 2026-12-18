#!/bin/bash
# Real Tart commands on disposable sparse disks. Never boot a VM or write to a host image.
set -euo pipefail
umask 077
cli=${1:?absolute CLI path}; fixture=${2:?absolute path to a stopped local test image}
[[ $cli = /* && -x $cli && $fixture = /* && ! -L $fixture ]]
export REAL_TART=$(command -v tart)
[[ $REAL_TART = /* && $fixture -ef ${TART_HOME:-$HOME/.tart}/vms/${fixture##*/} ]]
"$REAL_TART" list --format json | jq -e --arg n "${fixture##*/}" 'any(.[];.Source=="local" and .Name==$n and .Running==false)' >/dev/null
t=$(mktemp -d /tmp/cs.XXXXXX)
trap 'rc=$?; rm -rf "$t"; exit "$((rc == 0 ? 1 : rc))"' EXIT
export HOME=$t CABIN_HOME=$t/profile TART_HOME=$t/store
unset TART_NO_AUTO_PRUNE
vms=$TART_HOME/vms
mkdir -p "$vms/test-base" "$CABIN_HOME"
cp "$fixture/config.json" "$fixture/nvram.bin" "$vms/test-base/"
mkfile -n 4g "$vms/test-base/disk.img"
printf '%s\n' '#!/bin/bash' 'set -eu' \
  'case "$1" in' \
  '  run|stop|pull) exit 70;;' \
  '  clone) [[ ${TART_NO_AUTO_PRUNE:-} == 1 ]] || touch "$HOME/prune"; [[ ! -e $HOME/fail-clone ]] || exit 71;;' \
  '  get) if [[ $2 == cabin-snap-demo--save.* && -e $HOME/empty-get ]]; then echo "{}"; exit 0; fi;;' \
  '  rename) if [[ $3 == cabin-demo && -e $HOME/fail-rename ]]; then rm "$HOME/fail-rename"; exit 72; fi' \
  '          if [[ $3 == cabin-demo && -e $HOME/skip-rename ]]; then rm "$HOME/skip-rename"; exit 0; fi;;' \
  'esac' 'exec "$REAL_TART" "$@"' >"$t/tart"
chmod 700 "$t/tart"
jq -n --arg path "$t/tart" '{tart_bin:$path}' >"$CABIN_HOME/config.json"
create() { "$cli" create "$1" --base test-base --cpu 2 --memory 4096 --json >/dev/null; }
mark() { printf '%s' "$2" | dd of="$vms/$1/disk.img" bs=1 conv=notrunc 2>/dev/null; }
check() { [[ -f $vms/$1/disk.img && $(head -c4 "$vms/$1/disk.img") == "$2" ]]; }
create demo
create snap-demo--save
mark cabin-demo OLD1
mark cabin-snap-demo--save KEEP
snap=$("$cli" snapshot demo save --json | jq -er .vm_name)
failed=0
check cabin-snap-demo--save KEEP || { echo '❌ snapshotCollision：同名的另一台计算舱被覆盖'; failed=1; }
mark cabin-demo NEW2
touch "$t/fail-clone"
if "$cli" snapshot demo save >"$t/error" 2>&1; then exit 1; fi
rm "$t/fail-clone"
check "$snap" OLD1 || { echo '❌ snapshotReplacement：克隆失败丢失原快照'; failed=1; }
# Keep the rollback failure test independent of the preceding injection.
clean=$("$cli" snapshot demo clean --json | jq -er .vm_name)
mark cabin-demo NOW3
touch "$t/fail-rename"
if "$cli" rollback demo clean >"$t/error" 2>&1; then exit 1; fi
[[ ! -e $t/fail-rename ]]
check cabin-demo NOW3 || { echo '❌ rollbackRestore：切换失败丢失原舱'; failed=1; }
[[ ! -e $t/prune ]] || { echo '❌ snapshotPrune：克隆未禁用自动清理'; failed=1; }
[[ $failed == 0 ]]
check "$clean" NEW2
touch "$t/skip-rename"
if "$cli" rollback demo clean >"$t/error" 2>&1; then echo '❌ rollbackVerify：改名返回成功但目标缺失仍删除原盘'; exit 1; fi
[[ ! -e $t/skip-rename ]]
check cabin-demo NOW3
# A migrated registry can contain two owners for one legacy snapshot name.
reg=$CABIN_HOME/registry.json
cp "$reg" "$t/original"
jq '(.cabins.demo.snapshots[] | select(.tag=="save").vm_name) = "cabin-snap-demo--save"' "$t/original" >"$reg"
for op in 'snapshot demo save' 'rollback demo save' 'delete demo' 'delete snap-demo--save'; do
  if "$cli" $op >"$t/error" 2>&1; then exit 1; fi
  grep -q '归属不明确' "$t/error"
  check cabin-demo NOW3
  check cabin-snap-demo--save KEEP
done
mv "$t/original" "$reg"
touch "$t/empty-get"
if "$cli" snapshot demo save >"$t/error" 2>&1; then exit 1; fi
rm "$t/empty-get"
check "$snap" OLD1
# A failed registry publication must leave the old snapshot selected.
cp "$reg" "$t/original"
if bash -c 'touch "$CABIN_HOME/registry.json.$$.tmp"; exec "$1" snapshot demo save' _ "$cli" >"$t/error" 2>&1; then exit 1; fi
cmp "$reg" "$t/original"
check "$snap" OLD1
# A non-conflicting old tag remains usable through rollback and deletion.
"$REAL_TART" rename "$clean" cabin-snap-demo--clean
clean=cabin-snap-demo--clean
jq --arg n "$clean" '(.cabins.demo.snapshots[] | select(.tag=="clean").vm_name) = $n' "$t/original" >"$reg"
"$cli" rollback demo clean --json | jq -e '.running==false' >/dev/null
check cabin-demo NEW2
check "$clean" NEW2
"$cli" snapshot demo save --json | jq -e '.tag=="save"' >/dev/null
"$cli" rollback demo save --json | jq -e '.running==false' >/dev/null
check cabin-demo NEW2
"$cli" delete demo --json | jq -e '.deleted=="demo"' >/dev/null
check cabin-snap-demo--save KEEP
"$REAL_TART" list --format json | jq -e 'map(.Name)|sort==["cabin-snap-demo--save","test-base"]' >/dev/null
trap - EXIT
rm -rf "$t"
echo '✅ snapshotStorage：同名项目隔离、替换失败保留、回滚切换失败恢复原盘、重试和清理通过。'
