import {
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts/environmentHttp";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";

import {
  type AccessSettingsEnvironment,
  createAccessSettingsAtom,
  createAccessSettingWriter,
} from "./accessSettings.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { setManagedRelaySession } from "./relay/index.ts";
import { createRuntimeCommand } from "./state/runtime.ts";

const APPROVAL = { requireConnectDeviceApproval: true };
const LOCKED = { organization: "Example", lockedSettings: ["requireConnectDeviceApproval"] };

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

it.effect.each([
  { name: "asks for approval before it links", sent: [APPROVAL, "link"] },
  { name: "does not link when that is not saved", refuses: true, sent: [APPROVAL] },
  { name: "saves nothing where it holds already", required: true, sent: ["link"] },
  { name: "saves nothing where a policy decides", managedPolicy: LOCKED, sent: ["link"] },
  { name: "saves nothing it may not change", canWrite: false, sent: ["link"] },
])("turning a computer's tunnel on $name", (scenario) =>
  Effect.gen(function* () {
    const mini: AccessSettingsEnvironment["environment"] = {
      environmentId: EnvironmentId.make("mini"),
      label: "mini",
      machine: "server",
      online: true,
      read: "ready",
      failure: null,
      retrying: false,
      canWrite: scenario.canWrite ?? true,
      canCreateLink: true,
      lists: null,
      approvalRequired: scenario.required ?? false,
      scopes: [AuthRelayReadScope, AuthRelayWriteScope, AuthRelayConfigureScope],
    };
    const serverConfig = {
      settings: { requireConnectDeviceApproval: scenario.required ?? false },
      managedPolicy: scenario.managedPolicy,
    };
    const linkState = Atom.make(
      Effect.succeed<EnvironmentCloudLinkStateResult>({
        linked: false,
        cloudUserId: null,
        relayUrl: null,
        relayIssuer: null,
        publishAgentActivity: false,
      }),
    ).pipe(Atom.keepAlive);
    const sent: Array<unknown> = [];
    const command = <W, A>(label: string, execute: (input: W) => Effect.Effect<A, Refused>) =>
      createRuntimeCommand(Atom.runtime(Layer.empty), { label, execute });
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    setManagedRelaySession(registry, { accountId: "account", readClerkToken: async () => "token" });
    const { save } = createAccessSettingWriter({
      registry,
      settingsAtom: createAccessSettingsAtom({
        accessEnvironmentsAtom: Atom.make([mini]),
        presentationsAtom: Atom.make(
          new Map([[mini.environmentId, { serverConfig } as unknown as EnvironmentPresentation]]),
        ),
        preparedConnectionValueAtom: () => Atom.make(Option.none()),
        linkStateAtom: () => linkState,
        relayDiscoveryAtom: Atom.make({ environments: new Map() }),
        cloudConfigured: () => true,
      }),
      linkStateAtom: () => linkState,
      commands: {
        link: command("link", () => Effect.sync(() => void sent.push("link"))),
        unlink: command("unlink", () => Effect.succeed({ ok: true }) as never),
        updatePreferences: command("preferences", () => Effect.succeed({}) as never),
      },
      saveSettings: async (_environmentId, patch) => {
        sent.push(patch);
        return scenario.refuses
          ? AsyncResult.failure(Cause.fail(new Refused({})))
          : AsyncResult.success(undefined);
      },
      refreshRelayEnvironments: command("refresh", () => Effect.void),
      onTunnelsChanged: () => {},
    });
    yield* Effect.promise(() => save("tunnel", [mini], true, mSource));
    expect(sent).toEqual(scenario.sent);
  }),
);
