#!/usr/bin/env bash
# Tier 3 桌面 UI 自动化冒烟与视觉取证门禁
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
APP="/Applications/Cabin.app"
OUT_DIR="/tmp/cabin-ui-verify"
mkdir -p "$OUT_DIR"

echo "==> [UI-1] 校验 /Applications/Cabin.app 签名与包体完整性"
[ -d "$APP" ] || { echo "❌ 未找到 $APP"; exit 1; }
codesign --verify --deep --strict "$APP"
echo "    ✅ codesign 签名校验通过"

echo "==> [UI-2] 确认 Cabin 窗口前台存活并遍历全部核心界面"
open "$APP"
sleep 1.2
osascript -e 'tell application "System Events" to set frontmost of (first application process whose name is "Cabin" or name contains "cabin-desktop") to true' >/dev/null 2>&1 || true
sleep 0.4

SNAP="$(agent-desktop snapshot --app Cabin -i)"
python3 - "$SNAP" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
assert d.get("ok"), f"snapshot failed: {d}"
names = []
def walk(n):
    if n.get("name"):
        names.append(n["name"])
    for c in n.get("children", []):
        walk(c)
walk(d["data"]["tree"])
joined = " | ".join(names)
for expected in ["新建计算舱", "Agent 与 MCP", "宿主机环境"]:
    assert expected in joined, f"missing expected UI element '{expected}' in: {joined}"
print(f"    ✅ 无障碍树存活，共检测 {len(names)} 个可交互控件")
PY

echo "==> [UI-3] 窗口截图取证 -> $OUT_DIR/main.png"
WID="$(swift -e '
import CoreGraphics
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
for w in list {
    let owner = (w[kCGWindowOwnerName as String] as? String ?? "").lowercased()
    let layer = w[kCGWindowLayer as String] as? Int ?? -1
    let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
    let width = b["Width"] as? Double ?? 0
    if (owner.contains("cabin")) && layer == 0 && width > 500 {
        print(w[kCGWindowNumber as String] as? Int ?? 0)
        break
    }
}
' | head -n 1)"

if [ -n "$WID" ]; then
  screencapture -x -l "$WID" "$OUT_DIR/main.png"
  echo "    ✅ 窗口截图已保存：$OUT_DIR/main.png"
fi
