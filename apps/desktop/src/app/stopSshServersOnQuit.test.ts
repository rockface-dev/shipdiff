import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopState from "./DesktopState.ts";
import { stopSshServersOnQuit } from "./stopSshServersOnQuit.ts";

type QuitListener = (event: { preventDefault: () => void }) => void;
const quitListeners = new Set<QuitListener>();
/** Whether a quit that Electron is asked for now is held back. */
const quitIsHeld = () => {
  let held = false;
  for (const listener of quitListeners) listener({ preventDefault: () => void (held = true) });
  return held;
};
const layer = Layer.mergeAll(
  DesktopState.layer,
  Layer.succeed(ElectronApp.ElectronApp, {
    on: (eventName: string, listener: QuitListener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (eventName === "before-quit") quitListeners.add(listener);
        }),
        () => Effect.sync(() => quitListeners.delete(listener)),
      ).pipe(Effect.asVoid),
  } as unknown as ElectronApp.ElectronApp["Service"]),
);

const plainQuit = Effect.gen(function* () {
  yield* Ref.set((yield* DesktopState.DesktopState).quitClosedWindows, true);
});

it.effect("a host that does not answer holds a quit for 7 seconds at most", () =>
  Effect.gen(function* () {
    yield* plainQuit;
    // As in the app: a finalizer, and a stop that cannot be interrupted.
    const quit = yield* Effect.addFinalizer(() =>
      stopSshServersOnQuit(Effect.uninterruptible(Effect.never)),
    ).pipe(Effect.scoped, Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("6 seconds");
    assert.isUndefined(quit.pollUnsafe());
    // The person quits once more, with the tray or Cmd-Q.
    assert.isTrue(quitIsHeld());
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(quit);
    // The app's own exit comes now, and nothing may hold it.
    assert.isFalse(quitIsHeld());
  }).pipe(Effect.provide(layer)),
);

it.effect("only a plain quit stops the servers, not a relaunch or an update", () =>
  Effect.gen(function* () {
    let stops = 0;
    const stop = stopSshServersOnQuit(
      Effect.sync(() => {
        stops += 1;
      }),
    );
    yield* Ref.set((yield* DesktopState.DesktopState).quitting, true);
    yield* stop;
    assert.equal(stops, 0);
    yield* plainQuit;
    yield* stop;
    assert.equal(stops, 1);
  }).pipe(Effect.provide(layer)),
);
