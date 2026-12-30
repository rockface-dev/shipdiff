import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { GitActionsControl } from "~/components/GitActionsControl";
import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { render } from "../../test/render";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const finished = {
  action: "commit",
  branch: { status: "skipped_not_requested" },
  commit: { status: "created", commitSha: "abc1234", subject: "Add notes" },
  push: { status: "skipped_not_requested" },
  pr: { status: "skipped_not_requested" },
  toast: { title: "Committed abc1234", cta: { kind: "none" } },
};

/** The app on a thread, and the button alone: its panel hides it until somebody picks it there. */
async function openGitButton(name: string, changed: boolean) {
  const thread = threadWithHistory(name, 1);
  // A folder of its own: the app refreshes the project's, and Git commands of one folder queue.
  const cwd = `/workspace/${thread.id}`;
  const files = changed ? [{ path: "notes.txt", insertions: 1, deletions: 0 }] : [];
  const scope = new DisposableStack();
  scope.use(installFakeEnvironment([thread]));
  scope.use(
    answerRpc(WS_METHODS.subscribeVcsStatus, () =>
      Stream.concat(
        Stream.succeed({
          _tag: "snapshot",
          local: {
            isRepo: true,
            hasPrimaryRemote: !changed,
            isDefaultRef: false,
            refName: "main",
            hasWorkingTreeChanges: changed,
            workingTree: { files, insertions: files.length, deletions: 0 },
          },
          remote: { hasUpstream: !changed, aheadCount: 0, behindCount: changed ? 0 : 1, pr: null },
        }),
        Stream.never,
      ),
    ),
  );
  await page.viewport(1400, 900);
  const app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`${thread.id}: question 0`).first()).toBeVisible();
  const control = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <GitActionsControl
        target={{ key: thread.id, cwd, name: "render" }}
        threadRef={scopeThreadRef(ENVIRONMENT_ID, thread.id)}
      />
    </RegistryContext.Provider>,
  );
  return {
    control,
    [Symbol.asyncDispose]: async () => {
      await control[Symbol.asyncDispose]();
      await app[Symbol.asyncDispose]();
      scope.dispose();
    },
  };
}

const sentence = "The connection dropped before the answer came. Check whether it was done.";

// A connection that drops interrupts the request.
it.each([
  {
    button: "Commit",
    method: WS_METHODS.gitRunStackedAction,
    lost: () => Stream.fromEffect(Effect.interrupt),
  },
  { button: "Pull", method: WS_METHODS.vcsPull, lost: () => Effect.interrupt },
])("says that $button got no answer", async ({ button, method, lost }) => {
  using _action = answerRpc(method, lost);
  await using app = await openGitButton(`lost-${button.toLowerCase()}`, button === "Commit");
  await app.control.getByRole("button", { name: button, exact: true }).click();
  await expect.element(page.getByText(sentence).first()).toBeVisible();
  // Asked once: a notice goes by itself, and a repeated question would wait for that.
  expect(page.getByText(/^(Action|Pull) failed$/).query()).toBeNull();
});

it("shows a Commit as done that finished before the connection dropped", async () => {
  using _action = answerRpc(
    WS_METHODS.gitRunStackedAction,
    ({ actionId, cwd, action }: { readonly [key in "actionId" | "cwd" | "action"]: string }) =>
      Stream.concat(
        Stream.succeed({ actionId, cwd, action, kind: "action_finished", result: finished }),
        Stream.fromEffect(Effect.interrupt),
      ),
  );
  await using app = await openGitButton("lost-reply-only", true);
  await app.control.getByRole("button", { name: "Commit", exact: true }).click();
  await expect.element(app.control.getByText("Committed abc1234").first()).toBeVisible();
  expect(page.getByText(sentence).query()).toBeNull();
});
