import { expect, it } from "vite-plus/test";

import { documentChipKindForFileName, resolvePierreIconForEntry } from "./pierre-icons";

// A comment can name such a file. Long enough that joining the rest of the name at each dot would not
// finish.
it("finds the icon of a name with very many dots", () => {
  const dots = "a.".repeat(500_000);
  expect(resolvePierreIconForEntry(`${dots}test.ts`, "file")).toEqual(
    resolvePierreIconForEntry("a.test.ts", "file"),
  );
  expect(documentChipKindForFileName(`${dots}pdf`)).toBe("doc-pdf");
  expect(resolvePierreIconForEntry(`${dots}unknown`, "file")?.token).toBe("default");
});
