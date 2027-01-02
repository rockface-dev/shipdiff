# Running Ship Different in the background

## Manage the service

Install the `shipdiff` CLI first ([Command line](./install.md#command-line)), then run these commands on the host machine:

| Task                                    | Command                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Open the app on this computer           | `shipdiff pair`, then open the **Pairing URL** it prints                                  |
| Set up access from other devices        | `shipdiff up`                                                                             |
| Check how other devices reach it        | `shipdiff status`                                                                         |
| Install and start (or repair)           | `shipdiff service install`                                                                |
| Check status and log path               | `shipdiff service status`                                                                 |
| Update to a newer release               | `shipdiff update`                                                                         |
| Restart                                 | `shipdiff service restart`                                                                |
| Stop and remove from startup            | `shipdiff service uninstall`                                                              |
| Remove service, launcher, and downloads | `shipdiff uninstall` (keeps your threads, settings and projects, and says where they are) |

- Pairing codes are never written to logs; run `shipdiff pair` or `shipdiff up` on the host to connect a device.
- `shipdiff update` asks before restarting (pass `--yes` in scripts). Pin a version with `shipdiff update <version>`, switch tracks with `--channel nightly`, or downgrade with `--allow-downgrade`.

## Use the desktop app on the same computer

Only one server can use a ShipDiff home at a time. If the service is already running when you open the desktop app, choose **Turn off and open**. This turns off **Settings → Environments → Local environment** and leaves the service running.

If your projects don't appear, sign in to Ship Different Connect, or run `shipdiff pair` and add the link in **Settings → Environments**. To go back to the app's own server, run `shipdiff service uninstall`, then turn **Local environment** back on.

## Local network access

See [remote pairing](./remote-access.md#pair-over-a-lan-or-private-network). Unless you open it, the service answers on this computer only, also with Ship Different Connect on: your signed-in devices then reach it through Ship Different Connect. To let devices on your LAN or tailnet connect directly, run `shipdiff up --lan`, or `shipdiff up --no-lan` to stop. Direct connections use plain HTTP, so others on that network can read them: turn this on only on a network you trust. A service from before this setting existed stays open to the network until you choose; `shipdiff status` shows it. `SHIPDIFF_HOST` in `service.env` overrides `SHIPDIFF_LAN`, and Tailscale Serve stays on if you set it up.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your ShipDiff home directory (`~/.shipdiff/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
SHIPDIFF_PORT=4773
SHIPDIFF_HOST=127.0.0.1
```

- `PATH`, `SHIPDIFF_HOME`, `SHIPDIFF_BOOT_SERVICE_UNIT`, and `SHIPDIFF_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `shipdiff service restart` after editing (and `chmod 600 ~/.shipdiff/service.env` if it holds secrets).

If an agent is missing, set **Settings → Providers → Command** to its absolute path on the host. After restarting, check `shipdiff service status` and refresh the provider.

## Keep running after logout

- Linux needs systemd user services and lingering. For memory pressure run `shipdiff service protect` as your user, review the changes before granting sudo, then restart the service. Reverse with `shipdiff service protect --undo`.
- On macOS and Windows stay logged in and lock the screen. On macOS, if protected folders fail, grant Full Disk Access to the `shipdiff` path in `~/Library/LaunchAgents/dev.shipdifferent.app.service.plist`.

## Troubleshooting

Run `shipdiff service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"` (or `ssh -t your-server '...'`), then retry setup as your normal user. Never run Ship Different as root. |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and verify `systemd-logind`.                                                                  |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to verify systemd user support.                                                                       |
| `service-disabled` / `service-stopped` | Check the log and `systemctl --user status shipdiff.service`, then run `shipdiff service install`.                                                     |
| `restart-pending`                      | Run `shipdiff service restart` to switch to the newly installed version.                                                                               |

For Ship Different Connect issues, see [Ship Different Connect troubleshooting](./t3-connect-troubleshooting.md).

## Reclaim database space

**Settings → Labs → Delete old tool calls** permanently removes older tool details and reasoning above 1 GiB, including inactive subagent output after two days and ordinary thread output after 30. Compaction can shorten older calls after two days. Messages remain. Turn this off on each host to stop deletion. Lost details stay lost and long outputs can still be truncated.

Space returns gradually. **Settings → Maintenance → Reclaim** forces compaction and **stops running agents**. Older databases need this once before they shrink automatically.

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
shipdiff doctor          # Interactive repair (auto-stops/restarts a background service)
shipdiff doctor --dry-run
shipdiff doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `shipdiff doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and threads exist in the current database (`--fix` never deletes it automatically).
