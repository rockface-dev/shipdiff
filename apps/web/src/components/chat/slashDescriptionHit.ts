import { foldSearchText } from "@t3tools/shared/path";

import type { ComposerTrigger } from "../../composer-logic";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

/**
 * Whether Enter must not take this item for what was typed: "/" found it only by its description, or
 * Enter clears (`enterClears`). "/new" and "/reset" do that for Claude and have no row here.
 */
export function isSlashDescriptionHit(
  trigger: Pick<ComposerTrigger, "kind" | "query"> | null,
  item: ComposerCommandItem | undefined,
  enterClears = false,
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
  if (enterClears && foldSearchText(skill?.name ?? item.label.replace(/^\//, "")) !== typed)
    return true;
  if (holdsTyped(name) || holdsTyped(skill?.displayName)) return false;
  return [item.description, skill?.shortDescription, skill?.description, skill?.scope].some(
    holdsTyped,
  );
}
