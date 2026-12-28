import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { type WorktreeContents, worktreeContentLines } from "./useWorktreeContents";

const files = (...paths: string[]) => ({ paths, count: paths.length });
const UNCHECKED = [
  "Could not check for uncommitted or ignored files. They will be deleted too.",
  "Could not check for commits that only this worktree has. They will be deleted too.",
  "",
];
const noCommits = { onNoBranch: 0, submodules: [] };

describe("worktreeContentLines", () => {
  it("adds nothing to the question for a clean worktree", async () => {
    const clean = Promise.resolve({
      uncommitted: [files()],
      ignored: [files()],
      commits: [noCommits],
    });
    expect(await worktreeContentLines(clean, mSource)).toEqual([]);
  });

  it("counts the files of every checkout and names an .env first", async () => {
    const contents = Promise.resolve({
      uncommitted: [files("app.txt"), files("notes.txt")],
      ignored: [{ ...files("a.log", "b.log", "c.log"), more: true }, files("config/.env.local")],
      commits: [noCommits],
    });
    expect(await worktreeContentLines(contents, mSource)).toEqual([
      "Uncommitted changes that will be lost: 2 (app.txt, notes.txt)",
      "Ignored files that will be deleted: 4+ (config/.env.local, a.log, b.log, …)",
      "",
    ]);
  });

  it("says what was not checked, after what was found", async () => {
    const contents = Promise.resolve({
      uncommitted: [files("app.txt")],
      ignored: [files(), { ...files(".env"), incomplete: true }],
      commits: [noCommits],
      besideUnchecked: true,
    });
    expect(await worktreeContentLines(contents, mSource)).toEqual([
      "Uncommitted changes that will be lost: 1 (app.txt)",
      "Ignored files that will be deleted: 1 (.env)",
      "Could not check for all ignored files. They will be deleted too.",
      "Files beside the repositories were not checked. They will be deleted too.",
      "",
    ]);
  });

  it("names the commits only the worktree has, and says when some were not read", async () => {
    const contents = (commits: WorktreeContents["commits"]) =>
      Promise.resolve({ uncommitted: [], ignored: [], commits });
    const submodules = [
      { name: "lib", count: 1 },
      { name: "lib/inner", count: 100 },
      { name: "b", count: 1 },
      { name: "c", count: 1 },
    ];
    expect(
      await worktreeContentLines(
        contents([{ onNoBranch: 2, submodules }, undefined, { onNoBranch: 1, submodules: [] }]),
        mSource,
      ),
    ).toEqual([
      "Commits on no branch that will be lost: 3",
      "Unpushed commits in submodules that will be deleted: 103+ (lib, lib/inner, b, …)",
      "Could not check for commits that only this worktree has. They will be deleted too.",
      "",
    ]);
  });

  it("keeps a file name from writing a line of the question", async () => {
    const contents = Promise.resolve({
      uncommitted: [files("a\nNothing will be lost.", `${"d/".repeat(60)}end.txt`)],
      ignored: [],
      commits: [noCommits],
    });
    expect(await worktreeContentLines(contents, mSource)).toEqual([
      `Uncommitted changes that will be lost: 2 (a\uFFFDNothing will be lost., …${"d/".repeat(60).slice(-53)}end.txt)`,
      "",
    ]);
  });

  it("says so when the worktree cannot be read, or not in time", async () => {
    const fails = Promise.reject(new Error("offline"));
    expect(await worktreeContentLines(fails, mSource)).toEqual(UNCHECKED);
    expect(await worktreeContentLines(new Promise(() => {}), mSource, 1)).toEqual(UNCHECKED);
  });
});
