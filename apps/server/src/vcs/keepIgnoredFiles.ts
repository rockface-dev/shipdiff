import { gitConfigEnv } from "./VcsProcess.ts";

/**
 * Git overwrites an ignored file, such as `.env`, that the pulled commits track, and keeps no copy.
 * `git merge` can refuse instead, but `git pull` takes no such option, only the branch's
 * `mergeOptions`. The last value wins, so the person's own options are repeated in it.
 */
export const keepIgnoredFilesEnv = (
  hostEnv: NodeJS.ProcessEnv,
  key: string,
  mergeOptions: string | null,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv =>
  gitConfigEnv(hostEnv, key, `${mergeOptions ?? ""} --no-overwrite-ignore`.trimStart(), platform);
