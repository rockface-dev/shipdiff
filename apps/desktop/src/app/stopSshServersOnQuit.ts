import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Electron from "electron";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopState from "./DesktopState.ts";

// What a local backend gets, and less than the 10 s after which a second quit exits at once.
const SSH_QUIT_STOP_TIMEOUT = Duration.seconds(7);

/**
 * Electron exits as soon as shutdown completes, which can outrun the SSH manager's own finalizer
 * and leave the servers it started running. Only for a plain quit: after a relaunch or an update
 * the app connects to the same servers again.
 */
export const stopSshServersOnQuit = Effect.fn("desktop.app.stopSshServersOnQuit")(function* (
  stopAllServers: Effect.Effect<void>,
) {
  const state = yield* DesktopState.DesktopState;
  if (!(yield* Ref.get(state.quitClosedWindows))) return;
  // The lifecycle's own listener left with the scope that is closing: without one, a second quit
  // exits at once.
  const electronApp = yield* ElectronApp.ElectronApp;
  yield* electronApp.on("before-quit", (event: Electron.Event) => event.preventDefault());
  // Detached, because closing a tunnel cannot be interrupted: a host that does not answer would
  // hold the quit for as long as ssh tries.
  const stopping = yield* Effect.forkDetach(stopAllServers, { startImmediately: true });
  const stopped = yield* Fiber.await(stopping).pipe(Effect.timeoutOption(SSH_QUIT_STOP_TIMEOUT));
  if (Option.isNone(stopped)) {
    yield* Effect.logWarning("ssh servers did not stop in time; quitting without them");
  }
}, Effect.scoped);
