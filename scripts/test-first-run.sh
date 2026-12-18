#!/bin/bash
# Exercise the shipping CLI with a new home. Never resolve a host VM or a host identity.
set -euo pipefail
cli=${1:?absolute path to cabin}
root=$(mktemp -d /tmp/cabin-first.XXXXXX)
trap 'rm -rf "$root"' EXIT
jq=$(command -v jq)
export HOME="$root" CABIN_HOME="$root/profile" TART_HOME="$root/store" PATH="$root/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p "$HOME/.local/bin" "$HOME/.ssh" "$CABIN_HOME"
ln -s "$cli" "$HOME/.local/bin/cabin"
touch "$HOME/.ssh/chatfly_e2e_ed25519" "$HOME/.ssh/id_ed25519"
engine="$HOME/.local/bin/fixture-tart"
printf '{"tart_bin":"%s"}\n' "$engine" >"$CABIN_HOME/config.json"
cabin doctor --json > "$root/before"
"$jq" -e '(.checks|length)>=9 and any(.checks[];.id=="tart" and .status=="error" and .hint!=null) and any(.checks[];.id=="base_images" and .status=="warn" and .hint==null)' "$root/before" >/dev/null
if cabin list --json >/dev/null 2>&1; then exit 1; fi
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"cabin_doctor","arguments":{}}}' | cabin mcp | "$jq" -e '.result.content[0].text|fromjson|any(.checks[];.id=="tart" and .status=="error")' >/dev/null
# skillUpgrade: malformed flags and help must never fan out to all clients.
fly="$HOME/.flyagent/skills/cabin"
mkdir -p "$fly"
printf 'old' > "$fly/SKILL.md"
printf '{}' > "$fly/mcp.json"
cabin skill install --help >/dev/null
if cabin skill install --dir >/dev/null 2>&1 || cabin skill install --typo >/dev/null 2>&1; then exit 1; fi
test ! -e "$HOME/.agents/skills/cabin/SKILL.md"
cabin skill install --json | "$jq" -e 'any(.[];.id=="flyagent-skills" and .up_to_date)' >/dev/null
cabin skill show | cmp - "$fly/SKILL.md"
test "$(<"$fly/mcp.json")" = '{}'
# preserveGuides: host initialization must not act as an explicit skill update.
for guide in "$HOME/.agents/skills/cabin/SKILL.md" "$HOME/.pi/agent/skills/cabin/SKILL.md"; do
  printf 'my custom instructions\n' > "$guide"
done
cabin setup --json | "$jq" -e '.ok' >/dev/null
for guide in "$HOME/.agents/skills/cabin/SKILL.md" "$HOME/.pi/agent/skills/cabin/SKILL.md"; do
  grep -Fx 'my custom instructions' "$guide" >/dev/null || { echo '❌ setup 覆盖了自定义指南'; exit 1; }
done
key="$CABIN_HOME/id_ed25519"
test -s "$key" && test -s "$key.pub" || exit 1
sha=$(shasum -a256 "$key")
cabin setup --json >/dev/null
test "$sha" = "$(shasum -a256 "$key")"
printf '%s\n' '#!/bin/sh' 'case "$1" in' '--version) echo 2.43.0;;' 'list) test ! -e "$HOME/broken" || exit 1; echo "[]";;' '*) exit 1;;' 'esac' > "$engine"
chmod +x "$engine"
touch "$HOME/broken"
cabin doctor --json | "$jq" -e 'any(.checks[];.id=="base_images" and .status=="error" and (.detail|contains("无法读取")))' >/dev/null
rm "$HOME/broken"
cabin doctor --json | "$jq" -e --arg key "$key" 'any(.checks[];.id=="ssh_key" and .status=="ok" and .detail==$key) and any(.checks[];.id=="base_images" and (.hint|startswith("tart pull ")))' >/dev/null
cabin blueprints --json | "$jq" -e --arg key "$key" 'length>=2 and all(.[];.default_ssh_key==$key)' >/dev/null
cp "$key" "$HOME/explicit"
printf '{"tart_bin":"%s","default_ssh_key":"%s"}\n' "$engine" "$HOME/explicit" > "$CABIN_HOME/config.json"
cabin setup --json | "$jq" -e --arg key "$HOME/explicit" 'any(.steps[];.id=="ssh_key" and .ok and (.detail|contains($key)))' >/dev/null
cabin blueprints --json | "$jq" -e --arg key "$HOME/explicit" 'all(.[];.default_ssh_key==$key)' >/dev/null
rm "$HOME/explicit"
if cabin setup --json > "$root/missing"; then exit 1; fi
"$jq" -e 'any(.steps[];.id=="ssh_key" and (.ok|not))' "$root/missing" >/dev/null
test ! -e "$HOME/explicit"
echo '    ✅ firstRun：运行环境缺失与恢复、镜像检查失败、独立密钥、显式配置及 MCP 诊断通过'
