// The one thing a run says in public: fixed fields, each of a fixed form, so that nothing else can get out with them.
//   node result.mjs write <the run's notes, a folder> <new result.json>   exit 1 when they make only that of a failure
//   node result.mjs check <result.json>                                   exit 1, without quoting it, when it is none
//   node result.mjs outcomes                                              every outcome there is, one a line
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const settings = NodeFS.readFileSync(new URL("settings.txt", import.meta.url), "utf8")
  .split("\n")
  .flatMap((line) => /^(?:secret|variable) ([A-Z_]+)$/.exec(line)?.[1] ?? []);
const refusals = [
  "request",
  "too late",
  "second attempt",
  "not the tip of master",
  "log certificate",
  "plan deletes or replaces",
  "plan unreadable",
  ...settings.map((name) => `setting ${name}`),
];
const failures = [
  "setup",
  "tree",
  "image",
  "network",
  "logging",
  "interrupted",
  "plan",
  "plan timeout",
  "plan changed the tree",
  "deploy",
  "deploy timeout",
  "deploy changed the tree",
  "deploy went by another plan",
  "state-list",
  "state-list timeout",
];
export const outcomes = [
  "done",
  ...refusals.map((why) => `refused: ${why}`),
  ...failures.map((what) => `failed: ${what}`),
];

const whole = (most) => (value) => Number.isSafeInteger(value) && value >= 0 && value <= most;
const like = (form) => (value) => typeof value === "string" && form.test(value);
const orNull = (fits) => (value) => value === null || fits(value);
const time = like(/^20\d\d-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d:[0-5]\dZ$/);
const record = (fields) => (value) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === Object.keys(fields).length &&
  Object.entries(fields).every(([name, fits]) => Object.hasOwn(value, name) && fits(value[name]));
const fields = {
  v: (value) => value === 1,
  mode: (value) => ["plan", "deploy", "state-list"].includes(value),
  commit: like(/^[0-9a-f]{40}$/),
  request: like(/^[0-9a-f]{16}$/),
  run_id: whole(Number.MAX_SAFE_INTEGER),
  attempt: whole(1000),
  started: time,
  ended: time,
  install_s: orNull(whole(86_400)),
  alchemy_s: orNull(whole(86_400)),
  outcome: (value) => outcomes.includes(value),
  changed: orNull((value) => typeof value === "boolean"),
  plan: orNull(
    record(
      Object.fromEntries(["create", "update", "delete", "replace"].map((n) => [n, whole(1e7)])),
    ),
  ),
  image: orNull(
    like(/^relay-build:node\d+\.\d+\.\d+-vp\d+\.\d+\.\d+-pnpm\d+\.\d+\.\d+-[0-9a-f]{12}$/),
  ),
};
const records = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(
    record({
      name: like(/^T3CodeRelay\/prod\/[A-Za-z0-9_./()*: -]{1,200}$/),
      kind: like(/^[A-Za-z0-9_.]{1,100}$/),
    }),
  );

// state-list alone has "records", null as long as it is not done.
export function isResult(value) {
  const list = value?.mode === "state-list";
  if (!record(list ? { ...fields, records: orNull(records) } : fields)(value)) return false;
  if (value.outcome !== "done") return true;
  if (value.changed === null || value.image === null || value.alchemy_s === null) return false;
  if (list) return value.records !== null;
  if (value.plan === null) return false;
  return value.mode === "plan" || (value.plan.delete === 0 && value.plan.replace === 0);
}

const [mode, from, to] = process.argv.slice(2);
if (mode === "outcomes") {
  console.log(outcomes.join("\n"));
} else if (mode === "check") {
  let value;
  try {
    value = JSON.parse(NodeFS.readFileSync(from, "utf8"));
  } catch {}
  if (!isResult(value)) {
    console.error("result.mjs: this is no result of a run");
    process.exitCode = 1;
  }
} else if (mode === "write") {
  const note = (name) => {
    const file = NodePath.join(from, name);
    return NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8").trim() : "";
  };
  const json = (name) => {
    try {
      return JSON.parse(note(name));
    } catch {
      return null;
    }
  };
  const now = `${new Date().toISOString().slice(0, 19)}Z`;
  let result = {
    v: 1,
    mode: process.env.MODE,
    commit: process.env.COMMIT,
    request: process.env.REQUEST,
    run_id: Number(process.env.GITHUB_RUN_ID),
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    started: note("started") || now,
    ended: now,
    install_s: /^\d+$/.test(process.env.INSTALL_S ?? "") ? Number(process.env.INSTALL_S) : null,
    alchemy_s: json("alchemy_s"),
    outcome: note("outcome") || "failed: setup",
    changed: json("changed"),
    plan: json("plan"),
    image: note("image") || null,
    ...(process.env.MODE === "state-list" ? { records: json("records") } : {}),
  };
  const fits = () => isResult(result) && JSON.stringify(result).length < 999_999;
  if (!fits()) {
    // What the notes say of this run cannot be. It failed then, and what is left is what has its form.
    process.exitCode = 1;
    const forms = { ...fields, records: (value) => value === null };
    result = Object.fromEntries(
      Object.entries(result).map(([name, value]) => [name, forms[name](value) ? value : null]),
    );
    result.started ??= now;
    if (result.outcome === null || result.outcome === "done")
      result.outcome = `failed: ${result.mode}`;
  }
  if (fits()) NodeFS.writeFileSync(to, `${JSON.stringify(result)}\n`, { flag: "wx" });
  else console.error("result.mjs: this run's request makes no result");
} else if (process.argv[1]?.endsWith("result.mjs")) {
  console.error("usage: result.mjs write <notes> <new file> | check <file> | outcomes");
  process.exitCode = 1;
}
