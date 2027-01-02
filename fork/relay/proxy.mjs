// The one way out of the relay's two containers, which sit on a network without any other. It lets HTTPS CONNECT
// tunnels on port 443 through to the hosts in /hosts.txt, by exact name, and refuses a host with an address that is not
// public, so nothing behind it reaches the machine it runs on. One log line a request: <ISO time> ALLOW|DENY
// <host>:<port> <reason>.
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

const allowed = new Set(
  NodeFS.readFileSync("/hosts.txt", "utf8")
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim().toLowerCase())
    .filter(Boolean),
);

function isPublicV4(ip) {
  const [a, b] = ip.split(".").map(Number);
  if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT, Tailscale
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}
function isPublic(ip) {
  if (NodeNet.isIPv4(ip)) return isPublicV4(ip);
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPublicV4(v.slice(7));
  // Global unicast only (2000::/3); excludes ::1, fc00::/7 (ULA, Tailscale), fe80::/10.
  return /^[23][0-9a-f]{3}:/.test(v);
}
const log = (verdict, target, reason) =>
  console.log(`${new Date().toISOString()} ${verdict} ${target} ${reason}`);

// An install opens some 3,500 connections within a second. The limit is well above that burst: a connection past it is
// dropped, and those that wait cost little.
const maxConnections = 8192;
// Outgoing connections being set up at once. Thousands started together lose their first packets. The rest wait here,
// accepted, and take the next free place in the order they came; a client that leaves while waiting leaves the queue.
const maxOpening = 128;
let opening = 0;
const waitingToOpen = [];
// takePlace(client): true once the client holds a place, false if it left first.
const takePlace = (client) => {
  if (opening < maxOpening) return (opening++, Promise.resolve(true));
  return new Promise((resolve) => {
    const entry = { resolve };
    const leave = () => {
      const i = waitingToOpen.indexOf(entry);
      if (i < 0) return;
      waitingToOpen.splice(i, 1);
      resolve(false);
    };
    entry.leave = leave;
    client.once("close", leave);
    waitingToOpen.push(entry);
  });
};
const freePlace = () => {
  const next = waitingToOpen.shift();
  if (!next) return void opening--;
  next.resolve(true); // the place passes on; opening stays as it is
};
const idleMs = 120_000;
// How long each try to connect may take. In a burst some connections lose every packet the kernel sends again; a new
// one to the host's next address does not share that fate.
const triesMs = [3000, 3000, 5000, 5000, 10_000, 10_000, 10_000];
let tunnels = 0; // counts them, so that they spread over a host's addresses

// One DNS answer per host, shared for a short time: Node looks names up on four threads, and a burst that waited for a
// lookup each piled up until it was dropped. Every tunnel still checks the addresses it gets and connects to the one
// checked. One failure would refuse all that wait on it, so a failed lookup is tried again, and a refresh runs beside
// the answer there is, which serves for at most dnsStaleMs.
const dnsTtlMs = 30_000;
const dnsStaleMs = 600_000;
const dnsTries = 3;
const dnsKeptMax = 1024; // hosts
const dnsGood = new Map(); // host -> { at, addresses }: the newest answer, and when it came back
const dnsPending = new Map(); // host -> Promise<{ address }[]>: the one lookup running
async function resolve(host) {
  for (let tried = 1; ; tried++) {
    try {
      return await NodeDnsPromises.lookup(host, { all: true });
    } catch (error) {
      if (tried >= dnsTries) throw error;
      await new Promise((r) => setTimeout(r, 250 * tried));
    }
  }
}
function lookup(host) {
  const good = dnsGood.get(host);
  const age = good ? Date.now() - good.at : Infinity;
  if (age < dnsTtlMs) return Promise.resolve(good.addresses);
  let pending = dnsPending.get(host);
  if (!pending) {
    pending = resolve(host);
    dnsPending.set(host, pending);
    pending.then(
      (addresses) => {
        dnsPending.delete(host);
        if (dnsGood.size >= dnsKeptMax && !dnsGood.has(host)) {
          for (const [h, k] of dnsGood) if (Date.now() - k.at >= dnsStaleMs) dnsGood.delete(h);
          if (dnsGood.size >= dnsKeptMax) dnsGood.clear();
        }
        dnsGood.set(host, { at: Date.now(), addresses });
      },
      () => dnsPending.delete(host),
    );
  }
  return age < dnsStaleMs ? Promise.resolve(good.addresses) : pending;
}

const server = NodeHttp.createServer((req, res) => {
  log("DENY", req.url ?? "?", "plain HTTP is not allowed");
  res.writeHead(403).end();
});
server.maxConnections = maxConnections;
let open = 0;
server.on("connection", (socket) => {
  open++;
  socket.on("close", () => open--);
});
server.on("drop", () => log("DROP", "-", `over ${maxConnections} connections`));
server.on("connect", async (req, client, head) => {
  // Node removes its own error handler from a CONNECT socket: without this, a client resetting
  // while DNS is pending would crash the proxy.
  let upstream;
  client.on("error", () => upstream?.destroy());
  client.on("close", () => upstream?.destroy());
  client.setTimeout(idleMs, () => client.destroy());
  const target = req.url ?? "";
  const match = /^([a-z0-9.-]+):(\d+)$/i.exec(target);
  const deny = (reason) => {
    log("DENY", target, reason);
    if (!client.destroyed) client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  };
  if (!match) return deny("bad target");
  const host = match[1].toLowerCase();
  const port = Number(match[2]);
  if (port !== 443) return deny("port");
  if (!allowed.has(host)) return deny("not allow-listed");
  let addresses;
  try {
    addresses = await lookup(host);
    if (addresses.length === 0 || !addresses.every((a) => isPublic(a.address))) {
      return deny(
        `resolves to a non-public address (${addresses.map((a) => a.address).join(",")})`,
      );
    }
  } catch (error) {
    return deny(`DNS lookup failed (${error?.code ?? "no code"})`);
  }
  // Only a destroyed client counts as gone: pnpm's sockets look half-closed here and are not.
  if (client.destroyed) return log("DENY", target, `client left during DNS (${open} open)`);
  if (!(await takePlace(client)))
    return log("DENY", target, `client left while waiting (${open} open)`);
  let placed = true;
  const done = () => {
    if (!placed) return;
    placed = false;
    freePlace();
  };
  if (client.destroyed)
    return (done(), log("DENY", target, `client left while waiting (${open} open)`));
  // Connect to an address that was checked, not the name again (no DNS rebinding in between).
  // Of one family, the first answer's: the bridge this proxy sits on has IPv4 only, and a try at an
  // IPv6 address would be one thrown away.
  const usable = addresses.filter((a) => a.family === addresses[0].family);
  const from = tunnels++;
  const attempt = (n) => {
    const { address } = usable[(from + n) % usable.length];
    const socket = (upstream = NodeNet.connect(port, address));
    let connected = false;
    let givenUp = false;
    const next = (why) => {
      if (connected || givenUp) return;
      givenUp = true;
      clearTimeout(timer);
      socket.destroy();
      if (client.destroyed) return done();
      if (n + 1 < triesMs.length) return attempt(n + 1);
      done();
      log("DENY", target, `no connection after ${n + 1} tries (last: ${address}, ${why})`);
      client.destroy();
    };
    const timer = setTimeout(() => next("no answer"), triesMs[n]);
    socket.on("connect", () => {
      connected = true;
      clearTimeout(timer);
      done();
      log("ALLOW", target, `${address} (${open} open${n ? `, try ${n + 1}` : ""})`);
      socket.setTimeout(idleMs, () => socket.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) socket.write(head); // bytes the client sent right after its request
      socket.pipe(client);
      client.pipe(socket);
    });
    socket.on("error", (error) => (connected ? client.destroy() : next(error?.code ?? "error")));
    // A far end that is done ends the client through pipe(), after what it still has to write.
    socket.on("close", () =>
      connected ? socket.readableEnded || client.destroy() : next("closed"),
    );
  };
  attempt(0);
});
server.on("clientError", (_error, socket) => socket.destroy());
// backlog: the connections waiting to be accepted. Node's own 511 turns most of a burst away.
server.listen({ port: 3128, host: "0.0.0.0", backlog: 8192 }, () =>
  log("READY", "0.0.0.0:3128", `${allowed.size} hosts`),
);
