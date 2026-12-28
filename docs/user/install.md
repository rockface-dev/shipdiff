# Install Ship Different

Ship Different runs coding agents on your computer (or server) and lets you control them from the desktop app or, on another computer or a phone, the web app. Install Ship Different on the machine where your agents will run first.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch Ship Different first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Command line

Install the `shipdiff` command to `~/.local/bin`:

```bash
# macOS (Apple chip) / Linux (x64)
curl -fsSL https://github.com/rockface-dev/shipdiff/releases/download/update-feed/install.sh | sh
```

If the script ends with a line that adds a folder to your PATH, run that line. Then open a new terminal and type `shipdiff`; if it is not found, `~/.local/bin/shipdiff` starts it. New threads start in **Full access**: the agent runs commands without asking. To be asked first, change **Settings → Threads → New threads → Permissions**.

On a Windows computer or a Mac with an Intel chip, open [the web app](https://app.shipdifferent.dev) in the browser and run Ship Different on another computer. The web app needs an account, and accounts are by invitation for now; on that computer itself Ship Different works without one. This fork has nightly builds only; set `SHIPDIFF_VERSION=<ver>` to pin a version.

| Task                          | Command                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------- |
| Start server and open web app | `shipdiff` (or `shipdiff ./my-project`)                                       |
| Start server without browser  | `shipdiff serve`                                                              |
| Set up remote access          | `shipdiff up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `shipdiff service install` ([Background service](./background-service.md))    |
| Update                        | `shipdiff update`                                                             |
| Reclaim database space        | `shipdiff doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `shipdiff uninstall`                                                          |

The desktop app brings a server of its own, and only one server can use your data at a time. With the background service on the same computer, turn the app's own server off and connect the app to the service ([how](./background-service.md#use-the-desktop-app-on-the-same-computer)).

If `shipdiff` reports a server is already running, connect with `shipdiff pair` or pass a separate `--base-dir`. Run `shipdiff --help` for all commands.

### Intel Macs

There is no standalone `shipdiff` binary for Intel Macs. Build a server from source with [`vp`](https://viteplus.dev/guide/):

```bash
git clone https://github.com/rockface-dev/shipdiff &&
  cd shipdiff && node fork/apply.ts --client-hosts &&
  vp i && vp run build:desktop &&
  node apps/server/dist/bin.mjs
```

## Desktop app

Download it from the [releases page](https://github.com/rockface-dev/shipdiff/releases). There is one for Macs with an Apple chip and one for Linux (x64); this build has none for other systems yet, and is in no package manager.

- **Mac**: Open the `.dmg` and drag the app into Applications first. Then eject the image and open the app from Applications: opened from the image, it cannot update itself. The official app may stay beside it: each keeps its own data.
- **Linux AppImage**: Make the file executable and run it directly (`chmod +x ./Ship-Different-*.AppImage && ./Ship-Different-*.AppImage`). Extracted copies cannot update themselves. If you already extracted the app, point your shortcut to the original AppImage. If it says "Cannot mount AppImage", install FUSE 3; on Debian and Ubuntu: `sudo apt install fuse3`. To add another computer, the app needs a keyring on your desktop: if it says "Desktop secure storage is unavailable", install `gnome-keyring` or KWallet and open the app again.

### The `shipdiff` command

The desktop app bundles `shipdiff` and sets it up on first launch (manage anytime under **Settings → About → shipdiff command**). Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `shipdiff app` (or `shipdiff app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Remove the desktop app

If you will not use the app again, sign out in it first. Your threads, settings, worktrees and the app's sign-in stay in `~/.shipdiff`. The `shipdiff` command and the background service use the same folder: deleting it deletes theirs too.

**On a Mac:**

1. The background service goes on running without the app. To stop it too, run `shipdiff service uninstall` in a terminal; if it says that the service uses another folder, run it again with the `--base-dir` it names. Then, if **Settings → About → shipdiff command** offers **Remove**, press it.
2. Quit the app from its menu (closing the window leaves it running) and move it from Applications to the Trash.
3. In the Finder, choose **Go → Go to Folder**, type `~/Library`, and delete what you find there of the window's settings and caches: `Application Support/shipdiff`, `Application Support/shipdiff-backend-recovery`, `Caches/shipdiff-updater`, and in `Caches`, `HTTPStorages`, `Preferences` and `Saved Application State` what begins with `dev.shipdifferent.app`.

Keep the entry **shipdiff Safe Storage** in Keychain Access if you may install the app again. It is the key to your saved sign-in and to the computers you added: without it you sign in and add them again.

**On Linux,** quit the app and delete the AppImage. Then delete what it left behind:

- **Window settings and caches**: `~/.config/shipdiff`, `~/.config/shipdiff-backend-recovery`, `~/.cache/shipdiff` and `~/.cache/shipdiff-updater`.
- **Menu entry and links**: `~/.local/share/dev.shipdifferent.ShipDiff`, `~/.local/share/applications/dev.shipdifferent.ShipDiff.desktop` and the icons named `dev.shipdifferent.ShipDiff` in `~/.local/share/icons/hicolor`.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). Ship Different manages its own server runtime inside WSL automatically. With **WSL only** on, the `shipdiff` command installs inside that distro, where it uses the same server and data as the app.

## Mobile app

This build has no mobile app yet. Open [the web app](https://app.shipdifferent.dev) in the phone's browser and connect to your server through [remote access](./remote-access.md).

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**. The mobile app lists each account once for all your environments: tap one, then an environment, to turn it on, sign in, or change its settings and environment variables. **Add provider** adds another account or provider to the environments you choose. If Codex, Claude or Antigravity is missing on an environment, you can install it there as you sign in. The same page updates a provider that is behind, or shows the command to run when Ship Different can't update that installation.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Not in this build. Add Grok Build or Cursor from the [ACP Registry](./providers-acp.md).                                                | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

- **Command**: If a CLI isn't on the server's `PATH` (common with version managers), set **Command** in the provider's settings.
- **Updates**: Select an outdated provider and click **Update** (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Ship Different's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
SHIPDIFF_CODEX_PROBE_TIMEOUT_MS=60000 SHIPDIFF_CLAUDE_PROBE_TIMEOUT_MS=60000 shipdiff serve
```

| Provider     | Environment variable                     |
| ------------ | ---------------------------------------- |
| Codex        | `SHIPDIFF_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `SHIPDIFF_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `SHIPDIFF_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `SHIPDIFF_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `SHIPDIFF_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `SHIPDIFF_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `SHIPDIFF_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `SHIPDIFF_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `SHIPDIFF_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `SHIPDIFF_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how Ship Different works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating Ship Different](./updating.md): keep apps, servers, and providers up to date.
