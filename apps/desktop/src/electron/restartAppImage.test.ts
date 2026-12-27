// oxlint-disable effecttsgo/node-builtin-import -- Lets a real process end and reads what it started.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";

const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "restart-appimage-"));
afterAll(() => NodeFS.rmSync(folder, { recursive: true, force: true }));

// Says its name and each argument on a line of its own.
const standIn = (name: string) => {
  const path = NodePath.join(folder, name);
  NodeFS.writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "\${0##*/}" "$@"\n`, { mode: 0o755 });
  return path;
};

/** What a program and all it starts print, when it asks for a restart, goes on a while and ends. */
const endAfterRestart = (options: string, env: { APPIMAGE?: string; APPDIR?: string }) => {
  const module = JSON.stringify(new URL("./restartAppImage.ts", import.meta.url).href);
  const script = `
    import * as Effect from "effect/Effect";
    import { writeSync } from "node:fs";
    const { restartAppImage } = await import(${module});
    const restarts = await Effect.runPromise(restartAppImage(${options}));
    process.on("exit", () => writeSync(1, "ended, " + restarts + "\\n"));
    setTimeout(() => {}, 300);`;
  const { APPIMAGE: _image, APPDIR: _mount, ...inherited } = process.env;
  const { stdout } = NodeChildProcess.spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      cwd: import.meta.dirname,
      env: { ...inherited, ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 10_000,
    },
  );
  return stdout.trim().split("\n");
};

describe.runIf(NodeFS.existsSync("/proc/self/fd"))("restartAppImage", () => {
  const APPIMAGE = standIn("ours.AppImage");
  const other = standIn("other.AppImage");
  const APPDIR = NodePath.dirname(process.execPath);

  it("starts the AppImage's file, with its arguments, once this process has ended", () => {
    const options = `{ execPath: process.execPath, args: ["--one", "two words"] }`;
    expect(endAfterRestart(options, { APPIMAGE, APPDIR })).toEqual([
      "ended, true",
      "ours.AppImage",
      "--one",
      "two words",
    ]);
  });

  it("starts another copy when asked for it, also in an app that a link opened", () => {
    const options = JSON.stringify({ execPath: other });
    const env = { APPIMAGE, APPDIR: `/proc/self/root${APPDIR}` };
    expect(endAfterRestart(options, env)).toEqual(["ended, true", "other.AppImage"]);
  });

  it("leaves a program that is started from an AppImage and is none to Electron", () => {
    expect(endAfterRestart("{}", { APPIMAGE, APPDIR: folder })).toEqual(["ended, false"]);
  });
});
