import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ScheduledTask, ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { createModelCapabilities } from "@t3tools/shared/model";
import { act, render } from "../../../test/render";
import { ScheduledTasksSettings } from "./ScheduledTasksSettings";
import { ConfirmDialogHost } from "../ConfirmDialogHost";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const otherProjectId = ProjectId.make("other-project");
const task: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: ThreadId.make("older-thread"),
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

// Stands in for the thread family read the editor makes when the shell lacks the bound thread.
const threadFamilyRead = {
  snapshotSequence: 1,
  threads: [
    {
      id: task.threadId,
      title: "Fix login bug",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    },
  ],
};

const taskReaders = vi.hoisted(() => new Set<() => void>());
const state = vi.hoisted(() => ({
  connected: true,
  pendingPhase: null as "connecting" | "connected" | null,
  tasksLoaded: true,
  remove: vi.fn(),
  taskRows: [] as ScheduledTask[],
  get tasks() {
    return this.taskRows;
  },
  set tasks(rows: ScheduledTask[]) {
    this.taskRows = rows;
    for (const notify of taskReaders) notify();
  },
  secondary: false,
  projectScoped: false,
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  settings: null as unknown as UnifiedSettings,
  projectId: "",
  threadShell: null as object | null,
  upsert: vi.fn(),
}));
const secondaryId = EnvironmentId.make("secondary");
const permissions = new Map<string, Atom.Writable<boolean>>();
type TaskList = { readonly tasks: ReadonlyArray<ScheduledTask>; readonly timeZone: string };
// The list each machine streams when several are in scope; unset machines are still loading.
const taskLists = new Map<string, Atom.Writable<AsyncResult.AsyncResult<TaskList>>>();
function taskList(id: string) {
  const existing = taskLists.get(id);
  if (existing) return existing;
  const created = Atom.make<AsyncResult.AsyncResult<TaskList>>(AsyncResult.initial());
  taskLists.set(id, created);
  return created;
}

function setup() {
  state.connected = true;
  state.pendingPhase = null;
  state.tasksLoaded = true;
  state.remove.mockReset().mockReturnValue(Effect.succeed({ id: task.id }));
  state.tasks = [task];
  state.secondary = false;
  state.projectScoped = false;
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([]);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.projectId = projectId;
  state.threadShell = null;
  state.upsert.mockReset().mockReturnValue(Effect.succeed({ id: task.id }));
  permissions.clear();
  taskLists.clear();
  permissions.set(environmentId, Atom.make(true));
  permissions.set(secondaryId, Atom.make(true));
  permissions.set("", Atom.make(false));
}

function secondaryEnvironment() {
  return { ...environment(), environmentId: secondaryId, label: "Secondary" };
}

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

function environment() {
  return {
    environmentId,
    label: "Laptop",
    entry: { target: { _tag: "PrimaryConnectionTarget" } },
    connection: { phase: state.pendingPhase ?? (state.connected ? "connected" : "disconnected") },
    serverConfig: state.connected
      ? { environment: { platform: "linux", capabilities: { oneTimeSchedules: true } } }
      : null,
  };
}

vi.mock(import("./SettingsScopeContext"), async (original) => {
  const scope = () => {
    const entry = environment();
    return {
      scope: state.projectScoped
        ? {
            kind: "project",
            label: "Project",
            members: [{ id: projectId, environmentId }],
            environmentIds: [environmentId],
          }
        : { kind: "all", label: "All", members: [], environmentIds: [environmentId] },
      environments: state.secondary ? [entry, secondaryEnvironment()] : [entry],
      connectedEnvironments: state.connected
        ? state.secondary
          ? [entry, secondaryEnvironment()]
          : [entry]
        : [],
      environment: entry,
      target: null,
      targets: [],
    };
  };
  return {
    ...(await original()),
    useSettingsScope: scope as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();

  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => state.providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      deleteScheduledTask: {
        ...actual.serverEnvironment.deleteScheduledTask,
        run: state.remove,
      },
      scheduledTasksLive: (({ environmentId }: { environmentId: string }) =>
        taskList(environmentId)) as never,
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        run: state.upsert,
        permissionAtom: (id: string | null) => permissions.get(id ?? "")!,
      },
    },
  };
});
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: (() => threadFamilyRead) as never },
  };
});
function subscribeToTasks(notify: () => void) {
  taskReaders.add(notify);
  return () => void taskReaders.delete(notify);
}
// Mirrors the real query: a null request (disconnected environment) has no data, and a changed
// list re-renders its readers.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => {
    const tasks = useSyncExternalStore(subscribeToTasks, () => state.tasks);
    return {
      data:
        request === null || request === threadFamilyRead
          ? request
          : { tasks: state.tasksLoaded ? tasks : [] },
      error: null,
      isPending: false,
      refresh: vi.fn(),
    };
  }) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId) =>
    id === secondaryId ? secondaryEnvironment() : environment()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [
    { id: state.projectId, environmentId, title: "Project" },
    { id: otherProjectId, environmentId, title: "Other project" },
  ]) as never,
  useQuietThreadShellSelector: ((_ref: unknown, select: (shell: object | null) => unknown) =>
    select(state.threadShell)) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
}));

function setupEffortTask() {
  setup();
  const selection = {
    ...task.modelSelection,
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  state.tasks = [{ ...task, threadId: null, modelSelection: selection }];
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, defaultModelSelection: selection };
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([
    {
      instanceId: selection.instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-11-03T00:00:00.000Z",
      models: [
        {
          slug: selection.model,
          name: "GPT-5.4",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                options: [
                  { id: "low", label: "Low", isDefault: true },
                  { id: "high", label: "High" },
                ],
                currentValue: "low",
              },
            ],
          }),
        },
        { slug: "plain", name: "Plain model", isCustom: false, capabilities: null },
        { slug: "gpt-5.5", name: "Bound model", isCustom: false, capabilities: null },
      ],
      skills: [],
      slashCommands: [],
    },
  ]);
  return selection;
}

async function fillTitleAndPrompt() {
  await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Effort task");
  await userEvent.fill(page.getByRole("textbox", { name: "Prompt", exact: true }), "Review issues");
}

describe("ScheduledTasksSettings", () => {
  it("only deletes a scheduled task after confirmation, including after cancelling", async () => {
    setup();
    await using screen = await render(
      <>
        <ScheduledTasksSettings />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    expect(state.remove).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    expect(state.remove).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("button", { name: "Actions for Review issues" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
    await vi.waitFor(() =>
      expect(state.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { id: task.id },
      }),
    );
  });

  it("keeps model options when the same model is reselected on a new task", async () => {
    const selection = setupEffortTask();
    await using screen = await render(<ScheduledTasksSettings />);
    await screen.getByRole("button", { name: "New task" }).click();
    await page.getByRole("combobox", { name: "Workspace" }).click();
    await page.getByRole("option", { name: "Use the project checkout" }).click();
    await fillTitleAndPrompt();
    await page.getByRole("button", { name: "Model: GPT-5.4", exact: true }).click();
    await page.getByRole("option", { name: /GPT-5.4/ }).click();
    await expect.element(page.getByRole("button", { name: "High", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Create task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({ modelSelection: selection }),
      }),
    );
  });

  it("keeps the form of a new task over Esc until Cancel or its creation", async () => {
    setupEffortTask();
    await using screen = await render(<ScheduledTasksSettings />);
    const open = () => screen.getByRole("button", { name: "New task" }).click();
    const name = page.getByRole("textbox", { name: "Name" });
    const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
    await open();
    await page.getByRole("combobox", { name: "Workspace" }).click();
    await page.getByRole("option", { name: "Use the project checkout" }).click();
    await fillTitleAndPrompt();
    await userEvent.keyboard("{Escape}");
    await expect.element(name).not.toBeInTheDocument();

    // A stored task opens as it is stored, and leaves the kept form alone.
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(name).toHaveValue(task.title);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await screen.rerender(<ScheduledTasksSettings />);

    // With another project it opens with name and prompt alone; unedited, that replaces nothing.
    state.projectId = "other";
    await open();
    await expect.element(name).toHaveValue("Effort task");
    await userEvent.keyboard("{Escape}");
    await expect.element(name).not.toBeInTheDocument();
    state.projectId = projectId;

    await open();
    await expect.element(name).toHaveValue("Effort task");
    await expect.element(prompt).toHaveValue("Review issues");
    await page.getByRole("button", { name: "Create task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({
          title: "Effort task",
          workspaceStrategy: { type: "root" },
        }),
      }),
    );
    await expect.element(name).not.toBeInTheDocument();

    await open();
    await expect.element(name).toHaveValue("");
    await fillTitleAndPrompt();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await open();
    await expect.element(name).toHaveValue("");
  });

  it("asks before Esc drops what was typed into a stored task, and only then", async () => {
    setup();
    const form = (taskId?: ScheduledTaskId) => (
      <>
        <ScheduledTasksSettings taskId={taskId} />
        <ConfirmDialogHost />
      </>
    );
    await using screen = await render(form(task.id));
    const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
    const question = page.getByRole("alertdialog", { name: "Discard your changes to this task?" });

    // Nothing typed, or typed and taken back: it closes as before.
    await userEvent.fill(prompt, "Something else");
    await userEvent.fill(prompt, task.prompt);
    await userEvent.keyboard("{Escape}");
    await expect.element(prompt).not.toBeInTheDocument();
    expect(question.query()).toBeNull();

    await screen.rerender(form());
    await screen.rerender(form(task.id));
    await userEvent.fill(prompt, "A long text");
    await userEvent.keyboard("{Escape}");
    await expect.element(question).toBeVisible();
    // A second Esc answers the question, and no new one follows.
    await userEvent.keyboard("{Escape}");
    await expect.element(question).not.toBeInTheDocument();
    await expect.element(prompt).toHaveValue("A long text");

    await userEvent.click(prompt);
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.element(prompt).not.toBeInTheDocument();
    expect(state.upsert).not.toHaveBeenCalled();

    // Esc is left alone while the last question fades.
    await expect.element(question).not.toBeInTheDocument();
    // Back takes the page away under the question, whose answer then moves nobody.
    await screen.rerender(form());
    await screen.rerender(form(task.id));
    await userEvent.fill(prompt, "A long text");
    await userEvent.keyboard("{Escape}");
    await expect.element(question).toBeVisible();
    await act(() => screen.router?.navigate({ to: "/" }));
    await screen.rerender(
      <>
        {null}
        <ConfirmDialogHost />
      </>,
    );
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.element(question).not.toBeInTheDocument();
    expect(screen.router?.state.location.pathname).toBe("/");
  });

  it("says before a task is deleted that its run goes on", async () => {
    setup();
    const deleteTask = async () => {
      await userEvent.click(page.getByRole("button", { name: "Actions for Review issues" }));
      await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
      await expect.element(page.getByRole("alertdialog")).toBeVisible();
    };
    const goesOn = page.getByText(/The run that is working now goes on\./);
    const waits = page.getByText(/The run that is waiting still starts\./);
    await using _screen = await render(
      <>
        <ScheduledTasksSettings />
        <ConfirmDialogHost />
      </>,
    );
    await deleteTask();
    expect(goesOn.query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await act(() => {
      state.tasks = [{ ...task, lastRunStatus: "running" }];
    });
    await deleteTask();
    await expect.element(goesOn).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await act(() => {
      state.tasks = [{ ...task, lastRunStatus: "succeeded", lastRunQueued: true }];
    });
    await deleteTask();
    await expect.element(waits).toBeVisible();
  });

  it("saves a changed effort and drops options when switching models", async () => {
    const selection = setupEffortTask();
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await fillTitleAndPrompt();
    await page.getByRole("button", { name: "High", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /^Low/ }).click();
    await expect.element(page.getByRole("button", { name: "Low", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({
          modelSelection: {
            ...selection,
            options: expect.arrayContaining([{ id: "reasoningEffort", value: "low" }]),
          },
        }),
      }),
    );

    await screen.rerender(<ScheduledTasksSettings />);
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await page.getByRole("button", { name: "Model: GPT-5.4", exact: true }).click();
    await page.getByRole("option", { name: /Plain model/ }).click();
    expect(page.getByRole("button", { name: "High", exact: true }).query()).toBeNull();
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({
          modelSelection: { instanceId: selection.instanceId, model: "plain" },
        }),
      }),
    );
  });

  it.each([
    { runs: "in new threads", threadId: null, hidden: "gpt-5.4", name: "Model: GPT-5.4" },
    {
      runs: "in one thread",
      threadId: task.threadId,
      hidden: "gpt-5.5",
      name: "Model: Bound model",
    },
  ])("names the hidden model of a task that runs $runs", async ({ threadId, hidden, name }) => {
    const selection = setupEffortTask();
    state.tasks = [{ ...task, threadId, modelSelection: selection }];
    state.settings = {
      ...state.settings,
      providerModelPreferences: {
        [selection.instanceId]: { hiddenModels: [hidden], modelOrder: [] },
      },
    };
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByRole("button", { name: "Save task" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name, exact: true }), { timeout: 3_000 })
      .toBeVisible();
  });

  it("keeps changes another client saved while the form was open", async () => {
    setupEffortTask();
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "New title");
    const live = { ...state.tasks[0]!, prompt: "Prompt from another client", enabled: false };
    state.tasks = [live];
    await screen.rerender(
      <ScheduledTasksSettings environmentId={environmentId} taskId={task.id} />,
    );
    // Any task's run sends the whole list again.
    state.tasks = [{ ...live }];
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    // Fields left out of the request keep their stored value.
    expect({ ...live, ...state.upsert.mock.lastCall?.[1].input }).toMatchObject({
      title: "New title",
      prompt: live.prompt,
      enabled: false,
      unedited: ["enabled", "runtimeMode"],
    });
  });

  it("saves a task another client moved out of the project Settings shows", async () => {
    setupEffortTask();
    state.projectScoped = true;
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByLabelText("Project", { exact: true })).toBeVisible();
    state.tasks = [{ ...state.tasks[0]!, projectId: otherProjectId }];
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "New title");
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() =>
      expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
        environmentId,
        input: expect.objectContaining({ title: "New title", projectId: otherProjectId }),
      }),
    );
  });

  it("follows a schedule type another client saved after a look at Once", async () => {
    setupEffortTask();
    const daily = {
      ...state.tasks[0]!,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    } as const;
    state.tasks = [daily];
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await page.getByRole("button", { name: "Once", exact: true }).click();
    await page.getByRole("button", { name: "At a time", exact: true }).click();
    const schedule = { type: "interval", everyMs: 7_200_000 } as const;
    await act(() => {
      state.tasks = [{ ...daily, schedule }];
    });
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "New title");
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(state.upsert.mock.lastCall?.[1].input).toMatchObject({ title: "New title", schedule });
  });

  it("keeps the opening name typed again after another client renamed the task", async () => {
    setupEffortTask();
    const opened = { ...state.tasks[0]!, title: "Daily summary" };
    state.tasks = [opened];
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    const name = page.getByRole("textbox", { name: "Name" });
    await userEvent.fill(name, "Team summary");
    const live = { ...opened, title: "Morning report" };
    await act(() => {
      state.tasks = [live];
    });
    await userEvent.fill(name, "Daily summary");
    // Any task's run sends the whole list again.
    await act(() => {
      state.tasks = [{ ...live }];
    });
    await page.getByRole("button", { name: "Save task" }).click();
    await vi.waitFor(() => expect(state.upsert).toHaveBeenCalledOnce());
    expect(state.upsert.mock.lastCall?.[1].input).toMatchObject({ title: "Daily summary" });
  });

  it("gives a new task the default permissions of its project until a mode is picked", async () => {
    setupEffortTask();
    const defaults = (mode: RuntimeMode) => ({
      ...state.settings,
      defaultRuntimeMode: mode,
      projectSettingsOverrides: { [otherProjectId]: { defaultRuntimeMode: "auto" as const } },
    });
    state.settings = defaults("approval-required");
    await using screen = await render(<ScheduledTasksSettings />);
    const permission = page.getByRole("combobox", { name: "Permissions" });
    const choose = async (field: string, option: RegExp) => {
      await page.getByRole("combobox", { name: field }).click();
      await page.getByRole("option", { name: option }).click();
    };
    const create = async (runtimeMode: RuntimeMode) => {
      await fillTitleAndPrompt();
      await page.getByRole("button", { name: "Create task" }).click();
      await vi.waitFor(() =>
        expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
          environmentId,
          input: expect.objectContaining({ runtimeMode }),
        }),
      );
      await expect.element(permission).not.toBeInTheDocument();
      await screen.getByRole("button", { name: "New task" }).click();
    };
    await screen.getByRole("button", { name: "New task" }).click();
    await choose("Workspace", /^Use the project checkout/);
    await expect.element(permission).toHaveTextContent("Supervised");
    await expect.element(permission).toHaveAccessibleDescription(/waits for your answer/);
    await create("approval-required");

    await choose("Workspace", /^Use the project checkout/);
    await choose("Project", /^Other project/);
    await expect.element(permission).toHaveTextContent("Auto");
    // The default changes while the form is open.
    await choose("Project", /^Project/);
    state.settings = defaults("full-access");
    await fillTitleAndPrompt();
    await expect.element(permission).toHaveTextContent("Full access");
    await expect.element(permission).not.toHaveAccessibleDescription();
    await create("full-access");

    await choose("Workspace", /^Use the project checkout/);
    await choose("Permissions", /^Auto-accept edits/);
    await choose("Project", /^Other project/);
    await create("auto-accept-edits");
  });

  it("shows a task's permissions and changes them only when a mode is picked", async () => {
    setupEffortTask();
    state.tasks = [{ ...state.tasks[0]!, runtimeMode: "auto" }];
    state.settings = { ...state.settings, defaultRuntimeMode: "approval-required" };
    await using screen = await render(<ScheduledTasksSettings />);
    await expect.element(screen.getByText("Permissions: Auto")).toBeVisible();
    const permission = page.getByRole("combobox", { name: "Permissions" });
    const save = async (sent: Partial<ScheduledTaskUpsertInput>) => {
      await page.getByRole("button", { name: "Save task" }).click();
      await vi.waitFor(() =>
        expect(state.upsert).toHaveBeenLastCalledWith(expect.anything(), {
          environmentId,
          input: expect.objectContaining(sent),
        }),
      );
      await screen.rerender(<ScheduledTasksSettings />);
      await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    };
    const pick = async (mode: RegExp) => {
      await permission.click();
      await page.getByRole("option", { name: mode }).click();
    };
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(permission).toHaveTextContent("Auto");
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "New title");
    await save({ title: "New title", runtimeMode: "auto", unedited: ["enabled", "runtimeMode"] });

    // Another device lowers it between two picks; the second one is still the person's choice.
    await pick(/^Full access/);
    await act(() => {
      state.tasks = [{ ...state.tasks[0]!, runtimeMode: "approval-required" }];
    });
    await expect.element(permission).toHaveTextContent("Full access");
    await pick(/^Auto Supported/);
    await save({ runtimeMode: "auto", unedited: ["enabled"] });
  });

  it("shows the permission of the thread a task continues, locked", async () => {
    setup();
    state.threadShell = { title: "Bound", runtimeMode: "approval-required" };
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    const permission = page.getByRole("combobox", { name: "Permissions" });
    await expect.element(permission).toHaveTextContent("Supervised");
    await expect.element(permission).toBeDisabled();
    await expect.element(permission).toHaveAccessibleDescription(/waits for your answer/);
  });

  it("says that a run waits where the continued thread's provider lacks full access", async () => {
    setupEffortTask();
    // The thread runs on "codex", the task's own model is another provider's.
    const [codex] = AtomRegistry.make().get(state.providers);
    const instanceId = ProviderInstanceId.make("other");
    state.providers = Atom.make<ReadonlyArray<ServerProvider>>([
      { ...codex!, supportedRuntimeModes: ["approval-required"] },
      { ...codex!, instanceId },
    ]);
    state.tasks = [{ ...task, modelSelection: { ...task.modelSelection, instanceId } }];
    state.threadShell = { title: "Bound", runtimeMode: "full-access" };
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    const permission = page.getByRole("combobox", { name: "Permissions" });
    await expect.element(permission).toHaveTextContent("Full access");
    await expect.element(permission).toHaveAccessibleDescription(/waits for your answer/);
  });

  it("shows loading instead of disconnected while a machine's config is pending", async () => {
    setup();
    state.connected = false;
    await using screen = await render(<ScheduledTasksSettings />);
    for (const phase of ["connecting", "connected"] as const) {
      state.pendingPhase = phase;
      await screen.rerender(<ScheduledTasksSettings key={phase} />);
      await expect
        .element(screen.getByRole("status", { name: "Loading scheduled tasks…" }))
        .toBeVisible();
      await expect.element(screen.getByText("Environment disconnected")).not.toBeInTheDocument();
    }
    state.secondary = true;
    await screen.rerender(<ScheduledTasksSettings key="multi" />);
    await expect.element(screen.getByText(/Not connected/)).not.toBeInTheDocument();
    state.pendingPhase = null;
    await screen.rerender(<ScheduledTasksSettings key="disconnected" />);
    await expect.element(screen.getByText(/Not connected: Laptop/)).toBeVisible();
  });

  it("creates on a permitted secondary and reacts to permission changes", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings />
      </RegistryContext.Provider>,
    );
    const create = screen.getByRole("button", { name: "New task" });
    await expect.element(create).toBeEnabled();
    await act(() => registry.set(permissions.get(secondaryId)!, false));
    await expect.element(create).toBeDisabled();
    await act(() => registry.set(permissions.get(secondaryId)!, true));
    await expect.element(create).toBeEnabled();
    await create.click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Secondary");
  });
});
