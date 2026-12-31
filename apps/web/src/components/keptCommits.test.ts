import { expect, it, vi } from "vite-plus/test";

import { KeptCommits } from "./keptCommits";

it("keeps them in memory while the browser's storage is full or blocked", () => {
  const refuse = () => {
    throw new Error("QuotaExceededError");
  };
  vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse });
  const kept = new KeptCommits();
  const commit = {
    message: "",
    excludedFiles: new Set(["private.txt"]),
    selectionBranch: "feature",
    createdBranch: undefined,
  };
  kept.set("/work", commit);
  expect(kept.get("/work")).toBe(commit);
  expect(kept.delete("/work")).toBe(true);
  expect(kept.size).toBe(0);
  vi.unstubAllGlobals();
});
