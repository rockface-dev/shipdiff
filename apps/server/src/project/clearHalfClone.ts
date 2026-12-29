import * as Effect from "effect/Effect";

import type { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";

/**
 * Clears what a clone left behind as soon as it fails or is cancelled, before anyone is told.
 * Later the folder may hold a person's own clone. One that is not empty when the clone begins
 * is refused by `prepareClone` and never cleared.
 */
export const clearHalfClone = <A, E, R>(
  repositories: SourceControlRepositoryService["Service"],
  input: { readonly cloneUrl: string; readonly destinationPath: string },
  clone: Effect.Effect<A, E, R>,
) =>
  repositories
    .prepareClone({ remoteUrl: input.cloneUrl, destinationPath: input.destinationPath })
    .pipe(
      Effect.andThen(
        clone.pipe(
          Effect.onError(() =>
            repositories.discardClone(input.destinationPath).pipe(Effect.ignore({ log: true })),
          ),
        ),
      ),
    );
