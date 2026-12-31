import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import { openThreadWorkspaceDialog } from "~/state/threadWorkspace";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it.each([
  [
    "a worktree",
    { worktreePath: "/worktrees/project/feature" },
    "Files don't move. The thread leaves its worktree.",
  ],
  ["a plain folder", { worktreePath: "/scratch/moved", branch: null }, "Files don't move"],
  ["the project folder", {}, "Files don't move"],
] as const)(
  "moving a thread that works in %s says what stays behind",
  async (_name, place, text) => {
    const thread = { ...threadWithHistory("moved", 1), ...place };
    await page.viewport(1400, 900);
    using _environment = installFakeEnvironment([thread]);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    openThreadWorkspaceDialog(scopeThreadRef(ENVIRONMENT_ID, thread.id), "project");
    await expect.element(page.getByText(text, { exact: true })).toBeVisible();
  },
);
