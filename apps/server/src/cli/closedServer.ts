import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { resolveHostCliHint } from "./invocation.ts";

/**
 * Whether a server of this T3 home runs outside the service and listens on this machine only.
 * Nothing that is written to service.env reaches it: that file is the service's.
 */
export const closedToNetwork = Effect.gen(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  const running = Option.getOrUndefined(yield* readLiveServerRuntimeState(serverRuntimeStatePath));
  return (
    running !== undefined &&
    running.serviceManaged !== true &&
    isLocalLoopbackHost(running.host ?? "localhost")
  );
});

/** What opens the local network then. `t3 pair` would only send the person back to `t3 up`. */
export const formatClosedServer = Effect.fn("cli.up.format_closed_server")(function* (
  baseDir: Option.Option<string>,
  serviceInstalled: boolean,
) {
  const stop =
    "T3 Code already runs on this machine, closed to your local network. To open it there, stop it (Ctrl+C in its terminal, or quit the app)";
  if (serviceInstalled) return `${stop}. The background service then takes its place.`;
  const serve = yield* resolveHostCliHint("serve", baseDir, ["--lan"]);
  return `${stop}, then run \`${serve}\`.`;
});
