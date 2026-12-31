import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as DailyTotal from "./DailyTotal.ts";

const NOON = Date.parse("2026-11-24T12:00:00.000Z");
const HOUR = 3_600_000;

const makeStorage = (): DailyTotal.TotalStorage => {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) };
};

describe("DailyTotal", () => {
  it("lets exactly the day's total through", () => {
    const storage = makeStorage();
    expect(DailyTotal.spend(storage, DailyTotal.DAILY_TOTAL_BYTES - 10, NOON)).toBe("taken");
    expect(DailyTotal.spend(storage, 11, NOON)).toBe("refused");
    // A refused call takes nothing, so what still fits goes through.
    expect(DailyTotal.spend(storage, 10, NOON)).toBe("taken");
    expect(DailyTotal.spend(storage, 1, NOON)).toBe("refused");
  });

  it("starts again with the next UTC day, and not when the clock runs behind", () => {
    const storage = makeStorage();
    DailyTotal.spend(storage, DailyTotal.DAILY_TOTAL_BYTES, NOON);
    expect(DailyTotal.spend(storage, 1, NOON + 11 * HOUR)).toBe("refused");
    expect(DailyTotal.spend(storage, 1, NOON - 24 * HOUR)).toBe("refused");
    expect(DailyTotal.spend(storage, DailyTotal.DAILY_TOTAL_BYTES, NOON + 12 * HOUR)).toBe("taken");
    expect(DailyTotal.spend(storage, 1, NOON + 12 * HOUR)).toBe("refused");
  });

  it.effect("lets nothing through while the total cannot be asked", () =>
    Effect.gen(function* () {
      const failed = yield* DailyTotal.refusal({ spend: () => Effect.die("overloaded") }, 1);
      expect(failed?.status).toBe(503);
      const silent = yield* DailyTotal.refusal({ spend: () => Effect.never }, 1).pipe(
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(silent))?.status).toBe(503);
    }),
  );
});
