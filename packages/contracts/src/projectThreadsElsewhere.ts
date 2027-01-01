import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const PROJECT_THREADS_ELSEWHERE = "projects.threadsElsewhere";

/** A thread in another project that goes when this one is removed: a task its agents handed over. */
export const ProjectThreadElsewhere = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
});
export type ProjectThreadElsewhere = typeof ProjectThreadElsewhere.Type;

export class ProjectThreadsElsewhereError extends Schema.TaggedError<ProjectThreadsElsewhereError>()(
  "ProjectThreadsElsewhereError",
  { projectId: ProjectId, message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export const WsProjectThreadsElsewhereRpc = Rpc.make(PROJECT_THREADS_ELSEWHERE, {
  payload: Schema.Struct({ projectId: ProjectId }),
  success: Schema.Struct({ threads: Schema.Array(ProjectThreadElsewhere) }),
  error: Schema.Union([ProjectThreadsElsewhereError, EnvironmentAuthorizationError]),
});
