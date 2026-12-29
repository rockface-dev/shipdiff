// oxlint-disable t3code/no-mock-soup-in-tests -- the native window and the connection exist only in the app.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react-native";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  file: "my own notes\n",
  dialogs: [] as {
    title: string;
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
  }[],
}));

vi.mock("../../components/ui/Dialog", () => ({
  confirm: (dialog: (typeof state.dialogs)[number]) => state.dialogs.push(dialog),
}));
vi.mock("../../state/atom-registry", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("../../state/projects", async () => {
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

import { savePlan } from "./save-plan";

it("replaces a file with another text only after Replace file", async () => {
  const file = {
    environmentId: EnvironmentId.make("here"),
    input: { cwd: "/work", relativePath: "note.md", contents: "# Plan\n" },
  };
  for (const [press, left] of [
    ["onCancel", "my own notes\n"],
    ["onConfirm", "# Plan\n"],
  ] as const) {
    const saved = savePlan(file, mSource);
    await vi.waitFor(() => expect(state.dialogs).toHaveLength(1));
    expect(state.file).toBe("my own notes\n");
    const dialog = state.dialogs.pop()!;
    expect(dialog.title).toBe("A file already exists at this path.");
    expect(dialog.message).toBe("note.md");
    dialog[press]();
    expect((await saved)?._tag).toBe(press === "onConfirm" ? "Success" : undefined);
    expect(state.file).toBe(left);
  }
});
