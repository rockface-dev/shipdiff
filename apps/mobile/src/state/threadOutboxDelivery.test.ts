import {
  acknowledgedThreadMessagesAtom,
  pruneCaughtUpAcknowledgedThreadMessages,
} from "./acknowledged-thread-messages";
import * as Effect from "effect/Effect";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import { afterEach, beforeEach, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  canOperate: true,
  threadLinkMetadata: {} as Record<string, { readonly title: string; readonly projectId: null }>,
  threadState: null as unknown as import("effect/reactivity").Atom.Writable<{
    readonly data: import("effect/Option").Option<{
      readonly messages: ReadonlyArray<{ readonly id: string }>;
    }>;
    readonly sequence: number;
  }>,
  manager: null as unknown as ReturnType<
    typeof import("./thread-outbox-manager").createThreadOutboxManager
  >,
  removePersistedFile: vi.fn(async () => undefined),
  removeOutboxMessage: vi.fn(async (_message: QueuedThreadMessage) => undefined),
  prepareTurnAttachments: vi.fn<typeof import("../lib/attachmentUpload").prepareTurnAttachments>(),
  draftFile: (() => {
    let document = "";
    let writeError: Error | null = null;
    return {
      setDocument(value: unknown) {
        document = JSON.stringify(value);
      },
      setWriteError(error: Error | null) {
        writeError = error;
      },
      Directory: class {
        create() {}
      },
      File: class {
        exists = true;
        parentDirectory = null;

        create() {}

        moveSync() {}

        async text() {
          return document;
        }

        write(value: string) {
          if (writeError) {
            throw writeError;
          }
          document = value;
        }
      },
    };
  })(),
}));

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../lib/launchSettled", () => ({ whenLaunchFresh: () => Promise.resolve() }));

vi.mock("expo-file-system", () => ({
  Directory: harness.draftFile.Directory,
  File: harness.draftFile.File,
  Paths: { document: "/documents" },
}));

vi.mock("../lib/composerImages", () => ({
  removePersistedComposerAttachmentFile: harness.removePersistedFile,
}));

vi.mock("../lib/uuid", () => ({
  uuidv4: () => "00000000-0000-4000-8000-000000000000",
}));

vi.mock("../lib/attachmentUpload", () => ({
  prepareTurnAttachments: harness.prepareTurnAttachments,
}));
vi.mock("./composer-attachment-uploads", () => ({ uploadComposerAttachmentShared: vi.fn() }));

vi.mock("./projects", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentProjects: {
      projectsAtom: Atom.make([
        { environmentId: "environment-1", id: "project-left" },
        { environmentId: "environment-1", id: "project-own" },
      ]),
    },
  };
});

vi.mock("./workspace", () => ({ workspaceConnections: {} }));

vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { configValueAtom: Atom.family(() => Atom.make(null)) } };
});

vi.mock("./git", () => ({ gitEnvironment: {} }));

vi.mock("./orchestration", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    orchestrationEnvironment: {
      threadLinkMetadata: () => Atom.make(() => AsyncResult.success(harness.threadLinkMetadata)),
    },
  };
});

vi.mock("./threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  harness.threadState = Atom.make({
    data: Option.none<{ readonly messages: ReadonlyArray<{ readonly id: string }> }>(),
    sequence: 0,
  }).pipe(Atom.keepAlive);
  return {
    threadEnvironment: {},
    environmentThreadDetails: { stateAtom: () => harness.threadState },
  };
});

vi.mock("./session", () => ({
  environmentSession: {},
  readEnvironmentScope: () => harness.canOperate,
  sessionHasScope: () => harness.canOperate,
}));

vi.mock("./use-thread-outbox", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    editingQueuedMessageIdsAtom: Atom.make<Record<string, boolean>>({}).pipe(Atom.keepAlive),
    dispatchingQueuedMessageIdsAtom: Atom.make({}).pipe(Atom.keepAlive),
    retryingQueuedMessageIdsAtom: Atom.make({}).pipe(Atom.keepAlive),
    threadOutboxShellStatusesAtom: Atom.make(new Map()),
  };
});

vi.mock("./thread-outbox", async () => {
  const { createThreadOutboxManager } = await import("./thread-outbox-manager");
  const { appAtomRegistry } = await import("./atom-registry");
  harness.manager = createThreadOutboxManager({
    registry: appAtomRegistry,
    storage: {
      load: async () => ({ messages: [], errors: [] }),
      write: async () => undefined,
      remove: (message) => harness.removeOutboxMessage(message),
    },
  });
  const manager = harness.manager;
  return {
    threadOutboxManager: manager,
    flushThreadOutbox: async () => undefined,
    confirmThreadOutboxMessageQueued: (message: never) => manager.confirmQueued(message),
    updateThreadOutboxMessage: (message: never, expectedRevision?: number) =>
      manager.update(message, expectedRevision),
    threadOutboxRevision: (messageId: never) => manager.revisionOf(messageId),
  };
});

import {
  clearIssueCommentDraftsEnvironment,
  issueCommentDraftAtom,
} from "@t3tools/client-runtime/state/issues";
import { getMessages } from "gt-react-native";
import * as Option from "effect/Option";
import { unsentWorkNote } from "./unsent-work";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { buildPendingNewTasks } from "./pending-new-tasks-model";
import { pendingThreadCreationOutcomesAtom } from "./pending-thread-creation";
import { threadComposerErrorsAtom } from "./thread-composer-error";
import {
  decodeQueuedThreadMessage,
  encodeQueuedThreadMessage,
  type QueuedThreadMessage,
} from "./thread-outbox-model";
import * as composerDrafts from "./use-composer-drafts";
import { handBackDeletedThreadMessage } from "./deleted-thread-message";
import { recoverFailedThreadDraft } from "./recover-failed-thread-draft";
import { editingQueuedMessageIdsAtom } from "./use-thread-outbox";
import {
  completeQueuedMessageDelivery,
  discardSentNewTaskDrafts,
  prepareQueuedMessageAttachments,
  restoreRejectedQueuedMessage,
} from "./threadOutboxDelivery";

function queuedMessage(input: {
  readonly messageId: string;
  readonly text: string;
  readonly fileUri?: string;
}): QueuedThreadMessage {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    threadId: ThreadId.make("thread-1"),
    messageId: MessageId.make(input.messageId),
    commandId: CommandId.make(`command-${input.messageId}`),
    text: input.text,
    attachments: input.fileUri
      ? [
          {
            id: `file-${input.messageId}`,
            type: "file",
            name: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: 42,
            fileUri: input.fileUri,
          },
        ]
      : [],
    createdAt: "2026-08-24T12:00:00.000Z",
  };
}

function remainingMessages(): ReadonlyArray<QueuedThreadMessage> {
  return Object.values(appAtomRegistry.get(harness.manager.queuedMessagesByThreadKeyAtom)).flat();
}

beforeEach(() => {
  appAtomRegistry.set(acknowledgedThreadMessagesAtom, []);
  appAtomRegistry.set(harness.threadState, { data: Option.none(), sequence: 0 });
  harness.canOperate = true;
  harness.draftFile.setDocument({ schemaVersion: 1, drafts: {} });
});

afterEach(() => {
  appAtomRegistry.set(harness.manager.queuedMessagesByThreadKeyAtom, {});
  appAtomRegistry.set(composerDrafts.composerDraftsAtom, {});
  appAtomRegistry.set(composerDrafts.composerCloudDraftsAtom, { accountId: null, signedOut: {} });
  appAtomRegistry.set(editingQueuedMessageIdsAtom, {});
  appAtomRegistry.set(pendingThreadCreationOutcomesAtom, {});
  appAtomRegistry.set(threadComposerErrorsAtom, {});
  harness.draftFile.setWriteError(null);
  harness.removePersistedFile.mockClear();
  harness.removeOutboxMessage.mockClear();
  harness.prepareTurnAttachments.mockReset();
});

describe("thread outbox attachment preparation", () => {
  it.effect("uses the known next revision after persisting uploaded references", () =>
    Effect.gen(function* () {
      const message = queuedMessage({
        messageId: "message-new-upload-revision",
        text: "upload this file",
        fileUri: "file:///documents/t3-composer-attachments/new.pdf",
      });
      const uploadedAttachments = message.attachments.map((attachment) =>
        attachment.type === "file"
          ? {
              ...attachment,
              uploadedAttachmentId: "pending-new-upload",
              uploadEnvironmentId: message.environmentId,
            }
          : attachment,
      );
      harness.prepareTurnAttachments.mockImplementationOnce((input) =>
        Effect.gen(function* () {
          expect(yield* input.persistUploadedReferences!(uploadedAttachments)).toBe("persisted");
          return {
            status: "ready",
            attachments: [],
            draftAttachments: uploadedAttachments,
            pendingAttachmentIds: ["pending-new-upload"],
          } as const;
        }),
      );
      yield* Effect.promise(() => harness.manager.enqueue(message));
      const revision = harness.manager.revisionOf(message.messageId);

      const result = yield* prepareQueuedMessageAttachments(message);

      expect(result).toMatchObject({
        status: "ready",
        persistedMessage: { attachments: uploadedAttachments },
        deliveryRevision: revision + 1,
      });
      expect(harness.manager.revisionOf(message.messageId)).toBe(revision + 1);
    }),
  );

  it.effect("does not prepare a payload that was already replaced", () =>
    Effect.gen(function* () {
      const message = queuedMessage({ messageId: "message-stale-before-upload", text: "old" });
      yield* Effect.promise(() => harness.manager.enqueue(message));
      const edited = { ...message, text: "new" };
      yield* Effect.promise(() => harness.manager.update(edited));

      expect(yield* prepareQueuedMessageAttachments(message)).toEqual({
        status: "abandoned",
      });
      expect(harness.prepareTurnAttachments).not.toHaveBeenCalled();
      expect(remainingMessages()).toEqual([edited]);
    }),
  );
});

describe("thread outbox drain delivery cleanup", () => {
  it("drops the draft a queued task was sent from when a kill left both on disk", async () => {
    const draft = { text: "Fix the build", attachments: [] };
    const other = { text: "Not sent yet", attachments: [] };
    appAtomRegistry.set(composerDrafts.composerDraftsAtom, {
      "new-task:sent": draft,
      "new-task:other": other,
    });
    await harness.manager.enqueue({
      ...queuedMessage({ messageId: "message-sent", text: draft.text }),
      sourceDraftKey: "new-task:sent",
    });

    await discardSentNewTaskDrafts();

    expect(appAtomRegistry.get(composerDrafts.composerDraftsAtom)).toEqual({
      "new-task:other": other,
    });
    expect(remainingMessages()).toHaveLength(1);
  });

  it.effect(
    "drops an acknowledged row once the open thread catches up, so a reload cannot resurrect it",
    () =>
      Effect.gen(function* () {
        const message = queuedMessage({ messageId: "paged-out-later", text: "Delivered" });
        yield* Effect.promise(() => harness.manager.enqueue(message));
        yield* completeQueuedMessageDelivery(
          message,
          harness.manager.revisionOf(message.messageId),
          7,
        );

        pruneCaughtUpAcknowledgedThreadMessages(
          scopedThreadKey(message.environmentId, message.threadId),
          {
            sequence: 6,
            messages: [],
          },
        );
        expect(appAtomRegistry.get(acknowledgedThreadMessagesAtom)).toEqual([
          { ...message, sequence: 7 },
        ]);

        pruneCaughtUpAcknowledgedThreadMessages(
          scopedThreadKey(message.environmentId, message.threadId),
          {
            sequence: 7,
            messages: [],
          },
        );
        expect(appAtomRegistry.get(acknowledgedThreadMessagesAtom)).toEqual([]);
      }),
  );

  it.effect(
    "keeps an edited message and its files when delivery cleanup loses the revision race",
    () =>
      Effect.gen(function* () {
        const message = queuedMessage({
          messageId: "message-edited",
          text: "original",
          fileUri: "file:///documents/t3-composer-attachments/report.pdf",
        });
        yield* Effect.promise(() => harness.manager.enqueue(message));
        const deliveryRevision = harness.manager.revisionOf(message.messageId);
        const edited = { ...message, text: "edited while the turn delivered" };
        yield* Effect.promise(() => harness.manager.update(edited));

        expect(yield* completeQueuedMessageDelivery(message, deliveryRevision, undefined)).toBe(
          "edited",
        );

        expect(remainingMessages()).toEqual([edited]);
        expect(harness.removePersistedFile).not.toHaveBeenCalled();
      }),
  );

  it.effect("removes the delivered message when no edit was accepted", () =>
    Effect.gen(function* () {
      const message = queuedMessage({ messageId: "message-clean", text: "hello" });
      yield* Effect.promise(() => harness.manager.enqueue(message));
      const deliveryRevision = harness.manager.revisionOf(message.messageId);

      expect(yield* completeQueuedMessageDelivery(message, deliveryRevision, undefined)).toBe(
        "removed",
      );

      expect(remainingMessages()).toEqual([]);
      expect(appAtomRegistry.get(acknowledgedThreadMessagesAtom)).toEqual([message]);
    }),
  );
});

describe("a message whose thread was deleted elsewhere", () => {
  const draftKey = "new-task:restored-orphan";
  const orphan = () =>
    queuedMessage({
      messageId: "orphan",
      text: "Compare the two plans",
      fileUri: "file:///documents/t3-composer-attachments/plans.pdf",
    });
  const draft = () => appAtomRegistry.get(composerDrafts.composerDraftsAtom)[draftKey];

  it("is listed as a draft with its files, in a project that is still there", async () => {
    const message = orphan();
    await harness.manager.enqueue(message);
    await handBackDeletedThreadMessage(message);

    expect(remainingMessages()).toEqual([]);
    expect(harness.removePersistedFile).not.toHaveBeenCalled();
    const [task] = buildPendingNewTasks({
      queuedMessages: [],
      drafts: appAtomRegistry.get(composerDrafts.composerDraftsAtom),
      sendGate: {
        connectedEnvironmentIds: new Set(),
        operableEnvironmentIds: new Set(),
        shellStatuses: new Map(),
        retryingMessageIds: {},
        heldMessageIds: {},
      },
    });
    expect(task).toMatchObject({
      kind: "draft",
      projectId: "project-left",
      draft: { text: message.text, attachments: message.attachments },
    });
  });

  it("stays queued when the draft cannot be stored, and is there once after the retry", async () => {
    const message = orphan();
    await harness.manager.enqueue(message);
    harness.draftFile.setWriteError(new Error("disk full"));
    await expect(handBackDeletedThreadMessage(message)).rejects.toThrow();
    expect(remainingMessages()).toEqual([message]);

    harness.draftFile.setWriteError(null);
    await handBackDeletedThreadMessage(message);
    expect(remainingMessages()).toEqual([]);
    expect(draft()).toMatchObject({ text: message.text, attachments: message.attachments });
  });

  it("goes to its thread's own project after a restart, read back from what was stored", async () => {
    const stored = decodeQueuedThreadMessage(
      JSON.parse(
        JSON.stringify(
          encodeQueuedThreadMessage({
            ...orphan(),
            threadProjectId: ProjectId.make("project-own"),
          }),
        ),
      ),
    );
    await harness.manager.enqueue(stored);
    await handBackDeletedThreadMessage(stored);
    expect(draft()?.project).toMatchObject({ projectId: "project-own" });
  });

  it("leaves the queue only after the draft is on disk with its files, picks and project", async () => {
    const picks = {
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
      runtimeMode: "approval-required" as const,
    };
    const message = { ...orphan(), ...picks };
    await harness.manager.enqueue(message);
    let onDisk = "";
    harness.removeOutboxMessage.mockImplementationOnce(async () => {
      onDisk = await new harness.draftFile.File().text();
      return undefined;
    });
    await handBackDeletedThreadMessage(message);
    expect(JSON.parse(onDisk).drafts[draftKey]).toMatchObject({
      text: message.text,
      attachments: [{ id: "file-orphan" }],
      ...picks,
      project: { projectId: "project-left" },
    });
  });

  it("drops a command that was about the thread alone", async () => {
    const command = { ...queuedMessage({ messageId: "orphan", text: "/goal clear" }) };
    const message = { ...command, restoreToDraft: false as const };
    await harness.manager.enqueue(message);
    await handBackDeletedThreadMessage(message);
    expect(remainingMessages()).toEqual([]);
    expect(draft()).toBeUndefined();
  });
});

describe("thread outbox recovery rollback", () => {
  it("reopens a rejected task with setup edits and every attachment, even above the send cap", async () => {
    const message = queuedMessage({ messageId: "failed-setup", text: "Original prompt" });
    const sourceKey = `${message.environmentId}:${message.threadId}`;
    const targetKey = "new-task:restored-failed-setup";
    const files = Array.from(
      { length: 10 },
      (_, index) =>
        queuedMessage({
          messageId: `attachment-${index}`,
          text: "",
          fileUri: `file:///file-${index}`,
        }).attachments[0]!,
    );
    appAtomRegistry.set(composerDrafts.composerDraftsAtom, {
      [targetKey]: { text: message.text, attachments: files.slice(0, 8) },
      [sourceKey]: { text: "Please include tests", attachments: files.slice(8) },
    });
    await recoverFailedThreadDraft(message);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey)).toMatchObject({
      text: "Original prompt\n\nPlease include tests",
      attachments: files,
    });
    expect(composerDrafts.getComposerDraftSnapshot(sourceKey)).toMatchObject({
      text: "",
      attachments: [],
    });
    await recoverFailedThreadDraft(message);
    expect(composerDrafts.getComposerDraftSnapshot(targetKey).text).toBe(
      "Original prompt\n\nPlease include tests",
    );
  });

  it.effect("restores a rejected new task as its own draft for the project", () =>
    Effect.gen(function* () {
      const message: QueuedThreadMessage = {
        ...queuedMessage({ messageId: "message-creation-restore", text: "new task text" }),
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" },
        creation: {
          projectId: ProjectId.make("project-1"),
          workspaceMode: "local",
          branch: null,
          worktreePath: null,
        },
      };
      yield* Effect.promise(() => harness.manager.enqueue(message));

      expect(yield* restoreRejectedQueuedMessage(message, "rejected by server")).toBe("restored");

      expect(
        composerDrafts.getComposerDraftSnapshot(`new-task:restored-${message.messageId}`),
      ).toMatchObject({
        text: message.text,
        attachments: message.attachments,
        modelSelection: message.modelSelection,
        project: {
          environmentId: message.environmentId,
          projectId: message.creation!.projectId,
          createdAt: message.createdAt,
        },
      });
      expect(remainingMessages()).toEqual([]);
      expect(appAtomRegistry.get(threadComposerErrorsAtom)).toEqual({});
      expect(
        appAtomRegistry.get(pendingThreadCreationOutcomesAtom)[
          `${message.environmentId}:${message.threadId}`
        ],
      ).toEqual({ kind: "failed", message, reason: "rejected by server" });
    }),
  );

  it.effect("rolls a failed recovery merge back so the retry cannot duplicate the text", () =>
    Effect.gen(function* () {
      const message = queuedMessage({ messageId: "message-restore", text: "queued text" });
      const draftKey = `${message.environmentId}:${message.threadId}`;
      appAtomRegistry.set(composerDrafts.composerDraftsAtom, {
        [draftKey]: { text: "typed offline", attachments: [] },
      });
      yield* Effect.promise(() => harness.manager.enqueue(message));

      harness.draftFile.setWriteError(new Error("disk full"));
      expect(yield* restoreRejectedQueuedMessage(message, "too large")).toBe("retry");

      expect(composerDrafts.getComposerDraftSnapshot(draftKey).text).toBe("typed offline");
      expect(remainingMessages()).toEqual([message]);

      harness.draftFile.setWriteError(null);
      expect(yield* restoreRejectedQueuedMessage(message, "too large")).toBe("restored");

      expect(composerDrafts.getComposerDraftSnapshot(draftKey).text).toBe(
        "typed offline\n\nqueued text",
      );
      expect(remainingMessages()).toEqual([]);
      expect(appAtomRegistry.get(threadComposerErrorsAtom)[draftKey]?.message).toBe("too large");
    }),
  );
});

describe("the question before a computer is removed", () => {
  const computer = EnvironmentId.make("environment-1");
  const other = EnvironmentId.make("environment-2");
  const note = async (environmentId = computer) =>
    unsentWorkNote(environmentId, await getMessages());
  const sentence = "\n\nMessages and drafts not yet sent to it are deleted too.";
  const read = async (document: unknown) => {
    appAtomRegistry.set(composerDrafts.composerDraftsAtom, {});
    composerDrafts.resetComposerDraftsLoadState();
    harness.draftFile.setDocument(document);
    await composerDrafts.waitForComposerDraftsLoaded().catch(() => undefined);
  };
  const text = { text: "typed", attachments: [] };
  const waiting = queuedMessage({ messageId: "waiting", text: "", fileUri: "file:///a.pdf" });
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" };
  const project = { environmentId: computer, projectId: "project-1", createdAt: waiting.createdAt };

  it("does not mention unsent work when there is none for that computer", async () => {
    await read({
      schemaVersion: 1,
      drafts: {
        "environment-1:thread-1": { text: " ", attachments: [], modelSelection },
        "environment-2:thread-1": text,
        "new-task:1": { ...text, project: { ...project, environmentId: other } },
      },
      unreadableDrafts: [{ key: "environment-2:thread-2", draft: { text: 1 } }],
    });
    await harness.manager.enqueue({ ...waiting, environmentId: other });
    const comment = issueCommentDraftAtom(other, "https://example.test/1");
    appAtomRegistry.set(comment, { body: "typed", audience: "internal", posting: false });
    expect(await note()).toBe("");
    expect(await note(other)).toBe(sentence);
    clearIssueCommentDraftsEnvironment(appAtomRegistry, other);
  });

  it.each([
    ["an unsent text", { "environment-1:thread-1": text }],
    ["an unsent picture", { "environment-1:thread-1": { ...waiting, text: "" } }],
    ["a new task's draft", { "new-task:1": { ...text, project } }],
    ["a draft of another version", { "environment-1:thread-1": { ...text, runtimeMode: "new" } }],
  ])("mentions %s", async (_kind, drafts) => {
    await read({ schemaVersion: 1, drafts });
    expect(await note()).toBe(sentence);
    expect(await note(other)).toBe("");
  });

  it("mentions a waiting message and an unsent issue comment", async () => {
    await read({ schemaVersion: 1, drafts: {} });
    await harness.manager.enqueue(waiting);
    expect(await note()).toBe(sentence);
    await harness.manager.remove(waiting);
    expect(await note()).toBe("");
    const comment = issueCommentDraftAtom(computer, "https://example.test/1");
    appAtomRegistry.set(comment, { body: "typed", audience: "internal", posting: false });
    expect(await note()).toBe(sentence);
    clearIssueCommentDraftsEnvironment(appAtomRegistry, computer);
  });

  it("says it when the drafts or the queue cannot be read", async () => {
    await read("damaged");
    expect(await note()).toBe(sentence);
    await read({ schemaVersion: 1, drafts: {} });
    const load = vi.spyOn(harness.manager, "load").mockResolvedValueOnce(false);
    expect(await note()).toBe(sentence);
    load.mockRestore();
    expect(await note()).toBe("");
  });
});
