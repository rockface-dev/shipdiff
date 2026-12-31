import { expect, it } from "vite-plus/test";

import { isBareGitConfig } from "./git.ts";

// Git copies a submodule's name into the config as it is. Long enough that trying the header's
// end from every tab would not finish.
it("reads past a section name with a long run of whitespace", () => {
  const section = `[submodule "a${"\t".repeat(1_000_000)}b"]\n\tactive = true\n`;
  expect(isBareGitConfig(`${section}[core]\n\tbare = true\n`)).toBe(true);
  expect(isBareGitConfig(`${section}\tbare = true\n`)).toBe(false);
});

it("ignores whitespace around a section name", () => {
  expect(isBareGitConfig("[ \tCore ] bare = true\n")).toBe(true);
});
