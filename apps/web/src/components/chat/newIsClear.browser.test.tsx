import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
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

const CLAUDE = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" };

async function openWith(name: string, model?: typeof CLAUDE) {
  await page.viewport(1400, 900);
  const thread = threadWithHistory(name, 1, model);
  const environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
  });
  const app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${name}.`)).toBeVisible();
  return {
    send: async (text: string) => {
      await userEvent.click(page.getByTestId("composer-editor"));
      await cdp().send("Input.insertText", { text });
      await userEvent.keyboard("{Enter}");
    },
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}
const sent = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch"
      ? [{ text: command.text, fresh: command.freshContext }]
      : [],
  );
const announced = page.getByText("Your next message starts a fresh session");

it.each(["/new", "/reset"])("%s starts a fresh session as /clear does", async (typed) => {
  await using app = await openWith(`claude${typed.slice(1)}`, CLAUDE);
  await app.send(typed);
  await expect.element(announced).toBeVisible();
  expect(sent()).toEqual([]);
  await app.send("hello");
  await vi.waitFor(() => expect(sent()).toEqual([{ text: "hello", fresh: true }]));
});

it("keeps the text behind /new for the fresh session, and sends it only then", async () => {
  await using app = await openWith("claude-new-text", CLAUDE);
  await app.send("/new fix the bug");
  await expect.element(announced).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await expect.poll(() => editor.element().textContent).toBe("fix the bug");
  expect(sent()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sent()).toEqual([{ text: "fix the bug", fresh: true }]));
});

it("still sends /new to a provider that takes it as text", async () => {
  await using app = await openWith("codex-new");
  await app.send("/new");
  await vi.waitFor(() => expect(sent().map(({ text }) => text)).toEqual(["/new"]));
});
