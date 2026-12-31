import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// Too large and too varied for the short way in patches/ws@8.23.4.patch, so it takes the thread pool.
const LARGE = Uint8Array.from({ length: 5_000 }, (_, index) => (index * index * 31) >> 3);

// ws keeps the fragments of a message until the last one comes, and counts only their bytes against
// its size limit. A fragment that is a view into a larger buffer keeps all of that buffer, so
// one-byte fragments could fill the memory (GHSA-rx28-c24h-x234). ws repaired this in 8.23.2; our
// patch unpacks small fragments on a way of its own, which has to do the same.
it.live.each([{ compress: true }, { compress: false }])(
  "an unfinished message keeps only its own bytes (compressed: $compress)",
  ({ compress }) =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.sync(
          () => new NodeWS.WebSocketServer({ host: "127.0.0.1", port: 0, perMessageDeflate: true }),
        ),
        (server) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                for (const client of server.clients) client.terminate();
                server.close(() => resolve());
              }),
          ),
      );
      if (!server.address())
        yield* Effect.promise(
          () => new Promise<void>((resolve) => server.once("listening", resolve)),
        );
      const address = server.address();
      if (typeof address !== "object" || !address) throw new Error("Missing port");
      const received = Promise.withResolvers<ReadonlyArray<Buffer>>();
      server.on("connection", (socket) => {
        socket.binaryType = "fragments";
        socket.once("error", received.reject);
        socket.once("message", (data) => received.resolve(data as Buffer[]));
      });

      const client = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeWS.WebSocket(`ws://127.0.0.1:${address.port}`)),
        (client) => Effect.sync(() => client.terminate()),
      );
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve, reject) => {
            client.once("open", resolve);
            client.once("error", reject);
          }),
      );
      assert.equal(client.extensions, "permessage-deflate");
      const sent = [Uint8Array.of(1), Uint8Array.of(2), LARGE, Uint8Array.of(3), Uint8Array.of(4)];
      sent.forEach((data, index) =>
        client.send(data, { binary: true, compress, fin: index === sent.length - 1 }),
      );

      const fragments = yield* Effect.promise(() => received.promise);
      assert.deepEqual(
        fragments.map((fragment) => [...fragment]),
        sent.map((data) => [...data]),
      );
      // The last one is handed on at once and may share memory.
      assert.deepEqual(
        fragments.slice(0, -1).map((fragment) => fragment.buffer.byteLength),
        sent.slice(0, -1).map((data) => data.length),
      );
    }).pipe(Effect.scoped),
);
