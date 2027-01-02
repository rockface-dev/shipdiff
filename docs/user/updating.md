# Updating Ship Different

On web or desktop hover over **Update** in the sidebar to preview affected apps, servers and providers. Check active threads before confirming. Choose **Later** to postpone desktop restart.

Use **Settings → Environments** for a single server or **Settings → Providers → Update** for one agent. Running chats keep their CLI until the session ends. On mobile use **Update all** in either section. Our iPhone app itself is updated in TestFlight, the app from Apple that you installed it with. A test version stops opening 90 days after we uploaded it, so take a newer one before that.

## Switch between Stable and Nightly

This fork publishes nightly builds only for now: leave the track on **Nightly**. There is no Stable build to switch to yet.

In the desktop app, change **Settings → About → Update track** to switch connected machines together.

- Moving a background service to an older Stable release requires running `shipdiff update --channel stable --allow-downgrade` on that host.
- A switch is blocked if the machine's database has schema changes the target track doesn't support yet. macOS desktop apps must switch on that Mac.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Ship Different starts again), supported active threads automatically resume, three at once and the others one after another—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- A thread waiting for your approval resumes, and its agent asks you again.
- Threads waiting for your answer/secret—or archived, snoozed, or settled—are not auto-resumed. A settled captain is, because it keeps working.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## Update a connected server manually

| Situation                           | Action                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update** in **Settings → Environments** (desktop hosts relaunch automatically).                           |
| Installed `shipdiff` CLI            | Run `shipdiff update <version>` on the host (then `shipdiff service restart` if you declined the restart prompt). |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Go back to the version before

An update can upgrade Ship Different's data, and an older version then refuses it. So copy the data **before** you update. These steps are for Linux and for Macs, for versions from 0.1.0 on ([older ones](#recover-v1-threads)), and for the usual folder `~/.shipdiff`. With `SHIPDIFF_HOME` or `--base-dir`, use that folder everywhere and add `--base-dir <folder>` to `shipdiff update`.

1. Stop everything that uses the data: `systemctl --user stop shipdiff` for the background service, the desktop app, a `shipdiff` in a terminal, and Ship Different on computers that connect here over SSH. Keep them closed until you are done.
   - **On a Mac**, quit the app from its menu: closing the window leaves it running. The background service stops with `launchctl bootout gui/$(id -u)/dev.shipdifferent.app.service`. Go on only when `launchctl print gui/$(id -u)/dev.shipdifferent.app.service` says that it could not find the service: until then it may still be writing.
2. Copy the data: `mkdir ~/shipdiff-copy-1 && cp -a ~/.shipdiff/userdata ~/shipdiff-copy-1/`. If it says that the folder exists, use `shipdiff-copy-2`, and so on. Go on only if it ends without an error.
3. Update as usual: `shipdiff update --yes`, or open the desktop app again and click **Update**.

To go back (not if you took a device or a person off this computer after the copy: the copy would let them in again):

1. Get the older version first, but do not open it yet. Look for it on the [releases page](https://github.com/rockface-dev/shipdiff/releases). For the background service it is enough that it stands there. For the desktop app, download its file: the AppImage on Linux (its name can be the same in every version), the `.dmg` on a Mac. Not there? Then stay on the newer version.
2. Stop everything as above.
3. Set the newer data aside and put the copy in its place: `test -d ~/shipdiff-copy-1/userdata && mkdir ~/shipdiff-newer-1 && mv ~/.shipdiff/userdata ~/shipdiff-newer-1/ && cp -a ~/shipdiff-copy-1/userdata ~/.shipdiff/ && echo done`. Put the name of your newest copy in place of `shipdiff-copy-1` (this page used to call the copies `t3-copy-1` and so on), and take `shipdiff-newer-2` if `shipdiff-newer-1` exists already. If it does not end with `done`, start nothing: your copy is still there, and the newer data is in `~/.shipdiff` or in `~/shipdiff-newer-1`.
4. Start the older version:
   - **Background service**, on Linux and on a Mac: `shipdiff update <old version> --allow-downgrade --yes`.
   - **Desktop app on Linux**: make the file you downloaded executable with `chmod +x`, and open that one.
   - **Desktop app on a Mac**: open the `.dmg`, drag the app into Applications and let it replace the newer one. Then eject the `.dmg` and open the app from Applications.

The older app soon offers the newer version again: click **Update** only when you want to go forward.

If the older desktop app says "Ship Different could not start" and that it does not support your data, it found newer data than it knows and has changed nothing. Click **Quit** (closing the window is not enough). If you had not put the copy in its place yet, do steps 2 to 4. If you had, that copy is too new for this version: go forward again. For that, stop everything and run `test -d ~/shipdiff-newer-1/userdata && mkdir ~/shipdiff-tried-1 && mv ~/.shipdiff/userdata ~/shipdiff-tried-1/ && cp -a ~/shipdiff-newer-1/userdata ~/.shipdiff/ && echo done`. Put the name you chose in step 3 in place of `shipdiff-newer-1` (this page used to call it `t3-newer-1`), and take `shipdiff-tried-2` if `shipdiff-tried-1` exists already. If it does not end with `done`, start nothing: the newer data is still in the folder of step 3. After `done`, start the newer version. These two folders and your copy stay until you delete them.

Ship Different's own data, such as chats, projects and settings, is then as it was when you made the copy. The files in your projects stay as they are. No copy? Stay on the newer version and [tell us what is wrong](https://github.com/rockface-dev/shipdiff/issues).

## Troubleshooting

For a version mismatch, update the side named in the notice. Reload the web app. Check that only one server owns the ShipDiff home. If desktop reports incompatible migrations, use the last build that wrote the database or a compatible update.

### Update refused: old service launcher

If the error gives a `shipdiff service restart` command, run it on the host including any `--base-dir`, wait for reconnect and retry the app update. Otherwise, for an unverified launcher or database timeout directing you to update manually, follow these steps.

**Manual updates make no automatic database backup.** Work from a terminal outside Ship Different. Stopping the service closes integrated terminals.

1. Identify the home with `shipdiff service status`. Check `SHIPDIFF_HOME` in the systemd unit or macOS LaunchAgent, or `--base-dir` in Windows Task Scheduler. Substitute that path throughout.
2. Disconnect all desktop SSH environments for this home until recovery finishes. Stop the service without uninstalling it. Wait for both launcher and server to exit.
   - If you ran `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - Linux: `systemctl --user stop shipdiff.service` then check `systemctl --user status shipdiff.service` for inactive.
   - macOS: `launchctl bootout gui/$(id -u)/dev.shipdifferent.app.service` then wait until `launchctl print gui/$(id -u)/dev.shipdifferent.app.service` reports no service.
   - Windows: disable then end `shipdiff-<domain>-<user>` in Task Scheduler. Verify no `shipdiff.exe` for this home remains.
3. Copy the database and any `-wal` and `-shm` files to a **new directory**. Verify all copies before proceeding. Before 0.1.0 use `state.sqlite`. For the default home on Linux or macOS:

   ```sh
   mkdir -m 700 ~/shipdiff-backup && cp ~/.shipdiff/userdata/statev2.sqlite* ~/shipdiff-backup/
   ```

   On Windows use PowerShell:

   ```powershell
   New-Item -ItemType Directory "$HOME\shipdiff-backup" -ErrorAction Stop | Out-Null
   Copy-Item "$HOME\.shipdiff\userdata\statev2.sqlite*" "$HOME\shipdiff-backup\" -ErrorAction Stop
   ```

4. Run the host's update command, typically `shipdiff update --yes --base-dir ~/.shipdiff`. Use `"$HOME\.shipdiff"` in PowerShell. Keep the correct home and add `--channel nightly` for Nightly. After two minutes it may say that the server did not answer: leave it, the service finishes the upgrade. Follow database progress in `userdata/logs/boot-service.log`.
5. Check `shipdiff service status --base-dir <home>`. If stopped, disabled or missing, run `shipdiff service install --base-dir <home>` with the updated CLI. Reconnect SSH once running.

## Recover V1 threads

This app has a data folder of its own (`~/.shipdiff`) and does not read the official app's. What follows happens only when an older database lies in the folder this app uses.

First launch copies `state.sqlite` to `statev2.sqlite`. Later changes don't sync. Messages carry over, live sessions and checkpoints don't. Repeat key constraints on the next turn.

Ship Different does not have a whole-thread export command. Before a major server update, stop the server and back up your `userdata` directory (`~/.shipdiff/userdata` by default, or `<base-dir>/userdata`).

If a migrated transcript is missing, inspect your backup read-only without pointing a server at it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```
