import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionAttemptError,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import type { RelayEnvironmentDiscoveryState } from "../relay/discovery.ts";
import type { EnvironmentCatalogState } from "./connections.ts";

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

type Discovered = RelayEnvironmentDiscoveryState["environments"];

export function createAwayComputersAtoms<E>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>;
  readonly discoveryValueAtom: Atom.Atom<RelayEnvironmentDiscoveryState>;
}) {
  /**
   * The account's computers as last read. A refresh empties the list and then checks each computer
   * anew; until an answer is there, or if the list cannot be read, what was known still counts.
   */
  const knownComputersAtom = Atom.make((get): Discovered => {
    const { environments, refreshing, error } = get(input.discoveryValueAtom);
    const previous = Option.getOrNull(get.self<Discovered>());
    if (previous === null || (!refreshing && Option.isNone(error))) return environments;
    const known = new Map(previous);
    for (const [id, entry] of environments) {
      if (Option.isSome(entry.status) || !known.has(id)) known.set(id, entry);
    }
    return known;
  }).pipe(Atom.withLabel("known-account-computers"));

  const awayIdsAtom = Atom.make((get): ReadonlySet<string> => {
    const { entries } = get(input.catalogValueAtom);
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
                get(input.stateAtom(environmentId)),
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
  }).pipe(Atom.withLabel("away-environment-ids"));

  return { knownComputersAtom, awayIdsAtom };
}

/** When each computer was linked, for those that share their name with another one. */
export function linkedDates(
  names: ReadonlyMap<string, string>,
  linkedAt: (id: string) => string | undefined,
  locale: string | undefined,
): ReadonlyMap<string, string> {
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const minute = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const linked = new Map(
    [...names.keys()].flatMap((id) =>
      Option.match(DateTime.make(linkedAt(id) ?? ""), {
        onNone: () => [],
        onSome: (at) => [[id, DateTime.toEpochMillis(at)] as const],
      }),
    ),
  );
  const dates = new Map<string, string>();
  for (const [id, at] of linked) {
    const namesakes = [...names.keys()].filter(
      (other) => other !== id && names.get(other) === names.get(id),
    );
    if (namesakes.length === 0) continue;
    const sameDay = namesakes.some((other) => {
      const otherAt = linked.get(other);
      return otherAt !== undefined && day.format(otherAt) === day.format(at);
    });
    dates.set(id, (sameDay ? minute : day).format(at));
  }
  return dates;
}
