# Updating Ship Different

Ship Different clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Environments** handle updates.

## Update everything at once

On a machine that is always on (up about 22 hours a day for two of the last three days), the desktop app and the Ship Different background service download updates for their current track in advance. On other machines, such as laptops and new installs, updates download when you choose to update. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work. Nightly builds can download several times a day. The desktop app also waits for you when Windows or NetworkManager marks the connection as metered.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline, manual-only, or already refused by the server's own check) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Switch between Stable and Nightly

This fork publishes nightly builds only for now: leave the track on **Nightly**. There is no Stable build to switch to yet.

In the desktop app, change **Settings → About → Update track** to switch connected machines together.

- Moving a background service to an older Stable release requires running `shipdiff update --channel stable --allow-downgrade` on that host.
- A switch is blocked if the machine's database has schema changes the target track doesn't support yet. macOS desktop apps must switch on that Mac.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Ship Different starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- A thread waiting for your approval resumes, and its agent asks you again.
- Threads waiting for your answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older Ship Different versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update** in **Settings → Environments** (desktop hosts relaunch automatically).                           |
| Installed `shipdiff` CLI            | Run `shipdiff update <version>` on the host (then `shipdiff service restart` if you declined the restart prompt). |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Go back to the version before

An update can upgrade Ship Different's data, and an older version then refuses it. So copy the data **before** you update. These steps are for Linux and for Macs, for versions from 0.1.0 on ([older ones](./thread-migration.md)), and for the usual folder `~/.shipdiff`. With `SHIPDIFF_HOME` or `--base-dir`, use that folder everywhere and add `--base-dir <folder>` to `shipdiff update`.

1. Stop everything that uses the data: `systemctl --user stop shipdiff` for the background service, the desktop app, a `shipdiff` in a terminal, and Ship Different on computers that connect here over SSH. Keep them closed until you are done.
   - **On a Mac**, quit the app from its menu: closing the window leaves it running. The background service stops with `launchctl bootout gui/$(id -u)/dev.shipdifferent.app.service`. Go on only when `launchctl print gui/$(id -u)/dev.shipdifferent.app.service` says that it could not find the service: until then it may still be writing.
2. Copy the data: `mkdir ~/t3-copy-1 && cp -a ~/.shipdiff/userdata ~/t3-copy-1/`. If it says that the folder exists, use `t3-copy-2`, and so on. Go on only if it ends without an error.
3. Update as usual: `shipdiff update --yes`, or open the desktop app again and click **Update**.

To go back (not if you took a device or a person off this computer after the copy: the copy would let them in again):

1. Get the older version first, but do not open it yet. Look for it on the [releases page](https://github.com/rockface-dev/shipdiff/releases). For the background service it is enough that it stands there. For the desktop app, download its file: the AppImage on Linux (its name can be the same in every version), the `.dmg` on a Mac. Not there? Then stay on the newer version.
2. Stop everything as above.
3. Set the newer data aside and put the copy in its place: `test -d ~/t3-copy-1/userdata && mkdir ~/t3-newer-1 && mv ~/.shipdiff/userdata ~/t3-newer-1/ && cp -a ~/t3-copy-1/userdata ~/.shipdiff/ && echo done`. Put the number of your newest copy in place of `t3-copy-1`, and take `t3-newer-2` if `t3-newer-1` exists already. If it does not end with `done`, start nothing: your copy is still there, and the newer data is in `~/.shipdiff` or in `~/t3-newer-1`.
4. Start the older version:
   - **Background service**, on Linux and on a Mac: `shipdiff update <old version> --allow-downgrade --yes`.
   - **Desktop app on Linux**: make the file you downloaded executable with `chmod +x`, and open that one.
   - **Desktop app on a Mac**: open the `.dmg`, drag the app into Applications and let it replace the newer one. Then eject the `.dmg` and open the app from Applications.

The older app soon offers the newer version again: click **Update** only when you want to go forward.

If the older desktop app says "Ship Different could not start" and that it does not support your data, it found newer data than it knows and has changed nothing. Click **Quit** (closing the window is not enough). If you had not put the copy in its place yet, do steps 2 to 4. If you had, that copy is too new for this version: go forward again. For that, stop everything and run `mkdir ~/t3-tried-1 && mv ~/.shipdiff/userdata ~/t3-tried-1/ && cp -a ~/t3-newer-1/userdata ~/.shipdiff/ && echo done`, then start the newer version. These two folders and your copy stay until you delete them.

Ship Different's own data, such as chats, projects and settings, is then as it was when you made the copy. The files in your projects stay as they are. No copy? Stay on the newer version and [tell us what is wrong](https://github.com/rockface-dev/shipdiff/issues).

## Update providers

Open **Settings → Providers** and click **Update** on a provider or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** (**Automatic updates** on mobile) in **Settings → Providers → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

**Not in this fork yet:** a phone app for everyone. Our iPhone app is with invited testers only, and the store apps belong to the official project and do not connect to it.

- Update connected environments and providers from **Settings → Environments** on mobile. A provider's own page in **Settings → Providers** can also install a recommended version and copy the update command, and **Update all** at the top of **Providers** updates every provider that is behind on the environments you have selected. It leaves out environments you can only view and installations Ship Different can't update itself, and it is hidden while a project is selected.
- Update the mobile app via the App Store or Google Play (background over-the-air updates apply on next app switch and preserve drafts/queued messages).
- When a newer store release has been out for about half a day and your device has not installed it, the thread list shows **Update available**. Dismissing it hides that release; **Settings → About** keeps the link.

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the ShipDiff home directory.
- **Update refused: run the command from the refusal on the server machine**: A background service last started by an older version may roll an update back when its database upgrade takes long. After an earlier timeout, or with a large database, the server refuses the update from the app and keeps running. Update on the host once instead, in a terminal outside Ship Different, since stopping the service closes Ship Different's terminals. It has no time limit but makes no backup, and the server is down until the upgrade ends. On Linux:
  1. Stop the service: `systemctl --user stop shipdiff`.
  2. Copy the database file that the message names, with any `-wal` and `-shm` files beside it. For the default ShipDiff home: `mkdir -m 700 ~/t3-backup && cp ~/.shipdiff/userdata/statev2.sqlite* ~/t3-backup/`. Versions before 0.1.0 use `state.sqlite` instead of `statev2.sqlite`.
  3. Run the command from the message (`shipdiff update --yes --base-dir <ShipDiff home>`). After two minutes it may say that the server did not answer: leave it, the service finishes the upgrade. Follow "Upgrading database (N of M)" in `userdata/logs/boot-service.log` in that ShipDiff home. If the upgrade is interrupted, finished steps are kept and only the interrupted one starts over. Later updates can run from the app again, however long the database upgrade takes.
- **macOS app did not reopen after an update**: Older versions renamed the app when its label or track changed. Open Ship Different from `/Applications` and re-pin it to the Dock.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.

### Update refused: old service launcher

An app update replaces the server process, but an older background service launcher keeps running until the service restarts. Launchers from before `0.1.17-nightly.20261217.6373` (or launchers whose version cannot be verified) can damage the database if an update rolls back, so Ship Different refuses the remote update and leaves everything running unchanged.

#### If the error gives a `shipdiff service restart` command

Your service definition already points to a safe launcher, and only the old launcher process is still running. Run the `shipdiff service restart` command from the error on the server machine (keeping its `--base-dir` flag if shown), wait for the server to reconnect, and update from the app again. You do not need the manual steps below.

#### Manual update on the server

Use these steps when a restart is not enough or the running launcher could not be verified.

> **Warning:** This manual update path makes **no automatic database backup**. Do not skip the backup step below.

First, identify the ShipDiff home directory (`<ShipDiff home>`) and database path for the service:

- The default ShipDiff home is `~/.shipdiff` on Linux/macOS and `%USERPROFILE%\.shipdiff` on Windows (`$HOME\.shipdiff` in PowerShell).
- If the service uses a custom home, run `shipdiff service status` or inspect the installed service definition:
  - **Linux**: Check `SHIPDIFF_HOME` in `systemctl --user cat shipdiff.service` (`~/.config/systemd/user/shipdiff.service`).
  - **macOS**: Check `SHIPDIFF_HOME` in `~/Library/LaunchAgents/dev.shipdifferent.app.service.plist`.
  - **Windows**: Check the `--base-dir` argument in the `shipdiff-<domain>-<user>` task's action in Task Scheduler.
- The database is `<ShipDiff home>/userdata/statev2.sqlite` (versions before `0.1.0` use `state.sqlite`).

Then follow these steps in order:

1. **Disconnect all Ship Different SSH environments for this home** on every desktop before stopping the service. Keep them disconnected on every desktop until recovery is complete, so a desktop SSH environment does not reconnect and start another server against the same database while the service is stopped. Regular SSH terminals can stay open.
2. **Stop the running service** while keeping its service definition installed:
   - If you started `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - **Linux**: Run `systemctl --user stop shipdiff.service`. Keep the unit installed.
   - **macOS**: Run `launchctl bootout gui/$(id -u)/dev.shipdifferent.app.service`. Keep the plist (`~/Library/LaunchAgents/dev.shipdifferent.app.service.plist`).
   - **Windows**: Open Task Scheduler, find the `shipdiff-<domain>-<user>` task (for `%USERDOMAIN%` and `%USERNAME%`), **disable** it, and then **End** it. Keep the task.
3. **Wait for both the launcher and server processes to exit completely** before touching the database:
   - **Linux**: Confirm `systemctl --user status shipdiff.service` shows the service is inactive with no running processes.
   - **macOS**: Confirm `launchctl print gui/$(id -u)/dev.shipdifferent.app.service` reports that the service could not be found (plain `bootout` can return before shutdown finishes).
   - **Windows**: Confirm the task shows Ready/Disabled in Task Scheduler and no `shipdiff.exe` process for this home is still running.
4. **Copy the database with its `-wal` and `-shm` files** (this path makes no automatic backup):
   - **Linux / macOS** (replace `~/.shipdiff` with your `<ShipDiff home>` and `statev2.sqlite` with `state.sqlite` if pre-0.1.0):
     ```sh
     mkdir -m 700 ~/t3-backup && cp ~/.shipdiff/userdata/statev2.sqlite* ~/t3-backup/
     ```
   - **Windows (PowerShell)** (replace `$HOME\.shipdiff` with your `<ShipDiff home>` and `statev2.sqlite` with `state.sqlite` if pre-0.1.0):
     ```powershell
     New-Item -ItemType Directory "$HOME\t3-backup" -ErrorAction Stop | Out-Null
     Copy-Item "$HOME\.shipdiff\userdata\statev2.sqlite*" "$HOME\t3-backup\" -ErrorAction Stop
     ```
   Use a new backup directory name if `t3-backup` already exists so you never overwrite an earlier backup or mix `-wal` files from different runs. Verify that the main database file and any `-wal` and `-shm` files beside it were copied.
5. **Run the update in a fresh terminal outside Ship Different** (a fresh PowerShell window on Windows):
   - **Linux / macOS**:
     ```sh
     shipdiff update --yes --base-dir ~/.shipdiff
     ```
   - **Windows (PowerShell)**:
     ```powershell
     shipdiff update --yes --base-dir "$HOME\.shipdiff"
     ```
   Replace `~/.shipdiff` / `$HOME\.shipdiff` with your `<ShipDiff home>` so an outside shell's `SHIPDIFF_HOME` cannot redirect the update. Pass `--channel nightly` if this host tracks Nightly, or pass an exact release (`shipdiff update <version> --yes --base-dir <ShipDiff home>`).
6. **Check and repair the service**: With the updated `shipdiff` CLI and the same `--base-dir`, check `shipdiff service status --base-dir <ShipDiff home>`. If the service is stopped, disabled, or missing (including on Windows after disabling the Task Scheduler task), run `shipdiff service install --base-dir <ShipDiff home>`. Once the service is running again, you can reconnect the Ship Different SSH environments from step 1.
