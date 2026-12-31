import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";

import * as ProcessRunner from "../processRunner.ts";
import { GIT_IS_MISSING } from "./gitIsMissing.ts";
import * as ProjectEnrichment from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

/** What the log says about the folders `one` and `two`, with only `bin` to look for programs in. */
const logOfTwoProjects = Effect.fn("gitIsMissingTest.logOfTwoProjects")(function* (
  git: "none" | "cannot be started",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-git-is-missing-" });
  const bin = path.join(root, "bin");
  yield* fs.makeDirectory(bin);
  if (git === "cannot be started") {
    yield* fs.writeFileString(path.join(bin, "git"), "", { mode: 0o644 });
  }

  // The real runner, so the error is the one a computer without Git gives.
  const layerRunner = Layer.effect(
    ProcessRunner.ProcessRunner,
    Effect.map(ProcessRunner.ProcessRunner, (runner) =>
      ProcessRunner.ProcessRunner.of({
        run: (input) => runner.run({ ...input, env: { ...input.env, PATH: bin } }),
      }),
    ),
  ).pipe(Layer.provide(ProcessRunner.layer));
  const layerEnrichment = ProjectEnrichment.layer.pipe(
    Layer.provide(
      Layer.effect(
        RepositoryIdentityResolver.RepositoryIdentityResolver,
        RepositoryIdentityResolver.make(),
      ).pipe(Layer.provide(layerRunner)),
    ),
    Layer.provide(
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        invalidate: () => Effect.void,
        resolvePath: () => Effect.succeed(null),
      }),
    ),
  );
  const logged: Array<unknown> = [];
  const logger = Logger.make(({ message }) => void logged.push(message));
  yield* Effect.gen(function* () {
    const service = yield* ProjectEnrichment.ProjectEnrichmentService;
    const changes = yield* service.subscribeChanges;
    for (const name of ["one", "two"]) {
      const folder = path.join(root, name);
      yield* fs.makeDirectory(folder);
      yield* service.request(folder);
      // Published after the line in the log.
      yield* PubSub.take(changes);
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(
      layerEnrichment.pipe(
        Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
      ),
    ),
  );
  return logged.map((message) => JSON.stringify(message));
});

it.layer(NodeServices.layer)("a computer without Git", (it) => {
  it.effect("says so in one line, once for all projects", () =>
    Effect.gen(function* () {
      const logged = yield* logOfTwoProjects("none");
      assert.deepEqual(logged, [JSON.stringify([GIT_IS_MISSING])]);
    }),
  );

  it.effect("still tells everything about a Git that cannot be started", () =>
    Effect.gen(function* () {
      const logged = yield* logOfTwoProjects("cannot be started");
      assert.lengthOf(logged, 2);
      for (const message of logged) {
        assert.include(message, "Failed to enrich optional project metadata");
        assert.include(message, "PermissionDenied");
      }
    }),
  );
});
