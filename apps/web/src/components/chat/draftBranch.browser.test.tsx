import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { draftNamesBranch } from "./draftNamesBranch";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

/** The project folder stands on `refName` until the app, or a person in a terminal, switches it. */
function projectFolderOn(refName: string) {
  const switched: string[] = [];
  const local = (branch: string) => ({
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: branch === "main",
    refName: branch,
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
  });
  const feeds = new Set<Queue.Queue<unknown>>();
  const goTo = (branch: string) => {
    for (const feed of feeds) {
      Queue.offerUnsafe(feed, { _tag: "localUpdated", local: local(branch) });
    }
  };
  const scope = new DisposableStack();
  scope.use(
    answerRpc(WS_METHODS.subscribeVcsStatus, () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const feed = yield* Queue.unbounded<unknown>();
          feeds.add(feed);
          yield* Queue.offer(feed, { _tag: "snapshot", local: local(refName), remote: null });
          return Stream.fromQueue(feed);
        }),
      ),
    ),
  );
  // A switch waits for the refresh before it, which nobody else answers here.
  scope.use(answerRpc(WS_METHODS.vcsRefreshStatus, () => Effect.succeed({ omitted: true })));
  scope.use(
    answerRpc(WS_METHODS.vcsSwitchRef, (input: { readonly refName: string }) =>
      Effect.sync(() => {
        switched.push(input.refName);
        goTo(input.refName);
        return { refName: input.refName };
      }),
    ),
  );
  return { switched, goTo, [Symbol.dispose]: () => scope.dispose() };
}

/** Opens the app beside a thread of `main`, presses "New thread on main" and types a message. */
async function typeInNewThreadOnMain() {
  const cleanup = new AsyncDisposableStack();
  const thread = threadWithHistory("draft-on-main", 1);
  const shown = threadWithHistory("shown", 1);
  cleanup.use(installFakeEnvironment([thread, shown], { acceptCommands: true }));
  await page.viewport(1400, 900);
  const screen = cleanup.use(await openApp(`/${ENVIRONMENT_ID}/${shown.id}`));
  await userEvent.click(screen.getByText(thread.title).first(), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "New thread on main", exact: true }));
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toMatch(/^\/draft\//));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: "Fix the header" });
  await expect.element(editor).toHaveTextContent("Fix the header");
  return cleanup;
}

const notice = page.getByText("This thread will start on other, not on main.", { exact: true });

it("says before the message goes that the folder is on another branch, and switches it", async () => {
  using folder = projectFolderOn("other");
  await using _app = await typeInNewThreadOnMain();
  await expect.element(notice).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Switch branch", exact: true }));
  await vi.waitFor(() => expect(folder.switched).toEqual(["main"]));
  await expect.element(notice).not.toBeInTheDocument();
  await expect
    .element(page.getByText("Checkout switched, but the thread could not be updated"))
    .not.toBeInTheDocument();
  // The draft keeps its branch, so it also says when the folder leaves it again.
  folder.goTo("other");
  await expect.element(notice).toBeVisible();
});

it("takes only a branch a person opened the draft for", () => {
  const named = {
    branch: "main",
    environmentSelection: "manual",
    envMode: "local",
    worktreePath: null,
    workspaceExplicit: true,
  } as const;
  expect(draftNamesBranch(named)).toBe(true);
  expect(draftNamesBranch({ ...named, branch: null })).toBe(false);
  expect(draftNamesBranch({ ...named, environmentSelection: "auto" })).toBe(false);
  expect(draftNamesBranch({ ...named, envMode: "worktree" })).toBe(false);
  expect(draftNamesBranch({ ...named, worktreePath: "/workspace/other" })).toBe(false);
  const { workspaceExplicit: _, ...followed } = named;
  expect(draftNamesBranch(followed)).toBe(false);
  expect(draftNamesBranch(null)).toBe(false);
});
