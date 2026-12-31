import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EventId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const editor = page.getByTestId("composer-editor");

async function type(text: string) {
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
}

it("stops saying that a new thread works when a restart holds its first message", async () => {
  const draftId = DraftId.make("draft-held");
  const threadId = ThreadId.make("thread-held");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const launch = vi.fn((_input: OrchestrationV2ThreadLaunchInput) =>
    Effect.promise(() => answered).pipe(Effect.as({ threadId, resumed: false, sequence: 1 })),
  );
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch as never);
  const unknownThread = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("No such thread.")),
  );
  using _before = installFakeEnvironment([]);
  await using _app = await openApp(`/draft/${draftId}`);
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await type("begin something");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
  const messageId = launch.mock.calls[0]![0].initialMessage!.messageId!;

  await expect.element(page.getByText(/^Working for/)).toBeVisible();

  // The server took it and stopped before the agent began. This is what it has at its next start.
  unknownThread[Symbol.dispose]();
  const history = threadWithHistory(threadId, 1);
  const held = {
    ...history.runs[0]!,
    status: "queued" as const,
    queueHeld: true,
    queuePosition: 1,
    userMessageId: messageId,
    startedAt: null,
    completedAt: null,
  };
  const item = { ...history.items[0]!, messageId, text: "begin something" } as never;
  using _after = installFakeEnvironment([{ ...history, runs: [held], items: [item] }], {
    acceptCommands: true,
  });
  // The send is repeated then, and answered.
  answer();
  const occurredAt = history.items[0]!.updatedAt;
  await vi.waitFor(() =>
    pushThreadEvent({
      id: EventId.make("event-message"),
      type: "message.updated",
      threadId,
      occurredAt,
      payload: {
        createdBy: "user",
        creationSource: "web",
        id: messageId,
        threadId,
        runId: held.id,
        nodeId: null,
        role: "user",
        text: "begin something",
        attachments: [],
        streaming: false,
        createdAt: occurredAt,
        updatedAt: occurredAt,
      },
    } as never),
  );
  await expect.element(page.getByText("1 queued")).toBeVisible();
  await vi.waitFor(() => expect(page.getByText(/^Working for/).query()).toBeNull(), {
    timeout: 4_000,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  // The next message is no longer refused.
  await type("and one more thing");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
});

it("goes on saying that it works when a restart holds only another message", async () => {
  // An earlier run would end the wait: the fake server's thread list lacks its times.
  const thread = threadWithHistory("thread-held-other", 0);
  const history = threadWithHistory(thread.id, 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: ({ type }) => type === "message.dispatch",
  });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(thread.title, { exact: true }).first()).toBeVisible();
  await type("sent from here");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText(/^Working for/)).toBeVisible();

  const messageId = MessageId.make("message-of-a-schedule");
  const occurredAt = history.items[0]!.updatedAt;
  const event = { threadId: thread.id, occurredAt };
  const run = {
    ...history.runs[0]!,
    id: RunId.make("run-of-a-schedule"),
    status: "queued",
    queueHeld: true,
    queuePosition: 1,
    userMessageId: messageId,
    startedAt: null,
    completedAt: null,
  };
  pushThreadEvent({
    ...event,
    id: EventId.make("event-other-message"),
    type: "message.updated",
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: messageId,
      threadId: thread.id,
      runId: run.id,
      nodeId: null,
      role: "user",
      text: "what the schedule wants",
      attachments: [],
      streaming: false,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    },
  } as never);
  pushThreadEvent({
    ...event,
    id: EventId.make("event-other-run"),
    type: "run.created",
    payload: run,
  } as never);
  await expect.element(page.getByText("1 queued")).toBeVisible();
  await expect.element(page.getByText(/^Working for/)).toBeVisible();
});
