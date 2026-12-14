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
python3 - "$BIN" <<'PY'
import json, os, socket, stat, subprocess, sys, tempfile, threading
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
d = load(); vms = d["vms"]
if a[0] == "list":
    print(json.dumps([{{"Name": k, "Source": v["source"], "State": "running" if v["running"] else "stopped", "Running": v["running"], "Disk": v["disk"], "Size": v["size"]}} for k, v in sorted(vms.items())]))
elif a[0] == "get":
    v = vms[a[1]]
    print(json.dumps({{"CPU": v["cpu"], "Memory": v["memory"], "Disk": v["disk"], "Size": str(v["size"]), "State": "running" if v["running"] else "stopped", "Running": v["running"], "Display": "1440x900", "OS": "darwin"}}))
elif a[0] == "clone":
    vms[a[2]] = dict(vms[a[1]]); vms[a[2]]["running"] = False; save(d)
elif a[0] == "set":
    save(d)
elif a[0] == "run":
    vms[a[-1]]["running"] = True; save(d)
elif a[0] == "stop":
    vms[a[1]]["running"] = False; save(d)
elif a[0] == "delete":
    vms.pop(a[1], None); save(d)
elif a[0] == "rename":
    vms[a[2]] = vms.pop(a[1]); save(d)
elif a[0] == "ip":
    if vms.get(a[1], {{}}).get("running"): print("192.168.64.99"); sys.exit(0)
    sys.exit(1)
""")
    fake_ssh = os.path.join(fake_bin, "ssh")
    write_exec(fake_ssh, """#!/usr/bin/env python3
import sys
a = sys.argv[1:]
if ("-O" in a and "exit" in a) or ("-N" in a and "-R" in a): sys.exit(0)
cmd = a[-1] if a else ""
if "sw_vers -productVersion" in cmd:
    print("OS=15.4\\nGOOGLE=ok\\nVNC=ok\\nGIT=2.47.0\\nNODE=v22.0.0\\nRUST=1.85.0\\nPI=1.0.0\\nAUDIO_CTL=ok\\nBLACKHOLE=ok")
elif "nc -z -w 1 127.0.0.1" in cmd and "echo OK" in cmd:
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
        wired_env["PATH"] = f"{fake_bin}:{wired_env['PATH']}"
        wired_env["HTTPS_PROXY"] = f"http://127.0.0.1:{listener.port}"
        wired_env["HTTP_PROXY"] = f"http://127.0.0.1:{listener.port}"

        subprocess.run([bin_path, "create", "demo", "--base", "test-gold"], env=wired_env, check=True, stdout=subprocess.DEVNULL)

        # 1. 启动前默认拦截活跃本地回环代理
        blocked_start = subprocess.run([bin_path, "start", "demo", "--wait", "5"], env=wired_env, capture_output=True, text=True)
        assert blocked_start.returncode != 0 and "宿主机代理保护阻止启动" in blocked_start.stderr, blocked_start.stderr
        st0 = json.loads(subprocess.check_output([bin_path, "status", "demo", "--json"], env=wired_env, text=True))
        assert st0["running"] is False, st0

        # 2. --allow-proxy-risk 放行并落盘基线
        subprocess.run([bin_path, "start", "demo", "--wait", "5", "--allow-proxy-risk"], env=wired_env, check=True, stdout=subprocess.DEVNULL)
        st1 = json.loads(subprocess.check_output([bin_path, "status", "demo", "--json"], env=wired_env, text=True))
        assert st1["running"] is True, st1
        guard_file = os.path.join(tmp, "logs", "demo-proxy-guard.json")
        assert os.path.exists(guard_file), "missing persisted proxy baseline"

        # 3. 活跃代理下运行中计算舱 snapshot 不得被误拦、不得丢失 running 状态
        subprocess.run([bin_path, "snapshot", "demo", "pre-e2e"], env=wired_env, check=True, stdout=subprocess.DEVNULL)
        st2 = json.loads(subprocess.check_output([bin_path, "status", "demo", "--json"], env=wired_env, text=True))
        assert st2["running"] is True and any(s["tag"] == "pre-e2e" for s in st2["snapshots"]), st2

        # 4. 模拟运行期代理变化/中断：exec 熔断且给出脱困指令，但只读 check 仍可用并报告 warn
        with open(guard_file, "w", encoding="utf-8") as f:
            json.dump({"cabin": "demo", "recorded_at": 1, "had_active_proxy": True, "proxy": {"host": "127.0.0.1", "port": 1}, "system_proxy_enabled": True, "detected_clients": ["FlClashCore"]}, f)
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

        # 7. rollback 停机并清理旧代理基线
        subprocess.run([bin_path, "rollback", "demo", "pre-e2e"], env=wired_env, check=True, stdout=subprocess.DEVNULL)
        assert not os.path.exists(guard_file), "rollback must clear proxy baseline"
    finally:
        listener.close()

print("    ✅ CLI 沙箱集成测试通过（blueprints/list/doctor/proxy-check/start拦截放行/snapshot保活/exec熔断与脱困/rollback清理）")
PY

echo "==> [8/9] MCP 全协议契约测试（协商 · Tools · Resources · Prompts · 错误码）"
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
    python3 "$ROOT/scripts/test_live_cabin.py" "$BIN" "$LIVE_CABIN"
  fi
fi

if [ "$RUN_UI" -eq 1 ]; then
  echo "==> [Tier 3] 桌面应用签名与 UI 冒烟门禁"
  bash "$ROOT/scripts/test_ui_smoke.sh"
fi

echo "🎉 Cabin 验收门禁全部通过！"
