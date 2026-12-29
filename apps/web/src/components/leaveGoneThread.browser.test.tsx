import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { EventId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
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
  rejectPendingCommand,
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
  await expect
    .element(
      page.getByText(
        "Your unsent message stays in “Thread gone-archived”. Unarchive the thread to go on.",
      ),
    )
    .toBeVisible();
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

const other = threadWithHistory("still-here", 1);
const sentMessages = () =>
  dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? [command] : []));
/** What a reload would still ask the server about. */
const isWaiting = (messageId: string) =>
  Object.keys(localStorage).some((key) => key.endsWith(messageId));

/** Another device removes the thread, and its page is left. */
const removed =
  (type: Parameters<typeof removeOnServer>[1]) =>
  async (thread: FakeThread, app: Awaited<ReturnType<typeof openApp>>) => {
    const environment = removeOnServer(thread, type);
    await vi.waitFor(() => expect(app.router.history.location.pathname).not.toContain(thread.id));
    return environment;
  };

it.each([
  { name: "deleted", leave: removed("thread.deleted") },
  { name: "archived", leave: removed("thread.archived") },
  {
    name: "no longer on screen",
    leave: async (thread: FakeThread, app: Awaited<ReturnType<typeof openApp>>) => {
      await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
      await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();
      return { [Symbol.dispose]: () => {} };
    },
  },
])("offers a refused message whose thread is $name", async ({ name, leave }) => {
  const thread = threadWithHistory(`gone-sent-${name.split(/\W/)[0]}`, 1);
  using _environment = installFakeEnvironment([thread, other], {
    ...accepting,
    holdCommand: ({ type }) => type === "message.dispatch",
  });
  await using app = await openAndType(thread, "on its way");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  const { messageId } = sentMessages()[0]!;
  await vi.waitFor(() => expect(isWaiting(messageId)).toBe(true));
  using _left = await leave(thread, app);
  using notice = vi.spyOn(toastManager, "add");

  await rejectPendingCommand("This thread takes no messages.");

  await expect.element(page.getByText("Message not sent")).toBeVisible();
  await vi.waitFor(() => expect(app.router.state.status).toBe("idle"));
  expect(
    notice.mock.calls.flatMap(([{ title, description }]) =>
      title === "Message not sent" ? [description] : [],
    ),
  ).toEqual(["on its way"]);
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  await vi.waitFor(() => expect(copy).toHaveBeenCalledWith("on its way"));
  // Nothing waits any more, so a reload does not say it again.
  expect(isWaiting(messageId)).toBe(false);
});

it("does not claim that a message without an answer was not sent", async () => {
  const thread = threadWithHistory("gone-unanswered", 1);
  using _environment = installFakeEnvironment([thread, other], accepting);
  const minute = Promise.withResolvers<void>();
  // What the client says itself once the server has been silent for a minute.
  const silence = new EnvironmentRpcUnavailableError({
    environmentId: ENVIRONMENT_ID,
    message: "render did not confirm the message within 60 seconds.",
    outcomeUnknown: true,
  });
  const sent = vi.fn(() =>
    Effect.promise(() => minute.promise).pipe(Effect.andThen(Effect.fail(silence))),
  );
  using _dispatch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    ({ type }: { readonly type: string }) =>
      type === "message.dispatch" ? sent() : Effect.succeed({ sequence: 99 }),
  );
  await using app = await openAndType(thread, "maybe there");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText(`Answer 0 for ${other.id}.`)).toBeVisible();

  minute.resolve();

  await expect.element(page.getByText("Message may not have been sent")).toBeVisible();
  await expect.element(page.getByText("Message not sent")).not.toBeInTheDocument();
});
