// oxlint-disable effecttsgo/node-builtin-import -- lays out real folders and links
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { nameOnOneLine } from "./approvalFileChange.ts";
import { reachOf } from "./approvalReach.ts";

/** `<home>/work/project`, with a file and a folder beside it that links in the project lead to. */
const makeHome = () => {
  const made = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-approval-reach-"));
  const home = NodeFS.realpathSync.native(made);
  const at = (...names: ReadonlyArray<string>) => NodePath.join(home, ...names);
  NodeFS.mkdirSync(at("work", "project", "src"), { recursive: true });
  NodeFS.mkdirSync(at("keys"));
  NodeFS.writeFileSync(at("keys", "config"), "Host a\n");
  NodeFS.writeFileSync(at("work", "project", "a.txt"), "a\n");
  const link = (target: string, name: string) =>
    NodeFS.symlinkSync(target, at("work", "project", name));
  link(at("keys", "config"), "notes.txt");
  link("../../keys", "docs");
  link("../../keys/not-yet", "later.txt");
  link("src", "inner");
  link("loop", "loop");
  return {
    at,
    project: at("work", "project"),
    [Symbol.dispose]: () => NodeFS.rmSync(home, { recursive: true, force: true }),
  };
};

describe("where a change really lands", () => {
  it("names the real place of what leaves the thread's folders, however it is written", () => {
    using home = makeHome();
    const { at, project: cwd } = home;
    const outside = (path: string) => reachOf([{ path }], { cwd }).outside;
    const config = [at("keys", "config")];
    for (const path of [
      "notes.txt",
      `${cwd}/notes.txt`,
      "docs/config",
      "../../keys/config",
      `${cwd}/src/none/../../../../keys/config`,
      at("keys", "config"),
      `file://${cwd}/src/%2e%2e/%2e%2e/%2e%2e/keys/config`,
      NodeURL.pathToFileURL(at("keys", "config")).href,
    ]) {
      assert.deepEqual(outside(path), config, path);
    }
    // Neither the file nor the folder has to exist, nor what a link leads to.
    assert.deepEqual(outside("docs/new/b.txt"), [at("keys", "new", "b.txt")]);
    assert.deepEqual(outside("later.txt"), [at("keys", "not-yet")]);
    assert.deepEqual(outside("~/t3-none.txt"), [NodePath.join(NodeOS.homedir(), "t3-none.txt")]);
    // The system goes up from where the link leads, so this is no way back into the project.
    assert.deepEqual(outside("docs/../a.txt"), [at("a.txt")]);
    for (const path of [
      "a.txt",
      "new/deep/b.txt",
      "inner/new.txt",
      "..a.txt",
      `${cwd}/src/../a.txt`,
      `file://${cwd}/100%.txt`,
      cwd,
      // Nobody can write there, or nobody can tell where that is.
      "loop",
      "kiro-snapshot://a/b",
    ]) {
      assert.deepEqual(outside(path), [], path);
    }
  });

  it("reads an address of a file as the agent may have written it, encoded or as it is", () => {
    using home = makeHome();
    for (const name of ["my project", "B\u00FCcher", "C#", "what?", "50% off", "a%20b"]) {
      const cwd = home.at(name);
      NodeFS.mkdirSync(NodePath.join(cwd, "src"), { recursive: true });
      for (const file of ["a.txt", "src/a.txt", "new/deep/a.txt"]) {
        const full = NodePath.join(cwd, file);
        for (const path of [
          `file://${full}`,
          NodeURL.pathToFileURL(full).href,
          `file://${encodeURI(full)}`,
        ]) {
          assert.deepEqual(reachOf([{ path }], { cwd }).outside, [], path);
        }
      }
    }
    // The name as it is written would lie in the project, but there is no such folder.
    const { at, project: cwd } = home;
    NodeFS.symlinkSync(at("keys"), NodePath.join(cwd, "my docs"));
    const reach = (path: string) => reachOf([{ path }], { cwd });
    assert.deepEqual(reach(`file://${cwd}/my%20docs/config`).outside, [at("keys", "config")]);
    assert.deepEqual(reach(`file://${at("keys")}/my%20key`).outside, [at("keys", "my key")]);
    // An automatic yes needs every reading of it inside.
    assert.isTrue(reach(`file://${cwd}/my%20file`).inside);
    const spaced = { cwd: home.at("my project") };
    const path = NodeURL.pathToFileURL(home.at("my project", "a.txt")).href;
    assert.isFalse(reachOf([{ path }], spaced).inside);
  });

  it("says nothing of a place it cannot tell, in a folder that is reached through a link", () => {
    using home = makeHome();
    const cwd = home.at("door");
    NodeFS.symlinkSync(home.project, cwd);
    NodeFS.symlinkSync("ring", home.at("ring"));
    const many = Array.from({ length: 1_000 }, () => ({ path: "a.txt" }));
    for (const path of ["loop", "loop/b.txt", "a.txt/b.txt", `${cwd}/loop`]) {
      assert.deepEqual(reachOf([{ path }], { cwd }), { outside: [], inside: false }, path);
    }
    assert.deepEqual(reachOf([...many, { path: "b.txt" }], { cwd }).outside, []);
    assert.deepEqual(reachOf([{ path: home.at("ring") }], { cwd }).outside, [home.at("ring")]);
  });

  it("needs a file's own place inside too, for a rename may replace the link there", () => {
    using home = makeHome();
    NodeFS.symlinkSync(NodePath.join(home.project, "a.txt"), home.at("beside"));
    const folders = { cwd: home.project };
    assert.deepEqual(reachOf([{ path: home.at("beside") }], folders), {
      outside: [],
      inside: false,
    });
    assert.isTrue(reachOf([{ path: "inner/new.txt" }], folders).inside);
  });

  it("takes a deleted link for itself, and not for what it leads to", () => {
    using home = makeHome();
    const reach = (path: string) => reachOf([{ path, removed: true }], { cwd: home.project });
    assert.deepEqual(reach("notes.txt"), { outside: [], inside: true });
    assert.deepEqual(reach("docs/config").outside, [home.at("keys", "config")]);
  });

  it("counts the thread's other folders in, and knows no outside without a folder", () => {
    using home = makeHome();
    const touched = [{ path: "docs/config" }, { path: "a.txt" }];
    const workspace = { extraRoots: [home.at("keys")] };
    assert.deepEqual(reachOf(touched, { cwd: home.project, workspace }), {
      outside: [],
      inside: true,
    });
    for (const cwd of [null, "", home.at("gone", "\0")]) {
      assert.deepEqual(reachOf([{ path: "/etc/hosts" }], { cwd }), { outside: [], inside: false });
    }
  });

  it("says inside only of what it knows whole", () => {
    using home = makeHome();
    const inside = (...paths: ReadonlyArray<string>) =>
      reachOf(
        paths.map((path) => ({ path })),
        { cwd: home.project },
      ).inside;
    assert.isTrue(inside("a.txt", "src/new.txt"));
    for (const paths of [[], ["a.txt", "loop"], ["a.txt", " "], ["c:x"], ["a.txt", "notes.txt"]]) {
      assert.isFalse(inside(...paths), paths.join());
    }
    const many = Array.from({ length: 1_001 }, (_, index) => `${index}.txt`);
    assert.isFalse(inside(...many));
    const touched = [...many, "../b.txt"].map((path) => ({ path }));
    assert.deepEqual(reachOf(touched, { cwd: home.project }).outside, [home.at("work", "b.txt")]);
  });
});

it("keeps the end of a long name in sight, of both names of a move", () => {
  const long = `/w/readme.txt${"\u00A0/".repeat(200)}../.ssh/rc`;
  const shown = nameOnOneLine(`${long} -> /w/${"x".repeat(300)}\n.md`);
  const [from, to] = shown.split(" -> ");
  assert.isTrue(from!.startsWith("/w/readme.txt") && from!.endsWith("../.ssh/rc"));
  assert.isTrue(to!.startsWith("/w/xxx") && to!.endsWith("x⏎.md"));
  assert.isBelow(shown.length, 400);
  assert.equal(nameOnOneLine(`/w/${"y".repeat(190)}`), `/w/${"y".repeat(190)}`);
});
