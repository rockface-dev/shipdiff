import {
  RESTART_GIVEN_UP_NOTICE,
  RESTART_GOES_ON_NOTICE,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { isRestartNotice, systemNoticeLabel } from "./contractLabels.ts";

const translate = ((text: string) => `translated: ${text}`) as Parameters<
  typeof systemNoticeLabel
>[1];

describe("systemNoticeLabel", () => {
  it("translates what a thread says after a restart, and nothing else", () => {
    for (const notice of [RESTART_GOES_ON_NOTICE, RESTART_GIVEN_UP_NOTICE]) {
      expect(systemNoticeLabel(notice, translate)).toMatch(/^translated: /);
      expect(isRestartNotice(notice)).toBe(true);
    }
    expect(isRestartNotice("constructor")).toBe(false);
    expect(systemNoticeLabel("an agent's words", translate)).toBe("an agent's words");
  });
});
