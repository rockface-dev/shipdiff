import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EventId, ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { readComposerDraftPrompt } from "~/composerDraftStore";
import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  ENVIRONMENT_ID,
  answerRpc,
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

const insertText = (text: string) => cdp().send("Input.insertText", { text });

it("gives a message back when only the reply to its rewind got lost", async () => {
  const history = threadWithHistory("lost-rewind", 1);
  const run = history.runs[0]!;
  const at = run.requestedAt;
  const thread = {
    ...history,
    providerThreads: [
      {
        id: ProviderThreadId.make("lost-rewind-provider"),
        driver: "codex",
        providerInstanceId: run.providerInstanceId,
        providerSessionId: "lost-rewind-session",
        appThreadId: history.id,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
      } as unknown as OrchestrationV2ProviderThread,
    ],
  };
  const other = threadWithHistory("lost-rewind-other", 1);
  using _environment = installFakeEnvironment([thread, other]);
  const rewinds: OrchestrationV2Command[] = [];
  using _dispatch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    (command: OrchestrationV2Command) => {
      if (command.type !== "checkpoint.rollback") return Effect.succeed({ sequence: 1 });
      rewinds.push(command);
      // A connection that drops interrupts the request.
      return Effect.interrupt;
    },
  );
  const push = (type: string, payload: unknown) =>
    pushThreadEvent({
      id: EventId.make(`lost-rewind-${type}`),
      type,
      threadId: thread.id,
      occurredAt: at,
      payload,
    } as never);
  await page.viewport(1400, 900);
  await using app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText("lost-rewind: question 0").first()).toBeVisible();
  const scope = { id: "lost-rewind-scope", threadId: thread.id, cwd: "/workspace/render" };
  push("checkpoint-scope.created", { ...scope, runId: null, kind: "root_run", createdAt: at });
  push("checkpoint.captured", {
    id: "lost-rewind-start",
    threadId: thread.id,
    scopeId: scope.id,
    runId: null,
    ordinalWithinScope: 0,
    appRunOrdinal: null,
    status: "ready",
    files: [],
    capturedAt: at,
  });

  await page.getByRole("button", { name: "Edit from here" }).click();
  await page.getByRole("button", { name: "Revert and keep changes" }).click();
  await expect
    .element(page.getByText("The connection dropped before this finished.").first())
    .toBeVisible();
  await userEvent.click(editor);
  await insertText("typed meanwhile");
  await expect.element(editor).toHaveTextContent("typed meanwhile");

  // The thread tells while another one is on the screen.
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
  await expect.element(page.getByText("lost-rewind-other: question 0").first()).toBeVisible();
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const { data } = appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef));
  push("thread.metadata-updated", {
    ...Option.getOrThrow(data).thread,
    rollbackRequestId: rewinds[0]!.commandId,
  });
  expect(readComposerDraftPrompt(threadRef)).toBe("typed meanwhile");
  push("run.updated", { ...run, status: "rolled_back" });
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toBe("typed meanwhile\n\nlost-rewind: question 0"),
  );
  await expect.element(editor).not.toHaveTextContent("question 0");

  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${thread.id}` });
  await expect.element(editor).toMatchTextContent(/typed meanwhile.*lost-rewind: question 0/s);
  await expect
    .element(page.getByText("The connection dropped before this finished."))
    .not.toBeInTheDocument();
});
