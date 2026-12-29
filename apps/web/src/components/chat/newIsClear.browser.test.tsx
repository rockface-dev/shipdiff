import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

const CLAUDE = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" };

async function openWith(name: string, model?: typeof CLAUDE, commands: string[] = []) {
  await page.viewport(1400, 900);
  const thread = threadWithHistory(name, 1, model);
  const environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [
      CODEX_PROVIDER,
      {
        ...CLAUDE_PROVIDER,
        slashCommands: [...CLAUDE_PROVIDER.slashCommands, ...commands.map((name) => ({ name }))],
      },
    ],
  });
  const app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
  await expect.element(page.getByText(`Answer 0 for ${name}.`)).toBeVisible();
  return {
    type: async (text: string) => {
      await userEvent.click(page.getByTestId("composer-editor"));
      await cdp().send("Input.insertText", { text });
    },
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

it.each([
  { typed: "/new", command: "new-page" },
  { typed: "/reset", command: "reset-db" },
])("$typed is not taken for $command", async ({ typed, command }) => {
  await using app = await openWith(`beside-${command}`, CLAUDE, [command]);
  await app.type(typed);
  const row = `[data-composer-item-id="provider-slash-command:claudeAgent:${command}"]`;
  await vi.waitFor(() => expect(document.querySelector(row)).not.toBeNull());
  await userEvent.keyboard("{Enter}");
  await expect.element(announced).toBeVisible();
  await expect.element(page.getByTestId("composer-editor")).not.toHaveTextContent(typed);
  expect(sent()).toEqual([]);
});

it.each([
  { query: "new", clears: true, skill: "new-page", unmarked: true },
  { query: "Reset", clears: true, skill: "reset-db", unmarked: true },
  // The person asks for a skill by name.
  { query: "new", clears: true, skill: "new", unmarked: false },
  { query: "new", clears: false, skill: "new-page", unmarked: false },
])("/$query that clears: $clears leaves $skill unmarked: $unmarked", (row) => {
  const item = {
    type: "skill",
    label: `/skill:${row.skill}`,
    description: "",
    skill: { name: row.skill },
  } as unknown as ComposerCommandItem;
  const trigger = { kind: "slash-command", query: row.query } as const;
  expect(isSlashDescriptionHit(trigger, item, row.clears)).toBe(row.unmarked);
});

const editor = page.getByTestId("composer-editor");

async function openBesideSkills(
  thread: FakeThread,
  path = `/${ENVIRONMENT_ID}/${thread.id}`,
  beforeRender?: () => void,
) {
  await page.viewport(1400, 900);
  const skills = ["reset-db", "clear-cache"].map((name) => ({
    name,
    path: `/skills/${name}/SKILL.md`,
    enabled: true,
  }));
  const environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [
      { ...CODEX_PROVIDER, skills },
      { ...CLAUDE_PROVIDER, skills },
    ],
  });
  const app = await openApp(path, beforeRender);
  await expect.element(editor).toBeVisible();
  return {
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

/** Types over what the field holds and presses Enter, which must take the skill and send nothing. */
async function expectEnterTakes(
  skill: string,
  text: string,
  driver = "claudeAgent",
  pressEnter: () => Promise<unknown> = () => userEvent.keyboard("{Enter}"),
) {
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
  await cdp().send("Input.insertText", { text });
  const row = `[data-composer-item-id="skill:${driver}:${skill}"]`;
  await vi.waitFor(() =>
    expect(document.querySelector(row)?.getAttribute("aria-selected")).toBe("true"),
  );
  await pressEnter();
  await expect.poll(() => editor.element().textContent).toContain(skill);
  expect(sent()).toEqual([]);
}

it.each([
  { text: "please run /reset", model: CLAUDE, skill: "reset-db" },
  { text: "/new and then /reset", model: CLAUDE, skill: "reset-db" },
  { text: "Please use /clear", model: undefined, skill: "clear-cache" },
])("Enter behind $text still takes $skill", async ({ text, model, skill }) => {
  const thread = threadWithHistory(`middle-${text.length}`, 1, model);
  await using _app = await openBesideSkills(thread);
  await expectEnterTakes(skill, text, model ? "claudeAgent" : "codex");
});

it("Enter behind /reset takes the skill where only Mod+Enter sends", async () => {
  const thread = threadWithHistory("reset-mod-enter", 1, CLAUDE);
  await using _app = await openBesideSkills(thread, undefined, () =>
    __setClientSettingsForTests({ ...getClientSettings(), sendShortcut: "mod-enter" }),
  );
  await expectEnterTakes("reset-db", "/reset");
});

it("Enter of a software keyboard behind /reset takes the skill", async () => {
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchFirst = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = realMatchMedia(query);
    if (query === "(pointer: coarse)") Object.defineProperty(list, "matches", { value: true });
    return list;
  });
  await using _app = await openBesideSkills(threadWithHistory("reset-touch", 1, CLAUDE));
  // Such a key has no `code`, and the page does not always see that the keyboard is open.
  await expectEnterTakes("reset-db", "/reset", "claudeAgent", () =>
    cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      windowsVirtualKeyCode: 13,
    }),
  );
});

it("Enter behind /reset takes the skill in a thread that has not started", async () => {
  const store = useComposerDraftStore.getState();
  const draftId = DraftId.make("draft-reset");
  const thread = threadWithHistory("reset-unstarted", 1);
  store.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: thread.id,
  });
  store.setModelSelection(draftId, CLAUDE, { explicit: true });
  await using _app = await openBesideSkills(
    threadWithHistory("reset-other", 1, CLAUDE),
    `/draft/${draftId}`,
  );
  await expectEnterTakes("reset-db", "/reset");
});

it("Enter behind /reset takes the skill beside an image", async () => {
  const thread = threadWithHistory("reset-image", 1, CLAUDE);
  const file = new File(["image"], "shot.png", { type: "image/png" });
  useComposerDraftStore.getState().addImages(scopeThreadRef(ENVIRONMENT_ID, thread.id), [
    {
      type: "image",
      id: "shot",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
      file,
    },
  ]);
  await using _app = await openBesideSkills(thread);
  await expectEnterTakes("reset-db", "/reset");
});

it("Enter behind /reset takes the skill in the edit of a queued message", async () => {
  const base = threadWithHistory("reset-edit", 1, CLAUDE);
  const queued = {
    ...base.runs[0]!,
    id: RunId.make("queued-run"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-user"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  await using _app = await openBesideSkills({ ...base, runs: [...base.runs, queued] });
  await userEvent.click(page.getByLabelText("Edit queued message"));
  await expect.poll(() => editor.element().textContent).toContain("Queued message");
  await expectEnterTakes("reset-db", "/reset");
  expect(dispatchedCommands().map(({ type }) => type)).not.toContain("queued-run.edit");
});

it("Enter behind /reset takes the skill in the answer to a question", async () => {
  const base = threadWithHistory("reset-answer", 1, CLAUDE);
  const last = base.items.at(-1)!;
  const requestId = RuntimeRequestId.make("ask");
  const nodeId = NodeId.make("ask");
  const request = {
    id: requestId,
    nodeId,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "user_input" as const,
    status: "pending" as const,
    responseCapability: { type: "message" as const },
    createdAt: last.updatedAt,
    resolvedAt: null,
  };
  const question = {
    ...last,
    id: TurnItemId.make("reset-answer-ask"),
    nodeId,
    ordinal: last.ordinal + 1,
    type: "user_input_request",
    requestId,
    questions: [
      { id: "why", header: "Plan", question: "What shall run?", options: [], multiSelect: false },
    ],
  } as unknown as FakeThread["items"][number];
  await using _app = await openBesideSkills({
    ...base,
    runtimeRequests: [request],
    items: [...base.items, question],
  });
  await expect.element(page.getByText("What shall run?").first()).toBeVisible();
  const before = dispatchedCommands().length;
  await expectEnterTakes("reset-db", "/reset");
  expect(
    dispatchedCommands()
      .slice(before)
      .map(({ type }) => type),
  ).not.toContain("runtime-request.respond");
});

it("keeps the text behind /new for the fresh session, and sends it only then", async () => {
  await using app = await openWith("claude-new-text", CLAUDE);
  await app.send("/new fix the bug");
  await expect.element(announced).toBeVisible();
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
