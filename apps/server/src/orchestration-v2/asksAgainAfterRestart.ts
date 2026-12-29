import type { OrchestrationV2RuntimeRequest } from "@t3tools/contracts/orchestrationV2";

/**
 * An approval that the cut turn `turnId` waited for. The restart closed it without a decision, so
 * the continued turn has to ask again. A question is left out: only its own answer continues it.
 */
export const asksAgainAfterRestart = (
  request: Pick<OrchestrationV2RuntimeRequest, "kind" | "providerTurnId">,
  turnId: OrchestrationV2RuntimeRequest["providerTurnId"] | undefined,
): boolean => turnId != null && request.providerTurnId === turnId && request.kind !== "user_input";
