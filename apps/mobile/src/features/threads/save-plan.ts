import { savePlanFileAsking } from "@t3tools/client-runtime/state/save-plan-file";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type M, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { projectEnvironment } from "../../state/projects";

/** Saves a plan, and asks before it replaces a file with another text. Null when the file stays. */
export function savePlan(file: Parameters<typeof savePlanFileAsking>[1], m: M) {
  return savePlanFileAsking(
    {
      registry: appAtomRegistry,
      readFile: projectEnvironment.readFile,
      writeFile: (input) =>
        runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, input, {
          reportFailure: false,
        }),
    },
    file,
    () =>
      new Promise((resolve) => {
        void Dialog.confirm({
          title: m(msg("A file already exists at this path.")),
          message: file.input.relativePath,
          confirmText: m(msg("Replace file")),
          destructive: true,
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        });
      }),
  );
}
