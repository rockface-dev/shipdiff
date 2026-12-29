import { type M, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../ui/toast";

const NAMES_SHOWN = 5;

/** A title as one line of a question; quoted, so a "?" at its end is not read as the question. */
export const quotedTitle = (title: string) => {
  const line = title.replace(/\s+/g, " ").trim();
  return `“${line.length > 80 ? `${line.slice(0, 79)}…` : line}”`;
};

/** The threads a question is about, one per line. */
export function threadNameLines(threads: ReadonlyArray<{ readonly title: string }>): string[] {
  const names = threads.slice(0, NAMES_SHOWN).map(({ title }) => quotedTitle(title));
  return threads.length > NAMES_SHOWN ? [...names, `… +${threads.length - NAMES_SHOWN}`] : names;
}

/** After Cancel at a later question: the threads answered before it are gone already. */
export function tellStoppedDelete(deleted: number, count: number, m: M): void {
  if (deleted === 0 || deleted >= count) return;
  toastManager.add(
    stackedThreadToast({
      type: "info",
      title: m(msg`Deleted ${{ deleted }} of ${{ count }} threads`),
    }),
  );
}
