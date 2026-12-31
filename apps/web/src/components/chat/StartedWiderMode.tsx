import { useAtomValue } from "@effect/atom-react";
import {
  chosenRuntimeMode,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useMessages } from "gt-react";
import * as Option from "effect/Option";

import { environmentThreadDetails } from "../../state/threads";
import { runtimeModeConfig } from "./runtimeModeConfig";

/** The mode that the thread's newest turn started in, when it began with this message. */
function startedWider(state: EnvironmentThreadState, messageId: MessageId): RuntimeMode | null {
  const projection = Option.getOrNull(state.data);
  if (projection === null) return null;
  const { thread, runs, attempts } = projection;
  const undone = new Set(runs.flatMap((run) => (run.status === "rolled_back" ? [run.id] : [])));
  // By when it started: runs stand in the order they were queued in, and a message that still waits
  // has an attempt too, only without a start.
  let newest: (typeof attempts)[number] | undefined;
  let last = -Infinity;
  for (const attempt of attempts) {
    const startedAt = attempt.startedAt?.epochMilliseconds ?? -Infinity;
    if (startedAt < last || attempt.startedAt === null || undone.has(attempt.runId)) continue;
    newest = attempt;
    last = startedAt;
  }
  if (runs.find((run) => run.id === newest?.runId)?.userMessageId !== messageId) return null;
  const started = newest?.startedModes?.runtimeMode;
  return started !== undefined && isRuntimeModeAbove(started, chosenRuntimeMode(thread))
    ? started
    : null;
}

/**
 * Names the access mode of the newest turn when it is wider than the thread's own: a message that
 * waited on the server can start before a stricter choice arrives, and only the choice is shown then.
 */
export function StartedWiderMode(props: { threadRef: ScopedThreadRef; messageId: MessageId }) {
  const { threadRef, messageId } = props;
  const m = useMessages();
  const mode = useAtomValue(environmentThreadDetails.stateAtom(threadRef), (state) =>
    startedWider(state, messageId),
  );
  if (mode === null) return null;
  return <p className="text-muted-foreground text-xs">{m(runtimeModeConfig[mode].label)}</p>;
}
