import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { decodeClientSettingsJson } from "./clientSettingsFile.ts";

const read = (environmentIdentificationMode: string) =>
  decodeClientSettingsJson(JSON.stringify({ environmentIdentificationMode, glassOpacity: 55 }));

it.effect("a saved choice of Dev artwork becomes the normal look, and nothing else changes", () =>
  Effect.gen(function* () {
    expect(yield* read("dev-artwork")).toMatchObject({
      environmentIdentificationMode: "artwork",
      glassOpacity: 55,
    });
    for (const mode of ["nightly-artwork", "pill", "none"]) {
      expect((yield* read(mode)).environmentIdentificationMode).toBe(mode);
    }
  }),
);
