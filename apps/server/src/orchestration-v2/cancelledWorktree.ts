import { TaskFolderError } from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

/**
 * Fails when git would refuse to remove a cancelled setup's worktree, or when the branch has a
 * commit of its own. Asked of every checkout before one goes: a removal that is refused halfway
 * has run the project's teardown command and deleted the other repositories of a task folder.
 */
export const makeRequireUntouchedWorktree = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const operation = "ThreadLaunchService.requireUntouchedWorktree";

  return Effect.fn(operation)(function* (worktreePath: string, branch: string | null) {
    const kept = (place: string) =>
      new TaskFolderError({ operation: "remove", detail: `Kept ${place}: it has work in it.` });
    const folder = yield* taskFolders.find(worktreePath);
    const checkouts = (folder?.repositories ?? []).map((entry) => entry.worktreePath);
    if (folder === null || folder.projectIsWorktree) checkouts.push(worktreePath);
    const isCheckout = (target: string) =>
      checkouts.some((checkout) => path.relative(checkout, target) === "");

    const own = branch === null ? [] : [`refs/heads/${branch}`];
    const others = [...(branch === null ? [] : [`--exclude=${branch}`]), "--branches"];
    for (const cwd of checkouts) {
      if (!(yield* fs.exists(cwd))) continue;
      const status = yield* git.execute({
        operation,
        cwd,
        args: ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"],
      });
      // A checkout inside another shows there as an untracked folder. It is asked itself.
      const changed = status.stdout
        .split("\0")
        .some((entry) => entry !== "" && !isCheckout(path.join(cwd, entry.slice(3))));
      if (changed) return yield* kept(cwd);
      const commits = yield* git.execute({
        operation,
        cwd,
        args: ["rev-list", "-1", "HEAD", ...own, "--not", ...others, "--remotes", "--tags", "--"],
      });
      if (commits.stdout !== "") return yield* kept(cwd);
    }

    // What lies beside the checkouts and links of a task folder is in no repository.
    const places = folder === null ? [] : [folder.root];
    for (let place = places.pop(); place !== undefined; place = places.pop()) {
      const here = place;
      if (isCheckout(here) || (yield* Effect.isSuccess(fs.readLink(here)))) continue;
      if ((yield* fs.stat(here)).type !== "Directory") return yield* kept(here);
      places.push(...(yield* fs.readDirectory(here)).map((name) => path.join(here, name)));
    }
  });
});
