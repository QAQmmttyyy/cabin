#!/usr/bin/env bash
# Cabin 四级自动化质量验收门禁
# 用法：
#   ./scripts/verify.sh                # Tier 1 快速全量门禁（默认，提交前必跑）
#   ./scripts/verify.sh --live [name]  # + Tier 2 实机计算舱通信与 MCP 视觉门禁
#   ./scripts/verify.sh --ui           # + Tier 3 桌面 App 签名与 UI 自动化冒烟门禁
#   ./scripts/verify.sh --all [name]   # 全部门禁一次跑通
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

RUN_LIVE=0
RUN_UI=0
LIVE_CABIN=""

while [ $# -gt 0 ]; do
  case "$1" in
    --live)
      RUN_LIVE=1
      if [ $# -ge 2 ] && [[ "$2" != --* ]]; then
        LIVE_CABIN="$2"
        shift
      fi
      ;;
    --ui)
      RUN_UI=1
      ;;
    --all)
      RUN_LIVE=1
      RUN_UI=1
      if [ $# -ge 2 ] && [[ "$2" != --* ]]; then
        LIVE_CABIN="$2"
        shift
      fi
      ;;
    *)
      echo "未知参数: $1"
      exit 2
      ;;
  esac
  shift
done

echo "==> [1/9] 静态红线检查（零 unwrap/expect/panic · 零原生 confirm · 零内部文案残留）"
python3 - <<'PY'
import pathlib, re, sys

bad = []
for r in [pathlib.Path("crates"), pathlib.Path("desktop/src-tauri/src")]:
    if not r.exists():
        continue
    for p in sorted(r.rglob("*.rs")):
        lines = p.read_text(encoding="utf-8").splitlines()
        for idx, line in enumerate(lines, 1):
            if "#[cfg(test)]" in line:
                break
            s = line.strip()
            if s.startswith("//"):
                continue
            if re.search(r'\.(unwrap|expect)\s*\(|\bpanic!\s*\(', line):
                bad.append(f"{p}:{idx}: {s}")

for p in sorted(pathlib.Path("desktop/src").rglob("*.tsx")):
    text = p.read_text(encoding="utf-8")
    for idx, line in enumerate(text.splitlines(), 1):
        if "window.confirm(" in line or "window.alert(" in line:
            bad.append(f"{p}:{idx}: 禁止使用浏览器原生弹窗 -> {line.strip()}")
        if "Pi Skill 自动加载路径" in line:
            bad.append(f"{p}:{idx}: 禁止内部开发者视角文案 -> {line.strip()}")

if bad:
    print("❌ 静态红线检查未通过：")
    print("\n".join(bad))
    sys.exit(1)
print("    ✅ 静态红线全部通过（Rust 零 panic 隐患 + UI 零原生弹窗/内部文案）")
PY

unset ALL_PROXY all_proxy || true

echo "==> [2/9] Rust Clippy（-D warnings 零容忍，含 Desktop UI）"
cargo clippy --workspace --all-targets -- -D warnings
(cd desktop/src-tauri && cargo clippy --all-targets -- -D warnings)

echo "==> [3/9] Rust 单元与契约测试（含 Desktop 跨进程监听单测）"
cargo test --workspace
(cd desktop/src-tauri && cargo test)

echo "==> [4/9] 前端逻辑单测 · TS 类型检查 · 生产构建 · Storybook 全状态构建"
(cd desktop && npm test)
(cd desktop && npm run build >/dev/null)
(cd desktop && npm run build-storybook -- --quiet >/dev/null)
echo "    ✅ 前端单测、Vite 生产构建与 Storybook 全状态编译全部通过"

echo "==> [5/9] 全状态 UI DOM 几何与可读性审计（零溢界 · 零裁切 · 零重叠 · 零内部参数泄露）"
node "$ROOT/scripts/audit_ui_layout.mjs"

echo "==> [6/9] 构建 Release 单二进制"
cargo build --release --bin cabin
BIN="$ROOT/target/release/cabin"
ls -lh "$BIN"

echo "==> [7/9] CLI 沙箱端到端集成测试（独立 CABIN_HOME + 代理保护全接线，零污染本机）"
# Default to building the pre-migration CLI, not a simulated transfer. A
# shallow checkout must supply a real archived binary or fail this gate.
if [[ -z "${CABIN_LEGACY_BIN:-}" ]]; then
  baseline=d9a34128b4561bfacb5839d114223b6043c04847
  if ! git cat-file -e "$baseline^{commit}" 2>/dev/null; then
    echo '❌ REQ-033 未执行：缺少升级前提交，请提供 CABIN_LEGACY_BIN；仅回放传输不能通过验收。' >&2
    exit 1
  fi
  old_src=$(mktemp -d)
  trap 'rm -rf "$old_src"' EXIT
  git archive "$baseline" Cargo.toml crates skills | tar -xf - -C "$old_src"
  cargo build --manifest-path "$old_src/Cargo.toml" --target-dir "$ROOT/target/legacy" --bin cabin
  export CABIN_LEGACY_BIN="$ROOT/target/legacy/debug/cabin"
fi
if [[ ! -x "$CABIN_LEGACY_BIN" ]] || ! "$CABIN_LEGACY_BIN" skill show | grep -F 'previews/<name>.png' >/dev/null; then
  echo '❌ REQ-033 未执行：CABIN_LEGACY_BIN 不是可用的升级前 CLI，禁止仅凭传输回放放行。' >&2
  exit 1
fi
python3 - "$BIN" <<'PY'
import json, os, pathlib, socket, stat, subprocess, sys, tempfile, threading
bin_path = sys.argv[1]

class EphemeralProxyListener:
    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self):
        while not self._stop.is_set():
            try:
                conn, _ = self.sock.accept()
                conn.close()
            except socket.timeout:
                continue
            except OSError:
                break

    def close(self):
        self._stop.set()
        try:
            self.sock.close()
        except OSError:
            pass
        self._thread.join(timeout=1.0)

def write_exec(path: str, content: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

with tempfile.TemporaryDirectory(prefix="cabin-cli-e2e-") as tmp:
    env = os.environ.copy()
    env["CABIN_HOME"] = tmp
    env.pop("CABIN_ALLOW_PROXY_RISK", None)
    # blueprints --json
    bps = json.loads(subprocess.check_output([bin_path, "blueprints", "--json"], env=env, text=True))
    assert len(bps) >= 2 and any(b["id"] == "macos-gui-audio" for b in bps)
    # list --json (empty sandbox)
    lst = json.loads(subprocess.check_output([bin_path, "list", "--json"], env=env, text=True))
    assert lst == []
    # doctor --json
    doc = json.loads(subprocess.check_output([bin_path, "doctor", "--json"], env=env, text=True))
    assert doc["cabin_home"] == tmp and len(doc["checks"]) >= 7
    # 非法名称必须报错返回非零
    bad_name = subprocess.run([bin_path, "create", "-invalid"], env=env, capture_output=True, text=True)
    assert bad_name.returncode != 0
    # 不存在的计算舱 status 必须返回非零
    not_found = subprocess.run([bin_path, "status", "nope"], env=env, capture_output=True, text=True)
    assert not_found.returncode != 0
    # 离线代理连续性保护：无代理基线必须放行
    no_proxy_base = os.path.join(tmp, "no-proxy.json")
    with open(no_proxy_base, "w", encoding="utf-8") as f:
        json.dump({"cabin": None, "recorded_at": 1, "had_active_proxy": False, "proxy": None, "system_proxy_enabled": False, "detected_clients": []}, f)
    ok_base = subprocess.run([bin_path, "proxy-check", "--baseline-file", no_proxy_base, "--json"], env=env, capture_output=True, text=True)
    assert ok_base.returncode == 0 and json.loads(ok_base.stdout)["ok"] is True, ok_base.stdout + ok_base.stderr
    # 离线代理连续性保护：原活跃代理（合成不可达端口）中断必须阻止并给出清晰提示
    dropped_base = os.path.join(tmp, "dropped-proxy.json")
    with open(dropped_base, "w", encoding="utf-8") as f:
        json.dump({"cabin": "demo", "recorded_at": 1, "had_active_proxy": True, "proxy": {"host": "127.0.0.1", "port": 1}, "system_proxy_enabled": True, "detected_clients": ["FlClashCore"]}, f)
    bad_base = subprocess.run([bin_path, "proxy-check", "--baseline-file", dropped_base, "--phase", "pre-test", "--json"], env=env, capture_output=True, text=True)
    assert bad_base.returncode != 0, bad_base.stdout
    bad_payload = json.loads(bad_base.stdout)
    assert bad_payload["ok"] is False and "未自动修改或恢复" in bad_payload["message"], bad_payload

    # Release 二进制代理保护全接线验收（fake tart + fake ssh + 活跃本地回环代理）
    fake_bin = os.path.join(tmp, "fake-bin")
    os.makedirs(fake_bin, exist_ok=True)
    state_file = os.path.join(tmp, "tart-state.json")
    with open(state_file, "w", encoding="utf-8") as f:
        json.dump({"vms": {"test-gold": {"source": "local", "running": False, "cpu": 2, "memory": 4096, "disk": 50, "size": 20}}}, f)
    fake_tart = os.path.join(fake_bin, "tart")
    write_exec(fake_tart, f"""#!/usr/bin/env python3
import json, sys
STATE = {state_file!r}
def load():
    with open(STATE, "r", encoding="utf-8") as f: return json.load(f)
def save(d):
    with open(STATE, "w", encoding="utf-8") as f: json.dump(d, f)
a = sys.argv[1:]
if a[0] == "--version": print("2.28.0-fake"); sys.exit(0)
import os, pathlib, time
if a[0] == os.getenv('DELAY_CHANGE'):
    root = pathlib.Path(os.environ['CABIN_HOME'])
    (root/'changing').touch()
    for _ in range(500):
        if (root/'continue-change').exists(): break
        time.sleep(.02)
    else: sys.exit(2)
d = load(); vms = d["vms"]
if a[0] == "list":
    print(json.dumps([{{"Name": k, "Source": v["source"], "State": "running" if v["running"] else "stopped", "Running": v["running"], "Disk": v["disk"], "Size": v["size"]}} for k, v in sorted(vms.items())]))
elif a[0] == "get":
    v = vms[a[1]]
    print(json.dumps({{"CPU": v["cpu"], "Memory": v["memory"], "Disk": v["disk"], "Size": str(v["size"]), "State": "running" if v["running"] else "stopped", "Running": v["running"], "Display": "1440x900", "OS": "darwin"}}))
elif a[0] == "clone":
    assert os.getenv('TART_NO_AUTO_PRUNE') == '1'
    if os.getenv('FAIL_CLONE'): sys.exit(71)
    (pathlib.Path(os.environ['TART_HOME'])/'vms'/a[2]).mkdir(parents=True)
    vms[a[2]] = dict(vms[a[1]]); vms[a[2]]["running"] = False; save(d)
elif a[0] == "set":
    save(d)
elif a[0] == "run":
    (pathlib.Path(os.environ['CABIN_HOME'])/'vm-group').write_text(str(os.getpgrp() == os.getpid()))
    (pathlib.Path(os.environ['CABIN_HOME'])/'boot-argv.json').write_text(json.dumps(a))
    vms[a[-1]]["running"] = True; save(d)
elif a[0] == "stop":
    vms[a[1]]["running"] = False; save(d)
elif a[0] == "delete":
    import os
    if os.environ.get('FAIL_DELETE'): sys.exit(1)
    (pathlib.Path(os.environ['TART_HOME'])/'vms'/a[1]).rmdir()
    vms.pop(a[1], None); save(d)
elif a[0] == "rename":
    vms_dir = pathlib.Path(os.environ['TART_HOME'])/'vms'
    (vms_dir/a[1]).rename(vms_dir/a[2])
    vms[a[2]] = vms.pop(a[1]); save(d)
elif a[0] == "ip":
    if vms.get(a[1], {{}}).get("running"): print("192.168.64.99"); sys.exit(0)
    sys.exit(1)
""")
    fake_ssh = os.path.join(fake_bin, "ssh")
    write_exec(fake_ssh, """#!/usr/bin/env python3
import sys, pathlib, shlex
a = sys.argv[1:]
if 'StrictHostKeyChecking=accept-new' in a:
    assert 'PreferredAuthentications=none' in a and '-A' not in a and '-i' not in a and a[-1]=='true'
    path = next(v.split('=',1)[1] for v in a if v.startswith('UserKnownHostsFile='))
    pathlib.Path(shlex.split(path)[0]).write_text('cabin ssh-ed25519 fixture')
    sys.exit(0)
if "-N" in a and "-R" in a:
    import os, pathlib
    root = pathlib.Path(os.environ['CABIN_HOME'])
    (root/'tunnel-group').write_text(str(os.getpgrp() == os.getpid()))
    if os.getenv('TUNNEL_FIXTURE') == 'exited': sys.exit(255)
    import time
    for _ in range(120):
        if (root/'credential-pipe').exists(): break
        time.sleep(.05)
    sys.exit(0)
if "-O" in a and "exit" in a: sys.exit(0)
cmd = a[-1] if a else ""
if "PROXY_CONFIGURED" in cmd:
    import os, pathlib
    if 'qa-sudo-only' not in str(a) and sys.stdin.readline().strip() == 'qa-sudo-only':
        (pathlib.Path(os.environ['CABIN_HOME'])/'credential-pipe').touch()
    print('PROXY_CONFIGURED')
elif "screencapture" in cmd:
    import base64, os, pathlib, time
    root = pathlib.Path(os.environ['CABIN_HOME'])
    with (root/'capture-count').open('ab') as attempts: attempts.write(b'x')
    image = root / ('fixture.jpg' if '-t jpg' in cmd else 'fixture.png')
    if os.environ.get('FLOOD'):
        fd = int(os.environ['FLOOD'])
        for _ in range(2048): os.write(fd, b'x'*65536)
        time.sleep(8)
    if os.environ.get('BLOCK_SHOT'):
        (root/'transferring').touch()
        for _ in range(500):
            if (root/'release').exists(): break
            time.sleep(0.02)
        (root/'transfer-done').touch()
    os.execl('/usr/bin/base64','base64','-i',str(image))
elif "sw_vers -productVersion" in cmd:
    print("OS=15.4\\nGOOGLE=ok\\nVNC=ok\\nGIT=2.47.0\\nNODE=v22.0.0\\nRUST=1.85.0\\nPI=1.0.0\\nAUDIO_CTL=ok\\nBLACKHOLE=ok")
elif "nc -z -w 1 127.0.0.1" in cmd and "echo OK" in cmd:
    import os, time
    if os.getenv('TUNNEL_FIXTURE') == 'exited': time.sleep(.15)
    if os.getenv('TUNNEL_FIXTURE') == 'noise': print('NOT OK'); sys.exit(1)
    print("OK")
elif "curl -sI" in cmd and "google.com" in cmd:
    print("HTTP/2 200")
else:
    print(f"CLI_FAKE_SSH:{cmd}")
""")
    with open(os.path.join(tmp, "config.json"), "w", encoding="utf-8") as f:
        json.dump({"max_active_cabins": 1, "default_ssh_key": None, "tart_bin": fake_tart}, f)

    listener = EphemeralProxyListener()
    try:
        wired_env = env.copy()
        wired_env['TART_HOME'] = os.path.join(tmp,'tart-home')
        wired_env["PATH"] = f"{fake_bin}:{wired_env['PATH']}"
        wired_env["HTTPS_PROXY"] = f"http://127.0.0.1:{listener.port}"
        wired_env["HTTP_PROXY"] = f"http://127.0.0.1:{listener.port}"

        subprocess.run([bin_path, "create", "demo", "--base", "test-gold"], env=wired_env, check=True, stdout=subprocess.DEVNULL)

        # Never use the developer's actual system proxy, even if enabled.
        write_exec(os.path.join(fake_bin, 'scutil'), '#!/bin/sh\necho HTTPSEnable : 1\necho HTTPSProxy : 127.0.0.1\necho HTTPSPort : "$QA_PORT"\n')
        down = socket.socket()
        down.bind(('127.0.0.1', 0))  # reserved without listen()
        wired_env['QA_PORT'] = str(down.getsockname()[1])
        preflight = subprocess.run([bin_path, 'proxy-check', '--json'], env=wired_env, capture_output=True, text=True, timeout=5)
        assert preflight.returncode == 1 and json.loads(preflight.stdout)['blocked'] is True
        # 1. 持续不可达时仍拦截，且不会启动虚拟机。
        blocked_start = subprocess.run([bin_path, "start", "demo", "--wait", "5"], env=wired_env, capture_output=True, text=True)
        assert blocked_start.returncode != 0 and "宿主机代理保护阻止启动" in blocked_start.stderr, blocked_start.stderr
        st0 = json.loads(subprocess.check_output([bin_path, "status", "demo", "--json"], env=wired_env, text=True))
        assert st0["running"] is False, st0
        registry_path = pathlib.Path(tmp)/'registry.json'
        assert not registry_path.stat().st_mode & 0o077
        record = json.loads(registry_path.read_text())
        record['cabins']['demo']['vnc_password'] = 'qa-sudo-only'
        registry_path.write_text(json.dumps(record))
        for args in [('list',), ('status','demo')]:
            raw = subprocess.check_output([bin_path,*args,'--json'], env=wired_env, text=True)
            assert 'instance_key' in raw and 'vnc_password' not in raw and 'qa-sudo-only' not in raw

        # Native launch must pass through the same proxy guard. Its sharing
        # choices apply to this boot only, never to a later Agent session.
        def check_native_launch():
            launch = [bin_path, 'start', 'demo', '--native', '--wait', '5']
            def run(cmd):
                return subprocess.run(cmd, env=wired_env, text=True, capture_output=True, timeout=10)
            denied = run(launch)
            assert denied.returncode and '宿主机代理保护阻止启动' in denied.stderr
            for shared, isolated in [('audio','clipboard'), ('clipboard','audio')]:
                boot = run([*launch,'--allow-proxy-risk','--share-'+shared])
                assert boot.returncode == 0, boot.stderr
                argv = json.loads((pathlib.Path(tmp)/'boot-argv.json').read_text())
                assert '--no-graphics' not in argv and '--vnc' not in argv and '--no-usb-accessories' in argv
                assert '--no-'+shared not in argv and '--no-'+isolated in argv
                assert any(x.startswith('--dir=inbox:') for x in argv)
                conflict = run(launch)
                assert conflict.returncode and '已运行' in conflict.stderr
                assert run([bin_path,'stop','demo']).returncode == 0
        check_native_launch()

        # 2. 代理恢复，无须 --allow-proxy-risk，也必须落盘基线。
        down.close()
        wired_env['QA_PORT'] = str(listener.port)
        ready = json.loads(subprocess.check_output([bin_path, 'proxy-check', '--json'], env=wired_env, timeout=5))
        assert ready['risk']=='low' and not ready['blocked'] and ready['snapshot']['reachable'] and ready['snapshot']['is_loopback'], ready
        subprocess.run([bin_path, "start", "demo", "--wait", "5"], env=wired_env, check=True, stdout=subprocess.DEVNULL)
        st1 = json.loads(subprocess.check_output([bin_path, "status", "demo", "--json"], env=wired_env, text=True))
        assert st1["running"] is True, st1
        # tunnelBeforeSetup: a different listener, an exited SSH child, or noise
        # containing OK cannot authorize a guest configuration change.
        for fault in ('exited','noise'):
            report = json.loads(subprocess.check_output([bin_path,'net-sync','demo','--json'],
                env={**wired_env, 'TUNNEL_FIXTURE':fault}, timeout=10))
            assert not (pathlib.Path(tmp)/'credential-pipe').exists(), f'{fault}: credential sent before tunnel confirmation'
            assert not any(report[k] for k in ('tunnel_started','system_proxy_applied','outer_net_ok'))
            assert not (pathlib.Path(tmp)/'logs/demo-proxy.pid').exists()
        # A healthy probe intentionally skips tunnel creation; exercise explicit rebuild.
        subprocess.run([bin_path, 'net-sync', 'demo'], env=wired_env, check=True, stdout=subprocess.DEVNULL, timeout=10)
        assert (pathlib.Path(tmp)/'credential-pipe').is_file(), '登录凭据必须经 stdin 传输，不得进入进程参数'
        for label in ['vm-group', 'tunnel-group']:
            assert (pathlib.Path(tmp)/label).read_text() == 'True', f'{label} must not share parent process group'
        assert {'--no-graphics','--no-usb-accessories','--no-audio','--no-clipboard'} <= set(json.loads((pathlib.Path(tmp)/'boot-argv.json').read_text()))
        guard_file = os.path.join(tmp, "logs", "demo-proxy-guard.json")
        assert os.path.exists(guard_file), "missing persisted proxy baseline"
        with open(guard_file) as f: healthy_base = json.load(f)
        assert healthy_base['had_active_proxy'] and healthy_base['proxy']['port']==listener.port

        # 3. 活跃代理下运行中计算舱 snapshot 不得被误拦、不得丢失 running 状态
        subprocess.run([bin_path, "snapshot", "demo", "pre-e2e"], env=wired_env, check=True, stdout=subprocess.DEVNULL)
        st2 = json.loads(subprocess.check_output([bin_path, "status", "demo", "--json"], env=wired_env, text=True))
        assert st2["running"] is True and any(s["tag"] == "pre-e2e" for s in st2["snapshots"]), st2

        # snapshotFailureRecovery: replacement failure must keep both the tag and the live cabin.
        rejected = subprocess.run([bin_path,'snapshot','demo','pre-e2e'], env={**wired_env,'FAIL_CLONE':'1'}, capture_output=True, timeout=20)
        assert rejected.returncode != 0
        recovered = json.loads(subprocess.check_output([bin_path,'status','demo','--json'], env=wired_env, timeout=5))
        assert recovered['running'] and recovered['snapshots'] == st2['snapshots']
        assert st2['snapshots'][0]['vm_name'] in json.loads(pathlib.Path(state_file).read_text())['vms']

        # 4. 模拟运行期代理变化/中断：exec 熔断且给出脱困指令，但只读 check 仍可用并报告 warn
        with open(guard_file, "w", encoding="utf-8") as f:
            json.dump({"cabin": "demo", "recorded_at": 1, "had_active_proxy": True, "proxy": {"host": "127.0.0.1", "port": 1}, "system_proxy_enabled": True, "detected_clients": ["FlClashCore"]}, f)
        blocked_snapshot = subprocess.run([bin_path,'snapshot','demo','pre-e2e'], env=wired_env, capture_output=True, timeout=10)
        assert blocked_snapshot.returncode != 0 and json.loads(pathlib.Path(guard_file).read_text())['proxy']['port'] == 1
        assert json.loads(pathlib.Path(state_file).read_text())['vms']['cabin-demo']['running']
        blocked_exec = subprocess.run([bin_path, "exec", "demo", "--", "echo", "nope"], env=wired_env, capture_output=True, text=True)
        assert blocked_exec.returncode != 0, blocked_exec.stdout
        assert "--refresh-cabin demo" in blocked_exec.stderr and "--ack-proxy-change" in blocked_exec.stderr, blocked_exec.stderr

        health = json.loads(subprocess.check_output([bin_path, "check", "demo", "--json"], env=wired_env, text=True))
        pg_checks = [c for c in health["checks"] if c["id"] == "host_proxy_guard"]
        assert len(pg_checks) == 1 and pg_checks[0]["status"] == "warn", health

        # 5. 脱困路径 A：exec --ack-proxy-change 显式确认刷新基线并继续执行
        ack_exec = subprocess.run([bin_path, "exec", "demo", "--ack-proxy-change", "--", "echo", "acked"], env=wired_env, capture_output=True, text=True)
        assert ack_exec.returncode == 0 and "acked" in ack_exec.stdout, ack_exec.stderr

        # 6. 脱困路径 B：proxy-check --refresh-cabin 显式刷新基线后普通 exec 恢复
        with open(guard_file, "w", encoding="utf-8") as f:
            json.dump({"cabin": "demo", "recorded_at": 1, "had_active_proxy": True, "proxy": {"host": "127.0.0.1", "port": 1}, "system_proxy_enabled": True, "detected_clients": []}, f)
        assert subprocess.run([bin_path, "exec", "demo", "--", "echo", "still-blocked"], env=wired_env, capture_output=True).returncode != 0
        refreshed = json.loads(subprocess.check_output([bin_path, "proxy-check", "--refresh-cabin", "demo", "--json"], env=wired_env, text=True))
        assert refreshed["cabin"] == "demo", refreshed
        ok_exec = subprocess.run([bin_path, "exec", "demo", "--", "echo", "recovered"], env=wired_env, capture_output=True, text=True)
        assert ok_exec.returncode == 0 and "recovered" in ok_exec.stdout, ok_exec.stderr

        # 生产 CLI / MCP 入口，只有 SSH 边界替换为可控的延迟传输。
        import base64, pathlib, shutil, time
        root = pathlib.Path(tmp)
        old_jpg_path, old_png_path = root/'previews/demo.jpg', root/'previews/demo.png'
        jpg, png = root/'previews/.managed-demo.jpg', root/'previews/.managed-demo.png'
        shutil.copy('desktop/src-tauri/icons/128x128.png', root/'fixture.png')
        subprocess.run(['sips','-s','format','jpeg','desktop/src-tauri/icons/32x32.png','--out',root/'fixture.jpg'], check=True, stdout=subprocess.DEVNULL, timeout=5)
        def cli(*args):
            return subprocess.run([bin_path, *args], env=wired_env, capture_output=True, timeout=8)
        def mcp_shot():
            request = {'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'cabin_screenshot','arguments':{'name':'demo'}}}
            data = subprocess.check_output([bin_path, 'mcp'], env=wired_env, input=json.dumps(request)+'\n', text=True, timeout=6)
            return json.loads(data)['result']
        skill = cli('skill','show').stdout
        assert skill == pathlib.Path('skills/cabin/SKILL.md').read_bytes()
        assert b'cabin screen <name> --json' in skill and b'preview_path' in skill and b'previews/<name>.png' not in skill
        assert cli('skill','install','--dir',str(root/'skill')).returncode == 0
        assert (root/'skill/SKILL.md').read_bytes() == skill
        def guided_shot(name):
            response = cli('screen',name,'--json')
            assert response.returncode == 0, response.stderr
            path = pathlib.Path(json.loads(response.stdout)['preview_path'])
            assert path.read_bytes() == (root/'fixture.png').read_bytes()
            return path
        def check_preview_boundary(ext, limit, dest):
            import runpy
            padded = runpy.run_path('scripts/preview_boundary.py')['padded']
            fixture = root/('fixture.'+ext)
            original = fixture.read_bytes()
            for size in (limit-2, limit-1, limit, limit+1):
                fixture.write_bytes(padded(original, size))
                assert fixture.stat().st_size == size
                encoded = subprocess.check_output(['/usr/bin/base64','-i',fixture], timeout=4)
                assert encoded.endswith(b'\n') and len(encoded) == (size+2)//3*4+1
                if ext == 'jpg':
                    result = mcp_shot()
                    ok = not result.get('isError')
                    if ok: assert base64.b64decode(result['content'][0]['data']) == fixture.read_bytes()
                else:
                    ok = cli('screen','demo').returncode == 0
                assert ok == (size <= limit), (ext, size, ok)
                status = json.loads(cli('status','demo','--json').stdout)
                assert status['preview_path'] == str(dest) and not status['preview_unreadable']
                if ok:
                    assert dest.read_bytes() == fixture.read_bytes()
                    previous = status['preview_id'], dest.read_bytes()
                else:
                    assert previous == (status['preview_id'], dest.read_bytes())
            fixture.write_bytes(original)
        check_preview_boundary('png', 9 << 20, png)
        check_preview_boundary('jpg', 1536 << 10, jpg)
        assert guided_shot('demo') == png
        result = mcp_shot()['content'][0]
        assert result['type']=='image' and base64.b64decode(result['data']) == jpg.read_bytes() == (root/'fixture.jpg').read_bytes()
        def publication(action, path):
            status = json.loads(cli('status','demo','--json').stdout)
            assert status['preview_path'] == str(path)
            event = json.loads((root/'logs/events.jsonl').read_bytes().splitlines()[-1])
            assert event['ok'] and event['action'] == action and event['preview_id'] == status['preview_id']
            return event['preview_id']
        jpeg_id = publication('cabin_screenshot', jpg)
        # Legacy selector debris cannot split publication: ordering now lives on the image inode.
        (root/'previews/.demo.current').mkdir()
        future = time.time_ns() + 86400 * 10**9
        os.utime(jpg, ns=(future, future))
        assert cli('screen','demo').returncode == 0 and png.read_bytes() == (root/'fixture.png').read_bytes()
        assert json.loads(cli('status','demo','--json').stdout)['preview_path'] == str(png)
        png_id = publication('screen', png)
        assert jpeg_id != png_id
        os.utime(jpg, ns=(png.stat().st_mtime_ns,)*2)
        assert publication('screen', png) == png_id
        def touch_older(older, published, action, version):
            pixels = published.read_bytes()
            for when in [future + 10**9, future - 2*86400*10**9]:
                os.utime(older, ns=(when,when))
                assert older.stat().st_mtime_ns != published.stat().st_mtime_ns
                assert publication(action,published)==version and published.read_bytes()==pixels
        touch_older(jpg,png,'screen',png_id)
        os.utime(png, ns=(future, future))
        assert mcp_shot()['content'][0]['type']=='image'
        new_jpeg_id = publication('cabin_screenshot', jpg)
        os.utime(png, ns=(jpg.stat().st_mtime_ns,)*2)
        assert publication('cabin_screenshot', jpg) == new_jpeg_id
        touch_older(png,jpg,'cabin_screenshot',new_jpeg_id)
        log = root/'logs/events.jsonl'
        before_failure = log.read_bytes()
        log.chmod(0o400)
        try:
            denied, denied_mcp = cli('screen','demo'), mcp_shot()
            assert denied.returncode != 0 and denied_mcp.get('isError')
            assert '审计记录未落盘' in denied.stderr.decode() and '审计记录未落盘' in denied_mcp['content'][0]['text']
            assert log.read_bytes() == before_failure and publication('cabin_screenshot', jpg) == new_jpeg_id
        finally:
            log.chmod(0o600)
        assert cli('screen','demo').returncode == 0 and publication('screen', png) != png_id
        def current_picture():
            state = json.loads(cli('status','demo','--json').stdout)
            return state['preview_path'], state['preview_id'], png.read_bytes(), jpg.read_bytes(), log.read_bytes()
        def check_cli_failures(before, count, name='demo'):
            after = log.read_bytes()
            assert after.startswith(before)
            rows = [json.loads(line) for line in after[len(before):].splitlines()]
            assert len(rows) == count and all(e['caller']=='cli' and e['action']=='screen' and
                e['cabin']==name and not e['ok'] and not e.get('preview_id') and e['attempt_id'] for e in rows)
            assert len({e['attempt_id'] for e in rows}) == count
            return rows
        before = log.read_bytes()
        for _ in range(4): assert cli('screen','absent').returncode != 0
        failures = check_cli_failures(before, 4, 'absent')
        assert len({(e['ts'],e['summary']) for e in failures}) < 4
        def contended_failure():
            import fcntl
            before = current_picture()
            with (root/'logs/events.lock').open('a') as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                child = subprocess.Popen([bin_path,'screen','absent'], env=wired_env, stderr=subprocess.PIPE)
                try:
                    time.sleep(1.1)
                    assert child.poll() is None and log.read_bytes()==before[-1]
                finally:
                    fcntl.flock(held, fcntl.LOCK_UN)
                    _, error = child.communicate(timeout=5)
            assert child.returncode != 0 and '审计记录未落盘' not in error.decode()
            check_cli_failures(before[-1], 1, 'absent')
            assert current_picture()[:-1] == before[:-1]
        contended_failure()
        # Fail the final rename after bytes and ordering have been prepared.
        import stat
        os.chflags(png, stat.UF_IMMUTABLE)
        try:
            original = current_picture()
            assert cli('screen','demo').returncode != 0
            assert current_picture()[:-1] == original[:-1]
            check_cli_failures(original[-1], 1)
        finally:
            os.chflags(png, 0)
        alias_request = {'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'cabin_create','arguments':{'name':'DEMO','base_image':'test-gold'}}}
        alias_reply = subprocess.check_output([bin_path, 'mcp'], env=wired_env, input=json.dumps(alias_request)+'\n', text=True, timeout=6)
        assert json.loads(alias_reply)['result'].get('isError') and '已存在' in alias_reply
        for args in [('create','DEMO','--base','test-gold'), ('screen','DEMO'), ('delete','DEMO')]:
            refused = cli(*args)
            assert refused.returncode != 0 and (args[0]!='create' or '已存在' in refused.stderr.decode())
            assert jpg.read_bytes() == (root/'fixture.jpg').read_bytes() and png.read_bytes() == (root/'fixture.png').read_bytes()
        def wait_file(name):
            for _ in range(200):
                if (root/name).exists(): return
                time.sleep(.02)
            raise AssertionError(name)
        def delayed_capture(*extra):
            proc = subprocess.Popen([bin_path, 'screen','demo', *extra], env={**wired_env, 'BLOCK_SHOT':'1'}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            wait_file('transferring')
            return proc
        proc = delayed_capture()
        try:
            assert mcp_shot().get('isError') and cli('screen','demo').returncode != 0
            assert cli('delete','demo').returncode != 0
        finally:
            (root/'release').touch()
            assert proc.wait(timeout=6) == 0
        for name in ['transferring','release','transfer-done']: (root/name).unlink()

        # 外部导出不能成为绕过另一舱锁的写入口，即使在传输中删除/重建目标舱。
        assert cli('create','other','--base','test-gold').returncode == 0
        def protected_exports():
            import fcntl
            vm = pathlib.Path(wired_env['TART_HOME'])/'vms/cabin-demo'
            lock = root/'sockets/other.preview.lock'
            paths = [root/'registry.json',root/'config.json',root/'logs/demo.log',log,root/'logs/events.lock',lock,vm/'config.json']
            original = current_picture()
            with lock.open('a') as held:
                fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
                for i, dest in enumerate(paths):
                    link = root/f'state-link-{i}'
                    link.symlink_to(dest.parent)
                    before = (dest.stat().st_ino, dest.read_bytes()) if dest.exists() else None
                    for candidate in (dest, link/dest.name):
                        assert cli('screen','demo','--out',str(candidate)).returncode != 0, candidate
                        assert before == ((dest.stat().st_ino, dest.read_bytes()) if dest.exists() else None)
                        assert current_picture() == original
                assert cli('delete','other').returncode != 0
                assert cli('status','other','--json').returncode == 0
                assert current_picture() == original
            assert cli('screen','demo','--out',str(root/'known_hosts/demo')).returncode != 0
            assert cli('screen','demo','--out',str(root/'REGISTRY.JSON')).returncode != 0
            assert cli('screen','demo','--out',str(root/'registry.json.tmp')).returncode != 0
            assert current_picture() == original
        protected_exports()
        def export_preflight():
            import fcntl
            original = current_picture()
            attempts = (root/'capture-count').read_bytes()
            anchor = root/'logs/demo.log'
            for missing in (False, True):
                if missing: anchor.rename(root/'saved-log')
                try:
                    assert cli('screen','demo','--out',str(log)).returncode != 0
                    assert anchor.exists() != missing and (root/'capture-count').read_bytes() == attempts
                    assert current_picture()[2:] == original[2:]
                finally:
                    if missing: (root/'saved-log').rename(anchor)
            for state in [root/'config.json',root/'registry.json',anchor,log,root/'logs/events.lock',root/'sockets/other.preview.lock']:
                actual = root/'external-state'
                state.rename(actual)
                state.symlink_to(actual)
                try:
                    inode, data = actual.stat().st_ino, actual.read_bytes()
                    assert cli('screen','demo','--out',str(actual)).returncode != 0
                    assert actual.stat().st_ino == inode and actual.read_bytes() == data and state.is_symlink()
                    assert cli('status','demo','--json').returncode==0 and (root/'capture-count').read_bytes()==attempts
                    if state.name=='other.preview.lock':
                        with actual.open('a') as held:
                            fcntl.flock(held, fcntl.LOCK_EX)
                            assert cli('delete','other').returncode != 0 and cli('status','other','--json').returncode == 0
                finally:
                    state.unlink()
                    actual.rename(state)
                assert current_picture() == original
        export_preflight()
        def dangling_locks():
            import fcntl
            directory = root/'lock-targets'
            directory.mkdir()
            alias = root/'locks-alias'
            alias.symlink_to(directory)
            original = current_picture()
            count = (root/'capture-count').read_bytes()
            for lock in [root/'logs/events.lock',root/'sockets/other.preview.lock']:
                lock.rename(root/'original-lock')
                target = directory/lock.name
                lock.symlink_to(target)
                try:
                    for dest in (target, alias/lock.name, target/'nested/out.png', alias/lock.name/'nested/out.png'):
                        assert cli('screen','demo','--out',str(dest)).returncode != 0, dest
                        assert not target.exists() and lock.is_symlink() and current_picture()==original
                        assert (root/'capture-count').read_bytes()==count
                    with target.open('a') as held:
                        fcntl.flock(held, fcntl.LOCK_EX)
                        if lock.name=='other.preview.lock': assert cli('delete','other').returncode != 0
                    if lock.name=='events.lock':
                        assert cli('screen','demo').returncode == 0
                        assert publication('screen',png) != original[1]
                        original = current_picture()
                        count = (root/'capture-count').read_bytes()
                finally:
                    lock.unlink()
                    (root/'original-lock').rename(lock)
        dangling_locks()
        def protected_keys():
            home = root/'key-home'
            (home/'.ssh').mkdir(parents=True)
            alias = root/'key-alias'
            alias.symlink_to(home)
            reg, cfg = root/'registry.json',root/'config.json'
            old_reg, old_cfg = reg.read_bytes(), cfg.read_bytes()
            keys = [home/'current', home/'other', home/'configured', home/'.ssh/chatfly_e2e_ed25519',
                    home/'secondary', home/'last-choice']
            for key in keys:
                subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)],check=True,timeout=5)
            (home/'link').symlink_to(keys[1])
            (home/'.cabin').mkdir()
            (home/'.cabin/id_ed25519').symlink_to(keys[4])
            (home/'.ssh/id_ed25519').symlink_to(keys[5])
            original = current_picture()
            r = json.loads(old_reg)
            r['cabins']['demo']['ssh_key'] = str(keys[0])
            r['cabins']['other']['ssh_key'] = str(home/'link')
            reg.write_text(json.dumps(r))
            cfg.write_text(json.dumps({**json.loads(old_cfg),'default_ssh_key':str(keys[2])}))
            count = (root/'capture-count').read_bytes()
            try:
                for key in keys:
                    def identity():
                        s = key.stat()
                        return s.st_ino, s.st_mode, key.read_bytes()
                    before = identity()
                    for dest in (key, alias/key.relative_to(home)):
                        response = subprocess.run([bin_path,'screen','demo','--out',str(dest)],env={**wired_env,'HOME':str(home)},capture_output=True,timeout=6)
                        assert response.returncode != 0 and identity()==before
                        assert (root/'capture-count').read_bytes()==count
                    derived = subprocess.check_output(['ssh-keygen','-y','-f',str(key)],timeout=4)
                    assert derived.split()[:2] == key.with_suffix('.pub').read_bytes().split()[:2]
                    assert current_picture() == original
                assert cli('screen','demo','--out',str(home/'normal.png')).returncode == 0
                assert (home/'normal.png').read_bytes() == (root/'fixture.png').read_bytes()
            finally:
                reg.write_bytes(old_reg)
                cfg.write_bytes(old_cfg)
        protected_keys()
        def reconfigured_export():
            key, cfg = root/'new-identity', root/'config.json'
            subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)],check=True,timeout=5)
            old_cfg = cfg.read_bytes()
            def identity():
                s = key.stat()
                return s.st_ino, s.st_mode, key.read_bytes(), subprocess.check_output(['ssh-keygen','-y','-f',str(key)],timeout=4)
            before, original = identity(), current_picture()
            for update in ('new-default','unreadable','malformed','missing','normal'):
                dest = root/'delayed-export.png' if update=='normal' else key
                proc = delayed_capture('--out',str(dest))
                try:
                    if update=='new-default': cfg.write_text(json.dumps({**json.loads(old_cfg),'default_ssh_key':str(key)}))
                    elif update=='unreadable': cfg.chmod(0)
                    elif update=='malformed': cfg.write_text('{')
                    elif update=='missing': cfg.unlink()
                    (root/'release').touch()
                    assert (proc.wait(timeout=6)==0) == (update=='normal'), update
                finally:
                    if cfg.exists(): cfg.chmod(0o600)
                    cfg.write_bytes(old_cfg)
                    for marker in ['transferring','release','transfer-done']: (root/marker).unlink()
                assert identity()==before
                if update=='normal':
                    assert dest.read_bytes()==(root/'fixture.png').read_bytes()
                    assert current_picture()[:-1]==original[:-1]
                    assert json.loads(log.read_bytes().splitlines()[-1])['action']=='screen_export'
                else: assert current_picture()==original
        reconfigured_export()
        alias = root/'preview-link'
        alias.symlink_to(root)
        proc = delayed_capture('--out', str(alias/'other.png'))
        alias.unlink()
        alias.symlink_to(root/'previews')
        try:
            assert cli('delete','other').returncode == 0
            assert cli('create','other','--base','test-gold').returncode == 0
        finally:
            (root/'release').touch()
        assert proc.wait(timeout=6) != 0
        for name in ['transferring','release','transfer-done']: (root/name).unlink()
        assert cli('screen','demo','--out', str(root/'previews/other.png')).returncode != 0
        slot = root/'previews/other.png'
        for nested in [slot/'shot.png', alias/'other.png/sub/shot.png']:
            assert cli('screen','demo','--out',str(nested)).returncode != 0
            assert not slot.exists()
        assert not slot.exists()
        assert json.loads(cli('status','other','--json').stdout)['preview_path'] is None
        slot.mkdir()
        (slot/'old-export').write_bytes(b'keep')
        assert json.loads(cli('status','other','--json').stdout)['preview_path'] is None
        assert cli('delete','other').returncode == 0 and not slot.exists()
        assert any(p.read_bytes()==b'keep' for p in slot.parent.glob('.*.unmanaged/old-export'))
        assert cli('create','other','--base','test-gold').returncode == 0
        slot.write_bytes((root/'fixture.png').read_bytes())
        slot.parent.chmod(0o500)
        try:
            assert cli('delete','other').returncode == 0 and slot.exists()
            assert cli('status','other','--json').returncode != 0
        finally:
            slot.parent.chmod(0o700)
        assert cli('create','other','--base','test-gold').returncode == 0 and not slot.exists()
        assert json.loads(cli('status','other','--json').stdout)['preview_path'] is None
        export = root/'exports/image.png'
        assert cli('screen','demo','--out',str(export)).returncode == 0 and export.read_bytes()==png.read_bytes()
        for arg, expected in [('.', root/'cabin_preview.png'), ('exports', root/'exports/cabin_preview.png'),
                              ('exports/', root/'exports/cabin_preview.png'), ('exports/.',root/'exports/cabin_preview.png'),
                              ('exports//./.',root/'exports/cabin_preview.png'), ('custom.png', root/'custom.png')]:
            output = subprocess.check_output([bin_path,'screen','demo','--out',arg,'--json'], env=wired_env, cwd=tmp, timeout=8)
            dest = root/json.loads(output)['preview_path']
            assert dest.samefile(expected) and dest.read_bytes() == png.read_bytes()
        for invalid in [str(base)+suffix for base in (root/'missing-dir', export) for suffix in ('/', '/.', '//./.', '/./', '/..')]:
            assert cli('screen','demo','--out',invalid).returncode != 0, invalid
            assert export.read_bytes()==png.read_bytes() and not (root/'missing-dir').exists()
        actions = [json.loads(line)['action'] for line in (root/'logs/events.jsonl').read_text().splitlines()]
        assert 'screen' in actions and actions[-1] == 'screen_export'
        for ext, dest, markers in [('png', png, bytes.fromhex('89504e470d0a1a0a0000000049454e44ae426082')),
                                   ('jpg', jpg, bytes.fromhex('ffd8ffffd9'))]:
            fixture = root/('fixture.'+ext)
            good = fixture.read_bytes()
            samples = [b'', good[:len(good)//2], markers]
            if ext == 'jpg':
                sos = good.index(bytes.fromhex('ffda')) + 2
                scan = sos + int.from_bytes(good[sos:sos+2], 'big')
                assert 0 < scan < len(good)-2
                samples += [good[:i] + good[-2:] for i in [scan, (scan+len(good)-2)//2, len(good)-3]]
            else:
                import zlib, struct
                def chunk(tag, data):
                    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag+data))
                header = good[:8] + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
                stream = zlib.compress(bytes([0,1,2,3]))
                assert zlib.decompressobj().decompress(stream[:-4]) == bytes([0,1,2,3])
                samples += [header + chunk(b'IDAT', zlib.compress(bytes(n))) + chunk(b'IEND', b'') for n in (0,3,5,8)]
                samples += [header + chunk(b'IDAT', stream[:-4]) + chunk(b'IEND', b''),
                            header + chunk(b'IDAT', stream[:-4]+bytes(4)) + chunk(b'IEND', b'')]
            previous_events = (root/'logs/events.jsonl').read_bytes()
            for broken in samples:
                fixture.write_bytes(broken)
                if ext == 'png':
                    assert cli('screen', 'demo').returncode != 0, len(broken)
                    assert cli('screen', 'demo','--out',str(export)).returncode != 0 and export.read_bytes()==good
                else:
                    response = mcp_shot()
                    assert response.get('isError') and not any(b['type']=='image' for b in response['content']), len(broken)
                assert dest.read_bytes() == good, '失败的传输不应覆盖已有预览'
            fixture.write_bytes(good)
            if ext == 'png': check_cli_failures(previous_events, len(samples))
        import re
        for fd in ['1','2']:
            for extra in [[], ['--out',str(export)]]:
                flooded = subprocess.run(['/usr/bin/time','-l',bin_path,'screen','demo',*extra], env={**wired_env,'FLOOD':fd}, capture_output=True, text=True, timeout=5)
                assert flooded.returncode != 0 and '截图传输超过大小限制' in flooded.stderr
                rss = int(re.search(r'(\d+)\s+maximum resident set size', flooded.stderr).group(1))
                assert rss < 64*1024*1024, rss
                assert png.read_bytes()==export.read_bytes()==(root/'fixture.png').read_bytes()
        assert cli('screen','demo').returncode==0 and png.read_bytes()==(root/'fixture.png').read_bytes()

        prior_id = publication('screen', png)
        with log.open('ab') as journal: journal.write(b'{"ts":')
        assert cli('screen','demo').returncode == 0
        recovered_id = publication('screen', png)
        assert log.read_bytes().count(recovered_id.encode()) == 1
        with log.open('ab') as journal: journal.write(b'{"summary":"' + '中'.encode()[:2])
        assert cli('screen','demo').returncode == 0
        latest_id = publication('screen', png)
        request = {'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'cabin_events','arguments':{'name':'demo'}}}
        reply = subprocess.check_output([bin_path, 'mcp'], env=wired_env, input=json.dumps(request)+'\n', text=True, timeout=6)
        records = json.loads(json.loads(reply)['result']['content'][0]['text'])
        assert [e.get('preview_id') for e in records[:3]] == [latest_id, recovered_id, prior_id]

        # 7. rollback 停机并清理旧代理基线
        subprocess.run([bin_path, "rollback", "demo", "pre-e2e"], env=wired_env, check=True, stdout=subprocess.DEVNULL)
        assert not os.path.exists(guard_file), "rollback must clear proxy baseline"
        assert json.loads(cli('status','demo','--json').stdout)['preview_path'] is None
        assert cli('start','demo','--wait','5','--allow-proxy-risk').returncode == 0
        assert guided_shot('demo') == png
        previous = json.loads(cli('status','demo','--json').stdout)['preview_path']
        assert previous and subprocess.run([bin_path,'delete','demo'], env={**wired_env,'FAIL_DELETE':'1'}, capture_output=True, timeout=5).returncode != 0
        assert json.loads(cli('status','demo','--json').stdout)['preview_path'] == previous
        assert jpg.read_bytes()==(root/'fixture.jpg').read_bytes() and png.read_bytes()==(root/'fixture.png').read_bytes()
        assert cli('start','demo','--wait','5','--allow-proxy-risk').returncode == 0
        # Delay the legacy SCP boundary independently of the managed capture.
        # Both CLI and MCP must use a genuine pre-upgrade binary.
        write_exec(os.path.join(fake_bin, 'scp'), '''#!/bin/sh
set -eu
for dest do :; done
case "$dest" in
  "$CABIN_HOME"/previews/.managed-demo.png) exec dd if="$CABIN_HOME/different.png" of="$dest" bs=65536 2>/dev/null;;
  "$CABIN_HOME"/previews/demo.png|"$CABIN_HOME"/previews/prior.png) ext=png;;
  "$CABIN_HOME"/previews/demo.jpg|"$CABIN_HOME"/previews/prior.jpg) ext=jpg;;
  *) exit 2;;
esac
touch "$CABIN_HOME/legacy-$ext"
i=0
until test -f "$CABIN_HOME/allow-$ext"; do i=$((i+1)); test $i -lt 500 || exit 3; sleep .04; done
cp "$CABIN_HOME/fixture.$ext" "$dest"
''')
        legacy = os.environ['CABIN_LEGACY_BIN']
        assert legacy and pathlib.Path(legacy).is_file()
        shutil.copy('desktop/src-tauri/icons/32x32.png',root/'different.png')
        def verify_overwrite():
            original = png.read_bytes()
            inode = png.stat().st_ino
            assert original != (root/'different.png').read_bytes()
            for args in [[legacy,'screen','demo'],[bin_path,'pull','demo','/tmp/different.png']]:
                subprocess.run([*args,'--out',str(png)],env=wired_env,timeout=8,check=True,stdout=subprocess.DEVNULL)
                assert png.stat().st_ino == inode and png.read_bytes()==(root/'different.png').read_bytes()
                state = json.loads(cli('status','demo','--json').stdout)
                assert state['preview_unreadable'] and state['preview_id'] is None and state['preview_path'] is None
                png.write_bytes(original)
                state = json.loads(cli('status','demo','--json').stdout)
                assert not state['preview_unreadable'] and state['preview_path']==str(png) and state['preview_id']
        verify_overwrite()
        def legacy_capture(ext, name='demo'):
            if ext=='png':
                return subprocess.Popen([legacy,'screen',name],env=wired_env,stdout=subprocess.DEVNULL)
            child = subprocess.Popen([legacy,'mcp'],env=wired_env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
            req = {'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'cabin_screenshot','arguments':{'name':name}}}
            child.stdin.write(json.dumps(req)+'\n')
            child.stdin.close()
            return child
        old_png, old_jpg = legacy_capture('png'), legacy_capture('jpg')
        wait_file('legacy-png')
        wait_file('legacy-jpg')
        original = current_picture()
        proc = delayed_capture()
        proc.kill()
        proc.wait(timeout=3)
        assert current_picture() == original
        try:
            assert cli('delete','demo').returncode == 0
            assert cli('create','demo','--base','test-gold').returncode == 0
        finally:
            (root/'release').touch()
        wait_file('transfer-done')
        assert not jpg.exists() and not png.exists(), '旧传输不得向同名新舱写回'
        assert cli('start','demo','--wait','5','--allow-proxy-risk').returncode == 0
        for ext,child,old_path in [('png',old_png,old_png_path),('jpg',old_jpg,old_jpg_path)]:
            (root/('allow-'+ext)).touch()
            assert child.wait(timeout=6)==0
            if child.stdout: assert json.loads(child.stdout.read())['result']['content'][0]['type']=='image'
            assert old_path.read_bytes()==(root/('fixture.'+ext)).read_bytes()
            state = json.loads(cli('status','demo','--json').stdout)
            assert state['running'] and state['preview_isolated'] and state['preview_path'] is None and state['preview_id'] is None
        old_png_path.write_bytes(b'stale')
        assert guided_shot('demo') == png
        managed = pathlib.Path(json.loads(cli('status','demo','--json').stdout)['preview_path'])
        assert managed != old_png_path and managed.read_bytes() == (root/'fixture.png').read_bytes()
        assert mcp_shot()['content'][0]['type'] == 'image'
        assert json.loads(cli('status','demo','--json').stdout)['preview_path'] not in (str(old_jpg_path), None)
        if legacy:
            for ext in ['png','jpg']:
                (root/('allow-'+ext)).unlink()
                (root/('legacy-'+ext)).unlink()
            old_png,old_jpg = legacy_capture('png'), legacy_capture('jpg')
            wait_file('legacy-png'); wait_file('legacy-jpg')
            # Old delete ignores a failed launch-log unlink. Keep the log
            # writable while denying removal of the directory entry.
            launch = root/'logs/demo.log'
            prior_inode = launch.stat().st_ino
            launch.parent.chmod(0o500)
            try:
                subprocess.run([legacy,'delete','demo'],env=wired_env,timeout=8,check=True,stdout=subprocess.DEVNULL)
                assert 'demo' not in json.loads((root/'registry.json').read_bytes())['cabins']
                assert launch.stat().st_ino == prior_inode
            finally: launch.parent.chmod(0o700)
            # Only the historical CLI predates automatic prune protection.
            legacy_create_env = {**wired_env, 'TART_NO_AUTO_PRUNE':'1'}
            subprocess.run([legacy,'create','demo','--base','test-gold'],env=legacy_create_env,timeout=8,check=True,stdout=subprocess.DEVNULL)
            assert png.exists() and jpg.exists(), '旧版生命周期没有清理新版受管文件，须验证拒绝复用'
            subprocess.run([legacy,'start','demo','--wait','5','--allow-proxy-risk'],env=wired_env,timeout=8,check=True,stdout=subprocess.DEVNULL)
            assert launch.stat().st_ino == prior_inode
            assert json.loads(cli('status','demo','--json').stdout)['preview_path'] is None
            for ext,child in [('png',old_png),('jpg',old_jpg)]:
                (root/('allow-'+ext)).touch()
                assert child.wait(timeout=6)==0
                if child.stdout: assert json.loads(child.stdout.read())['result']['content'][0]['type']=='image'
                state = json.loads(cli('status','demo','--json').stdout)
                assert state['preview_path'] is None and state['preview_id'] is None
            assert guided_shot('demo') == png
            assert publication('screen',png)
            print('    ✅ 旧删旧建不继承旧实例受管图，旧 CLI/MCP 延迟回写不生效')
        assert cli('delete','demo').returncode == 0
        # A genuinely old deletion cannot create a tombstone. Start from a
        # fresh name, not the previous test's already isolated registration.
        if legacy:
            subprocess.run([legacy,'create','prior','--base','test-gold'],env=legacy_create_env,timeout=8,check=True,stdout=subprocess.DEVNULL)
            assert cli('start','prior','--wait','5','--allow-proxy-risk').returncode == 0
            for ext in ['png','jpg']:
                (root/('allow-'+ext)).unlink()
                (root/('legacy-'+ext)).unlink()
            prior_png,prior_jpg = legacy_capture('png','prior'), legacy_capture('jpg','prior')
            wait_file('legacy-png'); wait_file('legacy-jpg')
            subprocess.run([legacy,'delete','prior'],env=wired_env,timeout=8,check=True,stdout=subprocess.DEVNULL)
            assert not (root/'retired-previews/prior').exists()
        assert cli('create','prior','--base','test-gold').returncode == 0
        assert cli('start','prior','--wait','5','--allow-proxy-risk').returncode == 0
        def finish_old(ext, child):
            path = root/('previews/prior.'+ext)
            if child:
                (root/('allow-'+ext)).touch()
                assert child.wait(timeout=6)==0
                if child.stdout: assert json.loads(child.stdout.read())['result']['content'][0]['type']=='image'
            else: shutil.copy(root/('fixture.'+ext), path)
            assert path.read_bytes()==(root/('fixture.'+ext)).read_bytes()
        finish_old('png', prior_png if legacy else None)
        assert json.loads(cli('status','prior','--json').stdout)['preview_path'] is None
        fresh = guided_shot('prior')
        assert fresh != root/'previews/prior.png'
        fresh_id = json.loads(cli('status','prior','--json').stdout)['preview_id']
        finish_old('jpg', prior_jpg if legacy else None)
        state = json.loads(cli('status','prior','--json').stdout)
        assert state['preview_id']==fresh_id and state['preview_path']==str(fresh)
        assert cli('delete','prior').returncode == 0
        # Start from pre-upgrade homes: no previous managed creation or marker.
        # The installed client creates and starts a real legacy registration.
        if legacy:
            for delete_bin, freeze_before_delete, damage in [(legacy,True,None),(bin_path,True,None),
                    (legacy,False,None),(legacy,False,'missing'),(legacy,False,'corrupt'),
                    (legacy,False,'cli-missing'),(legacy,False,'cli-race'),
                    (legacy,False,'cli-clean'),(legacy,False,'mcp-clean')]:
                root = pathlib.Path(tempfile.mkdtemp(dir=tmp))
                wired_env['CABIN_HOME'] = str(root)
                for item in ['fixture.png','fixture.jpg','config.json']:
                    shutil.copy(pathlib.Path(tmp)/item,root/item)
                def old(*args):
                    subprocess.run([legacy,*args],env=wired_env,timeout=9,check=True,stdout=subprocess.DEVNULL)
                def old_create():
                    old('create','demo','--base','test-gold')
                    old('start','demo','--wait','5','--allow-proxy-risk')
                old_create()
                assert not (root/'legacy-preview-instances.json').exists()
                (root/'allow-jpg').touch()
                capture = legacy_capture('jpg')
                assert capture.wait(timeout=6)==0
                assert json.loads(capture.stdout.read())['result']['content'][0]['type']=='image'
                if freeze_before_delete:
                    assert (root/'previews/demo.jpg').read_bytes()==(root/'fixture.jpg').read_bytes()
                    initial = json.loads(cli('status','demo','--json').stdout)
                    assert initial['preview_isolated'] and initial['preview_path'] is None and initial['preview_id'] is None
                    assert guided_shot('demo') == root/'previews/.managed-demo.png'
                    assert publication('screen',root/'previews/.managed-demo.png')
                (root/'allow-jpg').unlink(); (root/'legacy-jpg').unlink()
                late = [legacy_capture(ext) for ext in ['png','jpg']]
                wait_file('legacy-png'); wait_file('legacy-jpg')
                if delete_bin == legacy and freeze_before_delete: pending = delayed_capture()
                if damage=='cli-race':
                    # Hold initial status after reading the registry and before preview selection.
                    migration = subprocess.Popen([bin_path,'status','demo','--json'],
                        env={**wired_env,'DELAY_CHANGE':'get'},stdout=subprocess.PIPE)
                    wait_file('changing')
                if damage in ('missing','corrupt','mcp-clean'):
                    request = {'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'cabin_delete','arguments':{'name':'demo'}}}
                    reply = subprocess.check_output([legacy,'mcp'],env=wired_env,input=json.dumps(request)+'\n',text=True,timeout=9)
                    assert not json.loads(reply)['result'].get('isError')
                else:
                    subprocess.run([delete_bin,'rm' if damage=='cli-race' else 'delete','demo'],env=wired_env,timeout=9,check=True,stdout=subprocess.DEVNULL)
                if damage in ('cli-clean','mcp-clean'):
                    (root/'artifacts/demo').rmdir()
                old_create()
                if damage:
                    # Reproduce a one-second timestamp collision deterministically
                    # without skipping any actual legacy lifecycle operations.
                    registry = root/'registry.json'
                    data = json.loads(registry.read_bytes())
                    data['cabins']['demo']['created_at'] = int((root/'artifacts/demo').stat().st_birthtime)
                    registry.write_text(json.dumps(data))
                    journal = root/'logs/events.jsonl'
                    entries = journal.read_bytes().splitlines()
                    actions = [json.loads(line)['action'] for line in entries]
                    assert actions.count('create')==2
                    if damage.startswith('cli-'):
                        assert not set(actions).intersection({'delete','rm','cabin_delete'})
                        vm = pathlib.Path(wired_env['TART_HOME'])/'vms/cabin-demo'
                        assert (vm.stat().st_birthtime < (root/'artifacts/demo').stat().st_birthtime) == (damage=='cli-clean')
                    else: assert actions.index('create') < actions.index('cabin_delete')
                    first = actions.index('create')
                    if damage!='corrupt': entries.pop(first)
                    else: entries[first]=b'{"partial":'
                    journal.write_bytes(b'\n'.join(entries)+b'\n')
                assert not (root/'legacy-preview-instances.json').exists()
                if damage=='cli-race':
                    (root/'continue-change').touch()
                    result = json.loads(migration.communicate(timeout=7)[0])
                    assert migration.returncode==0 and result['preview_isolated'] and result['preview_path'] is None and result['preview_id'] is None
                if delete_bin == legacy and freeze_before_delete:
                    (root/'release').touch()
                    assert pending.wait(timeout=6) != 0
                def assert_empty_preview():
                    status = json.loads(cli('status','demo','--json').stdout)
                    assert status['running'] and status['preview_isolated'] and status['preview_path'] is None and status['preview_id'] is None
                assert_empty_preview()
                assert not (root/'legacy-preview-instances.json').exists()
                for ext,child in zip(['png','jpg'],late):
                    (root/('allow-'+ext)).touch()
                    assert child.wait(timeout=6)==0
                    if child.stdout: assert json.loads(child.stdout.read())['result']['content'][0]['type']=='image'
                    assert (root/('previews/demo.'+ext)).read_bytes() == (root/('fixture.'+ext)).read_bytes()
                    assert_empty_preview()
                assert guided_shot('demo') == root/'previews/.managed-demo.png'
                version = publication('screen',root/'previews/.managed-demo.png')
                for ext in ['jpg','png']:
                    shutil.copy(root/('fixture.'+ext),root/('previews/demo.'+ext))
                    assert publication('screen',root/'previews/.managed-demo.png') == version
                if damage: print('    ✅ 真实旧版删除 + 同秒重建，拒绝缺损创建历史：',damage)
                assert cli('delete','demo').returncode == 0
                if not freeze_before_delete: print('    ✅ REQ-033 真实旧删旧建 → 首次升级 → 前实例 PNG/JPEG 延迟完成，拒绝旧图且新图可恢复')
            print('    ✅ 升级前旧舱、收件箱清理、旧删旧建、新删旧建及跨代传输均不采信旧路径')
        assert cli('create','demo','--base','test-gold').returncode == 0
        assert cli('start','demo','--wait','5','--allow-proxy-risk').returncode == 0
        for action,args in [('clone',['create','parallel','--base','test-gold']),
                            ('clone',['snapshot','parallel','during-shot']),('delete',['delete','parallel'])]:
            process = subprocess.Popen([bin_path,*args],env={**wired_env,'DELAY_CHANGE':action},stdout=subprocess.DEVNULL)
            try:
                wait_file('changing')
                before_registry = (root/'registry.json').read_bytes()
                (root/'logs/demo.log').unlink()
                assert json.loads(cli('status','demo','--json').stdout)['preview_path'] is None
                shot = guided_shot('demo')
                assert before_registry == (root/'registry.json').read_bytes()
                version = publication('screen',shot)
            finally:
                (root/'continue-change').touch()
                assert process.wait(timeout=10)==0
                (root/'changing').unlink(); (root/'continue-change').unlink()
            status = json.loads(cli('status','demo','--json').stdout)
            assert status['preview_id']==version and status['preview_path']==str(shot)
            assert shot.read_bytes()==(root/'fixture.png').read_bytes()
            cabins = json.loads((root/'registry.json').read_bytes())['cabins']
            assert ('parallel' in cabins) == (args[0]!='delete') and 'prior' not in cabins
            if args[0]=='snapshot': assert cabins['parallel']['snapshots'][0]['tag']=='during-shot'
        assert cli('delete','demo').returncode == 0
        print('    ✅ 跨舱创建、快照、删除与手动截图并发，注册和版本均保留')
        print('    ✅ 同名重建后拒绝旧版 PNG/JPEG 延迟写回，当前 CLI/MCP 可正常发布：',legacy)
        print('    ✅ CLI PNG / MCP JPEG 实际传输入口互斥、最新图、别名隔离、父进程中断与同名重建通过')
    finally:
        listener.close()

print("    ✅ CLI 沙箱集成测试通过（blueprints/list/doctor/proxy-check/start拦截放行/snapshot保活/exec熔断与脱困/rollback清理）")
PY

echo "==> [8/9] MCP 全协议契约测试（协商 · Tools · Resources · Prompts · 错误码）"
bash "$ROOT/scripts/test-first-run.sh" "$BIN"
bash "$ROOT/scripts/test-ssh-trust.sh" "$BIN"
python3 "$ROOT/scripts/test_mcp_contract.py" "$BIN"

echo "==> [9/9] RTM 需求可追溯矩阵与质量棘轮校验"
python3 "$ROOT/scripts/check_acceptance_ratchet.py"

if [ "$RUN_LIVE" -eq 1 ]; then
  echo "==> [Tier 2] 实机计算舱通信与视觉验收门禁"
  if [ -z "$LIVE_CABIN" ]; then
    LIVE_CABIN="$(python3 - "$BIN" <<'PY'
import json, subprocess, sys
items = json.loads(subprocess.check_output([sys.argv[1], "list", "--json"], text=True))
running = [c["name"] for c in items if c.get("running")]
print(running[0] if running else "")
PY
)"
  fi
  if [ -z "$LIVE_CABIN" ]; then
    echo "    ⚠️ 当前没有运行中的计算舱，跳过 Tier 2 实机门禁（可先 cabin start <name>）"
  else
    echo "    目标运行计算舱：$LIVE_CABIN"
    bash "$ROOT/scripts/test-connection-live.sh" "$BIN" "$LIVE_CABIN"
    python3 "$ROOT/scripts/test_live_cabin.py" "$BIN" "$LIVE_CABIN"
  fi
fi

if [ "$RUN_UI" -eq 1 ]; then
  echo "==> [Tier 3] 桌面应用签名与 UI 冒烟门禁"
  bash "$ROOT/scripts/test-first-run-ui.sh"
  bash "$ROOT/scripts/test_ui_smoke.sh"
fi

echo "🎉 Cabin 验收门禁全部通过！"
