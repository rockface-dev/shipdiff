# CLI reference (`shipdiff`)

The `shipdiff` command runs and manages Ship Different servers, background services, remote access, threads, workflows, and diagnostics. Run `shipdiff --help` or `shipdiff <command> --help` for full flags.

See [Install Ship Different](./install.md#command-line) for installation (`curl -fsSL https://github.com/rockface-dev/shipdiff/releases/download/update-feed/install.sh | sh`).

## Running and connecting

| Command                              | Description                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `shipdiff [path]` / `shipdiff start` | Start a foreground server and open the web app (optionally in a project directory).                                                          |
| `shipdiff serve`                     | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                                 |
| `shipdiff app [path]`                | Open a directory as a project/thread in the running desktop app.                                                                             |
| `shipdiff up`                        | Interactive setup for remote access (Ship Different Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `shipdiff connect`                   | Manage Ship Different Connect (`shipdiff connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).               |
| `shipdiff status`                    | Show how other devices can reach this host (`--json`).                                                                                       |
| `shipdiff pair`                      | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                                |

## Background service and updates

| Command                     | Description                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shipdiff service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `shipdiff update [version]` | Update `shipdiff` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                              |
| `shipdiff install`          | Install this version as the `shipdiff` command. To install the background service, run `shipdiff service install`.                                  |
| `shipdiff uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.shipdiff/userdata` and `service.env`).                                  |

## Threads, projects, and workflows

| Command             | Description                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shipdiff thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-shipdiff-thread). |
| `shipdiff project`  | Manage projects on the host (e.g. `shipdiff project add <path> --track <folder>`).                                                                                                                                                                                |
| `shipdiff workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                            |

## Environments, auth, themes, and policy

| Command                | Description                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shipdiff environment` | Name this environment on every device (`shipdiff environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `shipdiff auth`        | Manage pairing codes, sessions, and Ship Different Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                          |
| `shipdiff theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                         |
| `shipdiff policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                     |

## Diagnostics and maintenance

| Command                  | Description                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `shipdiff doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `shipdiff browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `shipdiff browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `shipdiff trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `shipdiff triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the ShipDiff triage playbook.              |
| `shipdiff feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
