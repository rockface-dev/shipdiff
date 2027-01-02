// Reads what Alchemy printed, in its plain form (packages/alchemy/src/Cli/LoggingCli.ts). Whatever is not
// exactly in that form is unreadable, and nothing is deployed on that. Prints no line it read.
//   node plan.mjs plan <log of "alchemy plan --detailed">     the plan as JSON
//   node plan.mjs deploy <log of "alchemy deploy"> <that JSON>     true or false: did anything change
import * as NodeFS from "node:fs";

const verbs = ["create", "update", "adopted", "replace", "delete", "orphaned"];

class Unreadable extends Error {}
const unreadable = (why) => {
  throw new Unreadable(why);
};

// Each line as { level, said }. A line without Alchemy's time and level has no level. What is no plain file, or far
// larger than any log of Alchemy's, is not even opened: reading a device may never end.
const mostBytes = 20_000_000;
function read(file) {
  const found = NodeFS.lstatSync(file);
  if (!found.isFile()) unreadable("its log is no plain file");
  if (found.size > mostBytes) unreadable("its log is too large");
  return NodeFS.readFileSync(file, "utf8")
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")
    .split("\n")
    .map((line) => {
      const found = /^\[\d\d:\d\d:\d\d\.\d{3}\] ([A-Z]+)(?: \(#\d+\))?:(?: (.*))?$/.exec(line);
      return found ? { level: found[1], said: found[2] ?? "" } : { level: "", said: line };
    });
}
const isFailure = ({ level, said }) =>
  level === "ERROR" || level === "FATAL" || said.startsWith("Failed: ");

// The one line that begins so, and where it stands.
function only(lines, start) {
  const at = lines.flatMap(({ level, said }, i) =>
    level === "INFO" && said.startsWith(start) ? [i] : [],
  );
  if (at.length !== 1) unreadable(`${at.length} lines begin with "${start}"`);
  return at[0];
}

// "Plan: 1 to create, 3 to update, 2 binding changes, 1 tasks" as numbers.
function countsOf(said) {
  const counts = Object.fromEntries([...verbs, "bindings", "tasks"].map((name) => [name, 0]));
  if (said === "Plan: no changes" || said === "Plan: no resources") return counts;
  for (const part of said.slice("Plan: ".length).split(", ")) {
    const found = /^([1-9]\d{0,5}) (?:to ([a-z]+)|(binding) changes|(task)s)$/.exec(part);
    const name = found && (found[2] ?? `${found[3] ?? found[4]}s`);
    if (!found || !(name in counts) || counts[name] !== 0) unreadable("an unknown summary");
    counts[name] = Number(found[1]);
  }
  return counts;
}

// "[Api/Store] noop" and "[Note] run [action]" as [name, verb, is it a task]; null for a line of another form.
const rowOf = (said) =>
  /^\[(.+)\] ([a-z]+)( \[action\])?(?: \(.*\))?$/.exec(said)?.slice(1) ?? null;
// What two plans are compared by: each row's name and verb, in one order.
const sameRows = (one, other) =>
  JSON.stringify(one.toSorted()) === JSON.stringify(other.toSorted());

// Every row below the summary is counted too, and must give the same numbers: so a plan that was cut off, or one
// with a word we do not know, is not taken for a smaller one. With --detailed an empty line stands before each
// resource, and none before what hangs on it.
function readPlan(lines) {
  if (lines.some(isFailure)) unreadable("it has an error");
  const start = only(lines, "Plan: ");
  const summary = lines[start].said;
  const counts = countsOf(summary);
  const seen = countsOf("Plan: no changes");
  const rows = [];
  let removed = 0;
  let before = "no resource yet";
  for (const { level, said } of lines.slice(start + 1)) {
    if (level === "" && said === "") continue; // the end of the file
    if (level !== "INFO") unreadable("a line of another kind below the summary");
    const above = before;
    before = said;
    if (said === "" || said.startsWith("  ")) continue;
    const row = rowOf(said);
    if (!row) unreadable("a row of another form");
    const [name, verb, action] = row;
    rows.push(`${name} ${verb}`);
    if (action) {
      if (verb !== "run" && verb !== "drop") unreadable("an unknown task");
      seen.tasks += 1;
      if (verb === "drop") removed += 1;
    } else if (above === "") {
      if (verb !== "noop" && !verbs.includes(verb)) unreadable("an unknown change");
      if (verb !== "noop") seen[verb] += 1;
    } else {
      // A binding. Taking one away can take its data along (a Durable Object's), so it counts as a deletion.
      if (!["create", "update", "noop", "unbind"].includes(verb)) unreadable("an unknown binding");
      if (verb !== "noop") seen.bindings += 1;
      if (verb === "unbind") removed += 1;
    }
  }
  for (const name of Object.keys(counts))
    if (counts[name] !== seen[name]) unreadable(`the summary and the rows differ in ${name}`);
  return {
    changed: Object.values(counts).some((count) => count > 0),
    plan: {
      create: counts.create,
      update: counts.update + counts.adopted,
      delete: counts.delete + counts.orphaned + removed,
      replace: counts.replace,
    },
    summary,
    rows,
  };
}

// A deploy prints its plan again, one row after the other up to the first empty line, and then what it does. Its last
// word is read only after that.
function readDeploy(lines) {
  if (lines.some(isFailure)) unreadable("it has an error");
  const start = only(lines, "Plan: ");
  const length = lines.slice(start).findIndex(({ said }) => said === "");
  const last = only(lines, "Done: ");
  if (length < 0 || last < start + length) unreadable("its last word comes before its plan ends");
  const done = /^Done: (\d+) succeeded(?:, \d+ skipped)? \([^()]+\)$/.exec(lines[last].said);
  if (!done) unreadable("an unknown last word");
  const rows = lines.slice(start + 1, start + length).map(({ said }) => {
    const row = rowOf(said);
    return row ? `${row[0]} ${row[1]}` : said;
  });
  return { changed: Number(done[1]) > 0, summary: lines[start].said, rows };
}

const [mode, log, earlier] = process.argv.slice(2);
try {
  const lines = read(log);
  if (mode === "plan") {
    console.log(JSON.stringify(readPlan(lines)));
  } else if (mode === "deploy") {
    // Alchemy has ended with 0 after "Failed: 20 succeeded, 7 failed", so only its own last word counts.
    const deploy = readDeploy(lines);
    const plan = JSON.parse(NodeFS.readFileSync(earlier, "utf8"));
    // All went well, but by another plan than the one read before.
    if (deploy.summary !== plan.summary || !sameRows(deploy.rows, plan.rows)) process.exitCode = 3;
    console.log(deploy.changed);
  } else {
    unreadable("usage: plan.mjs plan <log> | deploy <log> <plan>");
  }
} catch (error) {
  console.error(
    `plan.mjs: ${error instanceof Unreadable ? error.message : "cannot read its files"}`,
  );
  process.exitCode = 1;
}
