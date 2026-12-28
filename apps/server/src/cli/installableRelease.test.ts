import { expect, it } from "@effect/vitest";
import { cliArchiveFileName } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as NpmRelease from "../cloud/npmRelease.ts";
import { resolveNewestVersion } from "./update.ts";

// A release as GitHub lists it, with the files ours has for each platform it was built for.
const listed = (
  version: string,
  platforms: ReadonlyArray<"linux-x64" | "darwin-arm64">,
  checksums = true,
) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: true,
  assets: [
    { name: "nightly-linux.yml", state: "uploaded" },
    ...(checksums ? [{ name: "SHA256SUMS", state: "uploaded" }] : []),
    ...platforms.map((key) => ({ name: cliArchiveFileName(version, key), state: "uploaded" })),
  ],
});

const releases = [
  listed("0.1.6-nightly.20261103.1", ["linux-x64"]),
  listed("0.1.6-nightly.20261102.1", ["darwin-arm64"], false),
  listed("0.1.5-nightly.20261030.1", ["linux-x64", "darwin-arm64"]),
  listed("0.1.5-rc.1", ["linux-x64", "darwin-arm64"]),
  listed("0.1.4", ["linux-x64", "darwin-arm64"]),
];

const onMac = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(releases))),
      ),
    ),
    Effect.provideService(HostProcess.Environment, {}),
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Architecture, "arm64"),
  );

it.effect("a computer's own update passes over releases without its files", () =>
  Effect.gen(function* () {
    expect(yield* resolveNewestVersion("nightly")).toBe("0.1.5-nightly.20261030.1");
    expect(yield* resolveNewestVersion("stable")).toBe("0.1.4");
  }).pipe(onMac),
);

it.effect("a server that answers for other computers hides none of their releases", () =>
  Effect.gen(function* () {
    const service = yield* NpmRelease.make();
    expect(yield* service.get({ spec: "nightly" })).toEqual({
      version: "0.1.6-nightly.20261103.1",
    });
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: "0.1.4" });
  }).pipe(onMac),
);
