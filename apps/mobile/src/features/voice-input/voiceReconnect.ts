import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import { translatableMessage } from "@t3tools/client-runtime/errors";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "@t3tools/client-runtime/rpc";
import {
  VoiceTranscriptionError,
  type PreparedVoiceTranscription,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { EnvironmentHttpCommonError } from "@t3tools/contracts/environmentHttp";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import { environmentPresentations } from "../../state/presentation";
import { voiceGrantAtom, voiceRouteAtom } from "./voiceDestination";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);
const isDeclaredAnswer = Schema.is(EnvironmentHttpCommonError);
const isUndeclaredStatus = Schema.is(RemoteEnvironmentAuthUndeclaredStatusError);
const isFetchError = Schema.is(RemoteEnvironmentAuthFetchError);
const isBlocked = Schema.is(ConnectionBlockedError);

/** The service answered and said no, so waiting for a better connection cannot help. */
function refused(error: unknown): boolean {
  if (isVoiceTranscriptionError(error)) return error.code === "unavailable";
  // Above 500 it is the tunnel or a proxy that answers, for a computer it cannot reach.
  if (isUndeclaredStatus(error)) return error.status <= 500;
  // A sign-in that was not renewed. With hop "device" the phone never asked anyone.
  if (isFetchError(error)) return isBlocked(error.cause) && error.cause.hop !== "device";
  return isDeclaredAnswer(error);
}

const chosenComputerKnownAtom = Atom.make((get) => {
  const grant = get(voiceGrantAtom);
  if (!grant) return true;
  return get(environmentPresentations.presentationAtom(grant.destination.environmentId)) !== null;
});

/**
 * Calls `cancel` when the person ends the choice a recording was made for: another service, the
 * computer removed, signed out, another account. A connection that drops or returns ends nothing.
 */
export function onVoiceChoiceEnded(get: Atom.AtomContext, cancel: () => void) {
  // Mounted, so the route's transcriber stays the same object until the connection changes.
  get.mount(voiceRouteAtom);
  get.subscribe(voiceGrantAtom, cancel);
  get.subscribe(chosenComputerKnownAtom, (known) => {
    if (!known) cancel();
  });
  const { registry } = get;
  let account = registry.get(managedRelaySessionAtom)?.accountId;
  get.subscribe(managedRelaySessionAtom, (session) => {
    const left = account !== undefined && account !== session?.accountId;
    account = session?.accountId;
    if (left && registry.get(voiceGrantAtom)) cancel();
  });
}

const dropped = () =>
  new VoiceTranscriptionError({
    code: "transcription-failed",
    ...translatableMessage(msg("The connection dropped before this finished.")),
  });

/**
 * A transcriber belongs to one connection and refuses to send once that is gone. This one takes
 * the chosen service's transcriber of the moment, so a recording outlives a reconnect.
 */
export function throughReconnects(
  registry: AtomRegistry.AtomRegistry,
  first: VoiceTranscriber,
): VoiceTranscriber {
  const grant = registry.get(voiceGrantAtom);
  const chosen = () => registry.get(voiceGrantAtom) === grant;
  // Never the transcriber of a later choice: the person did not pick that one for this recording.
  const current = () => (chosen() ? (registry.get(voiceRouteAtom)?.transcriber ?? null) : null);
  /** A signal for one attempt: the caller's, and it also fires once `used` is no longer current. */
  const attemptWith = (used: VoiceTranscriber, caller: AbortSignal) => {
    const attempt = new AbortController();
    const end = () => {
      unsubscribe();
      caller.removeEventListener("abort", abort);
    };
    const abort = () => {
      end();
      attempt.abort();
    };
    const unsubscribe = registry.subscribe(voiceRouteAtom, () => {
      if (current() !== used) abort();
    });
    caller.addEventListener("abort", abort);
    if (caller.aborted) abort();
    return { signal: attempt.signal, end };
  };
  return {
    async prepare(options) {
      // Lasts until `start` has the answer to the status request; the caller's abort ends it too.
      const opening = attemptWith(first, options.signal);
      let prepared: PreparedVoiceTranscription = await first.prepare({ signal: opening.signal });
      // Null after a failure: its status request may have failed for good, so the next try asks anew.
      let preparedBy: VoiceTranscriber | null = first;
      return {
        get locale() {
          return prepared.locale;
        },
        async start(uri, options) {
          try {
            return (await prepared.start?.(uri, options)) ?? null;
          } catch (error) {
            if (options.signal.aborted || refused(error)) throw error;
            preparedBy = null;
            return null;
          } finally {
            opening.end();
          }
        },
        async transcribe(uri, options) {
          const now = current();
          const attempt = now && attemptWith(now, options.signal);
          try {
            if (!attempt) throw dropped();
            if (now !== preparedBy) {
              prepared = await now.prepare(attempt);
              preparedBy = now;
            }
            return await prepared.transcribe(uri, attempt);
          } catch (error) {
            preparedBy = null;
            if (options.signal.aborted || !chosen() || now === current()) throw error;
            throw dropped();
          } finally {
            attempt?.end();
          }
        },
      };
    },
  };
}
