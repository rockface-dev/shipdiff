import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  makeThreadRequestsResolvedAnnouncer,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  NodeId,
  RuntimeRequestId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../test/fakeEnvironment";
import { openApp } from "../test/openApp";
import { useComposerDraftStore } from "./composerDraftStore";
import { clearKeptAnswersEnvironment, keepAnswersOverReload } from "./keptQuestionAnswers";
import {
  questionAttachmentDraftId,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "./questionAttachments";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const editor = page.getByTestId("composer-editor");
const requestId = RuntimeRequestId.make("ask");
type Status = "pending" | "resolved" | "cancelled";

/** A thread whose agent asks two questions at once: one with options, one for an own text. */
function askingThread(name: string, status: Status = "pending"): FakeThread {
  const thread = threadWithHistory(name, 1);
  const last = thread.items.at(-1)!;
  const nodeId = NodeId.make("ask");
  const question = { header: "Plan", multiSelect: false };
  return {
    ...thread,
    runtimeRequests: [
      {
        id: requestId,
        nodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status,
        responseCapability: { type: "message" },
        createdAt: last.updatedAt,
        resolvedAt: status === "pending" ? null : last.updatedAt,
        ...(status === "resolved" ? { answers: { how: "Slowly", why: "Sent elsewhere" } } : {}),
      },
    ],
    items: [
      ...thread.items,
      {
        ...last,
        id: TurnItemId.make(`${name}-ask`),
        nodeId,
        ordinal: last.ordinal + 1,
        type: "user_input_request",
        requestId,
        questions: [
          {
            ...question,
            id: "how",
            question: "How shall it go?",
            options: [
              { label: "Slowly", description: "One step at a time" },
              { label: "At once", description: "All of it" },
            ],
          },
          { ...question, id: "why", question: "Why do you want it?", options: [] },
        ],
      } as unknown as FakeThread["items"][number],
    ],
  };
}

const draftKey = ({ id }: FakeThread) => userInputDraftKey(ENVIRONMENT_ID, id, requestId);
const answersOf = (thread: FakeThread) => usePendingUserInputAnswers.getState()[draftKey(thread)];
const storedKeys = () =>
  Object.keys(localStorage).filter((key) => key.startsWith("t3code:question-answers:"));
const open = ({ id }: FakeThread) => openApp(`/${ENVIRONMENT_ID}/${id}`);
const messageOf = ({ id }: FakeThread) =>
  useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, id))?.prompt ??
  "";

/** Chooses "Slowly" for the first question and types into the second, without sending. */
async function answerHalf(thread: FakeThread, text: string) {
  await using _app = await open(thread);
  await expect.element(page.getByText("How shall it go?").first()).toBeVisible();
  await page.getByRole("button", { name: /Slowly/ }).click();
  await expect.element(page.getByText("Why do you want it?").first()).toBeVisible();
  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text });
  await expect.element(editor).toHaveTextContent(text);
}

/** A new page knows only what the browser stored. */
async function reloadPage() {
  window.dispatchEvent(new Event("beforeunload"));
  const stored = Object.entries(localStorage);
  usePendingUserInputAnswers.setState({}, true);
  usePendingUserInputQuestionIndex.setState({}, true);
  for (const [key, value] of stored) localStorage.setItem(key, value);
  await useComposerDraftStore.persist.rehydrate();
  keepAnswersOverReload(usePendingUserInputAnswers);
}

/** Leaves no answer to the next test. */
const cleanAnswers = (): Disposable => ({
  [Symbol.dispose]: () => {
    usePendingUserInputAnswers.setState({}, true);
    usePendingUserInputQuestionIndex.setState({}, true);
  },
});

it("shows a half-typed answer, the chosen option and the file again after a reload, unsent", async () => {
  using _answers = cleanAnswers();
  const thread = askingThread("ask-reload");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  await answerHalf(thread, "Because the tests are slow");
  useComposerDraftStore
    .getState()
    .addFiles(questionAttachmentDraftId(ENVIRONMENT_ID, thread.id, requestId, "why"), [
      {
        type: "file",
        id: "file",
        name: "timings.txt",
        mimeType: "text/plain",
        sizeBytes: 4,
        file: new File(["slow"], "timings.txt", { type: "text/plain" }),
      },
    ]);

  await reloadPage();
  await using _app = await open(thread);
  await expect.element(page.getByText("How shall it go?").first()).toBeVisible();
  expect(answersOf(thread)).toEqual({
    how: { customAnswer: "", selectedOptionValues: ["Slowly"] },
    why: { customAnswer: "Because the tests are slow" },
  });
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("Because the tests are slow");
  await expect.element(page.getByText("timings.txt").first()).toBeVisible();
  expect(dispatchedCommands().filter(({ type }) => type !== "thread.visit")).toEqual([]);
});

it.each([
  { closed: "cancelled", returned: "Half an answer" },
  { closed: "resolved", returned: "" },
] as const)(
  "lets go of an answer whose question was $closed while the page was closed",
  async ({ closed, returned }) => {
    using _answers = cleanAnswers();
    const thread = askingThread(`ask-${closed}`);
    {
      using _environment = installFakeEnvironment([thread]);
      await answerHalf(thread, "Half an answer");
    }
    using _environment = installFakeEnvironment([askingThread(`ask-${closed}`, closed)]);
    await reloadPage();
    await using _app = await open(thread);
    await vi.waitFor(() => expect(storedKeys()).toEqual([]));
    expect(messageOf(thread)).toBe(returned);
    await expect.element(editor).toHaveTextContent(returned);
  },
);

it("follows another tab, but not over words that storage refused", () => {
  using _answers = cleanAnswers();
  const thread = threadWithHistory("ask-tabs", 1);
  const key = draftKey(thread);
  const type = (customAnswer: string) =>
    usePendingUserInputAnswers.setState({ [key]: { why: { customAnswer } } });
  const otherTab = (customAnswer: string) => {
    const name = storedKeys()[0] ?? "";
    localStorage.setItem(name, JSON.stringify({ why: { customAnswer } }));
    window.dispatchEvent(new StorageEvent("storage", { key: name }));
  };
  type("first");
  otherTab("first and more");
  expect(answersOf(thread)).toEqual({ why: { customAnswer: "first and more" } });
  {
    using _full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    type("first and more, typed here");
  }
  otherTab("older");
  expect(answersOf(thread)).toEqual({ why: { customAnswer: "first and more, typed here" } });
});

it.each([
  { closed: "cancelled", returned: "Half an answer" },
  { closed: "resolved", returned: "" },
] as const)(
  "decides by its own news of a $closed question, after another tab removed the answer",
  ({ closed, returned }) => {
    using _answers = cleanAnswers();
    const thread = askingThread(`ask-other-tab-${closed}`);
    const holds = (customAnswer: string) =>
      usePendingUserInputAnswers.setState({ [draftKey(thread)]: { why: { customAnswer } } });
    holds("Half");
    const name = storedKeys()[0]!;
    const answers = { why: { customAnswer: "Half an answer" } };
    // This tab slept: it hears of the last words only after their entry is gone.
    localStorage.removeItem(name);
    for (const newValue of [JSON.stringify(answers), null]) {
      window.dispatchEvent(new StorageEvent("storage", { key: name, newValue }));
    }
    expect(answersOf(thread)).toEqual(answers);
    // The caret moves in the words that stayed.
    holds("Half an answer");
    expect(storedKeys()).toEqual([]);

    makeThreadRequestsResolvedAnnouncer(
      ENVIRONMENT_ID,
      thread.id,
    )(askingThread(thread.id, closed).runtimeRequests!);
    expect(messageOf(thread)).toBe(returned);
    expect(answersOf(thread)).toBeUndefined();
  },
);

it("removes the answers of a removed computer alone", () => {
  using _answers = cleanAnswers();
  const keyOn = (environment: string) =>
    userInputDraftKey(EnvironmentId.make(environment), "thread", requestId);
  const answers = { why: { customAnswer: "Private words" } };
  usePendingUserInputAnswers.setState({ [keyOn("gone")]: answers, [keyOn("gone-not")]: answers });
  clearKeptAnswersEnvironment(EnvironmentId.make("gone"));
  expect(Object.keys(usePendingUserInputAnswers.getState())).toEqual([keyOn("gone-not")]);
  expect(storedKeys()).toHaveLength(1);
});
