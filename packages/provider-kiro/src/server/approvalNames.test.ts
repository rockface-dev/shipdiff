import { assert, it } from "@effect/vitest";
import { parsePermissionRequest } from "@t3tools/provider-acp/server/runtimeModel";

import { kiroApprovalPresentation } from "./acpSupport.ts";

it("keeps the end of a long file name in sight, and a command as it is", () => {
  const resource = `/w/${"deep/".repeat(100)}.ssh/config`;
  const prompt = (capability: string) => {
    const request = {
      sessionId: "session",
      toolCall: { toolCallId: "tool", status: "pending" as const, title: "Use a tool" },
      options: [{ optionId: "accept", name: "Allow", kind: "allow_once" as const }],
      _meta: { kiro: { consent: { capability, resource } } },
    };
    return kiroApprovalPresentation(request, parsePermissionRequest(request))?.prompt;
  };
  assert.match(prompt("fs_write") ?? "", /^\/w\/deep.* … .*\/deep\/\.ssh\/config$/u);
  assert.match(prompt("fs_read") ?? "", /^Read \/w\/deep.* … .*\/deep\/\.ssh\/config$/u);
  assert.equal(prompt("shell"), resource);
});
