/** Makes `git clean` pass over env files, also inside a folder it would otherwise remove. */
export const KEEP_ENV_FILES = ["-e", ".env*"] as const;

/** Whether `KEEP_ENV_FILES` spares this path. */
export const isEnvFile = (entryPath: string) => /(?:^|\/)\.env/i.test(entryPath);
