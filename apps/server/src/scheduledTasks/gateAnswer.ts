import type * as ProcessRunner from "../processRunner.ts";

/**
 * What a finished gate script says: "passed" for exit 0, "skipped" for any other, or why it could
 * not run. A shell answers 126 for a file it may not execute and 127 for a command it cannot find.
 */
export function gateAnswer({
  code,
  stderr,
  stderrTruncated,
}: Pick<ProcessRunner.ProcessRunOutput, "code" | "stderr" | "stderrTruncated">): string {
  if (code === 0) return "passed";
  if (code !== 126 && code !== 127) return "skipped";
  // The end of a long output is cut off, and with it the shell's own line.
  const said = stderrTruncated ? "" : stderr.trim().split(/\r?\n/).at(-1)?.slice(0, 300);
  return `Gate script could not run: ${said || `exit code ${code}`}`;
}
