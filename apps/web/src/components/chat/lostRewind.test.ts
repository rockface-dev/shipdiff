import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { CommandId, EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { awaitLostRewind } from "./lostRewind";

const threadRef = { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t") };
const requestId = CommandId.make("rewind");
const lostReply = new EnvironmentRpcUnavailableError({
  environmentId: "env-1",
  message: "The connection dropped before this finished.",
  outcomeUnknown: true,
});

/** A thread of three turns, rewound to after the first, whose rewind ended with `error`. */
function rewind(error: unknown = lostReply, statusThen = "cached") {
  const base = makeThreadProjectionFixture();
  const turns = (status: string, count = 3) =>
    Array.from({ length: count }, (_, index) => ({
      id: RunId.make(`run-${index + 1}`),
      ordinal: index + 1,
      status: index === 1 || index === 2 ? status : "completed",
    }));
  const state = (status: string, thread: object, runs: ReadonlyArray<object>) => ({
    status,
    data: Option.some({ ...base, thread: { ...base.thread, ...thread }, runs }),
  });
  const atom = Atom.make(state("live", {}, turns("completed"))).pipe(Atom.keepAlive);
  vi.spyOn(environmentThreadDetails, "stateAtom").mockReturnValue(atom as never);
  const onLost = vi.fn();
  const failed = awaitLostRewind({ threadRef, turnCount: 1, requestId, onLost });
  appAtomRegistry.set(atom, state(statusThen, {}, turns("completed")));
  let outcome: unknown = "waiting";
  void failed(error).then(
    (unrestored) => (outcome = unrestored),
    (reason: Error) => (outcome = reason.message),
  );
  return {
    onLost,
    /** The thread's next state from the server; `runs` is the state of the turns to go. */
    tell: async (thread: object, runs: string, count?: number) => {
      appAtomRegistry.set(atom, state("live", thread, turns(runs, count)));
      await Promise.resolve();
    },
    outcome: async () => {
      // Everything here settles in microtasks.
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      return outcome;
    },
  };
}

describe("a rewind whose reply got lost", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useComposerDraftStore.setState({ rewindingThreadKeys: new Set() });
  });

  it("is done once the thread names it and its turns are gone", async () => {
    const lost = rewind();
    expect(await lost.outcome()).toBe("waiting");
    expect(lost.onLost).toHaveBeenCalledExactlyOnceWith(lostReply);
    await lost.tell({ rollbackRequestId: requestId }, "completed");
    expect(await lost.outcome()).toBe("waiting");
    await lost.tell(
      {
        rollbackRequestId: requestId,
        rollbackUnrestored: { requestId, repositories: ["docs"] },
      },
      "rolled_back",
    );
    expect(await lost.outcome()).toEqual(["docs"]);
  });

  it("is done even when another device has sent a message since", async () => {
    const lost = rewind();
    await lost.tell({ rollbackRequestId: requestId }, "rolled_back", 4);
    expect(await lost.outcome()).toEqual([]);
  });

  it("changes nothing when the server never took it", async () => {
    const lost = rewind();
    await lost.tell({}, "completed");
    await lost.tell({}, "completed", 4);
    // Somebody else's later rewind of the same turns is not this one.
    await lost.tell({ rollbackRequestId: CommandId.make("other") }, "rolled_back");
    expect(await lost.outcome()).toBe("waiting");
    expect(lost.onLost).toHaveBeenCalledOnce();
  });

  it("holds still while another press is prepared, and looks again after it", async () => {
    const lost = rewind();
    const lock = (keys: ReadonlyArray<string>) =>
      useComposerDraftStore.setState({ rewindingThreadKeys: new Set(keys) });
    lock([scopedThreadKey(threadRef)]);
    await lost.tell({ rollbackRequestId: requestId }, "rolled_back");
    expect(await lost.outcome()).toBe("waiting");
    lock([]);
    expect(await lost.outcome()).toEqual([]);
  });

  it("gives way to a newer rewind of the thread", async () => {
    const lost = rewind();
    await lost.tell({ rollbackRequestId: requestId }, "completed");
    await lost.tell({ rollbackRequestId: CommandId.make("newer") }, "completed");
    await lost.tell({ rollbackRequestId: requestId }, "rolled_back");
    expect(await lost.outcome()).toBe("waiting");
  });

  it("is done when the thread shows an older rewind first", async () => {
    const lost = rewind();
    await lost.tell({ rollbackRequestId: CommandId.make("older") }, "completed");
    await lost.tell({ rollbackRequestId: requestId }, "rolled_back");
    expect(await lost.outcome()).toEqual([]);
  });

  it("tells the server's reason when it was taken and failed", async () => {
    const lost = rewind();
    const rollbackFailure = { requestId, message: "The provider could not roll back." };
    await lost.tell({ rollbackRequestId: requestId, rollbackFailure }, "completed");
    expect(await lost.outcome()).toBe("The provider could not roll back.");
  });

  it("is waited for when the wait ran out while the connection was away", async () => {
    const lost = rewind(new Error("Timed out waiting for the thread to rewind."));
    await lost.tell({ rollbackRequestId: requestId }, "rolled_back");
    expect(await lost.outcome()).toEqual([]);
  });

  it.each([
    ["the server refused it", new Error("The thread is archived."), "live"],
    [
      "it was never sent",
      new EnvironmentRpcUnavailableError({ environmentId: "env-1", message: "Reconnect." }),
      "cached",
    ],
  ])("is an ordinary failure when %s", async (_name, error, status) => {
    const answered = rewind(error, status);
    expect(await answered.outcome()).toBe(error.message);
    expect(answered.onLost).not.toHaveBeenCalled();
  });
});
