import {
  createAwayComputersAtoms,
  linkedDates,
} from "@t3tools/client-runtime/state/away-computers";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react-native";

import { environmentCatalog } from "../../connection/catalog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { relayEnvironmentDiscovery } from "../../state/relay";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import type { RelayEnvironmentView } from "./useConnectionController";

export { isAway } from "@t3tools/client-runtime/state/away-computers";

export interface EnvironmentRowMark {
  /** Off, asleep or without a network, which is no fault: the row says so in place of an error. */
  readonly awayText?: string;
  /** Tells computers of one name apart. */
  readonly linkedText?: string;
}

const { knownComputersAtom, awayIdsAtom } = createAwayComputersAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  discoveryValueAtom: relayEnvironmentDiscovery.stateValueAtom,
});

/** What the T3 Connect list adds to its rows, and their order: computers that are away go last. */
export function useEnvironmentRowMarks(
  connected: ReadonlyArray<ConnectedEnvironmentSummary>,
  available: ReadonlyArray<RelayEnvironmentView>,
) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const away = useAtomValue(awayIdsAtom);
  const known = useAtomValue(knownComputersAtom);
  // The name a row shows can differ from the account's. A computer whose row is gone only while
  // the list is read again still has its name here, so the dates beside its namesakes stay.
  const names = new Map<string, string>([
    ...[...known].map(([id, { environment }]) => [id, environment.label] as const),
    ...available.map(({ environment }) => [environment.environmentId, environment.label] as const),
    ...connected.map((row) => [row.environmentId, row.environmentLabel] as const),
  ]);
  const linked = linkedDates(names, (id) => known.get(id)?.environment.linkedAt, locale);
  const awayText = m(msg({ context: "connection status" })`Offline`);
  return {
    markOf: (environmentId: EnvironmentId): EnvironmentRowMark => {
      const date = linked.get(environmentId);
      return {
        ...(away.has(environmentId) ? { awayText } : {}),
        ...(date === undefined ? {} : { linkedText: m(msg`Linked ${{ date }}`) }),
      };
    },
    connectedCloudEnvironments: [...connected].sort(
      (a, b) => Number(away.has(a.environmentId)) - Number(away.has(b.environmentId)),
    ),
  };
}
