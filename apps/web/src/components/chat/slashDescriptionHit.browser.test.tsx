import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  CLAUDE_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { isSlashDescriptionHit } from "./slashDescriptionHit";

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

const CLAUDE = {
  ...CLAUDE_PROVIDER,
  slashCommands: [
    { name: "batch", description: "Research and plan a large-scale change" },
    { name: "code-review", description: "Look for bugs in the current diff" },
    // "cost" is scattered in the name and whole in the description.
    { name: "cloud-storage", description: "Pick a cost-effective bucket" },
  ],
};
const MODEL = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" };

it.each([
  // Found by the description alone: Enter sends what was typed, unless the row is chosen.
  { typed: "/plan", keys: "{Enter}", row: "/batch", marked: false, sent: "/plan" },
  { typed: "/cost", keys: "{Enter}", row: "/cloud-storage", marked: false, sent: "/cost" },
  { typed: "/plan", keys: "{ArrowDown}{Enter}", row: "/batch", marked: false, taken: "/batch" },
  { typed: "/plan", keys: "{Tab}", row: "/batch", marked: false, taken: "/batch" },
  // Found in the name: marked at once, and Enter takes it.
  { typed: "/code", keys: "{Enter}", row: "/code-review", marked: true, taken: "/code-review" },
  { typed: "/review", keys: "{Enter}", row: "/code-review", marked: true, taken: "/code-review" },
])(
  "$typed and $keys: $row is marked $marked",
  async ({ typed, keys, row, marked, sent, taken }) => {
    const thread = threadWithHistory(`slash-${typed.slice(1)}-${keys.length}`, 1, MODEL);
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: [CLAUDE],
    });
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await page.viewport(1400, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    await cdp().send("Input.insertText", { text: typed });

    const id = `provider-slash-command:claudeAgent:${row.slice(1)}`;
    const isMarked = () =>
      document.querySelector(`[data-composer-item-id="${id}"]`)?.getAttribute("aria-selected");
    await vi.waitFor(() => expect(isMarked()).toBe(String(marked)));
    await userEvent.keyboard(keys);

    const messages = () =>
      dispatchedCommands().flatMap((command) =>
        command.type === "message.dispatch" ? [command.text] : [],
      );
    if (sent !== undefined) {
      await vi.waitFor(() => expect(messages()).toEqual([sent]));
      return;
    }
    await expect.element(editor).toHaveTextContent(taken);
    expect(messages()).toEqual([]);
  },
);

it.each([
  { query: "kill", hit: true },
  { query: "ski", hit: false },
  { query: "note", hit: false },
  { query: "skill:use", hit: true },
])("a skill found by $query is found by its description alone: $hit", ({ query, hit }) => {
  const item = {
    type: "skill",
    label: "/skill:notes",
    description: "Use this skill to write notes",
    skill: { name: "notes", description: "Use this skill to write notes" },
  } as unknown as ComposerCommandItem;
  expect(isSlashDescriptionHit({ kind: "slash-command", query }, item)).toBe(hit);
});
