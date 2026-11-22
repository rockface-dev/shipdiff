import { cliArchivePlatformKey } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import { isExactServiceVersion } from "../cloud/serviceProtocol.ts";
import { hostShellWord, resolveHostCliCommand } from "./invocation.ts";

const NO_COMMAND = "Pair with the CLI that started that server instead.";

/**
 * How to pair with a server of another version. This build has no npm package, so the CLI is the
 * runtime unpacked in the server's home, or the update that puts it there. It is named by its path:
 * `t3 update` leaves a copy of the executable it does not know as it was.
 */
export const matchingCliHint = Effect.fn("matchingCli.hint")(function* (
  baseDir: string,
  version: string,
) {
  // The version is the server's own HTTP answer; only an exact one may name a path.
  if (!isExactServiceVersion(version)) return NO_COMMAND;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const runtime = pinnedRuntimePaths(yield* Path.Path, baseDir, version, platform);
  const [entry, home] = [runtime.entryPath, baseDir].map((word) => hostShellWord(platform, word));
  // PowerShell runs a quoted path only through the call operator.
  const pair = `${platform === "win32" ? "& " : ""}${entry} pair --base-dir ${home}`;

  const hasEntry = yield* fs.exists(runtime.entryPath).pipe(Effect.orElseSucceed(() => false));
  const sentinel = yield* fs
    .readFileString(runtime.sentinelPath)
    .pipe(Effect.orElseSucceed(() => ""));
  if (hasEntry && sentinel.trim() === version) {
    return `Pair with the matching CLI instead: \`${pair}\`.`;
  }

  if (cliArchivePlatformKey(platform, yield* HostProcess.Architecture) === undefined) {
    return NO_COMMAND;
  }

  // The flag changes nothing for a newer version, and the updater refuses an older one without it.
  const update = yield* resolveHostCliCommand("update", [
    "--base-dir",
    baseDir,
    "--allow-downgrade",
    version,
  ]);
  return [
    `Install the matching CLI with \`${update.command}\`, then pair with it: \`${pair}\`.`,
    `The update can also switch the t3 command and the background service of that home to ${version}, also when that is older.`,
  ].join("\n");
});
