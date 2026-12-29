import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { createAccessModePicks } from "./accessModePicks.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./environmentShells.ts";
import type { AtomCommandResult } from "./runtime.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";

type Reply = AtomCommandResult<{ readonly sequence: number }, Error>;

const ref = scopeThreadRef(EnvironmentId.make("laptop"), ThreadId.make("thread"));
const refused: Reply = AsyncResult.failure(Cause.fail(new Error("Stop the current turn.")));
const notConnected: Reply = AsyncResult.failure(
  Cause.fail(
    new EnvironmentRpcUnavailableError({ environmentId: ref.environmentId, message: "No line." }),
  ),
);
/** The line closed before the reply: the server may have the mode. */
const lost: Reply = AsyncResult.failure(Cause.interrupt());
/** Lets every step that waits for nothing but the one before it run. */
const settled = async () => {
  for (let step = 0; step < 20; step++) await Promise.resolve();
};

/** One device: its copy of the thread, the mode in its draft, and the saves it sent. */
function device(thread: RuntimeMode, draft: RuntimeMode | null = null) {
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      task();
      return () => {};
    },
  });
  const row = (
    runtimeMode: RuntimeMode,
    activeRunId: string | null = null,
    nextRuntimeMode?: RuntimeMode,
  ) => ({
    runtimeMode,
    nextRuntimeMode,
    pendingBackgroundTasks: [],
    source: { activeRunId },
  });
  const threadAtom = Atom.make(row(thread)).pipe(Atom.keepAlive);
  const draftAtom = Atom.make(draft).pipe(Atom.keepAlive);
  const shell = (status: EnvironmentShellState["status"], session: object, sequence = 0) =>
    AsyncResult.success<EnvironmentShellState>({
      ...EMPTY_SHELL_STATE,
      status,
      snapshot: Option.some({ snapshotSequence: sequence } as never),
      commandHistory: { synchronizedSession: session as never },
    });
  let session = { id: 1 };
  const shellAtom = Atom.make(shell("live", session)).pipe(Atom.keepAlive);
  const saves: Array<{ mode: RuntimeMode; reply: (result: Reply) => void }> = [];
  const said: Reply[] = [];
  const picks = createAccessModePicks<Error>({
    registry,
    threadShellAtom: () => threadAtom,
    shellStateAtom: () => shellAtom,
    held: () => registry.get(draftAtom),
    hold: (_ref, mode) => registry.set(draftAtom, mode),
    save: (_ref, mode) => new Promise<Reply>((reply) => saves.push({ mode, reply })),
    say: (failure) => said.push(failure as Reply),
  });
  const heldAtom = Atom.make((get) => {
    const held = get(draftAtom);
    return held === null ? [] : [[scopedThreadKey(ref), held] as const];
  });
  return {
    saves,
    said,
    /** The line closes: rows stay on the screen, as the device last had them. */
    drop: () => registry.set(shellAtom, shell("cached", session)),
    /** The thread's row alone: after a drop it can come before the device may send again. */
    row: (mode: RuntimeMode) => registry.set(threadAtom, row(mode)),
    connect: () => {
      session = { id: session.id + 1 };
      registry.set(shellAtom, shell("live", session));
    },
    pick: (mode: RuntimeMode) => picks.pick(ref, mode),
    follow: () => picks.follow(heldAtom),
    held: () => registry.get(draftAtom),
    /** What the screen shows and the next message is sent with. */
    mode: () => registry.get(draftAtom) ?? registry.get(threadAtom).runtimeMode,
    turn: (activeRunId: string | null) =>
      registry.update(threadAtom, (now) => row(now.runtimeMode, activeRunId, now.nextRuntimeMode)),
    /** The server keeps `kept` for the message after the running turn. */
    keeps: (kept: RuntimeMode, snapshotSequence: number) => {
      registry.set(threadAtom, row("full-access", "run", kept));
      registry.set(shellAtom, shell("live", session, snapshotSequence));
    },
    /** The server's row arrives: `mode` is what any device saved last. */
    arrive: (mode: RuntimeMode, snapshotSequence = 1) => {
      registry.set(threadAtom, row(mode));
      registry.set(shellAtom, shell("live", session, snapshotSequence));
    },
  };
}

it("saves a pick at once, shows it throughout, and then follows the thread", async () => {
  const phone = device("full-access");
  phone.follow();
  const picked = phone.pick("approval-required");
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["approval-required"]);
  phone.saves[0]!.reply(AsyncResult.success({ sequence: 5 }));
  await settled();
  // The reply can come before the thread's row: the old mode must not flash.
  expect(phone.mode()).toBe("approval-required");
  phone.arrive("approval-required", 5);
  await picked;
  expect(phone.said).toEqual([]);
  expect(phone.held()).toBeNull();

  phone.arrive("full-access", 6);
  expect(phone.mode()).toBe("full-access");
});

it.each(["full-access", "auto", "auto-accept-edits", "approval-required"] as const)(
  "never widens a supervised thread with a draft's old %s",
  (old) => {
    const phone = device("approval-required", old);
    phone.follow();
    expect(phone.held()).toBeNull();
    expect(phone.mode()).toBe("approval-required");
  },
);

it("keeps an unsaved stricter pick until the thread is as strict, and no longer", () => {
  const phone = device("full-access", "auto-accept-edits");
  phone.follow();
  expect(phone.mode()).toBe("auto-accept-edits");
  phone.arrive("auto");
  expect(phone.mode()).toBe("auto-accept-edits");
  phone.arrive("auto-accept-edits");
  phone.arrive("full-access");
  expect(phone.mode()).toBe("full-access");
  expect(phone.saves).toEqual([]);
});

it("goes back to the thread's mode when a wider pick is refused, and says so", async () => {
  const phone = device("approval-required");
  phone.follow();
  const picked = phone.pick("full-access");
  phone.saves[0]!.reply(refused);
  await picked;
  expect(phone.said).toEqual([refused]);
  expect(phone.mode()).toBe("approval-required");
});

it("keeps a stricter pick for the next message when it is refused, and says so", async () => {
  const phone = device("full-access");
  phone.follow();
  const picked = phone.pick("approval-required");
  phone.saves[0]!.reply(refused);
  await picked;
  expect(phone.said).toEqual([refused]);
  expect(phone.mode()).toBe("approval-required");
});

it("saves Supervised that a turn refused when that turn ends, without a new message", async () => {
  const phone = device("full-access");
  phone.follow();
  phone.turn("run-1");
  const picked = phone.pick("approval-required");
  phone.saves[0]!.reply(refused);
  await picked;
  phone.turn("run-2");
  expect(phone.saves).toHaveLength(1);
  phone.turn(null);
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["approval-required", "approval-required"]);
});

it("saves it too when the turn ends before the refusal arrives, and only once", async () => {
  const phone = device("full-access");
  phone.follow();
  phone.turn("run");
  const picked = phone.pick("approval-required");
  phone.turn(null);
  phone.saves[0]!.reply(refused);
  await picked;
  expect(phone.saves).toHaveLength(2);
});

it.each(["full-access", "auto-accept-edits"] as const)(
  "saves nothing by itself later when %s was refused, since that could widen the thread",
  async (mode) => {
    const phone = device("auto");
    phone.follow();
    phone.turn("run");
    const picked = phone.pick(mode);
    phone.saves[0]!.reply(refused);
    await picked;
    phone.turn(null);
    expect(phone.saves).toHaveLength(1);
  },
);

it("lets the newest of two quick picks decide, whatever the first one's reply is", async () => {
  const phone = device("approval-required");
  phone.follow();
  const first = phone.pick("full-access");
  // The thread still has this mode here, but the first pick is on its way to replace it.
  const second = phone.pick("approval-required");
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["full-access", "approval-required"]);
  phone.arrive("full-access", 1);
  phone.saves[0]!.reply(AsyncResult.success({ sequence: 1 }));
  await settled();
  expect(phone.mode()).toBe("approval-required");
  phone.arrive("approval-required", 2);
  phone.saves[1]!.reply(AsyncResult.success({ sequence: 2 }));
  await Promise.all([first, second]);
  expect(phone.said).toEqual([]);
  expect(phone.held()).toBeNull();
});

it("does not speak of a refused pick that a newer one has replaced", async () => {
  const phone = device("auto");
  const first = phone.pick("full-access");
  const second = phone.pick("auto-accept-edits");
  phone.saves[0]!.reply(refused);
  await first;
  expect(phone.said).toEqual([]);
  phone.saves[1]!.reply(refused);
  await second;
  expect(phone.said).toEqual([refused]);
});

it("keeps Supervised while an earlier wider save is in doubt, and saves it on the next line", async () => {
  const phone = device("approval-required");
  phone.follow();
  const wide = phone.pick("full-access");
  const strict = phone.pick("approval-required");
  phone.drop();
  phone.saves[1]!.reply(notConnected);
  await strict;
  expect(phone.held()).toBe("approval-required");
  phone.saves[0]!.reply(lost);
  await wide;
  // The row here is still the one from before both picks; the server has the first.
  expect(phone.held()).toBe("approval-required");
  phone.row("full-access");
  phone.connect();
  expect(phone.saves).toHaveLength(3);
  expect(phone.saves[2]!.mode).toBe("approval-required");
  expect(phone.said).toEqual([notConnected]);
});

it("lets go of that pick when the next line shows that the wider save never arrived", async () => {
  const phone = device("approval-required");
  phone.follow();
  const picks = [phone.pick("full-access"), phone.pick("approval-required")];
  // Sent while a new connection still synchronized, and lost with that one.
  phone.connect();
  phone.saves[0]!.reply(lost);
  phone.saves[1]!.reply(lost);
  await Promise.all(picks);
  expect(phone.held()).toBe("approval-required");
  phone.drop();
  phone.connect();
  expect(phone.held()).toBeNull();
  expect(phone.saves).toHaveLength(2);
});

it("waits for the connection when the row of an ended turn comes first", async () => {
  const phone = device("full-access");
  phone.follow();
  phone.turn("run");
  const picked = phone.pick("approval-required");
  phone.saves[0]!.reply(refused);
  await picked;
  phone.drop();
  phone.row("full-access");
  expect(phone.saves).toHaveLength(1);
  phone.connect();
  expect(phone.saves).toHaveLength(2);
});

it("saves Supervised that a draft holds from before a restart, also while a turn runs", () => {
  const phone = device("full-access", "approval-required");
  phone.turn("run");
  phone.follow();
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["approval-required"]);
});

it("sends Supervised again when the line is back before the turn ends", async () => {
  const phone = device("full-access");
  phone.follow();
  phone.turn("run");
  const picked = phone.pick("approval-required");
  phone.drop();
  phone.saves[0]!.reply(lost);
  await picked;
  expect(phone.saves).toHaveLength(1);
  phone.connect();
  // A message that waits on the server starts when the turn ends: then it would be too late.
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["approval-required", "approval-required"]);
  phone.saves[1]!.reply(AsyncResult.success({ sequence: 5 }));
  phone.keeps("approval-required", 5);
  await settled();
  expect(phone.held()).toBeNull();
  phone.turn(null);
  expect(phone.saves).toHaveLength(2);
});

it("asks a server that refuses it during a turn once more when the turn ends", async () => {
  const phone = device("full-access", "approval-required");
  phone.turn("run");
  phone.follow();
  phone.saves[0]!.reply(refused);
  await settled();
  phone.turn("run-2");
  expect(phone.saves).toHaveLength(1);
  phone.turn(null);
  expect(phone.saves).toHaveLength(2);
  phone.saves[1]!.reply(refused);
  await settled();
  phone.turn("run-3");
  expect(phone.saves).toHaveLength(2);
  expect(phone.said).toEqual([refused]);
});

it("keeps Supervised at a start whose stored row is older than another device's choice", () => {
  const phone = device("approval-required", "approval-required");
  phone.drop();
  phone.follow();
  expect(phone.held()).toBe("approval-required");
  phone.row("full-access");
  phone.connect();
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["approval-required"]);
});

it("holds Supervised picked while only a stored row says that the thread has it", async () => {
  const phone = device("approval-required");
  phone.follow();
  phone.drop();
  const picked = phone.pick("approval-required");
  phone.saves[0]!.reply(notConnected);
  await picked;
  expect(phone.held()).toBe("approval-required");
  phone.connect();
  expect(phone.held()).toBeNull();
});

it("tries a failing save once for each time the thread is ready, and says so once", async () => {
  const phone = device("full-access", "approval-required");
  phone.follow();
  phone.saves[0]!.reply(refused);
  await settled();
  // News of the thread that leaves it as ready as it was.
  phone.arrive("full-access", 2);
  phone.arrive("auto", 3);
  await settled();
  expect(phone.saves).toHaveLength(1);
  phone.drop();
  phone.connect();
  expect(phone.saves).toHaveLength(2);
  phone.saves[1]!.reply(refused);
  await settled();
  expect(phone.saves).toHaveLength(2);
  expect(phone.said).toEqual([refused]);
  expect(phone.held()).toBe("approval-required");
});

it("sends nothing for the mode the thread has, which would end its idle session", async () => {
  const phone = device("full-access", "approval-required");
  await phone.pick("full-access");
  expect(phone.saves).toEqual([]);
  expect(phone.mode()).toBe("full-access");
});

it("lets go of a stricter pick that the server keeps for the next message", async () => {
  const phone = device("full-access");
  phone.follow();
  phone.turn("run");
  const picked = phone.pick("approval-required");
  phone.saves[0]!.reply(AsyncResult.success({ sequence: 5 }));
  phone.keeps("approval-required", 5);
  await picked;
  expect(phone.held()).toBeNull();
  // It is the server's now: this device sends nothing more when the turn ends.
  phone.turn(null);
  expect(phone.saves).toHaveLength(1);
  expect(phone.said).toEqual([]);
});

it("sends the thread's own mode to take back a stricter one the server keeps", async () => {
  const phone = device("full-access");
  phone.follow();
  phone.keeps("approval-required", 1);
  const picked = phone.pick("full-access");
  expect(phone.saves.map(({ mode }) => mode)).toEqual(["full-access"]);
  phone.saves[0]!.reply(AsyncResult.success({ sequence: 2 }));
  phone.arrive("full-access", 2);
  await picked;
  expect(phone.held()).toBeNull();
});

it("lets go of a wider mode than the one the server keeps", () => {
  const phone = device("full-access", "auto");
  phone.follow();
  phone.keeps("approval-required", 1);
  expect(phone.held()).toBeNull();
});
