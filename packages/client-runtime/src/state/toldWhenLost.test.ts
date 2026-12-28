import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { sanitizeThreadErrorMessage } from "../errors/transport.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import { createOrchestrationEnvironmentAtoms } from "./orchestration.ts";
import { toldWhenLost } from "./toldWhenLost.ts";
import { createVcsEnvironmentAtoms } from "./vcs.ts";

const target = { environmentId: EnvironmentId.make("remote") };

const failureOf = <A, E>(run: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const registry = AtomRegistry.make();
    const exit = yield* Effect.exit(
      toldWhenLost({ label: "stop", run: () => run }).run(registry, target),
    );
    registry.dispose();
    return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  });

describe("a command without an answer", () => {
  it.effect("says the connection dropped, and not that the command failed", () =>
    Effect.gen(function* () {
      const reply = yield* Deferred.make<void>();
      yield* Deferred.interrupt(reply);
      expect(yield* failureOf(Deferred.await(reply))).toMatchObject({
        message: "The connection dropped before this finished.",
        outcomeUnknown: true,
      });
    }),
  );

  it.effect("asks to reconnect when it was never sent, in words the thread's banner shows", () =>
    Effect.gen(function* () {
      const error = yield* failureOf(
        Effect.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: "remote",
            message: "Work Mac is not connected.",
          }),
        ),
      );
      expect(error).toMatchObject({ message: "Reconnect to this environment and try again." });
      expect(error).not.toHaveProperty("outcomeUnknown");
      const shown = (error as EnvironmentRpcUnavailableError).message;
      expect(sanitizeThreadErrorMessage(shown)).toBe(shown);
    }),
  );

  it.effect("keeps the server's own refusal", () =>
    Effect.gen(function* () {
      const refusal = new Error("Run is not interruptible");
      expect(yield* failureOf(Effect.fail(refusal))).toBe(refusal);
    }),
  );

  const lineDrops = { run: () => Effect.failCause(Cause.interrupt()) };
  const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, lineDrops as never));
  const { cancelWorktreeSetup } = createVcsEnvironmentAtoms<never, never>(runtime as never);
  const { stopWorkflow } = createOrchestrationEnvironmentAtoms<never, never>(runtime as never);
  const threadId = ThreadId.make("thread");

  it.effect.each([
    {
      name: "while a worktree is set up",
      stop: (registry: AtomRegistry.AtomRegistry) =>
        cancelWorktreeSetup.run(registry, { ...target, input: { threadId } }),
    },
    {
      name: "of a workflow",
      stop: (registry: AtomRegistry.AtomRegistry) =>
        stopWorkflow.run(registry, {
          ...target,
          input: { threadId, subagentId: NodeId.make("subagent") },
        }),
    },
  ])("is what a lost Stop is $name", ({ stop }) =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const exit = yield* Effect.exit(stop(registry));
      registry.dispose();
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
        message: "The connection dropped before this finished.",
      });
    }),
  );

  it.effect("stays an interrupt when the caller itself goes away", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const fiber = yield* Effect.forkChild(
        toldWhenLost({ label: "stop", run: () => Effect.never }).run(registry, target),
        { startImmediately: true },
      );
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      registry.dispose();
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }),
  );
});
