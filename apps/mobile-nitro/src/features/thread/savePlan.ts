import { savePlanFileAsking } from "@t3tools/client-runtime/state/save-plan-file";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { confirm } from "../../ui/uikit.ts";

/** Saves a plan, and asks before it replaces a file with another text. Null when the file stays. */
export function savePlan(file: Parameters<typeof savePlanFileAsking>[1]) {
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
      confirm({
        title: m(msg("A file already exists at this path.")),
        message: file.input.relativePath,
        confirmText: m(msg("Replace file")),
        destructive: true,
      }),
  );
}
