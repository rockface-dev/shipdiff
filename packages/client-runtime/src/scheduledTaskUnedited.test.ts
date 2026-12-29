import { expect, it } from "vite-plus/test";

import { uneditedTaskAccess } from "./scheduledTaskDraftRebase.ts";

it("names 'on' and the access mode of a task unless the user changed them in the form", () => {
  const base = { enabled: true, runtimeMode: "full-access" };
  expect(uneditedTaskAccess(base, base).unedited).toEqual(["enabled", "runtimeMode"]);
  expect(uneditedTaskAccess(base, { ...base, enabled: false }).unedited).toEqual(["runtimeMode"]);
  expect(uneditedTaskAccess(base, { enabled: false, runtimeMode: "auto" }).unedited).toEqual([]);
  // Put back to what the form opened with, after another device had changed it too.
  expect(uneditedTaskAccess(base, base, new Set(["enabled"])).unedited).toEqual(["runtimeMode"]);
});
