#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/.git/hooks/pre-push"
cat > "$HOOK" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
echo "🔒 Cabin pre-push 门禁自动校验中..."
"$ROOT/scripts/verify.sh"
EOF
chmod +x "$HOOK"
echo "✅ 已安装 Cabin Git pre-push 质量门禁：$HOOK"
