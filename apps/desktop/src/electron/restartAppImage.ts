// oxlint-disable effecttsgo/node-builtin-import -- The child must outlive this process, so no Effect scope can own it.
import * as NodeChildProcess from "node:child_process";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type * as Electron from "electron";

import { CLOSE_INHERITED_FDS_THEN_EXEC } from "./appImageRelaunch.ts";

/**
 * Electron's own relaunch cannot start an AppImage: its helper runs with no_new_privs, where the
 * setuid fusermount3 mounts nothing, and the program lies in a mount that goes with this process.
 * So bash waits until this process has ended (its stdin closes) and starts the file, as
 * DesktopWaylandOutputWorker does. Returns false when this program does not run from an AppImage.
 */
export const restartAppImage = Effect.fn("restartAppImage")(function* ({
  execPath,
  args = [],
}: Electron.RelaunchOptions) {
  if ((yield* HostProcess.Platform) !== "linux") return false;
  const { APPIMAGE: appImage, APPDIR: mount } = yield* HostProcess.Environment;
  const program = yield* HostProcess.ExecutablePath;
  // Both variables also reach whatever is started from the app, such as another copy in its terminal.
  // Only the mount's own name is compared: a link opens the app through /proc/<pid>/root.
  if (!appImage || !mount || !program.includes(`/${mount.split("/").at(-1)}/`)) return false;
  // Another copy of the app, asked for by its path, is started as asked.
  const target = execPath && execPath !== program ? execPath : appImage;
  NodeChildProcess.spawn(
    "bash",
    [
      "-p",
      "-c",
      `read -r; exec </dev/null; ${CLOSE_INHERITED_FDS_THEN_EXEC}`,
      "restart",
      target,
      ...args,
    ],
    { detached: true, stdio: ["pipe", "inherit", "inherit"] },
  ).unref();
  return true;
});
