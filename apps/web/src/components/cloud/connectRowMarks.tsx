import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import type { Discovery } from "@t3tools/client-runtime/relay";
import {
  createAwayComputersAtoms,
  linkedDates,
} from "@t3tools/client-runtime/state/away-computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { relayEnvironmentDiscovery } from "~/state/relay";

const { awayIdsAtom } = createAwayComputersAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  discoveryValueAtom: relayEnvironmentDiscovery.stateValueAtom,
});

/** What a row says of a computer that is off or asleep, in place of an error. */
export const OFFLINE_CONNECTION: EnvironmentConnectionPresentation = {
  phase: "offline",
  error: null,
  traceId: null,
};

/** What "Connect devices" adds to its rows, and their order: computers that are away go last. */
export function useConnectRowMarks(rows: ReadonlyArray<Discovery.RelayDiscoveredEnvironment>) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const away = useAtomValue(awayIdsAtom);
  // No row moves while the pointer is over the list, or a click could land on another computer.
  const [held, setHeld] = useState<ReadonlyArray<string> | null>(null);
  const ids = rows
    .toSorted(
      (a, b) =>
        Number(away.has(a.environment.environmentId)) -
        Number(away.has(b.environment.environmentId)),
    )
    .map(({ environment }): string => environment.environmentId);
  const order =
    held === null
      ? ids
      : [...held.filter((id) => ids.includes(id)), ...ids.filter((id) => !held.includes(id))];
  if (held !== null) {
    // An empty list has no box that the pointer could leave; a newcomer keeps the place it got.
    if (order.length === 0) setHeld(null);
    else if (order.some((id, index) => id !== held[index])) setHeld(order);
  }
  const byId = new Map(rows.map(({ environment }) => [environment.environmentId, environment]));
  const dates = linkedDates(
    new Map([...byId].map(([id, { label }]) => [id, label])),
    (id) => byId.get(id as EnvironmentId)?.linkedAt,
    locale,
  );
  return {
    isAway: (environmentId: EnvironmentId) => away.has(environmentId),
    awayLast: rows.toSorted(
      (a, b) =>
        order.indexOf(a.environment.environmentId) - order.indexOf(b.environment.environmentId),
    ),
    linkedText: (environmentId: EnvironmentId) => {
      const date = dates.get(environmentId);
      return date === undefined ? null : (
        <span className="shrink-0 text-xs text-muted-foreground">{m(msg`Linked ${{ date }}`)}</span>
      );
    },
    holdOrder: {
      onPointerEnter: () => setHeld(order),
      onPointerLeave: () => setHeld(null),
    },
  };
}
