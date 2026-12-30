import type { ConnectionAttemptError } from "@t3tools/client-runtime/connection";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { EventId } from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  fakeDriver,
  installFakeEnvironment,
  pushThreadEvent,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

/** The line to the fake environment. */
const line = (() => {
  const gone = new ConnectionTransientError({ reason: "transport", detail: "The line is gone." });
  const connect = fakeDriver.connect;
  let cut = Deferred.makeUnsafe<never, ConnectionAttemptError>();
  let whole = true;
  vi.spyOn(fakeDriver, "connect").mockImplementation((entry) =>
    Effect.suspend(() => {
      if (!whole) return Effect.fail(gone);
      cut = Deferred.makeUnsafe();
      const closed = Deferred.await(cut);
      return connect(entry).pipe(
        Effect.map((lease) => ({ ...lease, session: { ...lease.session, closed } })),
      );
    }),
  );
  return {
    cut: () => {
      whole = false;
      Deferred.doneUnsafe(cut, Effect.fail(gone));
    },
    mend: () => {
      whole = true;
    },
  };
})();

const editor = page.getByTestId("composer-editor");
const sentMessages = () =>
  dispatchedCommands().flatMap((command) => (command.type === "message.dispatch" ? [command] : []));
async function type(text: string) {
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
}

/** Opens an empty thread and sends a message that the server does not answer. */
async function send(name: string, over: Partial<FakeThread> = {}) {
  // Without an earlier run: the fake server's thread list lacks the times of one.
  const thread: FakeThread = { ...threadWithHistory(name, 0), ...over };
  const stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], {
      acceptCommands: true,
      holdCommand: ({ type }) => type === "message.dispatch",
    }),
  );
  stack.defer(line.mend);
  stack.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  await expect.element(page.getByText(thread.title, { exact: true }).first()).toBeVisible();
  await type("are you there");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  if (!over.captain) await expect.element(page.getByText(/Working for/)).toBeVisible();
  return stack;
}

it("says that a sent message waits for the line, in place of a running clock", async () => {
  await using _app = await send("line-waits");
  line.cut();
  await expect.element(page.getByText("Waiting for connection…")).toBeVisible();
  await expect.element(page.getByText(/Working for/)).not.toBeInTheDocument();
  await expect.element(page.getByText("Thinking")).not.toBeInTheDocument();

  line.mend();
  await expect.element(page.getByText(/Working for/), { timeout: 10_000 }).toBeVisible();
  await expect.element(page.getByText("Waiting for connection…")).not.toBeInTheDocument();
});

it("says it in a captain's chat too, where the captain would be writing a reply", async () => {
  await using _app = await send("line-captain", { captain: true });
  // Three dots, and words that only a screen reader gets.
  const writing = page.getByText("Writing a reply", { exact: true });
  await expect.element(writing).toBeInTheDocument();
  line.cut();
  await expect.element(page.getByText("Waiting for connection…")).toBeVisible();
  await expect.element(writing).not.toBeInTheDocument();
});

it("keeps the clock for a message that the server has, while its run starts", async () => {
  await using _app = await send("line-had-it");
  const { messageId } = sentMessages()[0]!;
  const { id, runs, items } = threadWithHistory("line-had-it", 1);
  const at = { threadId: id, occurredAt: runs[0]!.requestedAt };
  pushThreadEvent({
    ...at,
    id: EventId.make("event-run"),
    type: "run.created",
    payload: { ...runs[0]!, userMessageId: messageId, status: "starting", completedAt: null },
  } as never);
  pushThreadEvent({
    ...at,
    id: EventId.make("event-message"),
    type: "turn-item.updated",
    payload: { ...items[0]!, messageId, text: "are you there" },
  } as never);
  await expect.element(page.getByRole("button", { name: /^Stop/ }).first()).toBeVisible();

  line.cut();
  await expect
    .element(page.getByText("Render scenarios is reconnecting"), { timeout: 8_000 })
    .toBeVisible();
  await expect.element(page.getByText(/Working for/)).toBeVisible();
  await expect.element(page.getByText("Waiting for connection…")).not.toBeInTheDocument();
});
