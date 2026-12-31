import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// Beside userdata: what "New project" makes, worktrees, the folders of threads without a project,
// and the workflows a person wrote.
const OWN_FILES = ["projects", "worktrees", "scratch", "workflows"];

/** What `t3 uninstall` leaves in a T3 home, for somebody who deletes the rest by hand. */
export const describeKeptFiles = Effect.fn("cli.uninstall.describe_kept_files")(function* (input: {
  readonly baseDir: string;
  readonly userdataDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const kept = yield* Effect.filter(
    OWN_FILES.map((name) => path.join(input.baseDir, name)),
    (folder) =>
      fs.readDirectory(folder).pipe(
        Effect.map((entries) => entries.length > 0),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
        // One that cannot be read may hold something.
        Effect.orElseSucceed(() => true),
      ),
  );
  const threads = `Your threads and settings under ${input.userdataDir} are kept. Delete that directory yourself if you want them gone too.`;
  return kept.length === 0
    ? threads
    : `${threads}\nFiles of your own are kept too: ${kept.join(", ")}. They may exist nowhere else, so copy what you need before you delete ${input.baseDir}.`;
});
