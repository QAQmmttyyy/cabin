<img src="desktop/src/cabin-icon.png" width="52" height="52" alt="Cabin icon" />

# Cabin

**Let an AI agent work on a separate Mac while you keep using yours.** [简体中文](README.md) · English

[Download Cabin 0.2.1](https://github.com/QAQmmttyyy/cabin/releases/download/v0.2.1/Cabin-0.2.1-macos-arm64.dmg) · [SHA-256 checksums](https://github.com/QAQmmttyyy/cabin/releases/download/v0.2.1/SHA256SUMS.txt) · [Release notes](https://github.com/QAQmmttyyy/cabin/releases/latest)

**Apple Silicon · macOS 13+ · Apple notarized**. One disk image includes the window runtime and CLI. To run a cabin you also need the full [Tart](https://tart.run/) management tool and a macOS image. The setup walkthrough helps you prepare both.

Each project gets its own macOS virtual machine. By default the agent can build, drive the GUI and test audio without using your keyboard, mouse, screen, speakers or clipboard. Click **接管** (Take over) when you need the desktop. **On detachable instances, closing the window leaves the guest running.** Use Stop to shut it down.

<img src="docs/assets/cabin-workspace.png" alt="Example workspace with takeover, recent activity, inbox and next-boot sharing controls" />

## From installation to your first command

1. Drag `Cabin.app` to Applications and launch it there. Follow the environment checks and prepare a dedicated key. Use an existing Homebrew installation to install Tart or follow the [Tart instructions](https://tart.run/) and check again. Review the estimated image size and free space. Installation and download require confirmation and can be cancelled; dependencies and cached files may remain.
2. Choose a test image without personal data. Create and start a cabin, then click **接管**. If prompted for a launch mode, choose the windowed option and start with takeover. This requires **neither Screen Sharing nor microphone or clipboard access**.
3. If login is not yet authorized, enable Remote Login for the target account in the guest under System Settings → General → Sharing. Get the full public key from Overview → 查看登录公钥. You can transfer it as plain text through the inbox. Check the file in `/Volumes/My Shared Files/inbox` against the original. **Append only the public key** to the guest account’s `~/.ssh/authorized_keys`. Never transfer private keys or overwrite existing access.
4. In Overview, click **验证登录** (Verify login), then run `sw_vers` in Terminal. Verification runs `id -un` over a fresh SSH connection. It does not grant access or test internet connectivity. See [installation notes](docs/INSTALL.txt).

## Upgrading and installing the CLI

- From 0.2.0, wait for tasks to finish, quit the old manager and replace the app. Keep `~/.cabin`, images and existing cabins. Running instances keep their original runtime.
- In **Agent 与 MCP**, install or sync the CLI. Only `~/.local/bin/cabin` is managed. Cabin refuses symlinks, alternate installations and unverified files. It does not edit your shell configuration. If needed, run `export PATH="$HOME/.local/bin:$PATH"`.
- Check Version compares local signed builds. Sync keeps one prior CLI at `~/.local/bin/.cabin-previous`. Reverting the CLI does not roll back the app or guests. **Reconnect Cabin MCP in each client after tasks finish**, then check again. A successful new handshake does not update existing connections. Only processes started directly from that absolute path are detected.
- Host Environment → Check for Updates checks stable GitHub releases and can open the release page. It does not install updates automatically.

## Using the CLI

`cabin doctor` works even without Tart. `inventory_available: false` means guest state is unknown, not that all guests stopped. `cabin setup` prepares directories, a dedicated key and missing guides. It does not install dependencies, download images or authorize login. New cabins prefer `--ssh-key`, then `default_ssh_key`, then Cabin’s dedicated key, not personal defaults.

This example assumes a trusted test image with SSH access. Specify the actual base name and login account for your guest. Skip creation for existing cabins. Run one step at a time and check the result.

```bash
cabin doctor
cabin setup
cabin create my-app-dev --base my-test-base --blueprint macos-gui-audio --cpu 2 --memory 4096
cabin start my-app-dev
cabin login-check my-app-dev --json
cabin exec my-app-dev -- sw_vers
```

- Take over with `cabin open my-app-dev`. From stopped, `cabin start my-app-dev --native` displays a window immediately. `cabin open my-app-dev --vnc` explicitly opens macOS Screen Sharing instead.
- If `pi` is installed and configured in the guest and the project exists, run `cabin dispatch my-app-dev "Run tests and summarize failures" --workdir /Users/admin/project`. The default agent command is `pi -p`.
- Place files in `/Volumes/My Shared Files/inbox` in the guest, or run `cabin pull my-app-dev /Users/admin/project/dist/App.dmg`. Find them in `~/.cabin/artifacts/my-app-dev/` on the host. Substitute **absolute guest paths**; the host shell expands `~` before Cabin sees it.

### Snapshots and rollback interrupt work

Save work and wait for tasks to finish. A snapshot briefly stops a running VM and attempts to restart it. **Processes do not resume.** If the proxy preflight fails, Cabin does not stop the guest for a snapshot. Replacing a tag verifies the new copy and saves the record before removing the old copy.

```bash
cabin snapshot my-app-dev before-refactor
cabin status my-app-dev --json
```

**Roll back only if you intend to discard disk changes since the snapshot.** Export needed files first. Rollback preserves the snapshot and leaves the guest stopped. If recovery reports an original disk with `.before-` in its name, inspect the disks first. Do not delete it or recreate the cabin.

```bash
cabin rollback my-app-dev before-refactor
# Only after successful rollback, when you need the guest again:
cabin start my-app-dev
cabin login-check my-app-dev --json
```

### Windows, sharing and previews

- Check `cabin status my-app-dev --json`. Only `detachable: true` means closing the window, ⌘W or ⌘Q leaves this guest running. `window_runtime` describes the next boot. Minimize legacy windows; closing may stop the guest. Legacy headless guests cannot change modes while running. `running_mode: null` means stopped or unknown, not proof of isolation.
- Desktop sharing settings apply on the next boot, not immediately. Save work before Restart and Apply. With `start --native`, `--share-audio` (speakers and microphone) and `--share-clipboard` (bidirectional, requires Guest Agent) apply to that boot only. Screen Sharing has its own clipboard controls.
- Read-only live view and `--vnc` require Screen Sharing in the guest. Cabin does not enable Remote Management. Leaving the workspace, closing the manager window or changing instances disconnects live view without stopping the VM. Status omits passwords, but **`~/.cabin/registry.json` may contain plaintext credentials. Do not share it or reuse personal passwords.**
- No screenshots are taken automatically. Without a preview, the workspace shows recent activity and up to three recent inbox items, not inferred task progress. Use the screenshot button, `cabin screen my-app-dev --json` or `cabin_screenshot` explicitly. The guest may ask for screen recording access. Read the returned `preview_path`, not a guessed cache path. Old clients cannot update the preview. After upgrading, request a fresh capture. `--out` accepts a regular file or an existing directory (`cabin_preview.png`); avoid configuration, images and managed directories.

| Guest terminal: working directory, timing and exit codes | Agent setup: new handshake and stale process notice |
| --- | --- |
| <img src="docs/assets/cabin-terminal.png" alt="Terminal showing successful and failed commands" /> | <img src="docs/assets/cabin-agent-mcp.png" alt="MCP handshake and client configuration" /> |

Screenshots use example data. Click to enlarge.

### Capacity, networking and identity

- The default limit is one active VM below 32 GB of host memory, two otherwise. All running VMs count. Use `--switch` only with permission to interrupt the sole managed guest at a quota of one, after verifying its process and disk lock.
- With no proxy or a reachable endpoint, startup proceeds. Two failed retries prompt for confirmation. A changed or unreachable baseline pauses new commands and dispatches without stopping the VM. A reachable port does not prove internet access. Guest proxy settings are not sent until the tunnel is confirmed.
- SSH uses trust on first use. A credential-free handshake records the host key in `~/.cabin/known_hosts/<name>` before strict verification. Changing IP, stopping and rolling back preserve trust; deleting the cabin removes the record. On mismatch, stop connecting. Use a trusted guest console and `ssh-keygen -lf` to compare `/etc/ssh/ssh_host_*_key.pub` fingerprints with the saved record. Do not delete it or bypass verification. Use `cabin exec my-app-dev -A -- git pull` or `forward_agent: true` only with explicit permission. Dispatch does not automatically forward SSH Agent.

## Connecting an AI agent (MCP)

Test the connection in Agent & MCP. Configure Claude Code, Cursor, Claude Desktop or Codex without replacing unrelated entries. For manual setup, copy the absolute path shown in the app or replace `demo` below. `cabin skill show` prints the bundled guide. Back up customized guides before running `cabin skill install`: it updates existing guides, including FlyAgent’s, without editing FlyAgent’s `mcp.json`.

```json
{
  "mcpServers": {
    "cabin": { "command": "/Users/demo/.local/bin/cabin", "args": ["mcp"] }
  }
}
```

Set `user_requested: true` for `cabin_open` only when requested by the user. For `cabin_exec` and `cabin_dispatch`, check `exit_code`: only `0` means success. `cabin_exec` accepts `cwd` and `timeout_secs` to bound the wait. `cabin_dispatch` uses `workdir`. Exit `124` does not mean the remote process stopped; do not replay automatically. Activity entries omit commands, prompts and output. Reading older entries hides command and prompt text without rewriting historical files.

<details>
<summary>17 MCP tools, resources, workflows and CLI reference</summary>

| Category | MCP tools |
| --- | --- |
| Lifecycle | `cabin_doctor`, `cabin_list`, `cabin_create`, `cabin_start`, `cabin_open`, `cabin_stop`, `cabin_delete` |
| Execution and vision | `cabin_exec`, `cabin_dispatch`, `cabin_screenshot` (JPEG) |
| Snapshots and files | `cabin_snapshot`, `cabin_rollback`, `cabin_push`, `cabin_pull` |
| Network, health and audit | `cabin_check`, `cabin_net_sync`, `cabin_events` |

- Base resources: `cabin://cabins`, `cabin://blueprints`, `cabin://events`. Each listed cabin adds a status resource. Templates: `cabin://cabin/{name}/status`, `cabin://cabin/{name}/health`.
- Workflows: `isolated-dev-workflow`, `gui-e2e-verify`. Confirm downtime first and get separate permission before rolling back.
- CLI: `setup`, `skill`, `doctor`, `blueprints`, `proxy-check`, `list`, `status`, `login-check`, `create`, `start`, `stop`, `delete`, `exec`, `dispatch`, `push`, `pull`, `screen`, `open`, `snapshot`, `rollback`, `check`, `net-sync`, `mcp`.

</details>

## Building and testing

End users do not need Rust or Node.js. Developers need Rust, Node.js and Tauri 2. Building the desktop app alone does not bundle signed release helpers. See [runtime build](runtime/tart/README.md) and [release packaging](docs/ACCEPTANCE.md).

```bash
cargo install --locked --path crates/cabin-cli
(cd desktop && npm ci && npm run tauri build -- --bundles app -- --locked)
./scripts/verify.sh
```

Compatibility checks build the old CLI/MCP from `d9a3412`. For shallow clones without that commit, set `CABIN_LEGACY_BIN` to an older executable. See [architecture](docs/ARCHITECTURE.md) and [acceptance matrix](docs/ACCEPTANCE-MATRIX.md).

## License

Cabin’s original code is [MIT licensed](LICENSE). Tart 2.43.0 and derivative portions in the bundled runtime remain under [FSL-1.1-ALv2](runtime/tart/LICENSE), not MIT. Retain license terms and copyright notices when redistributing, and observe the restriction on commercial competing uses as defined in that license. See [runtime notes](runtime/tart/README.md).
