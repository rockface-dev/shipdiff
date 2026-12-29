import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EventId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { render } from "../../test/render";
import { toastManager } from "./ui/toast";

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

const editor = page.getByTestId("composer-editor");
const accepting = { acceptCommands: true };

async function openAndType(thread: FakeThread, text: string) {
  const app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
  return app;
}

/** Another device did it: the list drops the thread, and its open subscription says why. */
function removeOnServer(thread: FakeThread, type: "thread.archived" | "thread.deleted") {
  const shown = appAtomRegistry.get(
    environmentThreadDetails.stateAtom(scopeThreadRef(ENVIRONMENT_ID, thread.id)),
  );
  const at = thread.items[0]!.updatedAt;
  const environment = installFakeEnvironment([{ ...thread, deleted: true }], accepting);
  pushThreadEvent({
    id: EventId.make(`event-${thread.id}`),
    type,
    threadId: thread.id,
    occurredAt: at,
    payload: {
      ...Option.getOrThrow(shown.data).thread,
      [type === "thread.archived" ? "archivedAt" : "deletedAt"]: at,
    },
  } as never);
  return environment;
}

function ArchiveHere({ thread }: { readonly thread: FakeThread }) {
  const archive = useAtomCommand(threadEnvironment.archive);
  return (
    <button
      type="button"
      onClick={() =>
        void archive({ environmentId: ENVIRONMENT_ID, input: { threadId: thread.id } })
      }
    >
      Archive here
    </button>
  );
}

function RemoveProjectHere({ onDone }: { readonly onDone: (result: string) => void }) {
  const remove = useAtomCommand(projectEnvironment.delete);
  return (
    <button
      type="button"
      onClick={() =>
        void remove({
          environmentId: ENVIRONMENT_ID,
          input: { projectId: PROJECT_ID, force: true },
        }).then(({ _tag }) => onDone(_tag))
      }
    >
      Remove project here
    </button>
  );
}

// First, so the tests after it show that another device's removal is not taken for its own.
it("says nothing when this window itself archived the thread", async () => {
  const thread = threadWithHistory("gone-own", 1);
  using _environment = installFakeEnvironment([thread], accepting);
  await using app = await openAndType(thread, "mine");
  await using own = await render(
    <AppAtomRegistryProvider>
      <ArchiveHere thread={thread} />
    </AppAtomRegistryProvider>,
  );
  using notice = vi.spyOn(toastManager, "add");
  await own.getByRole("button", { name: "Archive here" }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands().map(({ type }) => type)).toContain("thread.archive"),
  );

  using _after = removeOnServer(thread, "thread.archived");

  await vi.waitFor(() => expect(app.router.history.location.pathname).not.toContain(thread.id));
  await expect.element(editor).toBeVisible();
  expect(notice).not.toHaveBeenCalled();
});

it("says that another device deleted the open thread and carries its text to a new one", async () => {
  const thread = threadWithHistory("gone-deleted", 1);
  using _environment = installFakeEnvironment([thread], accepting);
  await using app = await openAndType(thread, "half a thought");

  using _after = removeOnServer(thread, "thread.deleted");

  await expect.element(page.getByText("This thread is no longer available")).toBeVisible();
  await expect
    .element(page.getByText("Your unsaved edit in “Thread gone-deleted” was kept in the composer."))
    .toBeVisible();
  expect(app.router.history.location.pathname).toMatch(/^\/draft\//);
  await expect.element(editor).toHaveTextContent("half a thought");
  expect(dispatchedCommands()).toEqual([]);
});

it("says that another device archived the open thread, which keeps its text", async () => {
  const thread = threadWithHistory("gone-archived", 1);
  using _environment = installFakeEnvironment([thread], accepting);
  await using app = await openAndType(thread, "for later");

  using _after = removeOnServer(thread, "thread.archived");

  await expect.element(page.getByText("Archived thread")).toBeVisible();
  expect(app.router.history.location.pathname).not.toContain(thread.id);
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ?.prompt,
  ).toBe("for later");
});

it("says nothing when the thread went with the project this window removed long before", async () => {
  const thread = threadWithHistory("gone-with-project", 1);
  using _environment = installFakeEnvironment([thread], accepting);
  using _remove = answerRpc(WS_METHODS.projectsMutate, () => Effect.succeed({}));
  const onDone = vi.fn();
  await using app = await openAndType(thread, "stays there");
  await app.router.navigate({ to: "/settings/about" });
  await using own = await render(
    <AppAtomRegistryProvider>
      <RemoveProjectHere onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  using notice = vi.spyOn(toastManager, "add");
  // Settings keep the mouse from everything else. Not by a locator: it goes by the container's place
  // in the page, which shifts when the app adds or removes an element before it.
  own.container.querySelector("button")!.click();
  await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith("Success"));
  using _after = removeOnServer(thread, "thread.deleted");

  using _clock = { [Symbol.dispose]: () => void vi.useRealTimers() };
  vi.setSystemTime(new Date("2098-01-01T00:00:00.000Z"));
  app.router.history.back();
  await vi.waitFor(() => expect(app.router.history.location.pathname).toMatch(/^\/draft\//));
  await expect.element(editor).toBeVisible();
  expect(notice).not.toHaveBeenCalled();
  expect(
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ?.prompt,
  ).toBe("stays there");
});
