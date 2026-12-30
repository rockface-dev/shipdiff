import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./runtime.ts";
import { createVcsActionManager, createVcsEnvironmentAtoms } from "./vcs.ts";

const environmentId = EnvironmentId.make("remote");
const target = { environmentId, cwd: "/repo" };

/** Both Git commands against an environment whose requests end in `request`. */
const commandsWhere = (request: Effect.Effect<never>) => {
  const runtime = Atom.runtime(
    Layer.merge(
      Layer.succeed(EnvironmentRegistry, {
        run: () => request,
        runStream: () => Stream.fromEffect(request),
      } as never),
      Layer.succeed(EnvironmentCacheStore, {
        clearVcsRefs: () => Effect.void,
      } as never),
    ),
  );
  return {
    manager: createVcsActionManager<never, never>(runtime as never),
    pull: createVcsEnvironmentAtoms<never, never>(runtime as never).pull,
  };
};

describe("a Git action whose connection drops", () => {
  const { manager, pull } = commandsWhere(Effect.interrupt);

  const quiet = { reportFailure: false };

  it.each([
    {
      name: "commit",
      run: (registry: AtomRegistry.AtomRegistry): Promise<AtomCommandResult<unknown, unknown>> =>
        runAtomCommand(
          registry,
          manager.runStackedAction(target),
          { actionId: "one", action: "commit" },
          quiet,
        ),
    },
    {
      name: "pull",
      run: (registry: AtomRegistry.AtomRegistry): Promise<AtomCommandResult<unknown, unknown>> =>
        runAtomCommand(registry, pull, { environmentId, input: { cwd: target.cwd } }, quiet),
    },
  ])("fails with a reason to show: $name", async ({ run }) => {
    const registry = AtomRegistry.make();
    const result = await run(registry);
    const { isRunning } = registry.get(manager.stateAtom(target));
    registry.dispose();
    expect(result._tag === "Failure" && squashAtomCommandFailure(result)).toMatchObject({
      message: "The connection dropped before the answer came. Check whether it was done.",
      outcomeUnknown: true,
    });
    expect(isRunning).toBe(false);
  });

  it("stays an interrupt when the person cancels a push", async () => {
    const registry = AtomRegistry.make();
    const hanging = commandsWhere(Effect.never).manager;
    const push = runAtomCommand(
      registry,
      hanging.runStackedAction(target),
      { actionId: "two", action: "push" },
      quiet,
    );
    await vi.waitFor(() => expect(registry.get(hanging.stateAtom(target)).cancel).toBeTruthy());
    registry.get(hanging.stateAtom(target)).cancel?.();
    const result = await push;
    registry.dispose();
    expect(isAtomCommandInterrupted(result)).toBe(true);
  });
});
