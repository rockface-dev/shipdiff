import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionAttemptError,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { Discovery } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react-native";

import { environmentCatalog } from "../../connection/catalog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { relayEnvironmentDiscovery } from "../../state/relay";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import type { RelayEnvironmentView } from "./useConnectionController";

export interface EnvironmentRowMark {
  /** Off, asleep or without a network, which is no fault: the row says so in place of an error. */
  readonly awayText?: string;
  /** Tells computers of one name apart. */
  readonly linkedText?: string;
}

/**
 * Whether the attempt itself found nobody there. A tunnel the relay removed after a long absence
 * leaves an address that no longer resolves, which the relay then reports. A timeout, a tunnel
 * that is off or still being set up, or this device's own network stay faults.
 */
function foundNobody(failure: ConnectionAttemptError, released: boolean): boolean {
  if (failure.failureCause === "tunnel_down") return true;
  return (
    released &&
    failure.failureCause === "dns" &&
    failure.via === "relay" &&
    failure.reason === "endpoint-unavailable"
  );
}

/**
 * Whether a computer is simply not there. Only its tunnel being down says that; a computer that
 * answers and refuses, or a relay or sign-in that fails, stays a fault a person can act on.
 */
export function isAway(
  state: Pick<SupervisorConnectionState, "phase" | "network" | "lastFailure">,
  status: Pick<
    RelayEnvironmentStatusResponse,
    "status" | "endpointFailure" | "offlineReason"
  > | null,
): boolean {
  if (state.phase === "connected" || state.phase === "offline" || state.network === "offline") {
    return false;
  }
  const offline = status?.status === "offline" ? status : null;
  const released = offline?.offlineReason === "tunnel_released";
  if (state.lastFailure !== null) return foundNobody(state.lastFailure, released);
  return released || offline?.endpointFailure === "tunnel_down";
}

type Discovered = Discovery.RelayEnvironmentDiscoveryState["environments"];

/**
 * The account's computers as last read. A refresh empties the list and then checks each computer
 * anew; until an answer is there, or if the list cannot be read, what was known still counts.
 */
const knownComputersAtom = Atom.make((get): Discovered => {
  const { environments, refreshing, error } = get(relayEnvironmentDiscovery.stateValueAtom);
  const previous = Option.getOrNull(get.self<Discovered>());
  if (previous === null || (!refreshing && Option.isNone(error))) return environments;
  const known = new Map(previous);
  for (const [id, entry] of environments) {
    if (Option.isSome(entry.status) || !known.has(id)) known.set(id, entry);
  }
  return known;
}).pipe(Atom.withLabel("mobile:known-account-computers"));

const awayIdsAtom = Atom.make((get): ReadonlySet<string> => {
  const { entries } = get(environmentCatalog.catalogValueAtom);
  const known = get(knownComputersAtom);
  const next = new Set(
    [...entries.keys(), ...known.keys()].filter((id) => {
      const environmentId = id as EnvironmentId;
      const entry = entries.get(environmentId);
      if (entry?.enabled === false) return false;
      const state =
        entry === undefined
          ? AVAILABLE_CONNECTION_STATE
          : AsyncResult.getOrElse(
              get(environmentCatalog.stateAtom(environmentId)),
              () => AVAILABLE_CONNECTION_STATE,
            );
      return isAway(state, Option.getOrNull(known.get(id)?.status ?? Option.none()));
    }),
  );
  const previous = Option.getOrNull(get.self<ReadonlySet<string>>());
  return previous !== null &&
    previous.size === next.size &&
    [...next].every((id) => previous.has(id))
    ? previous
    : next;
}).pipe(Atom.withLabel("mobile:away-environment-ids"));

/** When each computer was linked, for those that share their name with another one. */
function linkedTexts(
  names: ReadonlyMap<string, string>,
  known: Discovered,
  locale: string,
  resolve: MessageResolver,
): ReadonlyMap<string, string> {
  const texts = new Map<string, string>();
  const linkedOn = (id: string) => new Date(known.get(id)?.environment.linkedAt ?? Number.NaN);
  for (const [id, name] of names) {
    const linked = linkedOn(id);
    const namesakes = [...names.keys()].filter(
      (other) => other !== id && names.get(other) === name,
    );
    if (namesakes.length === 0 || Number.isNaN(linked.getTime())) continue;
    const sameDay = namesakes.some(
      (other) => linkedOn(other).toDateString() === linked.toDateString(),
    );
    const format = new Intl.DateTimeFormat(
      locale,
      sameDay ? { dateStyle: "short", timeStyle: "short" } : { dateStyle: "medium" },
    );
    texts.set(id, resolve(msg`Linked ${{ date: format.format(linked) }}`));
  }
  return texts;
}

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
  const linked = linkedTexts(names, known, locale, m);
  const awayText = m(msg({ context: "connection status" })`Offline`);
  return {
    markOf: (environmentId: EnvironmentId): EnvironmentRowMark => {
      const linkedText = linked.get(environmentId);
      return {
        ...(away.has(environmentId) ? { awayText } : {}),
        ...(linkedText === undefined ? {} : { linkedText }),
      };
    },
    connectedCloudEnvironments: [...connected].sort(
      (a, b) => Number(away.has(a.environmentId)) - Number(away.has(b.environmentId)),
    ),
  };
}
