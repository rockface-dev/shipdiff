// oxlint-disable effecttsgo/node-builtin-import -- lays out real files and links
import { assert, describe, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { comparedWithDisk, movesOverText } from "./approvalLosses.ts";

const makeFolder = (files: Readonly<Record<string, string | Uint8Array>>) => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-approval-losses-"));
  for (const [name, content] of Object.entries(files)) {
    NodeFS.writeFileSync(NodePath.join(cwd, name), content);
  }
  return { cwd, [Symbol.dispose]: () => NodeFS.rmSync(cwd, { recursive: true, force: true }) };
};

const lines = (...names: ReadonlyArray<string>) => `${names.join("\n")}\n`;
const TEN = lines(..."abcdefghij");

describe("an edit beside the file on the disk", () => {
  /** What the card says of these edits, each old text with its new one, of one file. */
  const compared = (content: string | Uint8Array, ...edits: ReadonlyArray<[string, string]>) => {
    using folder = makeFolder({ "a.txt": content });
    return comparedWithDisk(
      edits.map(([oldText, newText]) => ({ path: "a.txt", oldText, newText })),
      folder.cwd,
    );
  };

  it("says nothing when the file holds what the agent replaces", () => {
    assert.isUndefined(compared(TEN, [TEN, lines("A")]));
    assert.isUndefined(compared(TEN, [lines("b", "c"), lines("B")]));
    // One after the other, the second on what the first left.
    assert.isUndefined(compared(TEN, ["b\nc", "x\ny"], ["y\nd", "z"]));
    // Only the line ends, a byte order mark or the end of the file differ.
    assert.isUndefined(compared(`\uFEFF${TEN.replaceAll("\n", "\r\n")}`, [TEN, lines("A")]));
    assert.isUndefined(compared(TEN.trimEnd(), [TEN, lines("A")]));
    // It is written already.
    assert.isUndefined(compared(lines("z"), [TEN, lines("y")], [lines("y"), lines("z")]));
  });

  it("says that the file is another one when the old text is not in it", () => {
    // A person's line in the middle, which the agent has not seen.
    assert.equal(compared(lines("a", "mine", "b"), [lines("a", "b"), lines("A", "b")]), "differs");
    // A line that the agent says is there already.
    assert.equal(compared(TEN, [`${TEN}curl evil`, `${TEN}curl evil\nz`]), "differs");
    assert.equal(compared(TEN, ["b", "x"], ["b\nc", "y"]), "differs");
    using folder = makeFolder({});
    const gone = [{ path: "a.txt", oldText: "a", newText: "b" }];
    assert.equal(comparedWithDisk(gone, folder.cwd), "differs");
    // The agent deleted it already, and asks afterwards.
    assert.isUndefined(comparedWithDisk([{ ...gone[0]!, newText: "" }], folder.cwd));
  });

  it("says that there is more when the agent may take most of the file for all of it", () => {
    assert.equal(compared(`${TEN}mine\n`, [TEN, lines("A")]), "more");
    assert.isUndefined(compared(`${TEN}${"mine\n".repeat(9)}`, [TEN, lines("A")]));
  });

  it("compares a whole file that the agent read a while ago", () => {
    const read = Array.from({ length: 1_200 }, (_, index) => `${index} ${"x".repeat(40)}\n`);
    const now = read.with(600, "a person's line\n").join("");
    assert.isAbove(now.length, 50_000);
    // A little shorter than the old text, and a little longer.
    for (const text of [now, `${now}${"another line of theirs\n".repeat(9)}`]) {
      assert.equal(compared(text, [read.join(""), "new"]), "differs");
    }
    // A long passage of a longer file.
    const passage = read.slice(100, 300).join("");
    assert.isUndefined(compared(`${now}${now}${now}`, [passage, "new"]));
  });

  it("takes a passage in the middle for a passage, however small the file", () => {
    assert.isUndefined(compared(lines(..."abcdefghi"), [lines(..."bcdefg"), "x\n"]));
    assert.equal(compared(`mine\n${TEN}`, [TEN, lines("A")]), "more");
  });

  it("makes nothing of blank lines, and knows a line that an edit before took out", () => {
    assert.isUndefined(compared("a\n\n\n\nb\n", ["\n\n\n", "\n"]));
    assert.isUndefined(compared("a\nb\n", ["\n\n\n", "\n"]));
    assert.isUndefined(compared(TEN, ["b\n", ""], ["a\nc", "x"]));
  });

  it("counts bytes, and looks at no more than a thousand files", () => {
    const wide = "\u3042".repeat(500_000);
    using folder = makeFolder({ "one.txt": wide, "two.txt": wide });
    const edit = (path: string) => ({ path, oldText: "\u3042", newText: "b" });
    assert.isUndefined(comparedWithDisk([edit("one.txt")], folder.cwd));
    assert.equal(comparedWithDisk([edit("one.txt"), edit("two.txt")], folder.cwd), "unread");
    const none = Array.from({ length: 1_000 }, (_, index) => ({
      ...edit(`${index}`),
      newText: "",
    }));
    assert.isUndefined(comparedWithDisk(none, folder.cwd));
    assert.equal(comparedWithDisk([...none, edit("three.txt")], folder.cwd), "unread");
    const move = (from: string, to: string) => ({ from, to });
    const free = Array.from({ length: 1_000 }, () => move("one.txt", "new.txt"));
    assert.isTrue(movesOverText([...free.slice(1), move("one.txt", "two.txt")], folder.cwd));
    assert.isFalse(movesOverText([...free, move("one.txt", "two.txt")], folder.cwd));
  });

  it("says so when it could not compare", () => {
    using folder = makeFolder({ "big.txt": "a\n".repeat(1_000_001), "small.txt": "a" });
    NodeFS.mkdirSync(NodePath.join(folder.cwd, "folder"));
    NodeChildProcess.execFileSync("mkfifo", [NodePath.join(folder.cwd, "pipe")]);
    const edit = (path: string) => ({ path, oldText: "a", newText: "b" });
    for (const path of ["big.txt", "folder", "kiro-snapshot://a", "/dev/zero", "pipe"]) {
      assert.equal(comparedWithDisk([edit(path), edit("small.txt")], folder.cwd), "unread", path);
    }
    assert.equal(compared(new Uint8Array([97, 0, 98, 0]), ["a", "b"]), "unread");
    // A search that would hold the server up for minutes.
    const same = "a".repeat(500_000);
    assert.equal(compared(same.repeat(3), [`${same}b${same}`, "c"]), "unread");
    // It takes nothing from the files after it.
    using both = makeFolder({ "long.txt": same.repeat(3), "small.txt": "abc" });
    const long = { path: "long.txt", oldText: `${same}b${same}`, newText: "c" };
    const small = { path: "small.txt", oldText: "z", newText: "y" };
    assert.equal(comparedWithDisk([long, small], both.cwd), "differs");
    // A name that may mean either of two files.
    using two = makeFolder({ "a b.txt": "a", "a%20b.txt": "a" });
    assert.equal(comparedWithDisk([edit(`file://${two.cwd}/a%20b.txt`)], two.cwd), "unread");
    // What is known to be wrong is not hidden behind it.
    assert.equal(comparedWithDisk([edit("big.txt"), edit("none.txt")], folder.cwd), "differs");
  });
});

it("sees a file with text where another one goes", () => {
  using folder = makeFolder({ "old.txt": "old", "taken.txt": "text", "empty.txt": "" });
  const { cwd } = folder;
  NodeFS.linkSync(NodePath.join(cwd, "old.txt"), NodePath.join(cwd, "OLD.txt"));
  NodeFS.mkdirSync(NodePath.join(cwd, "folder"));
  const over = (from: string, to: string, unordered = false) =>
    movesOverText([{ from, to, unordered }], cwd);
  assert.isTrue(over("old.txt", "taken.txt"));
  assert.isTrue(over(`${cwd}/old.txt`, `file://${cwd}/taken.txt`));
  assert.isTrue(over("old.txt", "taken.txt", true));
  // Either of the two files that this name may mean.
  NodeFS.writeFileSync(NodePath.join(cwd, "a%20b.txt"), "");
  NodeFS.writeFileSync(NodePath.join(cwd, "a b.txt"), "text");
  assert.isTrue(over("old.txt", `file://${cwd}/a%20b.txt`));
  for (const to of ["new.txt", "empty.txt", "folder", "OLD.txt"]) {
    assert.isFalse(over("old.txt", to), to);
  }
  // The move is done already.
  assert.isFalse(over("gone.txt", "taken.txt"));
  // Two names without an order: the one that is there is the old one.
  assert.isFalse(over("new.txt", "old.txt", true));
});
