import type { ConnectionAttemptError } from "@t3tools/client-runtime/connection";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  fakeDriver,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { environmentCatalog } from "./catalog";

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

/** The line to the fake environment. */
const line = (() => {
  const gone = new ConnectionTransientError({ reason: "transport", detail: "The line is gone." });
  const connect = fakeDriver.connect;
  let cut = Deferred.makeUnsafe<never, ConnectionAttemptError>();
  let whole = true;
  let tries = 0;
  vi.spyOn(fakeDriver, "connect").mockImplementation((entry) =>
    Effect.suspend(() => {
      tries += 1;
      if (!whole) return Effect.fail(gone);
      cut = Deferred.makeUnsafe();
      const closed = Deferred.await(cut);
      return connect(entry).pipe(
        Effect.map((lease) => ({ ...lease, session: { ...lease.session, closed } })),
      );
    }),
  );
  return {
    tries: () => tries,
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
const sentMessages = () => dispatchedCommands().filter(({ type }) => type === "message.dispatch");
const stateAtom = environmentCatalog.stateAtom(ENVIRONMENT_ID);

async function type(text: string) {
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
}

const phase = () => Option.getOrThrow(AsyncResult.value(appAtomRegistry.get(stateAtom))).phase;

/** Cuts the line and resolves in the wait after two failed tries, which is 4 to 8 seconds long. */
async function cutUntilLongWait() {
  const before = line.tries();
  line.cut();
  await vi.waitFor(
    () => {
      expect(line.tries()).toBe(before + 2);
      expect(phase()).toBe("backoff");
    },
    { timeout: 8_000 },
  );
}

async function openThread(name: string) {
  const thread = threadWithHistory(name, 0);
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
  await type("say it again");
  return stack;
}

it("tries a lost connection at once when a person presses Enter", async () => {
  await using _app = await openThread("line-hurries");
  await cutUntilLongWait();
  line.mend();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(phase()).toBe("connected"), { timeout: 3_000 });
  await expect.element(editor).toHaveTextContent("say it again");
  expect(sentMessages()).toEqual([]);
});

it("does so too while an earlier message still waits for the line", async () => {
  await using _app = await openThread("line-was-sending");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await expect.element(editor).toHaveTextContent("");
  await cutUntilLongWait();
  await type("and this one");
  line.mend();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(phase()).toBe("connected"), { timeout: 2_000 });
  await expect.element(editor).toHaveTextContent("and this one");
});

it("asks a computer that is off a few times when Enter is tapped, not once per press", async () => {
  await using _app = await openThread("line-stays-gone");
  await cutUntilLongWait();
  const before = line.tries();
  for (let presses = 0; presses < 10; presses += 1) await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(line.tries()).toBeGreaterThan(before));
  expect(line.tries()).toBeLessThanOrEqual(before + 4);
});
