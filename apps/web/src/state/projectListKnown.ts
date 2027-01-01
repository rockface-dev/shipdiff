import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { allEnvironmentShellsBootstrappedAtom } from "./shell";

/** Stays true for the page: a computer that is off is tried again and again, and each try asks anew. */
const projectListKnownAtom = Atom.make(
  (get): boolean =>
    Option.getOrElse(get.self<boolean>(), () => false) || get(allEnvironmentShellsBootstrappedAtom),
).pipe(Atom.keepAlive, Atom.withLabel("web-project-list-known"));

/** Whether an empty list of projects means that there are none. */
export const useProjectListKnown = (): boolean => useAtomValue(projectListKnownAtom);
