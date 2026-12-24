// oxlint-disable effecttsgo/node-builtin-import -- Runs the real launch script against a stand-in for curl.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as CliRelease from "@t3tools/shared/cliRelease";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { buildRemoteT3RunnerScript } from "../packages/ssh/src/tunnel.ts";
import * as BuildCliArchive from "./build-cli-archive.ts";

const VERSION = "1.2.3-nightly.20260102.900304";

/** The addresses the launch script for another computer asks for there, in order. */
async function askedFor(system: string, machine: string) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "archive-names-"));
  try {
    const tools = NodePath.join(root, "tools");
    const asked = NodePath.join(root, "asked");
    await NodeFSP.mkdir(tools);
    for (const [name, text] of [
      ["uname", `[ "$1" = -m ] && echo ${machine} || echo ${system}`],
      // Every download succeeds and is empty, so the script stops at the checksum, after both.
      [
        "curl",
        `while [ $# -gt 0 ]; do case "$1" in https:*) echo "$1" >> '${asked}' ;; -o) : > "$2" ;; esac; shift; done`,
      ],
    ] as const) {
      await NodeFSP.writeFile(NodePath.join(tools, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    }
    const script = NodePath.join(root, "run.sh");
    await NodeFSP.writeFile(
      script,
      buildRemoteT3RunnerScript({
        archiveVersion: VERSION,
        releaseBaseUrl: "https://mirror.example/download",
      }),
    );
    const run = NodeChildProcess.spawnSync("sh", [script, "--version"], {
      encoding: "utf8",
      env: { HOME: root, PATH: `${tools}:/usr/bin:/bin` },
    });
    expect(run.stderr).toContain("Checksum mismatch");
    return (await NodeFSP.readFile(asked, "utf8")).trim().split("\n");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
}

// One name, made in one place and asked for in others: a download under another name is not found.
describe("the command line archive's name", () => {
  it.skipIf(HostProcess.Platform.defaultValue() !== "linux").each([
    { system: "Linux", machine: "x86_64", platform: "linux", arch: "x64", key: "linux-x64" },
    { system: "Linux", machine: "aarch64", platform: "linux", arch: "arm64", key: "linux-arm64" },
    { system: "Darwin", machine: "arm64", platform: "mac", arch: "arm64", key: "darwin-arm64" },
  ] as const)(
    "is what a computer reached over SSH asks for: $key",
    async ({ system, machine, platform, arch, key }) => {
      const packed = BuildCliArchive.cliArchiveFileName(VERSION, platform, arch);
      expect(CliRelease.cliArchiveFileName(VERSION, key)).toBe(packed);
      const release = `https://mirror.example/download/v${VERSION}`;
      expect(await askedFor(system, machine)).toEqual([
        `${release}/${CliRelease.CLI_RELEASE_CHECKSUMS_FILE}`,
        `${release}/${packed}`,
      ]);
    },
  );

  it.each([
    { file: "install.sh", line: 'stem="NAME${version}-', platform: "linux" },
    { file: "install.ps1", line: '$stem = "NAME$version-', platform: "win" },
  ] as const)("is what $file asks for", async ({ file, line, platform }) => {
    const packed = BuildCliArchive.cliArchiveFileName(VERSION, platform, "x64");
    const name = packed.slice(0, packed.indexOf(VERSION));
    const text = await NodeFSP.readFile(NodePath.join(import.meta.dirname, file), "utf8");
    expect(text).toContain(line.replace("NAME", name));
  });
});
