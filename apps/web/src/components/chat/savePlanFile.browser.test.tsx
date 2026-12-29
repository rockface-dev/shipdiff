import { PlanId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  ProjectReadFileError,
  type ProjectReadFileInput,
  ProjectWriteFileError,
  type ProjectWriteFileInput,
} from "@t3tools/contracts/project";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const PLAN = "# Note\n\n- the first step\n";
const BINARY = "\0";
const LINK_OUT = "link.md";

/**
 * Opens the window that saves a plan, over a folder that reads and writes by the server's rules:
 * a read takes `~/` from the home folder, which is empty, and a write takes it from the workspace.
 */
async function openSavePlan(name: string, files: Map<string, string>, beforeWrite = () => {}) {
  const history = threadWithHistory(name, 1);
  const { id: _id, ...answer } = history.items[1]!;
  const plan = {
    ...answer,
    id: TurnItemId.make(`${name}-plan-item`),
    type: "proposed_plan",
    planId: PlanId.make(`${name}-plan`),
    markdown: PLAN,
    streaming: false,
  } as (typeof history.items)[number];
  const thread = { ...history, items: [history.items[0]!, plan] };
  const cleanup = new AsyncDisposableStack();
  cleanup.use(installFakeEnvironment([thread]));
  cleanup.use(
    answerRpc(WS_METHODS.projectsReadFile, ({ cwd, relativePath }: ProjectReadFileInput) => {
      const contents = relativePath.startsWith("~/")
        ? undefined
        : files.get(relativePath.replace(/^\.\//, ""));
      if (contents === BINARY)
        return Effect.fail(new ProjectReadFileError({ cwd, relativePath, failure: "binary_file" }));
      return Effect.succeed({
        relativePath,
        contents: contents ?? "",
        byteLength: contents?.length ?? 0,
        truncated: false,
        exists: contents !== undefined,
        ...(relativePath.endsWith(LINK_OUT) ? { readOnly: true } : {}),
      });
    }),
  );
  cleanup.use(
    answerRpc(WS_METHODS.projectsWriteFile, (input: ProjectWriteFileInput) => {
      beforeWrite();
      const { cwd, relativePath, contents, ifRevisions } = input;
      if (relativePath.startsWith("/") || relativePath === LINK_OUT)
        return Effect.fail(
          new ProjectWriteFileError({ cwd, relativePath, failure: "resolved_path_outside_root" }),
        );
      const current = files.get(relativePath);
      if (
        ifRevisions &&
        (current === undefined || !ifRevisions.includes(fileContentRevision(current)))
      )
        return Effect.fail(
          new ProjectWriteFileError({ cwd, relativePath, failure: "changed_on_disk" }),
        );
      files.set(relativePath, contents);
      return Effect.succeed({ relativePath });
    }),
  );
  cleanup.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  await userEvent.click(page.getByRole("button", { name: "Plan actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Save to workspace" }));
  await expect.element(path()).toHaveValue("note.md");
  return cleanup;
}

const path = () => page.getByRole("textbox", { name: "Workspace path" });
const save = () => page.getByRole("button", { name: "Save", exact: true });
const replace = () => page.getByRole("button", { name: "Replace file" });
const failure = () => page.getByText("Could not save plan").first();

it("keeps the file at the suggested name until the person replaces it or takes another name", async () => {
  const files = new Map([["note.md", "my own notes\n"]]);
  await using _app = await openSavePlan("plan-exists", files);

  await userEvent.dblClick(save());
  await expect.element(replace()).toBeVisible();
  await userEvent.click(path());
  await userEvent.keyboard("{Enter}");
  await expect.element(save()).toBeEnabled();
  await expect.element(replace()).toBeVisible();
  expect([...files]).toEqual([["note.md", "my own notes\n"]]);

  await userEvent.fill(path(), "other.md");
  await expect.element(replace()).not.toBeInTheDocument();
  await userEvent.click(save());
  await expect.element(path()).not.toBeInTheDocument();
  expect([...files]).toEqual([
    ["note.md", "my own notes\n"],
    ["other.md", PLAN],
  ]);
});

it("replaces only the text the person was asked about", async () => {
  const files = new Map([["note.md", "my own notes\n"]]);
  await using _app = await openSavePlan("plan-changes", files);
  await userEvent.click(save());
  await expect.element(replace()).toBeVisible();

  files.set("note.md", "my own notes, and a line more\n");
  await userEvent.click(replace());
  await expect.element(failure()).toBeVisible();
  expect(files.get("note.md")).toBe("my own notes, and a line more\n");

  await userEvent.click(save());
  await userEvent.click(replace());
  await expect.element(path()).not.toBeInTheDocument();
  expect(files.get("note.md")).toBe(PLAN);
});

it("asks about a file that is not text, and saves to a free name with one press", async () => {
  const files = new Map([["note.md", BINARY]]);
  await using _app = await openSavePlan("plan-free", files);
  await userEvent.click(save());
  await expect.element(replace()).toBeVisible();
  expect(files.get("note.md")).toBe(BINARY);
  files.delete("note.md");
  await userEvent.click(save());
  await expect.element(path()).not.toBeInTheDocument();
  expect(files.get("note.md")).toBe(PLAN);
});

it("looks in the workspace for a path that starts with ~/, where the write puts it", async () => {
  const files = new Map([["~/note.md", "my own notes\n"]]);
  await using _app = await openSavePlan("plan-tilde", files);
  await userEvent.fill(path(), "~/note.md");
  await userEvent.click(save());
  await expect.element(replace()).toBeVisible();
  expect([...files]).toEqual([["~/note.md", "my own notes\n"]]);
});

it("keeps an edit made after the look at a file that held the plan", async () => {
  const files = new Map([["note.md", PLAN]]);
  const edit = vi.fn(() => void files.set("note.md", `${PLAN}- my own step\n`));
  await using _app = await openSavePlan("plan-same", files, edit);
  await userEvent.click(save());
  await vi.waitFor(() => expect(edit).toHaveBeenCalledOnce());
  await expect.element(failure()).toBeVisible();
  expect(files.get("note.md")).toBe(`${PLAN}- my own step\n`);
});

it.each([LINK_OUT, "/abs/note.md"])("shows the refusal of %s without a question", async (name) => {
  const files = new Map([
    [LINK_OUT, "a text elsewhere\n"],
    ["abs/note.md", "my own notes\n"],
  ]);
  const wrote = vi.fn();
  await using _app = await openSavePlan(`plan-refused-${name.length}`, files, wrote);
  await userEvent.fill(path(), name);
  await userEvent.click(save());
  await vi.waitFor(() => expect(wrote).toHaveBeenCalledOnce());
  await expect.element(failure()).toBeVisible();
  await expect.element(replace()).not.toBeInTheDocument();
});
