import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import {
  mayKeepIgnoreFiles,
  mayLoseEarlierEdits,
} from "@t3tools/client-runtime/state/rewind-earlier-edits";
import { T } from "gt-react";

/** What the question before a revert adds when restoring files does something this time only. */
export function RevertSays(props: {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "checkpoints" | "checkpointScopes" | "runs" | "providerTurns"
  >;
  /** The last run that stays. */
  readonly turnCount: number;
  /** Undefined while the server has not answered. */
  readonly taskFolder: TaskFolder | null | undefined;
}) {
  const { projection, turnCount, taskFolder } = props;
  return (
    <>
      {mayLoseEarlierEdits(projection, turnCount, taskFolder) ? (
        <span className="mt-2 block">
          <T>
            This time earlier edits can be lost too, above all in files the agent also changed,
            because your files may not have been saved right before this message.
          </T>
        </span>
      ) : null}
      {mayKeepIgnoreFiles(projection, turnCount) ? (
        <span className="mt-2 block">
          <T>An ignore file (.gitignore) the agent changed stays if it hides files of yours.</T>
        </span>
      ) : null}
    </>
  );
}
