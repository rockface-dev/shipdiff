import { expect, it } from "vite-plus/test";

import { toolOutputIndicatesFailure } from "./toolOutput.ts";

it("reads an exit code after a colon, whitespace, or both", () => {
  for (const text of ["exit code:2", "exit code 2", "exit code : 2", "exit code\n\n2"]) {
    expect(toolOutputIndicatesFailure(text), text).toBe(true);
  }
  for (const text of ["exit code2", "exit code: : 2", "exit code : 0"]) {
    expect(toolOutputIndicatesFailure(text), text).toBe(false);
  }
});

// Long enough that trying the number from every pair of spaces would not finish.
it("reads past a long run of spaces after the words", () => {
  expect(toolOutputIndicatesFailure(`exit code${" ".repeat(1_000_000)}x`)).toBe(false);
});
