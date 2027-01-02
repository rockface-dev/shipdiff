// The one way to the relay's database. Alchemy runs the migrations straight against <host>:5432, which no HTTPS proxy
// carries. In the deploy's container that one name leads here, and every connection goes on, unread, to the same name.
// TLS runs from end to end, so the certificate is still checked against the real name. Env: PG_HOST, the one host.
// It refuses a host with an address that is not public. Log lines: <ISO time> ALLOW|DENY <host>:5432 <reason>.
import * as NodeDnsPromises from "node:dns/promises";
import * as NodeNet from "node:net";

const host = (process.env.PG_HOST ?? "").toLowerCase();
const log = (verdict, reason) =>
  console.log(`${new Date().toISOString()} ${verdict} ${host}:5432 ${reason}`);
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.psdb\.cloud$/.test(host)) {
  log("DENY", "PG_HOST is not a psdb.cloud host name");
  process.exit(2);
}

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
  return /^[23][0-9a-f]{3}:/.test(v);
}

const maxConnections = 64; // a migration run opens one session per SQL file, one at a time
const idleMs = 120_000;

const server = NodeNet.createServer(async (client) => {
  let upstream;
  client.on("error", () => upstream?.destroy());
  client.on("close", () => upstream?.destroy());
  client.setTimeout(idleMs, () => client.destroy());
  client.pause(); // hold pg's first bytes (SSLRequest) until the upstream socket is open
  let address;
  try {
    const addresses = await NodeDnsPromises.lookup(host, { all: true });
    if (addresses.length === 0 || !addresses.every((a) => isPublic(a.address))) {
      log(
        "DENY",
        `resolves to a non-public address (${addresses.map((a) => a.address).join(",")})`,
      );
      return client.destroy();
    }
    address = addresses[0].address;
  } catch {
    log("DENY", "DNS lookup failed");
    return client.destroy();
  }
  if (client.destroyed) return log("DENY", "client left during DNS");
  // Connect to the address that was checked, not the name again.
  upstream = NodeNet.connect(5432, address, () => {
    log("ALLOW", address);
    upstream.pipe(client);
    client.pipe(upstream);
    client.resume();
  });
  upstream.setTimeout(idleMs, () => upstream.destroy());
  upstream.on("error", () => client.destroy());
  upstream.on("close", () => client.destroy());
});
server.maxConnections = maxConnections;
server.on("drop", () => log("DROP", `over ${maxConnections} connections`));
server.listen(5432, "0.0.0.0", () => log("READY", "listening on 0.0.0.0:5432"));
