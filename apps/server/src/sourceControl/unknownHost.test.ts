import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as SourceControlProviderRegistry from "./SourceControlProviderRegistry.ts";

// Real Git, and no forge that is known.
const layerTest = Layer.effect(
  SourceControlProviderRegistry.SourceControlProviderRegistry,
  SourceControlProviderRegistry.makeWithProviders([]),
).pipe(
  Layer.provide(VcsDriverRegistry.layer),
  Layer.provide(TestSourceControlHost.layer()),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "unknown-host-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const messageFor = Effect.fn(function* (remote: string) {
  const fs = yield* FileSystem.FileSystem;
  const vcs = yield* VcsProcess.VcsProcess;
  const registry = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "unknown-host-" });
  for (const args of [["init"], ["remote", "add", "origin", remote]]) {
    yield* vcs.run({ operation: "unknown-host-test", command: "git", args, cwd });
  }
  const provider = yield* registry.resolve({ cwd });
  const error = yield* provider
    .createChangeRequest({
      cwd,
      baseRefName: "main",
      headSelector: "feature",
      title: "Title",
      bodyFile: "body.md",
    })
    .pipe(Effect.flip);
  return error.message;
});

const REST =
  "Connect that host under Settings → Source control & issues, or open the pull request on its website.";

it.effect("says what to do when the host of a pull request is not known", () =>
  Effect.gen(function* () {
    assert.equal(
      yield* messageFor("git@git.example.test:team/app.git"),
      `Pull requests are not set up for git.example.test. ${REST}`,
    );
    assert.equal(
      yield* messageFor("/srv/git/app.git"),
      `Pull requests are not set up for this repository's host. ${REST}`,
    );
    // A host that is known by name, whose integration is left out.
    assert.match(yield* messageFor("git@github.com:team/app.git"), /No github source control/);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
