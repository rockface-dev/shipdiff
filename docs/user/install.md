# Install Ship Different

[Download the desktop app](#desktop-app) or install the CLI below on the computer with your code. For local use, choose **Skip for now** at Ship Different Connect sign-in. On the Welcome page choose **Set up** for one [provider](#providers), install it if needed and sign in. Choose **Start**, open a folder and select [New thread](./thread-sidebar.md#start-a-thread).

The computer also needs Git: without it **New project** does not work, and you do not see what an agent changed. On Debian and Ubuntu, `sudo apt install git` installs it; on a Mac, `xcode-select --install`.

## Command line

Install the `shipdiff` command to `~/.local/bin`:

```bash
# macOS (Apple chip) / Linux (x64)
curl -fsSL https://github.com/rockface-dev/shipdiff/releases/download/update-feed/install.sh | sh
```

If the script ends with a line that adds a folder to your PATH, run that line. Then open a new terminal and start it in the folder you want to work in: `cd "/path/to/your/project" && shipdiff`. That folder becomes your first project. With `shipdiff` alone, a terminal you have just opened starts in your home folder, and an agent would then work among all your files. If `shipdiff` is not found, `~/.local/bin/shipdiff` starts it. New threads start in **Full access**: the agent runs commands without asking. To be asked first, change **Settings → Threads → New threads → Permissions**.

On a Windows computer or a Mac with an Intel chip, open [the web app](https://app.shipdifferent.dev) in the browser and run Ship Different on another computer. The web app needs an account, and accounts are by invitation for now; on that computer itself Ship Different works without one. This fork has nightly builds only; set `SHIPDIFF_VERSION=<ver>` to pin a version.

To remove the command and its background service again, run `shipdiff uninstall`: it lists what goes and asks first. A command that the desktop app put there is removed in the app, under **Settings → About → shipdiff command**. Your threads, settings and files stay in `~/.shipdiff`: [copy what you want to keep](#remove-the-desktop-app) before you delete that folder.

Run `shipdiff` to open the web app, `shipdiff serve` for a headless server or [`shipdiff up`](./remote-access.md) for remote access. If a server already owns this data directory, use `shipdiff pair` to connect. See the [CLI reference](./cli.md).

### Intel Macs

There is no standalone `shipdiff` binary for Intel Macs. To run a server from source, install [`vp`](https://viteplus.dev/guide/), then run:

```sh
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

If you will not use the app again, sign out in it first. Everything else stays in `~/.shipdiff`. **Before you delete that folder, copy what you want to keep: these files may exist nowhere else.**

- `~/.shipdiff/projects`: every project you made with **New project**.
- `~/.shipdiff/worktrees`: changes in worktrees, above all those you have not committed.
- `~/.shipdiff/scratch`: the files of threads without a project.
- `~/.shipdiff/workflows`: the workflows you wrote.

Deleting `~/.shipdiff` also deletes your threads with their pictures and recordings, your settings (with `service.env`) and themes, and the app's sign-in. The `shipdiff` command and the background service use the same folder: deleting it deletes theirs too.

First, on a Mac and on Linux:

1. The background service goes on running without the app. To stop it too, run `shipdiff service uninstall` in a terminal; if it says that the service uses another folder, run it again with the `--base-dir` it names.
2. If **Settings → About → shipdiff command** offers **Remove**, press it: the command is a part of the app and does not work without it. If it offers none, the command is not the app's: `shipdiff uninstall` removes one that came from the install script.

**Then on a Mac:**

1. Quit the app from its menu (closing the window leaves it running) and move it from Applications to the Trash.
2. In the Finder, choose **Go → Go to Folder**, type `~/Library`, and delete what you find there of the window's settings and caches: `Application Support/shipdiff`, `Application Support/shipdiff-backend-recovery`, `Caches/shipdiff-updater`, and in `Caches`, `HTTPStorages`, `Preferences` and `Saved Application State` what begins with `dev.shipdifferent.app`.

Keep the entry **shipdiff Safe Storage** in Keychain Access if you may install the app again. It is the key to your saved sign-in and to the computers you added: without it you sign in and add them again.

**Then on Linux,** quit the app, delete the AppImage, and delete what it left behind:

- **Window settings and caches**: `~/.config/shipdiff`, `~/.config/shipdiff-backend-recovery`, `~/.cache/shipdiff` and `~/.cache/shipdiff-updater`.
- **Menu entry and links**: `~/.local/share/dev.shipdifferent.ShipDiff`, `~/.local/share/applications/dev.shipdifferent.ShipDiff.desktop`, the icon `~/.local/share/icons/dev.shipdifferent.ShipDiff.desktop.png`, and in `~/.local/share/icons/hicolor/256x256/apps` the icons `dev.shipdifferent.ShipDiff.png` and `dev.shipdifferent.shipdiff.png`.

## Mobile app

This build has no mobile app for everyone yet: our iPhone app is with invited testers only. Open [the web app](https://app.shipdifferent.dev) in the phone's browser and connect to your server through [remote access](./remote-access.md).

## Providers

In **Settings → Providers**, select the machine running your agents. Choose **Add provider** for another account. If the service can't find a working CLI, set **Command** to its absolute path on that machine.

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

### Provider check timeouts

If a working CLI times out, set `SHIPDIFF_CODEX_PROBE_TIMEOUT_MS=60000` on the server or in [`service.env`](./background-service.md#configure-the-service-environment) and restart. Replace `CODEX` with `CLAUDE`, `ANTIGRAVITY`, `KIRO`, `FX`, `PI`, `MUSE`, `OPENCODE`, `COPILOT` or `ACP_REGISTRY`.

## Import projects and conversations

Open **Settings → Projects → Import projects and their threads** on the right environment, or **Settings → About → Welcome page → Open**. Choose **Review all** for Claude Code, Codex and Pi sessions active in the last 30 days. Enable Pi under **Add more agents** first. For your home, Downloads or temp directory, add the folder as a project first.

Repeat for more than 100 conversations or 4 GiB per project. Import skips duplicates and inactive sessions older than 30 days. It also skips sessions over 4 GiB, 100,000 records or 32 MiB of retained history. Imported threads keep the first prompt and recent messages (200 total), omitting attachments and tool activity. For an old ShipDiff database, see [V1 recovery](./updating.md#recover-v1-threads).
