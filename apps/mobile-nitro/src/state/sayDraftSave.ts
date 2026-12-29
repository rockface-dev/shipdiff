import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

let said = false;

/** A draft that could not be saved is lost with the app. Says so once, until a save works again. */
export async function sayDraftSave(saved: boolean): Promise<void> {
  const silent = saved || said;
  said = !saved;
  if (silent) return;
  // Loaded only here: the window needs the app, and the drafts are read without it.
  const { alert } = await import("../ui/uikit.ts");
  alert(m(msg("Drafts are kept in this session, but could not be saved on this device.")), "");
}
