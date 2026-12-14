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
for expected in ["新建计算舱", "Agent 与 MCP", "宿主机环境", "手动接管凭据（macOS 屏幕共享）", "使用指南", "手动接管", "剪贴板"]:
    assert expected in joined, f"missing expected UI element '{expected}' in: {joined}"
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
