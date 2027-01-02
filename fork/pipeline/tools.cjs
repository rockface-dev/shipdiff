// oxlint-disable t3code/no-global-process-runtime -- Plain Node tooling run before install: no Effect runtime, only built-ins.
// The tools a build starts with, each held to a checksum. What it takes, from where, and why: fork/README.md, "Builds".
//   node fork/pipeline/tools.cjs <pnpm-lock.yaml> <pnpm version> <vite-plus version> <new folder> [rust]
//   node fork/pipeline/tools.cjs --hash <pnpm-lock.yaml> <pnpm version> <vite-plus version>
"use strict";
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const registry = "https://registry.npmjs.org/";
const rust = {
  version: "1.101.0",
  sha256: {
    "linux-x64": [
      "x86_64-unknown-linux-gnu",
      "1ca5a637c974ee38f38baf6d2bc697d87dc9c221579982d00b44a179f67a8858",
    ],
    "linux-arm64": [
      "aarch64-unknown-linux-gnu",
      "e220bb96590b2916669dc431dda267366907fdedfc5a9e6877cf47cb70e93d17",
    ],
    "darwin-arm64": [
      "aarch64-apple-darwin",
      "c0fdffa51b000e7f7a4bb80d3d230a83cf2da4d7161793093d379fe8c1ec2a9e",
    ],
  },
};
const stop = (why) => {
  console.error(`tools.cjs: ${why}`);
  process.exit(1);
};
const hashOnly = process.argv[2] === "--hash";
const [lockfile, pnpmVersion, vpVersion, folder, withRust, ...more] = process.argv.slice(
  hashOnly ? 3 : 2,
);
const version = /^[0-9]+\.[0-9]+\.[0-9]+$/;
if (
  hashOnly === Boolean(folder) ||
  more.length > 0 ||
  ![undefined, "rust"].includes(withRust) ||
  !version.test(pnpmVersion) ||
  !version.test(vpVersion)
) {
  stop(
    "usage: tools.cjs [--hash] <pnpm-lock.yaml> <pnpm version> <vite-plus version> [<new folder> [rust]]",
  );
}

// Both documents begin with a line "---". The second is the project's own.
const documents = fs.readFileSync(lockfile, "utf8").split(/^---\n/m);
if (documents.length !== 3 || documents[0] !== "") stop(`${lockfile} is not two documents`);
const [, ofPnpm, ofProject] = documents;

// integrity <document> <name@version>: the one checksum under that name, in the one form a package of npm's has. Any
// other form, on more lines or with an address of its own, is none.
const integrity = (document, key) => {
  const lines = document.split("\n");
  const at = lines.flatMap((line, i) =>
    line === `  ${key}:` || line === `  '${key}':` ? [i] : [],
  );
  const found = at.flatMap(
    (i) =>
      /^ {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/]{86}==)\}$/.exec(lines[i + 1])?.[1] ?? [],
  );
  if (found.length !== 1) stop(`the lockfile has no single checksum for ${key}`);
  return found[0];
};

// unpack <address> <checksum> <new folder>: what the archive holds, once it has that checksum.
const unpack = async (url, checksum, to) => {
  const answer = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(600_000) });
  if (!answer.ok) stop(`${url}: ${answer.status}`);
  const archive = Buffer.from(await answer.arrayBuffer());
  const [kind] = checksum.split("-");
  const is = `${kind}-${createHash(kind)
    .update(archive)
    .digest(kind === "sha256" ? "hex" : "base64")}`;
  if (is !== checksum) stop(`${url} is not the file we know: ${is}, not ${checksum}`);
  fs.mkdirSync(to, { recursive: true });
  const file = path.join(to, "archive");
  fs.writeFileSync(file, archive);
  execFileSync("tar", ["-xf", file, "-C", to, "--strip-components=1", "--no-same-owner"]);
  fs.rmSync(file);
};
const packageUrl = (name, of) => `${registry}${name}/-/${name.split("/").at(-1)}-${of}.tgz`;

// entries <section>: its packages, each with all its lines, by name.
const entries = (section) =>
  new Map(
    section
      .split(/^(?= {2}\S)/m)
      .slice(1)
      .map((lines) => [/^ {2}'?(.*?)'?:(?: \{\})?\n/.exec(lines)?.[1], `${lines.trimEnd()}\n\n`]),
  );
// The project's lockfile for vite-plus alone: it and every package below it, as they are, without the settings and
// patches of a project that is not here. Each of them must have its checksum, and pnpm holds it to that.
const forVitePlus = () => {
  const wanted = new RegExp(
    `^ {6}vite-plus:\\n {8}specifier: .*\\n {8}version: (${vpVersion.replaceAll(".", "\\.")}(?:\\(.*\\))?)$`,
    "m",
  );
  const project = ofProject.replace(/\(patch_hash=[0-9a-f]+\)/g, "");
  const root = /^importers:\n\n {2}\.:\n([\s\S]*?)\n\n/m.exec(project)?.[1] ?? "";
  const resolved = wanted.exec(root)?.[1];
  if (!resolved) stop(`the lockfile's own vite-plus is not ${vpVersion}`);
  const sections = project
    .split(/^(?=[a-zA-Z])/m)
    .filter((section) => /^(lockfileVersion|settings|packages|snapshots):/.test(section));
  if (sections.length !== 4) stop("the lockfile has other sections than it had");
  const packages = entries(sections[2]);
  const snapshots = entries(sections[3]);
  const reached = new Set([`vite-plus@${resolved}`]);
  const held = new Set();
  // A set hands over what is added to it while it is read.
  for (const name of reached) {
    const lines = snapshots.get(name);
    const of = name.replace(/\(.*/, "");
    if (!lines || !packages.has(of)) stop(`the lockfile has no entry for ${name}`);
    integrity(project, of);
    held.add(of);
    // Under "dependencies" and "optionalDependencies": a version, or another package's whole name in its place.
    for (const [, group] of lines.matchAll(/^ {4}(?:d|optionalD)ependencies:\n((?: {6}.*\n)+)/gm))
      for (const [, below, to] of group.matchAll(/^ {6}'?(.*?)'?: '?(.*?)'?$/gm))
        reached.add(/^@|^[^(:]*@/.test(to) ? to : `${below}@${to}`);
  }
  const those = (all, names) =>
    [...all].flatMap(([name, lines]) => (names.has(name) ? [lines] : [])).join("");
  return [
    sections[0],
    sections[1],
    `importers:\n\n  .:\n    dependencies:\n      vite-plus:\n        specifier: ${vpVersion}\n        version: ${resolved}\n\n`,
    `packages:\n\n${those(packages, held)}`,
    `snapshots:\n\n${those(snapshots, reached)}`,
  ].join("");
};

const main = async () => {
  if (!["linux", "darwin"].includes(process.platform)) stop(`not for ${process.platform}`);
  const program = `@pnpm/exe.${process.platform}-${process.arch}`;
  const sums = [
    integrity(ofPnpm, `pnpm@${pnpmVersion}`),
    integrity(ofPnpm, `${program}@${pnpmVersion}`),
  ];
  const lock = forVitePlus();
  if (hashOnly) {
    console.log(
      createHash("sha256")
        .update([...sums, lock].join("\n"))
        .digest("hex"),
    );
    return;
  }
  const ofRust = rust.sha256[`${process.platform}-${process.arch}`];
  if (withRust && !ofRust) stop(`no Rust for ${process.platform}-${process.arch}`);

  fs.mkdirSync(folder); // never into one that is there already
  const at = fs.realpathSync(folder);
  const pnpm = path.join(at, "pnpm");
  await unpack(packageUrl("pnpm", pnpmVersion), sums[0], pnpm);
  await unpack(packageUrl(program, pnpmVersion), sums[1], path.join(pnpm, "node_modules", program));
  execFileSync(process.execPath, ["install.js"], { cwd: pnpm, stdio: "inherit" });

  const vp = path.join(at, "vite-plus");
  fs.mkdirSync(vp);
  fs.writeFileSync(
    path.join(vp, "package.json"),
    `${JSON.stringify({ private: true, dependencies: { "vite-plus": vpVersion } })}\n`,
  );
  fs.writeFileSync(path.join(vp, "pnpm-lock.yaml"), lock);
  // Upstream has judged how old these versions may be when it locked them.
  fs.writeFileSync(path.join(vp, "pnpm-workspace.yaml"), "minimumReleaseAge: 0\n");
  const store = path.join(at, "store");
  execFileSync(
    path.join(pnpm, "pnpm"),
    [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      `--registry=${registry}`,
      `--store-dir=${store}`,
    ],
    { cwd: vp, stdio: "inherit" },
  );
  fs.rmSync(store, { recursive: true, force: true });

  const bin = path.join(at, "bin");
  fs.mkdirSync(bin);
  for (const name of ["pnpm", "pn", "pnpx", "pnx"])
    fs.symlinkSync(`../pnpm/${name}`, path.join(bin, name));
  for (const name of ["vp", "vpr", "vpx"])
    fs.symlinkSync(`../vite-plus/node_modules/vite-plus/bin/${name}`, path.join(bin, name));
  console.log(
    `tools.cjs: pnpm ${pnpmVersion} and vite-plus ${vpVersion}, as the lockfile has them`,
  );

  if (!withRust) return;
  const [target, sha256] = ofRust;
  const from = path.join(at, "rust-archive");
  await unpack(
    `https://static.rust-lang.org/dist/rust-${rust.version}-${target}.tar.xz`,
    `sha256-${sha256}`,
    from,
  );
  const parts = `--components=rustc,cargo,rust-std-${target}`;
  execFileSync(
    "sh",
    ["install.sh", `--prefix=${path.join(at, "rust")}`, parts, "--disable-ldconfig"],
    { cwd: from, stdio: ["ignore", "ignore", "inherit"] },
  );
  fs.rmSync(from, { recursive: true, force: true });
  console.log(`tools.cjs: Rust ${rust.version}`);
};
main().catch((error) => stop(error.stack ?? String(error)));
