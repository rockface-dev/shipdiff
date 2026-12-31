// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's FileSystem takes no name that is not UTF-8.
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { isAnyMadeOutsideTurns } from "./madeOutsideTurns.ts";

it.live(
  "finds what the user made, changed or moved there after a turn, and nothing of the turn's",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const top = yield* fs.makeTempDirectoryScoped({ prefix: "t3-outside-turns-" });
      const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: "t3-outside-turns-" });
      const time = Effect.map(DateTime.now, DateTime.toEpochMillis);
      // The time now, once the clock that files get their times from is past it.
      const moment = Effect.gen(function* () {
        // The next whole one: `now` is cut to milliseconds, and a file's time is not.
        const now = (yield* time) + 1;
        const isPast = Effect.gen(function* () {
          yield* write(`${elsewhere}/clock`);
          const { mtime } = yield* fs.stat(`${elsewhere}/clock`);
          return Option.exists(mtime, (written) => written.getTime() > now);
        });
        yield* Effect.repeat(isPast, { until: (past) => past });
        return now;
      });
      const folder = (name: string) => fs.makeDirectory(name, { recursive: true });
      const write = (name: string) => fs.writeFileString(name, "text\n");

      yield* folder(`${elsewhere}/data`);
      yield* write(`${elsewhere}/data/old.txt`);
      yield* write(`${elsewhere}/data/older.txt`);
      const from = yield* moment;
      for (const name of ["turn/deep", "made", "changed", "moved", "linked", "named", "empty"])
        yield* folder(`${top}/${name}`);
      for (const name of ["turn/deep/a", "made/a", "changed/a"]) yield* write(`${top}/${name}`);
      const to = yield* moment;

      yield* write(`${top}/made/mine`);
      yield* write(`${top}/changed/a`);
      // Its files are older than the turn, and a move leaves their times alone.
      yield* fs.rename(`${elsewhere}/data`, `${top}/moved/data`);
      const isAny = (paths: ReadonlyArray<string>) =>
        isAnyMadeOutsideTurns(top, paths, from, [{ from, to }], moved);
      const moved = new Set(["moved/data/old.txt", "moved/data/older.txt"]);
      assert.isTrue(yield* isAny(["turn/", "made/"]));
      assert.isTrue(yield* isAny(["changed/a"]));
      assert.isTrue(yield* isAny(["moved/"]));
      yield* fs.remove(`${top}/moved/data/older.txt`);
      assert.isTrue(yield* isAny(["moved/data/"]));

      assert.isFalse(yield* isAny(["turn/", "empty/", "gone/", "gone.txt"]));
      yield* fs.symlink(elsewhere, `${top}/linked/there`);
      assert.isTrue(yield* isAny(["linked/there"]));
      const wasTurn = [{ from, to: yield* moment }];
      const isOther = (path: string, inSnapshot: ReadonlySet<string>) =>
        isAnyMadeOutsideTurns(top, [path], from, wasTurn, inSnapshot);
      assert.isFalse(yield* isOther("linked/", moved));
      assert.isFalse(yield* isOther("named/", moved));
      // Older than the turn: in its snapshot, or from elsewhere.
      assert.isFalse(yield* isOther("moved/", moved));
      assert.isTrue(yield* isOther("moved/", new Set()));

      // No such name can be made on a Mac.
      if ((yield* HostProcess.Platform) !== "linux") return;
      const name = Buffer.concat([Buffer.from(`${top}/named/`), Buffer.from([0xff, 0x61])]);
      yield* Effect.promise(() => NodeFSP.writeFile(name, "text\n"));
      const all = [{ from, to: yield* moment }];
      assert.isTrue(yield* isAnyMadeOutsideTurns(top, ["named/"], from, all, moved));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
