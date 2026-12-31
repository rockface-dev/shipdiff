import { expect, it } from "vite-plus/test";

import { isLeftOut, toggleLeftOut } from "./leftOutFiles.ts";

it("counts a folder's row as left out when a file in it is, and the other way round", () => {
  const file = new Set(["config/private.txt"]);
  expect(
    ["config/private.txt", "config/", "config/app.txt", "con/"].map((p) => isLeftOut(file, p)),
  ).toEqual([true, true, false, false]);
  const folder = new Set(["config/"]);
  expect(["config/", "config/deep/a.txt", "config.txt"].map((p) => isLeftOut(folder, p))).toEqual([
    true,
    true,
    false,
  ]);
});

it("takes back in only the row that was ticked", () => {
  const listed = ["config/app.txt", "config/private.txt"].map((path) => ({ path }));
  expect(toggleLeftOut(new Set(["config/", "stashed.txt"]), "config/app.txt", listed)).toEqual(
    new Set(["stashed.txt", "config/private.txt"]),
  );
  expect(toggleLeftOut(new Set(["config/private.txt"]), "config/", [{ path: "config/" }])).toEqual(
    new Set(),
  );
});
