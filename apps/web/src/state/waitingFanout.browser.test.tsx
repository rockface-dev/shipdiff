import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { type MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { createModelSelection } from "@t3tools/shared/model";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { draftFanoutSelectionsAtom } from "~/components/chat/chatViewSend";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { environmentPresentations } from "./presentation";
import { environmentThreadDetails } from "./threads";
import { restoreWaitingMessages } from "./waitingMessages";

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

const TEXT = "compare these two";
const editor = page.getByTestId("composer-editor");
const waitingKeys = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("t3code:waiting-message:"));
const promptOf = (draftId: DraftId) =>
  useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt ?? "";

/** Serves these threads, and says over HTTP of every other one that it does not exist. */
function installThreads(threads: ReadonlyArray<FakeThread>): Disposable {
  const environment = installFakeEnvironment(threads, {
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const environmentFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const asked = /\/threads\/([^/?]+)/.exec(input instanceof Request ? input.url : String(input));
    return asked && !threads.some(({ id }) => id === decodeURIComponent(asked[1]!))
      ? Response.json(
          {
            _tag: "EnvironmentResourceNotFoundError",
            code: "not_found",
            reason: "thread_not_found",
            traceId: "trace",
          },
          { status: 404 },
        )
      : environmentFetch(input, init);
  };
  return environment;
}

const GPT_5_4 = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4");
const GPT_5_5 = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
const OPUS = createModelSelection(ProviderInstanceId.make("claudeAgent"), "claude-opus-4-6");

/**
 * Sends the text to two models on a line that hangs, and closes the page. After an `uncertain`
 * first try, its first model is skipped until a person allows it again. `leaveFor` opens another
 * thread, and only then does every start fail. `closeNotice` closes the notice that says so.
 */
async function sendToTwoModels(
  name: string,
  {
    uncertain = false,
    leaveFor,
    closeNotice = false,
  }: { uncertain?: boolean; leaveFor?: FakeThread; closeNotice?: boolean } = {},
) {
  const draftId = DraftId.make(`draft-${name}`);
  const threadId = ThreadId.make(`thread-${name}`);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId,
      branch: "main",
      envMode: "worktree",
    });
  const cut = Deferred.makeUnsafe<never, ConnectionTransientError>();
  const launch = vi.fn((): Effect.Effect<never, ConnectionTransientError> => Deferred.await(cut));
  const lost = Effect.fail(
    new ConnectionTransientError({ reason: "transport", detail: "The line was cut." }),
  );
  if (uncertain) {
    launch.mockReturnValueOnce(lost).mockReturnValueOnce(lost);
  }
  // Asked before the threads start. The line hangs only after that.
  using _layout = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  using _environment = installThreads(leaveFor ? [leaveFor] : []);
  await using app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await vi.waitFor(() =>
    Object.assign(
      appAtomRegistry.get(environmentPresentations.presentationsAtom).get(ENVIRONMENT_ID)!
        .serverConfig!.environment.capabilities,
      { requiredWorktreeBootstrap: true },
    ),
  );
  const selectionsAtom = draftFanoutSelectionsAtom(
    scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, threadId)),
  );
  appAtomRegistry.set(selectionsAtom, [GPT_5_4, GPT_5_5]);
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: TEXT });
  await expect.element(editor).toHaveTextContent(TEXT);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  if (uncertain) {
    await expect.element(editor).toHaveTextContent(TEXT);
    appAtomRegistry.set(selectionsAtom, [GPT_5_4, OPUS]);
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(3));
  }
  await expect.element(editor).toHaveTextContent("");
  if (leaveFor) {
    app.router.history.push(`/${ENVIRONMENT_ID}/${leaveFor.id}`);
    await expect.element(page.getByText(`Answer 0 for ${leaveFor.id}.`)).toBeVisible();
    Deferred.doneUnsafe(cut, lost);
    const notice = page.getByRole("dialog", { name: "A background prompt could not be sent" });
    await expect.element(notice).toBeVisible();
    expect(promptOf(draftId)).toBe("");
    expect(waitingKeys()).toHaveLength(1);
    if (closeNotice) {
      await userEvent.click(notice.getByRole("button", { name: "Dismiss notification" }));
      await expect.element(notice).not.toBeInTheDocument();
    }
  }
  window.dispatchEvent(new Event("beforeunload"));
  return draftId;
}

/** A new page knows only what the browser stored, and its locks went with the closed one. */
async function reloadPage(threadStateAtom = environmentThreadDetails.stateAtom) {
  await useComposerDraftStore.persist.rehydrate();
  const locks = vi.spyOn(Navigator.prototype, "locks", "get").mockReturnValue(undefined as never);
  restoreWaitingMessages(threadStateAtom);
  locks.mockRestore();
}

/** The threads that the closed page had started, as the server has them. */
const startedThreads = (waiting = localStorage.getItem(waitingKeys()[0]!)!) =>
  (
    JSON.parse(waiting) as {
      readonly starts: ReadonlyArray<{
        readonly messageId: MessageId;
        readonly threadRef: { readonly threadId: ThreadId };
      }>;
    }
  ).starts.map(({ messageId, threadRef }) => {
    const thread = threadWithHistory(threadRef.threadId, 1);
    const [prompt, ...answer] = thread.items;
    return {
      ...thread,
      items: [{ ...prompt!, messageId, text: TEXT } as FakeThread["items"][number], ...answer],
    };
  });

it("gives a text for several models back when none of its threads was started", async () => {
  const draftId = await sendToTwoModels("fanout-none");
  using _unknown = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("No such thread.")),
  );
  using _environment = installThreads([]);
  await reloadPage();
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(editor).toHaveTextContent(TEXT);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("leaves a text that was changed since to the field that shows it", async () => {
  const draftId = await sendToTwoModels("fanout-changed");
  const [key] = waitingKeys();
  const waiting = JSON.parse(localStorage.getItem(key!)!);
  waiting.draft.prompt += " and more";
  localStorage.setItem(key!, JSON.stringify({ ...waiting, changed: true }));
  useComposerDraftStore.getState().setPrompt(draftId, waiting.draft.prompt);
  window.dispatchEvent(new Event("beforeunload"));
  await reloadPage();
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
  expect(promptOf(draftId)).toBe(`${TEXT} and more`);
});

it("offers it for copying when only some of its threads were started", async () => {
  const draftId = await sendToTwoModels("fanout-some");
  const [started, lost] = startedThreads();
  using _environment = installThreads([started!]);
  await reloadPage((ref) => {
    const stateAtom = environmentThreadDetails.stateAtom(ref);
    if (ref.threadId !== lost!.id) return stateAtom;
    return Atom.make({ ...appAtomRegistry.get(stateAtom), status: "deleted" as const });
  });
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByText("Message may not have been sent")).toBeVisible();
  expect(promptOf(draftId)).toBe("");
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await page.getByText("Copy message", { exact: true }).click();
  expect(copy).toHaveBeenCalledWith(TEXT);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("says nothing when all of its threads were started", async () => {
  const draftId = await sendToTwoModels("fanout-all");
  using _environment = installThreads(startedThreads());
  await reloadPage();
  await using _app = await openApp(`/draft/${draftId}`);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]), { timeout: 8_000 });
  await expect.element(page.getByText("Message may not have been sent")).not.toBeInTheDocument();
  expect(promptOf(draftId)).toBe("");
});

it("keeps the text in one place when a model was skipped", async () => {
  const draftId = await sendToTwoModels("fanout-skipped", { uncertain: true });
  using _environment = installThreads(startedThreads());
  await reloadPage();
  expect(promptOf(draftId)).toBe("");
  await using _app = await openApp(`/draft/${draftId}`);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]), { timeout: 8_000 });
  expect(promptOf(draftId)).toBe("");
});

it.each([0, 1])("keeps the saved draft when storage takes %i of two starts", async (taken) => {
  const setItem = Storage.prototype.setItem;
  const kept: string[] = [];
  const storage = vi.spyOn(Storage.prototype, "setItem");
  storage.mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith("t3code:waiting-message:")) {
      if (kept.length === taken) throw new DOMException("Full.", "QuotaExceededError");
      kept.push(value);
    }
    setItem.call(this, key, value);
  });
  const draftId = await sendToTwoModels(`fanout-full-${taken}`);
  storage.mockRestore();
  // The one that was written down did start, and the other did not.
  using _environment = installThreads(kept.flatMap((waiting) => startedThreads(waiting)));
  await reloadPage();
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(editor).toHaveTextContent(TEXT);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("keeps a text that only a notice still has over a reload", async () => {
  const other = threadWithHistory("fanout-other", 1);
  const draftId = await sendToTwoModels("fanout-left", { leaveFor: other });
  expect(waitingKeys()).toHaveLength(1);
  using _unknown = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("No such thread.")),
  );
  using _environment = installThreads([]);
  await reloadPage();
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(editor).toHaveTextContent(TEXT);
  await vi.waitFor(() => expect(waitingKeys()).toEqual([]));
});

it("forgets such a text when its notice is closed", async () => {
  const other = threadWithHistory("fanout-closing", 1);
  await sendToTwoModels("fanout-closed", { leaveFor: other, closeNotice: true });
  expect(waitingKeys()).toEqual([]);
});
