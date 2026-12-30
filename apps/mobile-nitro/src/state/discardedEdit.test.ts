// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

vi.mock("../platform/native.ts", () => ({
  randomUUID: () => "id",
  t3Platform: () => ({
    readDocumentFile: async () => undefined,
    writeDocumentFile: async () => {},
  }),
}));
vi.mock("../features/notifications/pushRegistration.ts", () => ({
  armLiveActivityForLocalWork: () => {},
}));
vi.mock("../features/voice/voiceSession.ts", () => ({ globalVoiceSession: { cancel: () => {} } }));
vi.mock("../i18n/messages.ts", () => ({ m: String }));
vi.mock("./composerAttachments.ts", () => ({
  clearDraftAttachments: () => {},
  draftAttachmentKeysAtom: Atom.make([]),
  draftImportsPending: () => false,
  draftPastePending: () => false,
  moveDraftAttachments: () => {},
  moveDraftImports: () => {},
  readDraftAttachments: () => [],
}));
vi.mock("./environments.ts", () => ({ environmentCatalog: {} }));
vi.mock("./threads.ts", () => ({
  environmentProjects: {},
  environmentThreadShells: {},
  environmentThreadDetails: {
    statusAtom: () => Atom.make("live"),
    quietThreadAtom: () => Atom.make((get) => ({ projection: { runs: get(runs) } })),
  },
  setComposerModelSelection: () => {},
  threadEnvironment: { snapshotAtom: () => Atom.make(null) },
}));

import { queuedEditDraftKey, readComposerDraft, setComposerDraftText } from "./composerDrafts.ts";
import { discardedEditsAtom, forgetDiscardedEdit } from "./discardedEdit.ts";
import { appAtomRegistry } from "./registry.ts";
import { beginQueuedRunEdit, clearQueuedEditExitNotice } from "./threadRun.ts";

const runId = RunId.make("run-1");
const runs = Atom.make([{ id: runId, status: "queued" }]).pipe(Atom.keepAlive);

/** Edits the waiting message to `text` while the thread's own field holds `own`; then it starts. */
function startWhileEdited(name: string, own: string, text: string) {
  const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make(name) };
  const key = `env:${name}`;
  appAtomRegistry.set(runs, [{ id: runId, status: "queued" }]);
  setComposerDraftText(key, own);
  beginQueuedRunEdit(ref, {
    runId,
    messageId: MessageId.make("message-1"),
    originalText: "original",
    existingAttachments: [],
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    followsThreadSelection: true,
  });
  setComposerDraftText(queuedEditDraftKey(key, runId), text);
  appAtomRegistry.set(runs, [{ id: runId, status: "running" }]);
  return { ref, key };
}

it("keeps the words of an edit it throws away, past the next send", () => {
  const { ref, key } = startWhileEdited("discarded", "other work", "changed");
  expect(readComposerDraft(key).text).toBe("other work");
  expect(readComposerDraft(queuedEditDraftKey(key, runId)).text).toBe("");
  expect(appAtomRegistry.get(discardedEditsAtom)).toEqual({ [key]: "changed" });
  // What a send does.
  clearQueuedEditExitNotice(ref);
  expect(appAtomRegistry.get(discardedEditsAtom)).toEqual({ [key]: "changed" });
  forgetDiscardedEdit(key);
  expect(appAtomRegistry.get(discardedEditsAtom)).toEqual({});
});

it("keeps nothing when the edit goes back into an empty field", () => {
  const { key } = startWhileEdited("recovered", "", "changed");
  expect(readComposerDraft(key).text).toBe("changed");
  expect(appAtomRegistry.get(discardedEditsAtom)).toEqual({});
});
