// oxlint-disable t3code/no-mock-soup-in-tests -- the native modules cannot load here.
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

const { forkSideChat, setRuntimeMode, startTurn, picked, shells } = vi.hoisted(() => ({
  forkSideChat: vi.fn(),
  setRuntimeMode: vi.fn(),
  startTurn: vi.fn(),
  picked: { current: {} as object },
  shells: new Map<string, object>(),
}));

vi.mock("nitro-ui-navigation", () => ({ useNavigation: vi.fn() }));
vi.mock("../../ui/uikit.ts", () => ({ confirm: vi.fn(), showAlert: vi.fn() }));
vi.mock("./ForkButton.tsx", () => ({ useForkFromRun: vi.fn() }));
vi.mock("./threadCaptainActions.ts", () => ({ setThreadCaptain: vi.fn() }));
vi.mock("../modelPicker/ModelPicker.tsx", () => ({ useThreadPicks: vi.fn() }));
vi.mock("../../i18n/messages.ts", () => ({ m: String, useMessages: vi.fn() }));
vi.mock("../../platform/native.ts", () => ({
  randomUUID: () => "side-chat",
  t3Platform: () => ({
    // Only the second source has a side chat whose creation this device never saw confirmed.
    getSecureItem: (key: string) =>
      key.endsWith("retried")
        ? JSON.stringify({ targetThreadId: "earlier", commandId: "earlier" })
        : undefined,
    setSecureItem: async () => {},
    removeSecureItem: async () => {},
  }),
}));
vi.mock("../../state/newChat.ts", () => ({ newChatDraftAtom: {}, updateNewChat: vi.fn() }));
vi.mock("../../state/server.ts", () => ({ useEnvironmentScope: vi.fn() }));
vi.mock("../../state/threadRun.ts", () => ({
  armLiveActivityForThread: vi.fn(),
  isCurrentQueuedRunEdit: vi.fn(),
  useQueuedRunEdit: vi.fn(),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (_registry: unknown, command: (request: unknown) => void, input: unknown) =>
    AsyncResult.success(command(input)),
}));
vi.mock("../../state/threads.ts", () => ({
  composerSettingsAtom: () => Atom.make(() => picked.current),
  environmentThreadDetails: {},
  environmentThreadShells: {
    threadShellAtom: ({ threadId }: { readonly threadId: string }) =>
      Atom.make(() => shells.get(threadId) ?? null),
  },
  threadEnvironment: { forkSideChat, setRuntimeMode, startTurn },
}));

import { startSideChat } from "./composerLocalCommands.ts";

it.each([
  { source: "asked", pick: undefined, forks: ["side-chat"], runs: "approval-required" },
  { source: "asked", pick: "auto", forks: ["side-chat"], runs: "auto" },
  // The unconfirmed side chat turns out to be in use, so a second pass makes another one.
  {
    source: "retried",
    pick: undefined,
    forks: ["earlier", "side-chat"],
    runs: "approval-required",
  },
  { source: "retried", pick: "auto", forks: ["earlier", "side-chat"], runs: "auto" },
])("runs a side chat of $source with $pick picked as it was sent", async (row) => {
  vi.clearAllMocks();
  shells.clear();
  picked.current = row.pick === undefined ? {} : { runtimeMode: row.pick };
  forkSideChat.mockImplementation(({ input }) => {
    // The source has full access with "Supervised" kept, so the server's side chat is supervised.
    shells.set(input.targetThreadId, {
      runtimeMode: "approval-required",
      archivedAt: null,
      latestRun: input.targetThreadId === "earlier" ? {} : null,
      latestUserMessageAt: null,
    });
    // The user picks another mode for the source while the side chat is on its way.
    picked.current = { runtimeMode: "full-access" };
  });
  const started = await startSideChat({
    source: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make(row.source) },
    prompt: "What does this do?",
    attachments: [],
    draftAttachments: [],
    context: undefined,
    modelSelection: null,
  });
  expect(started._tag).toBe("Started");
  expect(forkSideChat.mock.calls.map(([call]) => call.input.targetThreadId)).toEqual(row.forks);
  expect(setRuntimeMode.mock.calls.map(([call]) => call.input.runtimeMode)).toEqual(
    row.pick === undefined ? [] : [row.pick],
  );
  expect(startTurn.mock.calls.map(([call]) => call.input.runtimeMode)).toEqual([row.runs]);
});
