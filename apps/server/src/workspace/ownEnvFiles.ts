// oxlint-disable effecttsgo/node-builtin-import -- one lstat and two short reads for each file
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings, WorktreeCleanupRules } from "@t3tools/contracts/settings";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type * as VcsProcess from "../vcs/VcsProcess.ts";

/** A longer one is no list of settings, and stays without being compared. */
const COMPARED_BYTES = 1024 * 1024;

/** `keepsOwnEnv`: a worktree with an env file of its own stays. */
export type CleanupRules = WorktreeCleanupRules & { readonly keepsOwnEnv?: boolean };

/**
 * Nothing brings the worktree of a deleted thread back, and on a phone or with a whole project
 * nobody is asked. Somebody who chose "Edited tracked files" was told that `.env` goes.
 */
export const cleanupRulesFor = (
  settings: ServerSettings,
  /** Cleanup reads the project's folder with a deleted thread only. */
  thread:
    | { readonly projectId: ProjectId }
    | { readonly projectId: ProjectId; workspaceRoot: string },
): CleanupRules => {
  const rules = resolveWorktreeCleanup(settings, thread.projectId);
  return "workspaceRoot" in thread && rules.worktreeKeepWhen === "uncommitted-changes"
    ? { ...rules, keepsOwnEnv: true }
    : rules;
};

const sameBytes = async (file: string, other: string) => {
  const [info, otherInfo] = await Promise.all([NodeFSP.lstat(file), NodeFSP.lstat(other)]);
  if (!otherInfo.isFile() || info.size !== otherInfo.size || info.size > COMPARED_BYTES)
    return false;
  const [bytes, otherBytes] = await Promise.all([NodeFSP.readFile(file), NodeFSP.readFile(other)]);
  return bytes.equals(otherBytes);
};

/**
 * The ignored env files that only this worktree holds. One that a setup copied from the
 * repository's main checkout is not among them, nor a link, nor what a package brought.
 */
const ownEnvFiles = Effect.fn("ownEnvFiles")(function* <E>(
  cwd: string,
  git: (args: ReadonlyArray<string>) => Effect.Effect<string, E>,
) {
  const listed = yield* git([
    ..."-c core.fsmonitor=false ls-files -z --others --ignored --exclude-standard --".split(" "),
    ":(glob,icase)**/.env*",
    ":(exclude,glob)**/node_modules/**",
  ]);
  const files = listed.split("\0").filter((file) => /(?:^|\/)\.env[^/]*$/i.test(file));
  if (files.length === 0) return [];
  const common = NodePath.resolve(
    cwd,
    (yield* git(["rev-parse", "--git-common-dir"])).replace(/\r?\n$/, ""),
  );
  const isOwn = async (file: string) => {
    const path = NodePath.join(cwd, file);
    const info = await NodeFSP.lstat(path).catch(() => null);
    if (info !== null && !info.isFile()) return false;
    // A bare repository has no checkout, and a submodule's lies elsewhere.
    if (NodePath.basename(common) !== ".git") return true;
    const main = NodePath.dirname(common);
    if (main === (await NodeFSP.realpath(cwd).catch(() => cwd))) return true;
    return !(await sameBytes(path, NodePath.join(main, file)).catch(() => false));
  };
  return yield* Effect.filter(files, (file) => Effect.promise(() => isOwn(file)), {
    concurrency: 8,
  });
});

/** Why cleanup keeps this worktree, or null. Without an answer from Git it fails, and that keeps it. */
export const ownEnvReason = Effect.fnUntraced(function* (
  cwd: string,
  rules: CleanupRules,
  git: Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">,
) {
  if (rules.keepsOwnEnv !== true) return null;
  const [own] = yield* ownEnvFiles(cwd, (args) =>
    Effect.map(git.execute({ operation: "ownEnvReason", cwd, args }), ({ stdout }) => stdout),
  );
  return own === undefined ? null : `has ignored files (${own})`;
});

/** Without an answer from Git, no list instead of an empty one. */
export const listedOwnEnv = (cwd: string, git: VcsProcess.VcsProcess["Service"]) =>
  ownEnvFiles(cwd, (args) =>
    Effect.map(
      git.run({ operation: "listedOwnEnv", command: "git", cwd, args }),
      ({ stdout }) => stdout,
    ),
  ).pipe(
    Effect.map((files) => ({ ownEnvFiles: files })),
    Effect.orElseSucceed(() => ({})),
  );
