import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useEffect, useState } from "react";

import type { DraftState } from "./scheduledTasksSettings.logic";

type Template = Partial<DraftState> | undefined;
interface Opened {
  readonly task: ScheduledTask | null;
  readonly template: Template;
  readonly environmentId: EnvironmentId;
}

/** Forms for a new task that were closed unsent, for as long as the page lives. */
const keptForms = new Map<
  string,
  { readonly environmentId: EnvironmentId; readonly draft: DraftState }
>();

/** The empty form and each example are kept apart. */
const formKey = (template: Template) => template?.title ?? "";

/** The draft a form opens with. A stored task always opens as it is stored. */
export function draftToOpen(
  { task, template, environmentId }: Opened,
  fresh: DraftState,
  projects: ReadonlyArray<{ readonly id: string }>,
): DraftState {
  const kept = task ? undefined : keptForms.get(formKey(template));
  if (!kept) return fresh;
  const { projectId, title, prompt } = kept.draft;
  // The rest of the form belongs to its project; elsewhere it could run something else.
  const sameProject = projectId === fresh.projectId || projects.some(({ id }) => id === projectId);
  return kept.environmentId === environmentId && sameProject
    ? kept.draft
    : { ...fresh, title, prompt };
}

/** Keeps a new task's form from its first change on, until `forgetNewTask`. */
export function useKeepNewTask(
  { task, template, environmentId }: Opened,
  { draft }: { readonly draft: DraftState },
): void {
  // A form that opened with part of a kept one must not replace it before it is edited.
  const [openedWith] = useState(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the page's copy of an unsent form in step, which outlives the form
  useEffect(() => {
    if (!task && draft !== openedWith) keptForms.set(formKey(template), { environmentId, draft });
  }, [task, template, environmentId, openedWith, draft]);
}

/** After Cancel, and once the task is created. */
export function forgetNewTask(task: ScheduledTask | null, template: Template): void {
  if (!task) keptForms.delete(formKey(template));
}
