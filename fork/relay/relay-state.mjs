// What the relay's deploy state holds, by names and ids only: node relay-state.mjs <new file for the public list>.
// It starts Alchemy's own "state read" in the container. One record (PublishClientConfig) keeps the apps' tokens as
// plain text, and an error can quote what it could not read: so only a list of what may go out is safe. Standard
// output gets a line a record (path, kind, status, ids), the file name and kind alone.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const STAGE = "T3CodeRelay/prod";
// The attributes that name a thing at its vendor. A key goes in here only when it is no secret in any record.
const IDS = [
  "zoneId",
  "workerId",
  "workerName",
  "queueId",
  "queueName",
  "consumerId",
  "hyperdriveId",
  "bucketName",
  "tokenId",
  "id",
  "uid",
  "name",
];

const stop = (why) => {
  console.log(`relay-state: ${why}`);
  process.exit(1);
};

// Its log lines would go to standard output too, before the answer. Without CI it makes a missing store on the way.
const alchemy = (...args) =>
  NodeChildProcess.spawnSync(
    "node_modules/.bin/alchemy",
    ["state", ...args, "--env-file", "/dev/null", "--no-input", "--log-level", "none"],
    {
      encoding: "utf8",
      env: { ...process.env, CI: "true" },
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

const plain = (value) =>
  typeof value === "string" && /^[ -~]{1,200}$/.test(value) ? value : undefined;
function records() {
  let all, found;
  const { status, stdout } = alchemy("read", STAGE, "--recursive");
  try {
    all = Object.entries(JSON.parse(stdout));
    found = `${all.length} entries`;
  } catch {
    all = [];
    found = "no JSON";
  }
  // A stage always has its `output` beside the records, so a stage we can use is an object of paths.
  if (status !== 0 || all.length === 0 || !all.every(([path]) => path.startsWith(`${STAGE}/`)))
    stop(
      `cannot read ${STAGE} (alchemy ended with ${status}, its answer: ${stdout?.length ?? 0} characters, ${found}); its own words stay in the container; a run with the mode plan shows the same fault`,
    );
  return all
    .map(([path, record]) => ({
      path,
      kind:
        path === `${STAGE}/output`
          ? "output"
          : (plain(record?.resourceType ?? record?.actionType) ?? "unknown"),
      status: plain(record?.status) ?? "-",
      ids: IDS.flatMap((key) => (plain(record?.attr?.[key]) ? [`${key}=${record.attr[key]}`] : [])),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}
const line = ({ path, kind, status, ids }) => [path, kind, status, ...ids].join("\t");
const all = records();
console.log(`# state: ${all.length} records of ${STAGE}, names and ids only`);
for (const row of all) console.log(line(row));
NodeFS.writeFileSync(
  process.argv[2],
  `${JSON.stringify(all.map(({ path, kind }) => ({ name: path, kind })))}\n`,
);
