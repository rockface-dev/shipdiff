// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node tooling run in a build's checkout: no Effect runtime, only built-ins.
// The settings a build of the phone app is prepared with, for fork/pipeline/phone-steps.sh:
//   write <app.config> <version>          holds the three the app cannot do without to ours, then
//                                         prints every setting it was made from, NAME=value
//   same <app.config> <archive> <team>    the archive holds these very settings, and that team
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { loadRepoEnv } from "../scripts/lib/public-config.ts";

interface AppConfig {
  readonly ios?: { readonly appleTeamId?: string };
  readonly extra?: {
    readonly clerk?: { readonly publishableKey?: unknown; readonly jwtTemplate?: unknown };
    readonly relay?: { readonly url?: unknown };
  };
}
const root = NodePath.join(import.meta.dirname, "..");
const text = (file: string) => NodeFS.readFileSync(file, "utf8");
const read = (file: string) => JSON.parse(text(file)) as AppConfig;

function write(file: string, version: string) {
  const config = read(file);
  // The fields src/features/cloud/publicConfig.ts reads while the app runs. Without one it builds just
  // as well, and nobody can sign in. What this prints when they differ is public.
  const ours = NodeUtil.parseEnv(text(NodePath.join(root, "fork/pipeline/client.env")));
  NodeAssert.deepEqual(
    {
      publishableKey: config.extra?.clerk?.publishableKey,
      jwtTemplate: config.extra?.clerk?.jwtTemplate,
      relay: config.extra?.relay?.url,
    },
    {
      publishableKey: ours.CLERK_PUBLISHABLE_KEY,
      jwtTemplate: ours.CLERK_JWT_TEMPLATE,
      relay: ours.RELAY_URL,
    },
  );
  const env = loadRepoEnv();
  // What the app's settings ask for by name, and what the checkout's own files say, under every name
  // scripts/lib/public-config.ts looks for it by.
  const asked = text(NodePath.join(root, "apps/mobile/app.config.ts")).matchAll(
    /\b(?:repoEnv|process\.env)\.([A-Z][A-Z0-9_]*)/g,
  );
  const names = new Set([
    ...[...asked].map((match) => match[1] ?? ""),
    ...Object.keys(loadRepoEnv({ baseEnv: {} })),
    "CI",
    "NODE_ENV",
    "APP_VARIANT",
    "MOBILE_VERSION_POLICY",
    "EXPO_NO_TELEMETRY",
    "EXPO_NO_GIT_STATUS",
    "EXPO_OFFLINE",
  ]);
  const lines = [
    `PREPARED_VERSION=${version}`,
    ...[...names].sort().flatMap((name) => {
      const value = env[name];
      return value === undefined ? [] : [`${name}=${value}`];
    }),
  ];
  NodeAssert.ok(!lines.some((line) => /[\r\n]/.test(line)), "a setting has more than one line");
  console.log(lines.join("\n"));
}

function same(file: string, archive: string, team: string) {
  const found = NodeFS.readdirSync(archive, { recursive: true, encoding: "utf8" }).filter((path) =>
    /(?:^|\/)EXConstants\.bundle\/app\.config$/.test(path),
  );
  NodeAssert.equal(found.length, 1, "not one app.config in the archive");
  const { ios, ...rest } = read(NodePath.join(archive, found[0] ?? ""));
  const { appleTeamId, ...others } = ios ?? {};
  NodeAssert.equal(appleTeamId, team, "the archive was made for another Apple team");
  NodeAssert.deepEqual({ ...rest, ios: others }, read(file));
}

const [what, ...given] = process.argv.slice(2);
try {
  if (what === "write" && given.length === 2) write(given[0] ?? "", given[1] ?? "");
  else if (what === "same" && given.length === 3)
    same(given[0] ?? "", given[1] ?? "", given[2] ?? "");
  else throw new Error("usage: write <app.config> <version> | same <app.config> <archive> <team>");
} catch (error) {
  console.error(
    `fork/phone-settings.ts: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
