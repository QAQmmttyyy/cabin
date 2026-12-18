<p align="left">
  <img src="desktop/src/cabin-icon.png" width="52" height="52" alt="Cabin icon" />
</p>

# Cabin

**Hardware-isolated macOS compute cabins for AI agents.**

[简体中文](README.md) · English

`Apple Silicon` · `macOS 13+` · `Apple Virtualization.framework (via Tart)` · `Rust + Tauri v2`

Cabin gives each project its own headless macOS virtual machine—with separate screen, keyboard, mouse, audio, and clipboard—so AI agents can build apps, run GUI/audio E2E tests, and capture screenshots without touching your host session.

<p>
  <img src="docs/assets/cabin-workspace.png" alt="Cabin Desktop workspace showing live VM preview, hardware isolation policy, and Screen Sharing credentials" />
</p>

## Design & Boundaries

- **Four-way hardware isolation by default**: Cabins boot headless with audio and clipboard disabled (`--no-graphics`, `--no-audio`, `--no-clipboard`). GUI clicks and audio playback inside a cabin never hijack host focus, cursor, or speakers.
- **Agent execution, human supervision**: Agents drive cabins through the `cabin` CLI, standard stdio MCP (`cabin mcp`), or `SKILL.md`. The `Cabin.app` desktop console is for live monitoring, audit review, native Tart windows or explicit macOS Screen Sharing (`vnc://`), and collecting artifacts from `~/.cabin/artifacts/<name>/` (mounted in-guest at `/Volumes/My Shared Files/inbox`).
- **APFS CoW snapshots & host quota guard**: Create and restore snapshots in seconds before risky changes (`cabin snapshot` / `cabin rollback`). Host active-VM quotas default to `1` on 16 GB Macs and `2` on 32 GB+ Macs, but `--switch` only works at a quota of one with a single managed guest and verified process and disk lock. Multiple or external VMs require a separate decision.
- **Proxy checks**: Start directly with no proxy or a reachable proxy, including loopback. Two failed retries prompt for confirmation. If a previously reachable endpoint changes or becomes unreachable, new exec/dispatch operations pause without stopping the VM. Guest internet access is checked separately.

## Desktop Console

| Built-in SSH Terminal (`cd` state, timing, exit code) | Agent, MCP & Skill Integration (live stdio handshake) |
| --- | --- |
| <img src="docs/assets/cabin-terminal.png" alt="Built-in multiplexed SSH terminal inside Cabin Desktop" /> | <img src="docs/assets/cabin-agent-mcp.png" alt="Agent, MCP handshake probe, and client auto-configuration view" /> |

- **Workspace tabs**: Overview, Activity Log (unified `MCP / CLI / Desktop / Supervisor` event stream), Snapshots, Guest Health (`cabin check`), and Terminal.
- **Agent & MCP**: Tests live stdio MCP handshakes (`2025-03-26`), writes config atomically for Claude Code, Cursor, Claude Desktop, and Codex without clobbering existing entries, and distributes `SKILL.md`.
- **Host Environment**: Displays `cabin doctor` diagnostics, memory/disk quotas, and proxy guard status.

## Requirements & Build

[Download the Apple Silicon disk image](https://github.com/QAQmmttyyy/cabin/releases/latest). Drag `Cabin.app` to Applications. In packages with a signed helper, use **Agent & MCP** to install, sync or roll back `~/.local/bin/cabin`. No administrator privileges, shell edits or network downloads are required. Add `~/.local/bin` to your shell's `PATH` if needed.

The check compares local signed builds, not online releases. It preserves one prior CLI at `~/.local/bin/.cabin-previous` and refuses symlinks, alternate installations and unverified binaries. Rollback affects only the CLI. Only direct `cabin mcp` processes started via this absolute path are checked. Reconnect clients after active tasks finish; a successful new handshake does not refresh existing connections. `cabin setup` preserves existing guides; back up custom guides before explicitly running `cabin skill install`.

For older packages without the helper (including 0.2.0), run the following with the disk image mounted:

```bash
mkdir -p "$HOME/.local/bin"
install -m 755 /Volumes/Cabin/cabin "$HOME/.local/bin/cabin"
export PATH="$HOME/.local/bin:$PATH"
cabin --version
```

Install Tart separately and prepare an SSH-enabled macOS base image. Neither a VM nor the [optional window runtime](runtime/tart/README.md) is bundled. With a standard Tart window, minimize instead of closing to keep work running. Upgrade both binaries and reconnect MCP clients.

Build prerequisites: Apple Silicon Mac (macOS 13+), [Tart](https://tart.run/) (`brew install cirruslabs/cli/tart`), Rust toolchain, and a local macOS base VM image in Tart. Node.js 20+ is required to build `Cabin.app`.

```bash
# Install the Rust CLI (`cabin`)
cargo install --locked --path crates/cabin-cli

# Optional: build the macOS desktop app (`Cabin.app`)
cd desktop && npm ci && npm run tauri build -- --bundles app -- --locked
```

For on-demand takeover, install the [independent window runtime](runtime/tart/README.md). With `detachable:true`, closing the VM window leaves the guest running. `window_runtime` describes the next boot only. On legacy runners, minimize instead of closing and use explicit `--vnc` for headless guests.

## License

Cabin’s original code is [MIT licensed](LICENSE). Third-party code retains its own terms. The standard disk image does not include Tart, the enhanced runtime or a macOS image. Tart 2.43.0 and derivative portions of the optional runtime remain under [FSL-1.1-ALv2](runtime/tart/LICENSE), not MIT. Non-commercial redistribution is permitted with a copy of or link to the terms and all copyright notices retained. The restriction concerns commercial competing uses as defined in that license. See the [runtime notes](runtime/tart/README.md).

## Quick Start

From 0.2.1 the desktop walkthrough can install Tart via an existing Homebrew and show estimated Cirrus Labs image size and available space. Installation and download require confirmation and can be cancelled; installed dependencies and cached data may remain. The download does not auto-prune, boot or grant access. Host Environment can check the official GitHub stable release and open a newer release page, not install updates automatically.

Run `cabin doctor` even if Tart is missing. `inventory_available: false` means VM state is unknown, not that all guests stopped. `cabin setup` prepares local files only. It does not download a guest or grant login access. New cabins use an explicit `--ssh-key`, the configured `default_ssh_key`, or Cabin’s own key, in that order. Existing cabin records keep their selected keys.

Use the overview to inspect the cabin’s actual public key. After boot, verify login in the overview or run `cabin login-check <name> --json`. It runs `id -un` over a fresh SSH connection to check the account, without granting access or testing internet connectivity.

Enable Remote Login in the base image. For a Cabin-generated key, append only the contents of `~/.cabin/id_ed25519.pub` to `~/.ssh/authorized_keys` for the guest login account (default `admin`). Never transfer the private key. Ordinary status, list and MCP responses omit the screen sharing password. Use explicit reveal/copy in the desktop overview. Read-only live view and `cabin open <name> --vnc` require Screen Sharing to be enabled in the guest. Cabin does not enable Remote Management or grant permissions on your behalf. Leaving the workspace, replacing the instance or closing the window disconnects the live view without stopping the VM. Reconnect MCP clients after upgrading. `cabin skill install` also updates existing FlyAgent Cabin guides without touching `mcp.json`. Back up any customized guides first.

**SSH host identity** uses trust on first use. A credential-free handshake records the host key in `~/.cabin/known_hosts/<name>` before strict verification. A change of IP, a stop, or a rollback does not reset trust. Deleting a cabin removes its record. On a mismatch, use a trusted guest console to compare `/etc/ssh/ssh_host_*_key.pub` with the saved fingerprint (`ssh-keygen -lf`). Only after independently verifying a deliberate rotation, replace the record with `cabin <key type> <public key data>` (mode `600`) and recheck. Do not simply delete it. Only explicit `exec -A` or `cabin_exec` with `forward_agent: true` forwards an agent. Dispatch no longer does. Records without a login key now use the configured or Cabin-specific key, not personal defaults.

When there is no preview, the workspace emphasizes recent activity and the three most recently modified top-level inbox items. It skips hidden items and symbolic links, does not open files, and never infers task progress from activity. Use the activity log for details or request a screenshot explicitly.

```bash
# 1. Initialize ~/.cabin, Ed25519 SSH key, and install SKILL.md
cabin setup

# 2. Check Tart, host memory quota, disk space, and local base images
cabin doctor

# 3. Create an isolated cabin (APFS clone; scene blueprints: macos-gui-audio | macos-dev)
cabin create my-app-dev --blueprint macos-gui-audio --cpu 2 --memory 4096

# 4. Boot silently in the background (only use --switch with permission to stop the sole managed guest)
cabin start my-app-dev

# 5. Run commands or dispatch an in-cabin agent
cabin exec my-app-dev -- uname -a
cabin dispatch my-app-dev "Run the test suite and summarize failures" --workdir ~/project

# 6. Snapshot before risky edits, roll back if needed
cabin snapshot my-app-dev before-refactor
cabin rollback my-app-dev before-refactor

# 7. Capture once, or explicitly opt into Screen Sharing for a headless VM
cabin screen my-app-dev
cabin open my-app-dev --vnc

# Alternative to step 4, from stopped: native window, audio & clipboard isolated
# cabin start my-app-dev --native
# cabin open my-app-dev    # open or focus; never starts VNC or restarts a running VM
# Optional boot-only flags with --native: --share-audio (input AND output),
# --share-clipboard (bidirectional, requires Guest Agent). Save work before stopping.

# 8. Pull build artifacts to ~/.cabin/artifacts/<name>/
cabin pull my-app-dev ~/project/dist/App.dmg
```

## MCP Integration

Check `exit_code` on `cabin_exec` and `cabin_dispatch`; only zero means success. `timeout_secs` bounds the wait for a command. A timeout returns `124` and does not guarantee that the guest process exited. Check its outcome before retrying. New activity entries for execution and dispatch omit command text, prompts and output. Reading older records hides legacy command and prompt bodies without rewriting historical files.

Cabin embeds a standard JSON-RPC 2.0 stdio MCP server (`cabin mcp`) with 17 tools, `cabin://` live resources, and 2 workflow prompts. Add it to any MCP-compatible client (or auto-configure it from `Cabin.app` → **Agent & MCP**):

```json
{
  "mcpServers": {
    "cabin": {
      "command": "cabin",
      "args": ["mcp"]
    }
  }
}
```

<details>
<summary>MCP Tools, Resources, Prompts &amp; CLI Subcommands</summary>

### MCP Tools (17)

| Category | Tools |
| --- | --- |
| Lifecycle | `cabin_doctor`, `cabin_list`, `cabin_create`, `cabin_start`, `cabin_open` (user request only), `cabin_stop`, `cabin_delete` |
| Execution & Vision | `cabin_exec`, `cabin_dispatch`, `cabin_screenshot` (returns `image/jpeg` base64) |
| Snapshots & Files | `cabin_snapshot`, `cabin_rollback`, `cabin_push`, `cabin_pull` |
| Network, Health & Audit | `cabin_check`, `cabin_net_sync`, `cabin_events` |

### MCP Resources & Prompts

- **Resources**: `cabin://cabins`, `cabin://blueprints`, `cabin://events`, `cabin://cabin/{name}/status`, `cabin://cabin/{name}/health`
- **Prompts**: `isolated-dev-workflow`, `gui-e2e-verify`

### CLI Subcommands (`cabin [--json] <subcommand>`)

- **Setup & Host**: `setup`, `skill <show|install>`, `doctor`, `blueprints`, `proxy-check`
- **Cabins**: `list`, `status`, `create`, `start`, `stop`, `delete`
- **Execution & Files**: `exec`, `dispatch`, `push`, `pull`, `screen`, `open`
- **Safety & Network**: `snapshot`, `rollback`, `check`, `net-sync`, `mcp`

</details>

## Development & Verification

```bash
# Run Tier 1 gates (Clippy, Rust tests, Node UI tests, Storybook DOM geometry audit, CLI & MCP contract tests)
./scripts/verify.sh
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/ACCEPTANCE-MATRIX.md](docs/ACCEPTANCE-MATRIX.md) for internal architecture and acceptance gates.
