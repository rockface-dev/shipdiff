import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as Equal from "effect/Equal";
import { useEffect, useState } from "react";

import { isConfirmDialogActive, requestConfirmDialog } from "~/confirmDialog";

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

interface Form {
  readonly base: DraftState;
  readonly draft: DraftState;
}

/** The open form of a stored task, and the task as it is stored. */
let storedForm: Form | null = null;

/** Keeps a new task's form from its first change on, until `forgetNewTask`. */
export function useKeepNewTask({ task, template, environmentId }: Opened, form: Form): void {
  const { draft } = form;
  // A form that opened with part of a kept one must not replace it before it is edited.
  const [openedWith] = useState(draft);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the page's copy of an unsent form in step, which outlives the form
  useEffect(() => {
    if (!task && draft !== openedWith) keptForms.set(formKey(template), { environmentId, draft });
  }, [task, template, environmentId, openedWith, draft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the dialog around the form, which closes it, whether it holds changes
  useEffect(() => {
    if (!task) return;
    storedForm = form;
    return () => {
      storedForm = null;
    };
  }, [task, form]);
}

/**
 * Closes the form. Esc asks first when a stored task has unsaved changes: kept like a new task's
 * they would look like the stored task the next time.
 */
export async function closeTaskForm(reason: string, question: string, onClose: () => void) {
  if (reason === "escape-key" && storedForm && !Equal.equals(storedForm.base, storedForm.draft)) {
    // The same key press can reach this window and an open question.
    if (isConfirmDialogActive()) return;
    const discard =
      (await requestConfirmDialog(question, { variant: "destructive" })) ??
      window.confirm(question);
    // Back in the browser took the form away meanwhile, and closing it would move the person.
    if (!discard || !storedForm) return;
  }
  onClose();
}

/** After Cancel, and once the task is created. */
export function forgetNewTask(task: ScheduledTask | null, template: Template): void {
  if (!task) keptForms.delete(formKey(template));
}
