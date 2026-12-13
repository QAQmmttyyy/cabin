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

echo "==> [1/7] 静态红线检查（零 unwrap/expect/panic · 零原生 confirm · 零内部文案残留）"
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

echo "==> [2/7] Rust Clippy（-D warnings 零容忍，含 Desktop UI）"
cargo clippy --workspace --all-targets -- -D warnings
(cd desktop/src-tauri && cargo clippy --all-targets -- -D warnings)

echo "==> [3/7] Rust 单元与契约测试"
cargo test --workspace

echo "==> [4/7] 前端逻辑单测 · TS 类型检查 · 生产构建 · Storybook 全状态构建"
(cd desktop && npm test)
(cd desktop && npm run build >/dev/null)
(cd desktop && npm run build-storybook -- --quiet >/dev/null)
echo "    ✅ 前端单测、Vite 生产构建与 Storybook 全状态编译全部通过"

echo "==> [5/7] 构建 Release 单二进制"
cargo build --release --bin cabin
BIN="$ROOT/target/release/cabin"
ls -lh "$BIN"

echo "==> [6/7] CLI 沙箱端到端集成测试（独立 CABIN_HOME，零污染本机）"
python3 - "$BIN" <<'PY'
import json, os, subprocess, sys, tempfile
bin_path = sys.argv[1]
with tempfile.TemporaryDirectory(prefix="cabin-cli-e2e-") as tmp:
    env = os.environ.copy()
    env["CABIN_HOME"] = tmp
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
print("    ✅ CLI 沙箱集成测试通过（blueprints/list/doctor/proxy-check/错误码）")
PY

echo "==> [7/7] MCP 全协议契约测试（协商 · Tools · Resources · Prompts · 错误码）"
python3 "$ROOT/scripts/test_mcp_contract.py" "$BIN"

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
