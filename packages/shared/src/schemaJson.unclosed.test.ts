import * as Exit from "effect/Exit";
import { describe, expect, it } from "vite-plus/test";

import { decodeLenientUnknown } from "./schemaJson.ts";
import { parseT3ProjectFile } from "./t3ProjectFile.ts";

describe("fromLenientJson", () => {
  it.each(['{"a": "b}', '{"a": 1} /* b', '{"a": 1} /*/', '["a\\\n", "b"]'])(
    "rejects %j, where a string or comment never closes",
    (text) => {
      expect(Exit.isFailure(decodeLenientUnknown(text))).toBe(true);
    },
  );

  // A repository's own t3.json can hold these. Each is long enough that looking for an end from
  // every quote or `/*` would not finish.
  it.each([
    ["escaped quotes", '\\"'.repeat(1_000_000)],
    ["block comments", "/* ".repeat(1_000_000)],
  ])("rejects a project file with a long run of unclosed %s", (_name, text) => {
    expect(parseT3ProjectFile(text)).toBeNull();
  });
});
