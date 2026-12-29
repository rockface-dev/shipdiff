import type { NewProjectScriptInput, ProjectScriptEditorRequest } from "./projectScriptEditor";

/** Forms of a new action that Escape closed, by what they belong to, while the page lives. */
const keptActions = new Map<string, ProjectScriptEditorRequest>();

/**
 * The form that "Add action" opens. A kept one is taken out, so only another Escape keeps it
 * again: Cancel, the X and a save need no word here.
 */
export function newActionRequest(
  keptAs: string,
  initial: NewProjectScriptInput,
): ProjectScriptEditorRequest {
  const kept = keptActions.get(keptAs);
  keptActions.delete(keptAs);
  return kept ?? { scriptId: null, initial, keptAs };
}

/** Null while it is being saved and once the action exists: "Add" would add it twice or change it. */
export type ReadActionForm = () => NewProjectScriptInput | null;

export function keepAction(
  request: ProjectScriptEditorRequest | null,
  initial: NewProjectScriptInput | null | undefined,
): void {
  if (!request?.keptAs || !initial) return;
  keptActions.set(request.keptAs, { scriptId: null, initial, keptAs: request.keptAs });
}
