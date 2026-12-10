#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> [1/5] 静态红线检查（非测试 Rust 零 unwrap/expect/panic）"
python3 - <<'PY'
import pathlib, re, sys
bad = []
roots = [pathlib.Path("crates"), pathlib.Path("desktop/src-tauri/src")]
for r in roots:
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
if bad:
    print("❌ 发现非测试代码中的 unwrap/expect/panic：")
    print("\n".join(bad))
    sys.exit(1)
print("    ✅ 非测试代码零 unwrap/expect/panic")
PY

unset ALL_PROXY all_proxy || true

echo "==> [2/5] Rust Clippy（-D warnings 零容忍，含 Desktop UI）"
cargo clippy --workspace --all-targets -- -D warnings
(cd desktop/src-tauri && cargo clippy --all-targets -- -D warnings)

echo "==> [3/5] 前端类型检查与生产构建"
(cd desktop && npm run build >/dev/null)
echo "    ✅ desktop tsc + vite build 通过"

echo "==> [4/5] Rust 单元测试"
cargo test --workspace

echo "==> [5/5] 构建 Release 单二进制 & 验证 MCP stdio 协议握手"
cargo build --release --bin cabin
BIN="$ROOT/target/release/cabin"
ls -lh "$BIN"

RESP="$(printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  | "$BIN" mcp)"

python3 - "$RESP" <<'PY'
import json, sys
lines = [l for l in sys.argv[1].splitlines() if l.strip()]
assert len(lines) == 2, f"expected 2 JSON-RPC responses, got {len(lines)}"
r1 = json.loads(lines[0])
r2 = json.loads(lines[1])
assert r1["result"]["serverInfo"]["name"] == "cabin", r1
tools = [t["name"] for t in r2["result"]["tools"]]
assert "cabin_create" in tools and "cabin_start" in tools and "cabin_rollback" in tools and "cabin_check" in tools, tools
print(f"    ✅ MCP stdio 协议握手正常，暴露 {len(tools)} 个工具")
PY

echo "🎉 Cabin 全量质量门禁全部通过！"
