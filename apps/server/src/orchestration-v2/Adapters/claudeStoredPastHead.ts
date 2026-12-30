import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/**
 * Whether this frame shows that Claude's transcript goes on after the message a rewind resumed at.
 * Claude stores the prompt as it sends its request; versions that do not report the request show it
 * with the answer. Earlier, a restart without the pin could find the turns that the rewind removed.
 */
export function claudeStoredPastHead(message: SDKMessage): boolean {
  if (message.type === "stream_event") {
    return message.parent_tool_use_id === null && message.event.type === "message_start";
  }
  if (message.type === "assistant") return message.parent_tool_use_id === null;
  return (
    message.type === "system" &&
    (message.subtype === "compact_boundary" ||
      (message.subtype === "status" && message.status === "requesting"))
  );
}
