import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { CommandId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
  setRuntimeMode: vi.fn(),
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
    threadEnvironment: {
      ...actual.threadEnvironment,
      setRuntimeMode: {
        label: "mode",
        run: (_registry: unknown, target: unknown) => mocks.setRuntimeMode(target),
      } as never,
    },
  };
});

import { render } from "../../../test/render";
import { queuedRunEditDraftId, useComposerDraftStore } from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { followThreadAccessModes } from "../../state/threadAccessMode";
import { ToastProvider } from "../ui/toast";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

function setup() {
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  mocks.setModelSelection = setModelSelection;
  return { setModelSelection };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return {
    environmentId,
    id: ThreadId.make(id),
    modelSelection: stored,
    pendingBackgroundTasks: [],
    source: { activeRunId: null },
  } as unknown as EnvironmentThreadShell;
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  model?: string;
  settings?: UnifiedSettings;
  providers?: ReadonlyArray<ServerProvider>;
  draftTarget?: Parameters<typeof useComposerSelection>[0]["composerDraftTarget"];
  runtimeMode?: RuntimeMode;
  isLocalDraftThread?: boolean;
  pickMode?: RuntimeMode;
}) {
  const { onProviderModelSelectStable, handleRuntimeModeChangeStable } = useComposerSelection({
    environmentId,
    composerDraftTarget: props.draftTarget ?? scopeThreadRef(environmentId, props.thread.id),
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: props.runtime,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: props.settings ?? DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: props.providers ?? providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: props.runtimeMode ?? "full-access",
    isLocalDraftThread: props.isLocalDraftThread ?? false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  const { pickMode } = props;
  if (pickMode) {
    return <button onClick={() => handleRuntimeModeChangeStable(pickMode)}>Pick the mode</button>;
  }
  return (
    <button
      type="button"
      onClick={() =>
        onProviderModelSelectStable(
          props.thread.modelSelection.instanceId,
          props.model ?? stored.model,
        )
      }
    >
      Pick the model
    </button>
  );
}

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("keeps a queued edit's model pick in its own draft", async () => {
  const { setModelSelection } = setup();
  const thread = cursorThread("thread-queued-edit");
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const draftTarget = queuedRunEditDraftId(threadRef, RunId.make("queued-run"));
  await using _screen = await render(
    <Picker thread={thread} runtime={null} model="auto-smart" draftTarget={draftTarget} />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftTarget)?.modelSelectionByProvider[cursor]?.model).toBe(
    "auto-smart",
  );
  expect(store.getComposerDraft(threadRef)).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("keeps a started thread's hidden model when its checked row is picked again", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const codex = ProviderInstanceId.make("codex");
  const sol = createModelSelection(codex, "gpt-6.1-sol", [{ id: "effort", value: "xhigh" }]);
  const thread = {
    environmentId,
    id: ThreadId.make("thread-hidden-model"),
    modelSelection: sol,
  } as EnvironmentThreadShell;
  const codexProviders: ReadonlyArray<ServerProvider> = [
    {
      ...providers[0]!,
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      models: [
        { slug: "gpt-6.1-sol", name: "Sol", isCustom: false, capabilities: {} },
        { slug: "gpt-6-astra", name: "Astra", isCustom: false, isDefault: true, capabilities: {} },
      ],
    },
  ];
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: { [codex]: { hiddenModels: ["gpt-6.1-sol"], modelOrder: [] } },
  };
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="gpt-6.1-sol"
        settings={settings}
        providers={codexProviders}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(environmentId, thread.id));
  expect(draft?.modelSelectionByProvider[codex]?.model).not.toBe("gpt-6-astra");
  for (const [call] of setModelSelection.mock.calls) {
    expect(call).not.toMatchObject({ input: { modelSelection: { model: "gpt-6-astra" } } });
  }
});

const heldMode = (threadId: ThreadId) =>
  useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(environmentId, threadId))
    ?.runtimeMode ?? null;

it("saves the access mode on the thread at once, also while a queued message is edited", async () => {
  mocks.setRuntimeMode.mockReset().mockReturnValue(Effect.succeed({ sequence: 1 }));
  const thread = cursorThread("thread-mode");
  appAtomRegistry.set(shellAtom(thread.id), { ...thread, runtimeMode: "full-access" });
  const threadRef = scopeThreadRef(environmentId, thread.id);
  await using _screen = await render(
    <Picker
      thread={thread}
      runtime={null}
      pickMode="approval-required"
      draftTarget={queuedRunEditDraftId(threadRef, RunId.make("queued-run"))}
    />,
  );
  await page.getByRole("button", { name: "Pick the mode" }).click();
  await vi.waitFor(() =>
    expect(mocks.setRuntimeMode).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId: thread.id, runtimeMode: "approval-required" },
    }),
  );
  await vi.waitFor(() => expect(heldMode(thread.id)).toBeNull(), { timeout: 5_000 });
});

it("says that a refused access mode is not saved, and keeps only a stricter one", async () => {
  mocks.setRuntimeMode.mockReset().mockReturnValue(
    Effect.fail(
      new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("mode"),
        commandType: "thread.runtime-mode.set",
        message: "Stop the current turn to change the runtime mode.",
      }),
    ),
  );
  const strict = cursorThread("thread-mode-refused");
  const wide = cursorThread("thread-mode-refused-wide");
  appAtomRegistry.set(shellAtom(strict.id), { ...strict, runtimeMode: "full-access" });
  appAtomRegistry.set(shellAtom(wide.id), { ...wide, runtimeMode: "approval-required" });
  await using _screen = await render(
    <ToastProvider timeout={0}>
      <Picker thread={strict} runtime={null} pickMode="approval-required" />
      <Picker thread={wide} runtime={null} runtimeMode="approval-required" pickMode="full-access" />
    </ToastProvider>,
  );
  for (const button of page.getByRole("button", { name: "Pick the mode" }).elements()) {
    (button as HTMLButtonElement).click();
  }
  await expect.element(page.getByText("Setting not saved")).toBeVisible();
  await expect.element(page.getByText(/Stop the current turn/)).toBeVisible();
  expect(heldMode(strict.id)).toBe("approval-required");
  expect(heldMode(wide.id)).toBeNull();
});

it("lets go of a wider mode an old draft of the thread holds, and leaves local drafts", async () => {
  mocks.setRuntimeMode.mockReset();
  const [old, local] = [cursorThread("thread-old-mode"), cursorThread("thread-local-mode")];
  for (const thread of [old, local]) {
    appAtomRegistry.set(shellAtom(thread.id), { ...thread, runtimeMode: "approval-required" });
    useComposerDraftStore
      .getState()
      .setRuntimeMode(scopeThreadRef(environmentId, thread.id), "full-access");
  }
  const localKey = scopedThreadKey(scopeThreadRef(environmentId, local.id));
  useComposerDraftStore.setState({ draftThreadsByThreadKey: { [localKey]: {} as never } });
  const stop = followThreadAccessModes();
  try {
    await vi.waitFor(() => expect(heldMode(old.id)).toBeNull());
    expect(heldMode(local.id)).toBe("full-access");
  } finally {
    stop();
    useComposerDraftStore.setState({ draftThreadsByThreadKey: {} });
  }
  // A thread that is not started has nothing on the server to save the mode on.
  await using _screen = await render(
    <Picker thread={local} runtime={null} pickMode="auto" isLocalDraftThread />,
  );
  await page.getByRole("button", { name: "Pick the mode" }).click();
  expect(heldMode(local.id)).toBe("auto");
  expect(mocks.setRuntimeMode).not.toHaveBeenCalled();
});
