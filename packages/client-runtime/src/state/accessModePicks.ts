import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { parseScopedThreadKey, scopedThreadKey } from "../environment/scoped.ts";
import { isLostTransportCause } from "../rpc/client.ts";
import { type EnvironmentShellState, shellSnapshotSequence } from "./environmentShells.ts";
import { chosenRuntimeMode } from "./keptAccessMode.ts";
import type { AtomCommandResult } from "./runtime.ts";

const SHOWN_WITHIN_MS = 3_000;

interface ThreadAccess {
  readonly runtimeMode: RuntimeMode;
  readonly nextRuntimeMode?: RuntimeMode | undefined;
  readonly pendingBackgroundTasks: ReadonlyArray<unknown>;
  readonly source: { readonly activeRunId: string | null };
}

/** What an app must be able to do; `held` and `hold` are the mode in its draft of the thread. */
interface AccessModePicksInput<E> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<ThreadAccess | null>;
  readonly shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentShellState, unknown>>;
  readonly held: (ref: ScopedThreadRef) => RuntimeMode | null;
  readonly hold: (ref: ScopedThreadRef, mode: RuntimeMode | null) => void;
  readonly save: (
    ref: ScopedThreadRef,
    mode: RuntimeMode,
  ) => Promise<AtomCommandResult<{ readonly sequence: number }, E>>;
  /** Tells the person that a save was refused or failed. */
  readonly say: (failure: AtomCommandResult<unknown, E>) => unknown;
}

type Get = <A>(atom: Atom.Atom<A>) => A;

/**
 * Saves the access mode picked for a started thread on the thread at once, for every device. Until
 * the server has it the pick stays in the draft, and from there it may only narrow the thread.
 */
export function createAccessModePicks<E>(input: AccessModePicksInput<E>) {
  const { registry } = input;
  const newest = new Map<string, object>();
  /** How many saves of each thread have no answer yet, or none that its row here shows. */
  const underWayAtom = Atom.make<ReadonlyMap<string, number>>(new Map()).pipe(Atom.keepAlive);
  const countUnderWay = (key: string, by: 1 | -1) =>
    registry.update(underWayAtom, (counts) =>
      new Map(counts).set(key, (counts.get(key) ?? 0) + by),
    );
  // The session a save was lost in: the server may have it, and only a later session's rows tell.
  const lostIn = new Map<string, unknown>();
  // Threads with a save since they became ready for one, and whether a turn's end asks for another.
  const tried = new Map<string, "during-turn" | "idle">();
  const told = new Set<string>();

  const look = (get: Get, ref: ScopedThreadRef, held: RuntimeMode) => {
    const key = scopedThreadKey(ref);
    const thread = get(input.threadShellAtom(ref));
    const shell = AsyncResult.getOrElse(get(input.shellStateAtom(ref.environmentId)), () => null);
    const session = shell?.commandHistory?.synchronizedSession;
    const live = shell?.status === "live";
    const inDoubt = lostIn.has(key) && lostIn.get(key) === session;
    return {
      session,
      wider: thread !== null && isRuntimeModeAbove(held, chosenRuntimeMode(thread)),
      settled: thread !== null && chosenRuntimeMode(thread) === held && live && !inDoubt,
      // Only the strictest mode: any other could widen what another device chose a moment before.
      ready:
        held === "approval-required" &&
        thread !== null &&
        isRuntimeModeAbove(chosenRuntimeMode(thread), held) &&
        live,
      idle: thread?.source.activeRunId === null && thread.pendingBackgroundTasks.length === 0,
    };
  };
  const lookNow = (ref: ScopedThreadRef, held: RuntimeMode) =>
    look((atom) => registry.get(atom), ref, held);

  /** Until this device's copy of the thread has the saved mode; else the old one would flash. */
  const shown = (environmentId: EnvironmentId, sequence: number) =>
    new Promise<void>((resolve) => {
      let stop: (() => void) | undefined;
      let done = false;
      const finish = () => {
        done = true;
        clearTimeout(timer);
        stop?.();
        resolve();
      };
      // oxlint-disable-next-line effecttsgo/global-timers -- Both apps call this outside an Effect runtime.
      const timer = setTimeout(finish, SHOWN_WITHIN_MS);
      stop = registry.subscribe(
        input.shellStateAtom(environmentId),
        (result) => {
          const state = AsyncResult.getOrElse(result, () => null);
          if (!done && state !== null && (shellSnapshotSequence(state) ?? -1) >= sequence) finish();
        },
        { immediate: true },
      );
      if (done) stop();
    });

  const save = async (ref: ScopedThreadRef, mode: RuntimeMode) => {
    const key = scopedThreadKey(ref);
    const started = {};
    newest.set(key, started);
    tried.set(key, lookNow(ref, mode).idle ? "idle" : "during-turn");
    countUnderWay(key, 1);
    input.hold(ref, mode);
    const result = await input.save(ref, mode);
    if (result._tag === "Success") await shown(ref.environmentId, result.value.sequence);
    else if (isLostTransportCause(result.cause)) lostIn.set(key, lookNow(ref, mode).session);
    // A newer pick decides, and says so itself.
    if (newest.get(key) === started) {
      if (result._tag === "Success") {
        if (input.held(ref) === mode) input.hold(ref, null);
      } else {
        if (input.held(ref) === mode && lookNow(ref, mode).wider) input.hold(ref, null);
        if (!told.has(key)) input.say(result);
        told.add(key);
      }
    }
    countUnderWay(key, -1);
  };

  return {
    pick: async (ref: ScopedThreadRef, mode: RuntimeMode): Promise<void> => {
      const key = scopedThreadKey(ref);
      told.delete(key);
      const underWay = (registry.get(underWayAtom).get(key) ?? 0) > 0;
      if (!underWay && lookNow(ref, mode).settled) {
        input.hold(ref, null);
        return;
      }
      await save(ref, mode);
    },
    /**
     * Lets go of picks from before a restart, or that another device has overtaken since, and
     * saves a held strictest mode as soon as the server can have it: a message that waits there
     * starts when the turn ends. An older server refuses it during a turn, so the end is one more try.
     */
    follow: (
      heldAtom: Atom.Atom<ReadonlyArray<readonly [threadKey: string, held: RuntimeMode]>>,
    ): (() => void) => {
      const heldNowAtom = Atom.make((get) =>
        get(heldAtom).flatMap(([key, held]) => {
          const ref = parseScopedThreadKey(key);
          if (!ref) return [];
          const { wider, settled, ready, idle } = look(get, ref, held);
          const underWay = (get(underWayAtom).get(key) ?? 0) > 0;
          return [{ key, ref, held, over: wider || settled, ready, idle, underWay }];
        }),
      );
      return registry.subscribe(
        heldNowAtom,
        (all) => {
          for (const { key, ref, held, over, ready, idle, underWay } of all) {
            const due = ready && (idle ? tried.get(key) !== "idle" : !tried.has(key));
            if (!ready) tried.delete(key);
            else if (!idle && tried.has(key)) tried.set(key, "during-turn");
            if (underWay || input.held(ref) !== held) continue;
            if (over) input.hold(ref, null);
            else if (due) void save(ref, held);
          }
        },
        { immediate: true },
      );
    },
  };
}
