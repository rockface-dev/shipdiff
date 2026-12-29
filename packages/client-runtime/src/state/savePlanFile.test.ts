import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectReadFileInput, ProjectWriteFileInput } from "@t3tools/contracts/project";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { savePlanFileAsking } from "./savePlanFile.ts";

const PLAN = "# Plan\n";
const plan = {
  environmentId: EnvironmentId.make("here"),
  input: { cwd: "/work", relativePath: "note.md", contents: PLAN },
};

/** A folder that reads and writes by the server's rules. */
const access = (files: Map<string, string>) => ({
  registry: AtomRegistry.make(),
  readFile: ({ input }: { readonly input: ProjectReadFileInput }) =>
    Atom.make(() => {
      const contents = files.get(input.relativePath.replace("./", ""));
      return AsyncResult.success({
        relativePath: input.relativePath,
        contents: contents ?? "",
        byteLength: contents?.length ?? 0,
        truncated: false,
        exists: contents !== undefined,
      });
    }),
  writeFile: async ({ input }: { readonly input: ProjectWriteFileInput }) => {
    const { relativePath, contents, ifRevisions } = input;
    const current = files.get(relativePath);
    if (ifRevisions && !ifRevisions.includes(fileContentRevision(current ?? "")))
      return AsyncResult.failure(Cause.fail("changed_on_disk" as const));
    files.set(relativePath, contents);
    return AsyncResult.success({ relativePath });
  },
});

it("keeps a file with another text until the person gives it up", async () => {
  const files = new Map([["note.md", "my own notes\n"]]);
  expect(await savePlanFileAsking(access(files), plan, async () => false)).toBeNull();
  expect(files.get("note.md")).toBe("my own notes\n");
  const saved = await savePlanFileAsking(access(files), plan, async () => true);
  expect(saved?._tag).toBe("Success");
  expect(files.get("note.md")).toBe(PLAN);
});

it("keeps an edit made while the question was open", async () => {
  const files = new Map([["note.md", "my own notes\n"]]);
  const answer = async () => {
    files.set("note.md", "my own notes, and a line more\n");
    return true;
  };
  expect((await savePlanFileAsking(access(files), plan, answer))?._tag).toBe("Failure");
  expect(files.get("note.md")).toBe("my own notes, and a line more\n");
});

it("asks nothing for a free name or a file that holds the plan", async () => {
  const files = new Map<string, string>();
  const ask = vi.fn(async () => false);
  for (let time = 0; time < 2; time++)
    expect((await savePlanFileAsking(access(files), plan, ask))?._tag).toBe("Success");
  expect(ask).not.toHaveBeenCalled();
  expect(files.get("note.md")).toBe(PLAN);
});
