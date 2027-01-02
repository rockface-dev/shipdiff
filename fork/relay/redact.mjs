// The filter between a container that holds keys and the log: <command> | node redact.mjs <NAME>...
// It takes out the value of each environment variable named, and whatever has the shape of a credential.
// Alchemy hides what is marked as a secret by itself; this is the second line, not the first.

const secrets = [];
// Also URL-encoded. Of a value with several lines (Apple's key) every line, which finds them written as one too.
function hide(value, key) {
  if (value.length < 8) return; // would take ordinary words out; the start refuses a secret that short
  secrets.push([value, key]);
  const encoded = encodeURIComponent(value);
  if (encoded !== value) {
    secrets.push([encoded, key]);
    secrets.push([encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()), key]);
  }
}
const names = process.argv.slice(2);
if (names.length === 0 || names.some((name) => !process.env[name])) {
  console.error("redact.mjs: a name without a value");
  process.exit(1);
}
for (const name of names) {
  const value = process.env[name];
  for (const line of value.split(/\r?\n/)) if (!line.startsWith("-----")) hide(line, name);
}
secrets.sort((a, b) => b[0].length - a[0].length); // longest first, so that a prefix never wins

// Keys of Cloudflare, PlanetScale, Axiom and Clerk, JWTs, the password in a URL.
const patterns = [
  [/cfat_[A-Za-z0-9_-]{8,}/g, "[redacted:cloudflare-token]"],
  [/pscale_[a-z]+_[A-Za-z0-9_-]{8,}/g, "[redacted:planetscale]"],
  [/xa[ap]t-[A-Za-z0-9-]{8,}/g, "[redacted:axiom-token]"],
  [/sk_(live|test)_[A-Za-z0-9]{8,}/g, "[redacted:clerk-secret]"],
  [/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted:jwt]"],
  [/([a-z][a-z0-9+.-]*:\/\/[^:/\s@]+):[^@\s/]+@/gi, "$1:[redacted]@"],
];

function redact(line) {
  for (const [value, key] of secrets) line = line.split(value).join(`[redacted:${key}]`);
  for (const [re, by] of patterns) line = line.replace(re, by);
  return line;
}

let inKey = false;
function emit(line) {
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(line)) inKey = true;
  if (inKey) {
    if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(line)) {
      inKey = false;
      process.stdout.write("[redacted:private-key]\n");
    }
    return;
  }
  process.stdout.write(redact(line) + "\n");
}

// Lines end at \n or \r (a progress bar redraws with \r). A line is only ever judged whole, so no
// token is split across two outputs. A line over 64 KiB is dropped, not cut: fail closed.
const maxLine = 65536;
let buffer = "";
let dropping = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.search(/[\r\n]/)) >= 0) {
    if (dropping) dropping = false;
    else emit(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
  }
  if (buffer.length > maxLine) {
    if (!dropping)
      process.stdout.write(`[redacted: a line over ${maxLine} characters was dropped]\n`);
    dropping = true;
    buffer = "";
  }
});
process.stdin.on("end", () => {
  if (buffer && !dropping) emit(buffer);
  if (inKey) process.stdout.write("[redacted:private-key, unterminated]\n");
});
