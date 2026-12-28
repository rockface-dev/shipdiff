import { describe, expect, it } from "@effect/vitest";
import { RelayApi } from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";

import * as Story from "../testkit/story/Story.ts";

/** What the command line's account token may call. The computer's part is OwnComputerProof.test.ts. */
const MAY_CALL = [
  "createEnvironmentLinkChallenge",
  "linkEnvironment",
  "releaseEnvironmentTunnel",
  "unlinkEnvironment",
];
const REFUSED = Story.status(401, { reason: "not_authorized" });

/** The same steps with the command line's token, and with `credential` as the computer's proof. */
const asCli = (steps: Story.Steps, credential?: () => string): ReadonlyArray<Story.StoryStep> =>
  [steps].flat().map((step) => ({
    ...step,
    summary: `${step.summary} (command line${credential === undefined ? "" : ", with a proof"})`,
    run: (state) =>
      step.run(
        new Proxy(state, {
          get: (target, key: keyof Story.StoryState) => {
            if (key === "ensureUser") {
              return (ref: Story.UserRef) => {
                const user = target.ensureUser(ref);
                return { ...user, sessionToken: user.oauthToken };
              };
            }
            if (key === "http" && credential !== undefined) {
              return (method: string, path: string, init?: RequestInit) =>
                target.http(method, path, {
                  ...init,
                  headers: { ...init?.headers, "x-environment-token": credential() },
                });
            }
            return target[key];
          },
        }),
      ),
  }));

describe("Spec: what the command line's account token reaches", () => {
  const story = Story.make({ name: "cli-token-reach", startTime: "2026-12-28T12:00:00.000Z" });

  it.effect("refuses every account route but linking and taking away a computer", () => {
    const alice = Story.User.ref("user_reach_routes");
    const endpoints = Object.values(RelayApi.groups.client.endpoints);
    const refused = endpoints.filter(({ identifier }) => !MAY_CALL.includes(identifier));
    expect(endpoints).toHaveLength(refused.length + MAY_CALL.length);

    return story(
      refused.flatMap((endpoint) => [
        Story.do(`${endpoint.identifier} with the command line's token`, (state) =>
          Effect.asVoid(
            state.http(endpoint.method, endpoint.path.replaceAll(/:\w+/g, "any"), {
              headers: { authorization: `Bearer ${state.ensureUser(alice).oauthToken}` },
            }),
          ),
        ),
        REFUSED,
      ]),
      Story.User.listEnvironments(alice),
      Story.ok({ environments: [] }),
    );
  });

  it.effect("links, and takes away only the computer whose credential it brings", () => {
    const alice = Story.User.ref("user_reach");
    const mallory = Story.User.ref("user_reach_other");
    const own = Story.Host.ref("env-own");
    const other = Story.Host.ref("env-other");
    const padded = Story.Host.ref("%20env-other%20");
    const credentials = { own: "", other: "", sameId: "" };
    const keep = (name: keyof typeof credentials, host: Story.HostRef) =>
      Story.do(`keep the credential of ${name}`, (state) =>
        Effect.sync(() => {
          credentials[name] = state.getLinkedHost(host).environmentCredential;
        }),
      );
    const takesNeither = (host: Story.HostRef, credential?: () => string) => [
      ...asCli(Story.User.unlink(alice, host), credential),
      REFUSED,
      ...asCli(Story.User.releaseTunnel(alice, host), credential),
      REFUSED,
    ];
    const listed = (...environmentIds: ReadonlyArray<string>) => [
      Story.User.listEnvironments(alice),
      Story.response(`lists ${environmentIds.join(", ") || "none"}`, (res) => {
        const { environments } = res.body as {
          readonly environments: ReadonlyArray<{ readonly environmentId: string }>;
        };
        expect(environments.map((entry) => entry.environmentId).toSorted()).toEqual(environmentIds);
      }),
    ];

    const standing = (summary: string, count: number) =>
      Story.expect(summary, ({ ctx }) => {
        const tunnels = [...ctx.cloudflare.tunnels.values()];
        expect(tunnels.filter(({ deletedAt }) => deletedAt === null)).toHaveLength(count);
      });

    return story(
      asCli(Story.User.link(alice, own)),
      keep("own", own),
      asCli(Story.User.link(alice, other)),
      keep("other", other),
      // Another account may link the same public ID with its own key, and gets a valid credential.
      Story.User.link(mallory, Story.Host.impostorOf(other)),
      keep("sameId", other),

      takesNeither(own),
      takesNeither(other),
      takesNeither(other, () => credentials.own),
      takesNeither(other, () => credentials.sameId),
      // The routes trim the ID.
      takesNeither(padded),
      takesNeither(padded, () => credentials.own),
      listed("env-other", "env-own"),
      standing("no tunnel was deleted", 3),

      asCli(Story.User.releaseTunnel(alice, own), () => credentials.own),
      Story.ok({ ok: true }),
      asCli(Story.User.link(alice, own)),
      keep("own", own),

      // A removal whose tunnel stayed behind is finished without a proof: the link is gone by then.
      Story.Cloudflare.failTunnelOp("tunnel.delete", { once: true }),
      asCli(Story.User.unlink(alice, own), () => credentials.own),
      Story.status(500),
      standing("the tunnel stayed behind", 3),
      asCli(Story.User.unlink(alice, own)),
      Story.ok({ ok: false }),
      standing("the retry deleted it", 2),
      listed("env-other"),
    );
  });

  it.effect("an unlink without a proof leaves a link that appears while it is answered", () => {
    const alice = Story.User.ref("user_reach_race");
    const host = Story.Host.ref("env-race");

    return story(
      Story.User.link(alice, host),
      Story.User.unlink(alice, host),
      Story.ok({ ok: true }),
      Story.do("link it again right after the token's check finds no link", ({ ctx }) =>
        Effect.sync(() => {
          const query = ctx.pg.query.bind(ctx.pg);
          ctx.pg.query = async (text, ...rest) => {
            const result = await query<never>(text, ...rest);
            if (text.startsWith("select") && text.includes('from "relay_environment_links"')) {
              ctx.pg.query = query;
              expect(result.rows).toHaveLength(0);
              await query("update relay_environment_links set revoked_at = null");
            }
            return result;
          };
        }),
      ),
      asCli(Story.User.unlink(alice, host)),
      Story.ok({ ok: false }),
      Story.User.listEnvironments(alice),
      Story.ok({ environments: [{ environmentId: "env-race" }] }),
    );
  });

  it.effect("a credential the relay still remembers does not take away the next computer", () => {
    const alice = Story.User.ref("user_reach_replaced");
    const first = Story.Host.ref("env-replaced");
    const next = Story.Host.impostorOf(first);
    let old = "";

    return story(
      Story.User.link(alice, first),
      Story.Host.wakeHooks(first),
      Story.do("keep its credential, which the relay now remembers", (state) =>
        Effect.sync(() => {
          old = state.getLinkedHost(first).environmentCredential;
        }),
      ),
      // Within the 30 seconds for which an accepted credential is remembered.
      Story.User.unlink(alice, first),
      Story.ok({ ok: true }),
      Story.User.link(alice, next),
      asCli(Story.User.unlink(alice, next), () => old),
      REFUSED,
    );
  });
});
