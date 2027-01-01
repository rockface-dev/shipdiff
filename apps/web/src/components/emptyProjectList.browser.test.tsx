import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { allEnvironmentShellsBootstrappedAtom } from "~/state/shell";
import { answerRpc, installFakeEnvironment, type FakeDriver } from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

const studio = vi.hoisted(() => ({
  environmentId: "environment-studio",
  on: Promise.withResolvers<void>(),
}));

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  const connect: FakeDriver["connect"] = (entry) =>
    entry.target.environmentId === studio.environmentId
      ? Effect.andThen(
          Effect.promise(() => studio.on.promise),
          fakeDriver.connect(entry),
        )
      : fakeDriver.connect(entry);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, { ...fakeDriver, connect }) };
});

it("says that there are no projects only once the list has come", async () => {
  using _environment = installFakeEnvironment([]);
  const list = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  using _list = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => {
    asked.resolve();
    return Stream.fromEffect(Effect.promise(() => list.promise)).pipe(
      Stream.flatMap(() =>
        Stream.concat(
          Stream.make(
            {
              kind: "snapshot",
              snapshot: {
                schemaVersion: 1,
                snapshotSequence: 1,
                projects: [],
                threads: [],
                archivedThreads: [],
              },
            },
            { kind: "synchronized" },
          ),
          Stream.never,
        ),
      ),
    );
  });
  // Wide enough for the sidebar.
  await page.viewport(1400, 900);
  await using _app = await openApp("/");
  await asked.promise;
  await expect.element(page.getByRole("link", { name: "T3 Code home" })).toBeVisible();
  expect(page.getByText("No projects yet").query()).toBeNull();

  list.resolve();
  const words = page.getByText("No projects yet");
  await expect.element(words.first()).toBeVisible();

  // Known once, known for good: another computer that is tried takes nothing away.
  let gone = false;
  const watch = new MutationObserver(() => {
    gone ||= words.query() === null;
  });
  watch.observe(document.body, { childList: true, subtree: true });
  const known = () => appAtomRegistry.get(allEnvironmentShellsBootstrappedAtom);
  const environmentId = EnvironmentId.make(studio.environmentId);
  const [label, connectionId] = ["studio", "bearer:studio"];
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId, label, connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId,
        label,
        httpBaseUrl: "http://studio.test",
        wsBaseUrl: "ws://studio.test",
      }),
      credential: new BearerConnectionCredential({ token: "token" }),
    }),
  );
  await vi.waitFor(() => expect(known()).toBe(false));
  studio.on.resolve();
  await vi.waitFor(() => expect(known()).toBe(true), { timeout: 5_000 });
  watch.disconnect();
  expect(gone).toBe(false);
  await expect.element(words.first()).toBeVisible();
});
