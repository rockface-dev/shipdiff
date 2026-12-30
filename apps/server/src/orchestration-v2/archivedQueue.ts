import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

/**
 * The waiting messages that a person wrote, held as Stop holds them, so that unarchiving shows them
 * again and starts none. Settling draws the same line: it refuses over these and cancels the others.
 */
export function heldByArchive(
  runs: ReadonlyArray<OrchestrationV2Run>,
  messages: ReadonlyMap<MessageId, OrchestrationV2ConversationMessage>,
): Map<RunId, OrchestrationV2Run> {
  const held = new Map<RunId, OrchestrationV2Run>();
  for (const run of runs) {
    const message = messages.get(run.userMessageId);
    if (
      run.status === "queued" &&
      message?.createdBy === "user" &&
      message.scheduledTaskId === undefined &&
      message.notification === undefined &&
      message.delegatedCompletion === undefined
    ) {
      held.set(run.id, { ...run, queueHeld: true });
    }
  }
  return held;
}
