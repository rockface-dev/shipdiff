// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  file: "my own notes\n",
  confirm: vi.fn(async (_dialog: { readonly title: string; readonly message: string }) => false),
}));

vi.mock("../../ui/uikit.ts", () => ({ confirm: state.confirm }));
vi.mock("../../state/registry.ts", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/projects.ts", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  return {
    projectEnvironment: {
      readFile: () =>
        Atom.make(() =>
          AsyncResult.success({ contents: state.file, truncated: false, exists: true }),
        ),
      writeFile: {
        label: "write",
        run: (_registry: unknown, { input }: { input: { contents: string } }) =>
          Effect.sync(() => {
            state.file = input.contents;
            return { relativePath: "note.md" };
          }),
      },
    },
  };
});

import { savePlan } from "./savePlan.ts";

it("replaces a file with another text only after Replace file", async () => {
  const file = {
    environmentId: EnvironmentId.make("here"),
    input: { cwd: "/work", relativePath: "note.md", contents: "# Plan\n" },
  };
  expect(await savePlan(file)).toBeNull();
  expect(state.file).toBe("my own notes\n");
  expect(state.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ title: "A file already exists at this path.", message: "note.md" }),
  );
  state.confirm.mockResolvedValueOnce(true);
  expect((await savePlan(file))?._tag).toBe("Success");
  expect(state.file).toBe("# Plan\n");
});
