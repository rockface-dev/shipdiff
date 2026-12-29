import { foldSearchText } from "@t3tools/shared/path";

import type { ComposerTrigger } from "../../composer-logic";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

/** Whether "/" found this item only by its description, so Enter must not take it for what was typed. */
export function isSlashDescriptionHit(
  trigger: Pick<ComposerTrigger, "kind" | "query"> | null,
  item: ComposerCommandItem | undefined,
): boolean {
  if (trigger?.kind !== "slash-command" || item === undefined) return false;
  const typed = foldSearchText(trigger.query.trim())
    .replace(/^\/+/, "")
    .replace(/^skill:/, "");
  const holdsTyped = (text: string | undefined) =>
    text !== undefined && foldSearchText(text).includes(typed);
  const skill = item.type === "skill" ? item.skill : undefined;
  // The label is "/" and the name; of a skill "/skill:" and the name, a start that may be typed too.
  const name = skill && !"skill:".startsWith(typed) ? skill.name : item.label;
  if (holdsTyped(name) || holdsTyped(skill?.displayName)) return false;
  return [item.description, skill?.shortDescription, skill?.description, skill?.scope].some(
    holdsTyped,
  );
}
