import { getMessages, msg } from "gt-react-native";

let said = false;

/** A draft that could not be saved is lost with the app. Says so once, until a save works again. */
export async function sayDraftSave(saved: boolean): Promise<void> {
  const silent = saved || said;
  said = !saved;
  if (silent) return;
  const m = await getMessages();
  // Loaded only here: the window needs the app, and the drafts are read without it.
  (await import("../components/ui/Dialog")).alert(
    m(msg("Drafts are kept in this session, but could not be saved on this device.")),
  );
}
