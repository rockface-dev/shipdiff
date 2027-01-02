#!/usr/bin/env bash
# Tests for this folder with a stand-in for Docker, which runs made-up forms of Alchemy; then the same with one guard
# taken out at a time, which the check of that name must notice. Every key in it is made up. No network, no Docker.
# Usage: bash fork/relay/steps-test.sh                      all of it, some minutes
#        bash fork/relay/steps-test.sh checks [<group>...]  the checks alone: flow packing roads request plans deploys leaks words walls hosts stops results
#        bash fork/relay/steps-test.sh breaks <i>/<n>       a part of the breaks, to run beside the others
set -uo pipefail
for tool in git jq node openssl zstd; do command -v "$tool" > /dev/null || { echo "steps-test.sh needs $tool"; exit 2; }; done
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)" || exit 1; trap 'rm -rf "${tmp:?}"' EXIT
fail=0
ok() { [[ -n "${only:-}" ]] || echo "ok   $1"; }
no() { [[ -n "${only:-}" ]] || { echo "FAIL $1"; shift; printf '  %s\n' "$@"; }; fail=1; failed+="[$case]"; }

# --- a repository with a master, a tree, a certificate ----------------------------------------------------------------
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=test -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2> /dev/null || exit 1
mkdir -p "$tmp/hub/o" "$tmp/bin" "$tmp/repo/infra/relay/src" "$tmp/repo/fork/pipeline" "$tmp/repo/.repos"
git init -q --bare -b master "$tmp/hub/o/r"
cp -r "$here" "$tmp/repo/fork/relay"; cp "$tmp/cert.pem" "$tmp/repo/fork/relay/log-cert.pem"
echo '{"engines":{"node":"1.2.3"},"packageManager":"pnpm@1.2.3"}' > "$tmp/repo/package.json"
printf 'catalog:\n  vite-plus: 1.2.3\n' > "$tmp/repo/pnpm-workspace.yaml"
echo lock > "$tmp/repo/pnpm-lock.yaml"; echo FROM x > "$tmp/repo/fork/pipeline/linux.Dockerfile"; echo // > "$tmp/repo/fork/pipeline/tools.cjs"
echo one > "$tmp/repo/infra/relay/src/a"; ln -s src/a "$tmp/repo/infra/relay/link"; echo x > "$tmp/repo/run.sh"; chmod 755 "$tmp/repo/run.sh"
echo left > "$tmp/repo/.repos/left-out"
# The workflow, where it is, or as the patch brings it.
flow="$tmp/ship-relay.yml"
cp "$here/../../.github/workflows/ship-relay.yml" "$flow" 2> /dev/null ||
  sed -n '1,/^+++ /d; s/^+//p' "$here/../patches/ship-relay-workflow.patch" > "$flow"
cp "$flow" "$tmp/repo/fork/relay/"
git() { command git -c core.hooksPath=/dev/null -c user.name=t -c user.email=t@example.invalid "$@"; }
git -C "$tmp/repo" init -q -b master && git -C "$tmp/repo" add -A && git -C "$tmp/repo" commit -qm one &&
  git -C "$tmp/repo" push -q "$tmp/hub/o/r" master || exit 1
commit="$(git -C "$tmp/repo" rev-parse HEAD)"

# --- made-up keys, put together here so that no file holds the shape of one ---------------------------------------------
m=MadeUp0Key9Zq7Wx5
keys=(CLOUDFLARE_API_TOKEN="cf""at_$m$m" PLANETSCALE_API_TOKEN_ID="id$m" PLANETSCALE_API_TOKEN="pscale""_tkn_$m" AXIOM_TOKEN="other-$m"
  CLERK_SECRET_KEY="sk""_live_$m" CLERK_WEBHOOK_SIGNING_SECRET="whsec_MadeUpSigningKey0/+w" RELAY_PG_HOST=made-up.pg.psdb.cloud
  STATE_STORE_HOST=alchemy-state-store.made-up-0.workers.dev)
keys+=(APNS_PRIVATE_KEY="$(openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 2> /dev/null)")
have=(); for key in "${keys[@]}"; do have+=("HAVE_${key%%=*}=true"); done
vars=(PLANETSCALE_ORGANIZATION=made-up CLERK_PUBLISHABLE_KEY="pk""_live_bWFkZQ" CLOUDFLARE_ACCOUNT_ID=0123 AXIOM_ORG_ID=made-up
  RELAY_API_ZONE_NAME=example.com RELAY_TUNNEL_ZONE_NAME=example.net CLERK_JWT_AUDIENCE=aud APNS_ENABLED=true APNS_ENVIRONMENT=sandbox
  APNS_TEAM_ID=ABCDE12345 APNS_KEY_ID=ABCDE12345 APNS_BUNDLE_ID=com.example RELAY_ALERT_NOTIFIER_ID=n RELAY_WARNING_NOTIFIER_ID=n
  RELAY_TUNNEL_CLEANUP_MODE=dry-run RELAY_LEGACY_TUNNEL_CLEANUP_MODE=dry-run CI=true ALCHEMY_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1)

# --- Docker's stand-in: it notes each call, and "run" does what the file $FAKE/<plan|deploy|read|install|test> says --------
# As with Docker, a container goes on when the command that started it is ended. $FAKE/up is the one that runs.
cat > "$tmp/bin/docker" <<'SH'
#!/usr/bin/env bash
printf '%q ' "$@" >> "$FAKE/calls"; echo >> "$FAKE/calls"
src() { for a; do [[ "$a" != *:/src ]] || echo "${a%:/src}"; done; }
case "$1 ${2:-}" in
  "version "*) cat "$FAKE/version" ;;
  "image inspect") [[ ! -f "$FAKE/no-image" ]] ;;
  "create "*) for a; do [[ "$a" != *:/hosts.txt:ro ]] || cp "${a%:/hosts.txt:ro}" "$FAKE/hosts"; done ;;
  "build "* | "network connect") ;;
  "network create")
    [[ " $* " == *" --internal "* ]] && internal=true || internal=false
    [[ "$*" == *gateway_mode_ipv4=isolated* ]] && mode=isolated || mode=
    [[ ! -f "$FAKE/no-net" ]] || { echo "Error: a made-up reason of Docker's, $AXIOM_TOKEN" >&2; exit 1; }
    echo "$internal $mode" > "$FAKE/net" ;;
  "network inspect") cat "$FAKE/net" 2> /dev/null ;;
  "rm "*)
    at="$RUNNER_TEMP/ship-relay"; echo "$(cat "$at/notes/outcome"), $([[ -e "$at/result.json" ]] && echo after || echo before) the result" >> "$FAKE/removed"
    [[ ! -f "$FAKE/hang" ]] || sleep 30
    [[ ! -f "$FAKE/up" ]] || { kill -KILL -- "-$(cat "$FAKE/up")"; rm -f "$FAKE/up"; } ;;
  "start "*) echo "now READY x"; [[ ! -f "$FAKE/proxy" ]] || source "$FAKE/proxy" ;;
  "inspect "*) echo 192.0.2.9 ;;
  "run "*)
    cd "$(src "$@")" || exit 9
    case " $* " in *" plan "*) w=plan ;; *" deploy "*) w=deploy ;; *relay-state.mjs*) w=read ;; *" install "*) w=install ;; *) w=test ;; esac
    for a; do [[ "$a" != *:/out ]] || export out="${a%:/out}"; done
    [[ ! -f "$FAKE/slow" ]] || sleep 1
    setsid bash -c 'source "$FAKE/$0"' "$w" > "$FAKE/said-$w" 2>&1 < /dev/null &
    echo $! > "$FAKE/up"; wait $!; rc=$?
    rm -f "$FAKE/up"; cat "$FAKE/said-$w"; exit "$rc" ;;
esac
SH
chmod +x "$tmp/bin/docker"
# The clock: NOW, where a case sets it, when it is asked for seconds.
printf '#!/bin/sh\nif [ "$*" = +%%s ] && [ -n "$NOW" ]; then echo "$NOW"; else exec %s "$@"; fi\n' "$(command -v date)" > "$tmp/bin/date"; chmod +x "$tmp/bin/date"
# A note that takes its time: that of a run that is cancelled, where $FAKE/slow-note is there.
printf '#!/usr/bin/env bash\n[[ ! -f "$FAKE/slow-note" ]] || ! grep -q interrupted "$3" || sleep 2\nexec %s "$@"\n' "$(command -v mv)" > "$tmp/bin/mv"; chmod +x "$tmp/bin/mv"
# The time limits: it notes each one. The one that stands in $FAKE/cut is a second.
printf '#!/usr/bin/env bash\necho "$*" >> "$FAKE/limits"; cut="$(cat "$FAKE/cut" 2> /dev/null)"; all=()\nfor a; do [[ "$a" != "$cut" ]] || a=1; all+=("$a"); done\nexec %s "${all[@]}"\n' "$(command -v timeout)" > "$tmp/bin/timeout"; chmod +x "$tmp/bin/timeout"
# github.mjs <step> <its words> <file> <text>: runs a step as GitHub's machine does, "bash -e <file>", and cancels it
# once the file holds the text. Only that one process hears the signals: INT, 7.5 seconds later TERM, 2.5 later all that
# hangs on it is killed. Says after how many seconds it was gone, and its session.
cat > "$tmp/github.mjs" <<'JS'
import { execFileSync, spawn } from "node:child_process";
import * as FS from "node:fs";
const [step, words, file, text] = process.argv.slice(2);
const out = FS.openSync(words, "a");
const child = spawn("bash", ["-e", step], { stdio: ["ignore", out, out], detached: true });
let gone = false;
const end = new Promise((done) => child.on("exit", () => done((gone = true))));
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const there = () => FS.existsSync(file) && FS.readFileSync(file, "utf8").includes(text);
while (!gone && !there()) await pause(50);
const start = Date.now();
child.kill("SIGINT");
await Promise.race([end, pause(7500)]);
if (!gone) child.kill("SIGTERM");
if (!gone) await Promise.race([end, pause(2500)]);
if (!gone) {
  const all = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/ +/).map(Number));
  const tree = [child.pid];
  for (const pid of tree) tree.push(...all.filter(([, parent]) => parent === pid).map(([own]) => own));
  for (const pid of tree) try { process.kill(pid, "SIGKILL"); } catch {}
}
console.log(Math.round((Date.now() - start) / 1000), child.pid);
process.exit();
JS
cat > "$tmp/roads.mjs" <<'JS'
// roads.mjs <folder> proxy <host:port | GET>... | roads.mjs <folder> <database host>
import { spawn } from "node:child_process";
import * as Net from "node:net";
const [folder, what, ...targets] = process.argv.slice(2);
const far = Net.createServer((socket) => socket.end("far")).listen(0, "127.0.0.1");
await new Promise((done) => far.once("listening", done));
const preload = `import dns from "node:dns/promises"; import fs from "node:fs"; import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const at = { "api.axiom.co": "203.0.113.7", "made-up.pg.psdb.cloud": "203.0.113.9", "api.planetscale.com": "169.254.169.254",
  "api.cloudflare.com": "127.0.0.1", "inside.pg.psdb.cloud": "127.0.0.1" };
dns.lookup = async (name) => [{ address: at[name] ?? "203.0.113.1", family: 4 }];
const { readFileSync } = fs, { connect } = net, { listen } = net.Server.prototype;
fs.readFileSync = (file, ...rest) => readFileSync(file === "/hosts.txt" ? "${folder}/hosts-deploy.txt" : file, ...rest);
net.connect = (port, address, ready) => (console.log("TO " + address + ":" + port), connect(${far.address().port}, "127.0.0.1", ready));
net.Server.prototype.listen = function (...all) {
  return listen.call(this, 0, "127.0.0.1", () => (console.log("PORT " + this.address().port), all.at(-1)()));
};
syncBuiltinESMExports();`;
const child = spawn(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(preload), `${folder}/${what === "proxy" ? "proxy" : "pg-forward"}.mjs`], {
  env: { ...process.env, PG_HOST: what }, stdio: ["ignore", "pipe", "inherit"] });
let said = "";
child.stdout.on("data", (text) => (said += text));
child.on("exit", (code) => code !== null && (console.log(`ends with ${code}`), process.exit()));
while (!/^PORT \d+$/m.test(said)) await new Promise((done) => setTimeout(done, 20));
const ask = (text) => new Promise((done) => {
  const before = said.length, socket = Net.connect(Number(/^PORT (\d+)$/m.exec(said)[1]), "127.0.0.1", () => socket.write(text));
  let heard = "";
  socket.on("data", (part) => (heard += part)).on("error", () => {});
  socket.on("close", () => setTimeout(() => {
    const to = /^TO (.*)$/m.exec(said.slice(before));
    const how = /^HTTP\/1.1 (\d+)/.exec(heard)?.[1] ?? (heard === "far" ? "open" : "closed");
    done(how + (to ? ` to ${to[1]}` : ""));
  }, 50));
});
if (what === "proxy") for (const to of targets) console.log(await ask(to === "GET" ? "GET http://api.axiom.co/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n" : `CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`));
else console.log(await ask("x"));
process.exit(child.kill() ? 0 : 1);
JS
t() { printf '[01:02:03.004] INFO: %s\n' "$@"; }
plan_none="t 'Plan: no changes' '' '[Api] noop' '[Api/X] noop' '' '[Db] noop'"
plan_update="t 'Plan: 1 to update, 1 binding changes, 1 tasks' '' '[Api] update' '[Api/X] create' '  env:' '  +   A: (redacted)' '' '[Db] noop' '[Note] run [action]'"
done_none="t 'Plan: no changes' '[Api] noop' '[Api/X] noop' '[Db] noop' '' 'Done: 0 succeeded, 2 skipped (221ms)'"
rows_update="t 'Plan: 1 to update, 1 binding changes, 1 tasks' '[Api] update' '[Api/X] create' '[Db] noop' '[Note] run [action]' ''"
done_update="$rows_update '[Api] updated' '' 'Done: 2 succeeded, 1 skipped (9.7s)'"

# new <mode>: a machine as after "begin settings", "unpack" and "image", in which each case changes one thing.
new() {
  FAKE="$tmp/fake" RT="$tmp/rt"; rm -rf "$FAKE" "$RT"; mkdir -p "$FAKE" "$RT"; : > "$FAKE/calls"; echo 28.0.0 > "$FAKE/version"; export FAKE
  echo "$(declare -f t); $plan_update" > "$FAKE/plan"; echo "$(declare -f t); $done_update" > "$FAKE/deploy"
  # shellcheck disable=SC2016 # the stand-in's own variables
  echo 'echo "T3CodeRelay/prod/Api	Cloudflare.Worker	updated"; echo "[{\"name\":\"T3CodeRelay/prod/Api\",\"kind\":\"Cloudflare.Worker\"}]" > "$out/records"' > "$FAKE/read"
  echo 'mkdir -p infra/relay/node_modules/.bin node_modules/p; echo "#!/bin/sh" > node_modules/p/a; chmod 755 node_modules/p/a; ln -s ../../../../node_modules/p/a infra/relay/node_modules/.bin/alchemy' > "$FAKE/install"
  echo 'echo "      Tests  12 passed | 2 skipped (14)"' > "$FAKE/test"
  now=(MODE="$1" COMMIT="$commit" REQUEST=0123456789abcdef ASKED="$(date +%s)" GITHUB_EVENT_NAME=workflow_dispatch GITHUB_RUN_ATTEMPT=1 GITHUB_RUN_ID=77
    GITHUB_SERVER_URL="file://$tmp/hub" GITHUB_REPOSITORY=o/r GITHUB_REF=refs/heads/master GITHUB_SHA="$commit" GITHUB_OUTPUT="$RT/out" INSTALL_S=5)
}
# s <step> [<more settings>...]: one step, in an environment with nothing else; its words are kept in $tmp/said.
s() {
  local step=$1; shift
  # shellcheck disable=SC2086 # "begin settings" is two words
  env -i PATH="$tmp/bin:$PATH" HOME="$tmp" FAKE="$FAKE" RUNNER_TEMP="$RT" "${now[@]}" "$@" bash "$tmp/repo/fork/relay/steps.sh" $step >> "$tmp/said" 2>&1
}
outcome() { [[ -f "$RT/ship-relay/result.json" ]] && jq -r .outcome "$RT/ship-relay/result.json"; }
field() { jq -c "$1" "$RT/ship-relay/result.json" 2> /dev/null; }
# prepared: one tree from "prepare", used by every deploy below.
prepared() { s begin && s image && s install && s pack; }
deploy() { # [<one more setting>...]: the whole job "deploy"; 0 when it is green. $before: what happens before its last step
  local rc=0
  { s "begin settings" "${have[@]}" "${vars[@]}" && cp "$tmp/tree.zst" "$RT/ship-relay/tar/relay-tree.tar.zst" &&
    s unpack TREE_SHA256="$sha" && s image && eval "${before:-}" && s alchemy "${keys[@]}" "${vars[@]}" "$@"; } || rc=1
  s result || rc=1; s seal; return "$rc"
}
opened() { openssl cms -decrypt -binary -inform DER -in "$RT/ship-relay/relay-log.cms" -inkey "$tmp/key.pem" 2> /dev/null; }
limits() { grep -oE '[0-9]+ docker (run|build)' "$FAKE/limits" | paste -sd';'; }
# is <case> <what it must be> <what it is>
is() { case=$1; if [[ "$2" == "$3" ]]; then ok "$1"; else no "$1" "is:     $3" "wanted: $2"; fi; }
# deploys <case> <mode> <outcome> <changed> [<calls of "alchemy deploy">]: the result, and how often a deploy began
deploys() { is "$1" "$3 $4 ${5:-0}" "$(outcome) $(field .changed) $(grep -c ' deploy --stage prod' "$FAKE/calls")"; }

# The tree that every deploy below takes.
packed() { new plan; prepared; cp "$RT/ship-relay/tar/relay-tree.tar.zst" "$tmp/tree.zst"; sha="$(sed -n 's/^sha256=//p' "$RT/out")"; }

flow() {
  # The workflow: what stands between the keys and everybody else, and that it says the same as the list of settings.
  local settings="$tmp/repo/fork/relay/settings.txt" flow="$tmp/repo/fork/relay/ship-relay.yml" job
  job() { sed -n "/^  $1:/,/^  [a-z]*:\$/{/^  $1:/p;/^  [a-z]*:\$/!p}" "$flow"; }
  is "the workflow hands on every setting" "$(sed -nE 's/^(secret|variable) //p' "$settings" | sort)" \
    "$(sed -n '/- name: Alchemy/,/- name: The result/s/^ *\([A-Z_]*\): ${{ \(secrets\|vars\)\.\1 }}$/\1/p' "$flow" | sort)"
  is "both jobs begin with the look at the request" "begin begin settings" "$(grep -A99 '^jobs:' "$flow" | grep -oE 'steps\.sh begin( settings)?' | cut -d' ' -f2- | xargs)"
  is "the time it was asked for reaches them" 1 "$(grep -c '^  ASKED: ${{ inputs.asked }}$' "$flow")"
  is "the job with the keys has 75 minutes" "timeout-minutes: 75" "$(job deploy | grep -o 'timeout-minutes: .*')"
  is "a key is named in that step alone" "$(grep -c '^secret ' "$settings")" "$(grep -cE '\$\{\{ secrets\.[A-Z_]+ \}\}' "$flow")"
  is "it starts by hand only" "workflow_dispatch:" "$(sed -n '/^on:/,/^[a-z]/s/^  \([a-z_]*:\)$/\1/p' "$flow")"
  is "every step of ours is the shell that hears the signals" "$(grep -c 'steps\.sh ' "$flow")" "$(grep -cE '^        run: exec bash fork/relay/steps\.sh [a-z]+( settings)?$' "$flow")"
  is "no step does anything else" "$(grep -cE '^ +(- )?run:' "$flow")" "$(grep -c 'steps\.sh ' "$flow")"
  # Every block of that name, to its end.
  is "it may read and nothing else" "permissions:;  contents: read" "$(awk '/^ *(#|$)/ { next } { match($0, /^ */) }
    /^ *permissions:/ { at = RLENGTH; on = 1; print; next } on && RLENGTH > at { print; next } { on = 0 }' "$flow" | paste -sd';')"
  is "no cache" "cache-mode: none" "$(grep cache-mode "$flow")"
  is "no run ends another" "concurrency:;  group: ship-relay;  cancel-in-progress: false;  queue: max" "$(grep -A3 concurrency: "$flow" | paste -sd';')"
  is "the keys come from the environment" "    environment: ship-relay;" "$(job deploy | grep environment:);$(job prepare | grep environment:)"
  is "the result and the log come always" "The result;Keep the result for a day;Encrypt the log;Keep the log for a day" \
    "$(job deploy | grep -B1 '^        if: always()$' | sed -n 's/^      - name: //p' | paste -sd';')"
}
packing() {
  local sha tree="$tmp/packed.zst" # its own: the others go on with a good one
  new plan; prepared; is "prepare packs a tree" 0 $?
  cp "$RT/ship-relay/tar/relay-tree.tar.zst" "$tree" 2> /dev/null; sha="$(sed -n 's/^sha256=//p' "$RT/out" 2> /dev/null)"
  is "the hash it hands on" "$(sha256sum "$tree" 2> /dev/null | cut -d' ' -f1)" "$sha"
  s test; is "the relay's tests pass" 0 $?
  is "the time limits of an install" "1200 docker run;900 docker run" "$(limits)"
  echo 'echo "no test files"' > "$FAKE/test"; s test; is "an exit of 0 without a test is none" 1 $?
  grep '^run ' "$FAKE/calls" | tail -1 | grep -q -- '--network none'; is "the tests have no network" 0 $?
  new plan; s "begin settings" "${have[@]}" "${vars[@]}"; cp "$tree" "$RT/ship-relay/tar/relay-tree.tar.zst"; s unpack TREE_SHA256="$sha"
  is "links and rights arrive" "../../../../node_modules/p/a 755 755 src/a no" "$(cd "$RT/ship-relay/src" 2> /dev/null && echo "$(readlink infra/relay/node_modules/.bin/alchemy) $(stat -c %a node_modules/p/a run.sh | tr '\n' ' ')$(readlink infra/relay/link) $([[ -e .repos ]] && echo yes || echo no)")"
  new plan; s "begin settings" "${have[@]}" "${vars[@]}"; { cat "$tree"; echo x; } > "$RT/ship-relay/tar/relay-tree.tar.zst"; s unpack TREE_SHA256="$sha"; s result
  is "a tree with another hash" "failed: tree no" "$(outcome) $([[ -e "$RT/ship-relay/src" ]] && echo yes || echo no)"
  for change in 'echo two > infra/relay/src/a' 'chmod 755 infra/relay/src/a' 'rm infra/relay/link; ln -s src/b infra/relay/link' 'echo new > planted'; do
    new plan; echo "$change" >> "$FAKE/install"; s begin && s image; s install; is "an install that does: $change" 1 $?
  done
  new plan; echo 'ln -s /etc/passwd node_modules/out' >> "$FAKE/install"; prepared; is "a link out of the tree" 1 $?

}
request() {
  refused() { local want=$2; is "$1" "$want no" "$(outcome) $(grep -qv '^rm ' "$FAKE/calls" && echo yes || echo no)"; }
  begins() { s "begin settings" "${have[@]}" "${vars[@]}" "${@:2}"; local rc=$?; s result; ((rc)) || trying=passed; refused "$1" "$want"; }
  new deploy; want="refused: second attempt"; begins "a second attempt" GITHUB_RUN_ATTEMPT=2
  new deploy; want="refused: request"; begins "another event" GITHUB_EVENT_NAME=push
  # The clock stands at 2000000000 here. Both jobs look at it, and the one with the keys is the one that counts.
  local job asked
  for job in prepare deploy; do
    at() { new deploy; if [[ "$job" == deploy ]]; then begins "$1 in $job" NOW=2000000000 ASKED="$2"; else s begin NOW=2000000000 ASKED="$2"; s result; refused "$1 in $job" "$want"; fi; }
    want="failed: setup"; at "asked 70 minutes ago" 1999995800; at "asked in 5 minutes" 2000000300
    want="refused: too late"; at "asked too long ago" 1999995799; at "asked too far ahead" 2000000301
    want="refused: request"; for asked in "" -5 0x77359400 "2000000000 " 1e9 2000000000000; do at "asked at '$asked'" "$asked"; done
  done
  new deploy; want="refused: not the tip of master"; begins "another branch" GITHUB_REF=refs/heads/other
  new deploy; begins "another commit than GitHub's" GITHUB_SHA="${commit//[0-9]/0}"
  git -C "$tmp/repo" commit -q --allow-empty -m two; git -C "$tmp/repo" push -q "$tmp/hub/o/r" master; git -C "$tmp/repo" reset -q --soft "$commit"
  new deploy; begins "a master that went on"
  git -C "$tmp/repo" push -qf "$tmp/hub/o/r" "$commit:refs/heads/master"
  new deploy; want="refused: setting AXIOM_TOKEN"; begins "a missing secret" HAVE_AXIOM_TOKEN=false
  new deploy; want="refused: setting CLERK_WEBHOOK_SIGNING_SECRET"; begins "a missing webhook secret" HAVE_CLERK_WEBHOOK_SIGNING_SECRET=false
  new deploy; want="refused: setting APNS_KEY_ID"; begins "an empty variable" APNS_KEY_ID=
  mv "$tmp/repo/fork/relay/log-cert.pem" "$tmp/away"; new deploy; want="refused: log certificate"; begins "no certificate for the log"; mv "$tmp/away" "$tmp/repo/fork/relay/log-cert.pem"

}
plans() {
  new plan; deploy; deploys "a plan" plan done true 0
  is "the plan's numbers" '{"create":0,"update":1,"delete":0,"replace":0}' "$(field .plan)"
  new plan; echo "$(declare -f t); $plan_none" > "$FAKE/plan"; deploy; deploys "a plan without changes" plan done false 0
  # Each holds the same good plan: only what the file is makes it none.
  local good="$tmp/plan-good.log" link="$tmp/plan-link.log" large="$tmp/plan-large.log"
  reads() { node "$tmp/repo/fork/relay/plan.mjs" plan "$1" 2>&1 > /dev/null; }
  eval "$plan_update" > "$good"; ln -sf "$good" "$link"; { head -c 20000000 /dev/zero | tr '\0' x; echo; cat "$good"; } > "$large"
  is "a log to read" "" "$(reads "$good")"
  is "a log that is no plain file" "plan.mjs: its log is no plain file" "$(reads "$link")"
  is "a log over 20 MB" "plan.mjs: its log is too large" "$(reads "$large")"
  gate() { new deploy; echo "$(declare -f t); $2" > "$FAKE/plan"; deploy; deploys "$1" deploy "$3" false 0; }
  take="refused: plan deletes or replaces" dark="refused: plan unreadable"
  gate "a deletion" "t 'Plan: 1 to delete' '' '[Api] delete'" "$take"
  gate "a replacement" "t 'Plan: 1 to replace' '' '[Api] replace' '    name: x'" "$take"
  gate "a record let go" "t 'Plan: 1 to orphaned' '' '[Api] orphaned'" "$take"
  gate "a binding taken away" "t 'Plan: 1 to update, 1 binding changes' '' '[Api] update' '[Api/Store] unbind'" "$take"
  gate "a task dropped" "t 'Plan: 1 tasks' '' '[Api] noop' '[Note] drop [action]'" "$take"
  gate "rubbish" "echo hello" "$dark"
  gate "a plan cut off" "t 'Plan: 2 to update' '' '[Api] update'" "$dark"
  gate "a summary with a new word" "t 'Plan: 1 to update, 1 to destroy' '' '[Api] update'" "$dark"
  gate "a row that the summary leaves out" "t 'Plan: 1 to update' '' '[Api] update' '' '[Db] delete'" "$dark"
  gate "two plans" "t 'Plan: no changes' '' '[Api] noop' 'Plan: no changes'" "$dark"
  gate "a plan with an error" "$plan_none; echo '[01:02:03.004] ERROR (#1): Forbidden'" "$dark"
  gate "a plan that ends with 1" "$plan_none; exit 1" "failed: plan"
  new deploy; echo 900 > "$FAKE/cut"; echo 'sleep 9' > "$FAKE/plan"; deploy; deploys "a plan out of time" deploy "failed: plan timeout" false 0
  gate "a plan that writes migrations again" "$plan_none; echo two > infra/relay/src/a" "failed: plan changed the tree"
}
deploys_all() {
  new deploy; deploy; deploys "a deploy" deploy done true 1
  new deploy; echo "$(declare -f t); $plan_none" > "$FAKE/plan"; echo "$(declare -f t); $done_none" > "$FAKE/deploy"; deploy; deploys "a deploy without changes" deploy done false 1
  ends() { new deploy; echo "$(declare -f t); $2" > "$FAKE/deploy"; deploy; deploys "$1" deploy "$3" "$4" 1; }
  ends "7 failed and an exit of 0" "t 'Plan: 1 to update, 1 binding changes, 1 tasks' 'Failed: 20 succeeded, 7 failed (107.5s)'" "failed: deploy" null
  ends "an error beside Done" "$done_update; echo '[01:02:03.004] ERROR: [Api] fail'" "failed: deploy" null
  ends "a deploy with two ends" "$done_update; t 'Done: 2 succeeded, 1 skipped (1s)'" "failed: deploy" null
  ends "a deploy that says nothing at its end" "t 'Plan: 1 to update, 1 binding changes, 1 tasks'" "failed: deploy" null
  ends "a deploy that ends with 1" "$done_update; exit 1" "failed: deploy" null
  ends "a deploy by another plan" "$done_none" "failed: deploy went by another plan" false
  ends "a deploy of another resource" "${done_update/'[Api] update'/'[Other] update'}" "failed: deploy went by another plan" true
  ends "a deploy with one row more" "${done_update/'[Db] noop'/'[Db] noop' '[More] noop'}" "failed: deploy went by another plan" true
  ends "a deploy with its rows in another order" "${rows_update/"'[Db] noop' '[Note] run [action]'"/"'[Note] run [action]' '[Db] noop'"} 'Done: 2 succeeded (1s)'" done true
  ends "a last word before the plan" "t 'Done: 2 succeeded, 1 skipped (1s)'; $rows_update" "failed: deploy" null
  new deploy; echo 1800 > "$FAKE/cut"; echo 'sleep 9' > "$FAKE/deploy"; deploy; deploys "a deploy out of time" deploy "failed: deploy timeout" null 1
  is "the time limits of a deploy" "900 docker run;1800 docker run" "$(limits)"
  ends "a deploy that changes the tree" "$done_update; echo two > infra/relay/src/a" "failed: deploy changed the tree" true
  new state-list; deploy; deploys "the state's list" state-list done false 0
  # shellcheck disable=SC2016 # the stand-in's own variables
  list() { new state-list; echo "$2" > "$FAKE/read"; deploy; deploys "$1" state-list "failed: state-list" null 0; }
  good='[{"name":"T3CodeRelay/prod/Api","kind":"X"}]'
  list "a list with a key in it" 'echo "[{\"name\":\"T3CodeRelay/prod/$AXIOM_TOKEN\",\"kind\":\"X\"}]" > "$out/records"'
  list "a list that is a link" "echo '$good' > \"\$FAKE/far\"; ln -s \"\$FAKE/far\" \"\$out/records\""
  list "no list" true
  long() { echo "node -e 'const one = { name: \"T3CodeRelay/prod/\" + \"a\".repeat(68), kind: \"X\" }; require(\"node:fs\").writeFileSync(process.argv[1], JSON.stringify(Array($1).fill(one)))' \"\$out/records\""; }
  list "a list that is too long" "$(long 9300)"
  new state-list; long 8900 > "$FAKE/read"; deploy; deploys "a long list" state-list done false 0
  is "its result is under 1,000,000 bytes" yes "$(size="$(stat -c %s "$RT/ship-relay/result.json")"; ((size > 950000 && size < 1000000)) && echo yes || echo "$size")"
  list "a list with an escaped key in it" 'hex=$(printf %x "'"'"'$AXIOM_TOKEN"); echo "[{\"name\":\"T3CodeRelay/prod/\\u00${hex}${AXIOM_TOKEN:1}\",\"kind\":\"X\"}]" > "$out/records"'
  : > "$tmp/said"; list "a list that is no JSON" 'echo "MadeUp words" > "$out/records"'
  grep -c MadeUp "$tmp/said" > /dev/null; is "a broken list is not quoted" 1 $?
  new state-list; echo 'echo "[{\"name\":\"T3CodeRelay/prod/a@b\",\"kind\":\"X\"}]" > "$out/records"' > "$FAKE/read"; deploy
  is "a record of another form" "1 failed: state-list false null" "$? $(outcome) $(field .changed) $(field .records)"
  new state-list; deploy; is "its records" '[{"name":"T3CodeRelay/prod/Api","kind":"Cloudflare.Worker"}]' "$(field .records)"
  is "the time limit of a list" "600 docker run" "$(limits)"
}
leaks_all() {
  # What may get out. Each form of a planted key goes to every place a container can write to, also when it fails.
  cat > "$tmp/leak" <<'SH'
url=https://a:; one="$(node -p 'JSON.stringify(process.env.APNS_PRIVATE_KEY)')"
for n in CLOUDFLARE_API_TOKEN PLANETSCALE_API_TOKEN_ID PLANETSCALE_API_TOKEN AXIOM_TOKEN CLERK_SECRET_KEY CLERK_WEBHOOK_SIGNING_SECRET RELAY_PG_HOST STATE_STORE_HOST; do
  echo "x${!n}y $url${!n}@b $(node -p 'encodeURIComponent(process.argv[1])' -- "${!n}")"; echo "::error::${!n}" >&2; echo "${!n}" > "$(mktemp)"
done
echo "$APNS_PRIVATE_KEY"; echo "$one"; sed -n 2p <<< "$APNS_PRIVATE_KEY"; grep -v - <<< "$APNS_PRIVATE_KEY" | tr -d '\n'; echo
SH
  leaks() { # <case>: no key, whole or in part, in this run's words, its result, its notes or its opened log
    local key part found="" value
    { cat "$tmp/said" "$RT/ship-relay/result.json"; cat "$RT/ship-relay/notes"/* "$RT/ship-relay/logs"/*; opened; } > "$tmp/all" 2> /dev/null
    for key in "${keys[@]}"; do value="${key#*=}"
      while IFS= read -r part; do [[ "$part" == -----* ]] || ! grep -qF -- "${part:0:24}" "$tmp/all" || found+=" ${key%%=*}"; done <<< "$value"
      ! grep -qF -- "$(node -p 'encodeURIComponent(process.argv[1]).slice(0, 40)' -- "$value")" "$tmp/all" || found+=" ${key%%=*}%"
    done
    is "$1" "" "$found"
  }
  for end in "" "; exit 1"; do
    : > "$tmp/said"; new deploy; cp "$tmp/leak" "$FAKE/proxy"; { declare -f t; cat "$tmp/leak"; echo "$plan_update$end"; } > "$FAKE/plan"; { declare -f t; cat "$tmp/leak"; echo "$done_update$end"; } > "$FAKE/deploy"
    deploy; is "a planted key, outcome${end:+ of a failure}" "$([[ -z "$end" ]] && echo done || echo "failed: plan")" "$(outcome)"
    leaks "a planted key gets out nowhere${end:+, also when it fails}"
    opened | grep -q 'redacted:CLOUDFLARE_API_TOKEN'; is "its place is in the encrypted log${end:+ of a failure}" 0 $?
  done
  grep -F -- "$m" "$FAKE/calls" > /dev/null; is "no key in a command line" 1 $?
  new deploy; echo "$(declare -f t); "'echo x > "infra/relay/src/$AXIOM_TOKEN"'"; $plan_update" > "$FAKE/plan"; deploy
  is "a key in the name of a new file" "failed: plan changed the tree" "$(outcome)"; leaks "a key in a file's name gets out nowhere"
  new deploy; : > "$FAKE/no-net"; deploy; deploys "a network that cannot be made" deploy "failed: network" false 0; leaks "a key in Docker's words gets out nowhere"
  is "the log says why there is no network" "failed: create the network;Error: a made-up reason of Docker's, [redacted:AXIOM_TOKEN]" "$(opened | grep -A1 '^failed: ' | paste -sd';')"
  : > "$tmp/said"; for bad in 'AXIOM_TOKEN=two words of a key' "APNS_PRIVATE_KEY=-----BEGIN $m" "CLERK_WEBHOOK_SIGNING_SECRET=$m$m"; do
    new deploy; deploy "$bad"; is "a key of a wrong form: ${bad%%=*}" "refused: setting ${bad%%=*} 0" "$(outcome) $(grep -c '^run' "$FAKE/calls")"
  done
  grep -cE 'two words|MadeUp' "$tmp/said" > /dev/null; is "a wrong key is not quoted" 1 $?

}
hosts() {
  # The state store's name: no public file has it, the run's own list does, and it goes nowhere else.
  local store=alchemy-state-store.made-up-0.workers.dev public="$tmp/repo/fork/relay/hosts-deploy.txt" wrong
  new plan; s begin && s image; s install; is "an install has its own list as it is" 0 "$(cmp "$tmp/repo/fork/relay/hosts-install.txt" "$FAKE/hosts"; echo $?)"
  : > "$tmp/said"; new deploy; deploy
  is "the proxy gets the state store's name, and the same other hosts" "$(sed "s/^STATE_STORE_HOST\$/$store/" "$public")" "$(cat "$FAKE/hosts")"
  is "four hosts, one of them the store" "4 1" "$(grep -vc '^#' "$FAKE/hosts") $(grep -cxF "$store" "$FAKE/hosts")"
  is "its name goes into no container and no command line" "0 0" "$(grep -c STATE_STORE_HOST "$FAKE/calls") $(grep -cF "$store" "$FAKE/calls")"
  new deploy; s "begin settings" "${have[@]}" "${vars[@]}" HAVE_STATE_STORE_HOST=false; s result
  is "no name for the state store" "refused: setting STATE_STORE_HOST 0" "$(outcome) $(grep -cE '^(create|run) ' "$FAKE/calls")"
  for wrong in "" other.made-up-0.workers.dev "x.$store" "alchemy-state-store.a.b.workers.dev" "alchemy-state-store.made-up-0.workers.dev." "alchemy-state-store..workers.dev" \
    "alchemy-state-store.Made-up-0.workers.dev" "alchemy-state-store.-made.workers.dev" "$store.example.com" "$store"$'\n'"example.com" "$store:443"; do
    new deploy; deploy STATE_STORE_HOST="$wrong"; is "a wrong name for the state store: '${wrong/$'\n'/ }'" "refused: setting STATE_STORE_HOST 0" "$(outcome) $(grep -cE '^(create|run) ' "$FAKE/calls")"
  done
  grep -c made-up-0 "$tmp/said" > /dev/null; is "its name is in no public word" 1 $?
  cp "$public" "$tmp/public"
  listed() { new deploy; deploy; deploys "$1" deploy "failed: network" false 0; is "$1, and the log says so" "failed: the list of hosts 0" "$(opened | grep '^failed: ') $(grep -cE '^(create|run) ' "$FAKE/calls")"; cp "$tmp/public" "$public"; }
  echo STATE_STORE_HOST >> "$public"; listed "a list with the word twice"
  sed -i '/^STATE_STORE_HOST$/d' "$public"; listed "a list without the word"
  sed -i 's/^STATE_STORE_HOST$/& /' "$public"; listed "a list with the word beside something else"
}
walls() {
  # The hardening and the ways out, of every container with keys.
  new deploy; deploy
  hard=0; while read -r line; do for want in '--user' '--cap-drop ALL' '--security-opt no-new-privileges' '--read-only' '--log-driver none'; do [[ "$line" == *"$want"* ]] || hard=1; done; done < <(grep -E '^(run|create) ' "$FAKE/calls")
  is "every container is hardened" "0 4" "$hard $(grep -cE '^(run|create) ' "$FAKE/calls")"
  is "Alchemy speaks in one stream" 2 "$(grep '^run ' "$FAKE/calls" | grep -cF 'exec\ \"\$@\"\ 2\>\&1')"
  is "the keys go into Alchemy's alone" "0 2" "$(grep '^create ' "$FAKE/calls" | grep -c AXIOM_TOKEN) $(grep '^run ' "$FAKE/calls" | grep -c -- '-e AXIOM_TOKEN ')"
  is "Alchemy's has the inner network alone" "ship-relay-net" "$(grep '^run ' "$FAKE/calls" | grep -oE -- '--network [^ ]+' | sort -u | cut -d' ' -f2)"
  is "that network has no way out" "network create --internal -o com.docker.network.bridge.gateway_mode_ipv4=isolated ship-relay-net" "$(grep '^network create' "$FAKE/calls" | sed 's/ $//')"
  net() { new deploy; echo "$2" > "$FAKE/${3:-net}"; deploy; deploys "$1" deploy "failed: network" false 0; }
  net "a network that is there already and open" "false isolated"
  net "a network that is there already, with this machine on it" "true "
  net "a Docker too old to leave this machine out" 27.5.1 version
  new plan; : > "$FAKE/no-image"; s begin && s image; is "the time limit of the image" "1200 docker build" "$(limits)"
}
words() {
  # A tool that fails has words of its own, and with them what it was reading. Each public line must be one of ours.
  local line odd redact="$tmp/repo/fork/relay/redact.mjs"
  { printf '%s\n' "the request is in order" "the image is there" "the relay's packages are installed, and the source is unchanged" \
    "the tree is packed" "the relay's tests passed" "the tree is the one that was prepared" "done" "the log is encrypted" "::error::no result"
    node "$tmp/repo/fork/relay/result.mjs" outcomes | sed 's/^/::error::/'; } > "$tmp/ours"
  public() {
    odd=""
    while IFS= read -r line; do
      if [[ "$line" == "{"* ]]; then echo "$line" > "$tmp/one.json"; node "$tmp/repo/fork/relay/result.mjs" check "$tmp/one.json" 2> /dev/null || odd+="$line;"
      else grep -qxF -- "$line" "$tmp/ours" || odd+="$line;"; fi
    done < "$tmp/said"
    is "$1: only our words are public" "" "$odd"
  }
  : > "$tmp/said"; new plan; prepared; s test; new deploy; deploy; public "a good run"
  # A filter that dies of one word, and says so as Node does.
  cp "$redact" "$tmp/kept.mjs"
  { cat "$tmp/kept.mjs"; echo 'process.stdin.on("data", (text) => { if (text.includes("CRASH")) throw new Error(text); });'; } > "$redact"
  dies() { : > "$tmp/said"; new deploy; echo "$(declare -f t); $3" > "$FAKE/$2"; deploy; deploys "$1" deploy "failed: logging" "$4" "$5"; public "$1"; }
  dies "the filter dies in the plan" plan "echo CRASH; $plan_update" false 0
  dies "the filter dies in the deploy" deploy "echo CRASH; $done_update" null 1
  dies "the filter dies in the log of the ways out" proxy "sleep 1; echo CRASH" true 1
  dies "the filter dies in what differs" plan "echo x > infra/relay/src/CRASH; $plan_update" false 0
  cp "$tmp/kept.mjs" "$redact"
  local log before
  for log in plan deploy; do
    before="ln -s /dev/full \"\$RT/ship-relay/logs/$log.log\""
    : > "$tmp/said"; new deploy; deploy; public "no room for the log of $log"
    is "no room for the log of '$log'" "failed: logging $([[ "$log" == plan ]] && echo false || echo null)" "$(outcome) $(field .changed)"
  done
  before='ln -sf /dev/full "$RT/ship-relay/note"'
  : > "$tmp/said"; new deploy; deploy; deploys "no room for a note" deploy "failed: image" false 0; public "no room for a note"
  before=""; : > "$tmp/said"; new deploy; s "begin settings" "${have[@]}" "${vars[@]}"; head -c 300 "$tmp/tree.zst" > "$RT/ship-relay/tar/relay-tree.tar.zst"
  s unpack TREE_SHA256="$(head -c 300 "$tmp/tree.zst" | sha256sum | cut -d' ' -f1)"; s result; s seal
  is "a broken archive" "failed: tree" "$(outcome)"; public "a broken archive"
  opened | grep -q 'zstd:\|tar:'; is "what the tools said of it is in the encrypted log" 0 $?
}
stops() {
  # cancelled <case> <container> <what it does> <file> <text in it>: a deploy that is cancelled once the text is there.
  local took left session
  cancelled() {
    new deploy; [[ -z "${prepare:-}" ]] || eval "$prepare"; echo "$(declare -f t); $3" > "$FAKE/$2"
    s "begin settings" "${have[@]}" "${vars[@]}"; cp "$tmp/tree.zst" "$RT/ship-relay/tar/relay-tree.tar.zst"; s unpack TREE_SHA256="$sha"; s image
    sed -n '/- name: Alchemy/,/env:/s/^ *run: //p' "$tmp/repo/fork/relay/ship-relay.yml" > "$tmp/step"
    read -r took session < <(cd "$tmp/repo" && env -i PATH="$tmp/bin:$PATH" HOME="$tmp" FAKE="$FAKE" RUNNER_TEMP="$RT" "${now[@]}" "${keys[@]}" "${vars[@]}" node "$tmp/github.mjs" "$tmp/step" "$tmp/said" "$FAKE/$4" "$5")
    left="$([[ -f "$FAKE/up" ]] && echo a container)"; rm -f "$FAKE/hang"; s result; s seal
    # Whatever goes on by itself gets the time to do so.
    for _ in {1..60}; do pgrep -s "$session" > /dev/null || [[ -f "$FAKE/up" ]] || break; sleep 0.2; done
  }
  # It would end by itself only after all that GitHub gives it.
  cancelled plan plan "echo x > \"\$FAKE/begun\"; sleep 11; $plan_update" begun x
  deploys "a run that is cancelled in its plan" deploy "failed: interrupted" false 0
  cancelled deploy deploy "echo x > \"\$FAKE/begun\"; sleep 9; $done_update" begun x
  deploys "a run that is cancelled in its deploy" deploy "failed: interrupted" null 1
  is "it leaves no container" "" "$left"
  # Docker is a second from starting it, and the word takes two to be written.
  prepare=': > "$FAKE/slow"; : > "$FAKE/slow-note"'; cancelled slow deploy "echo x > \"\$FAKE/begun\"; sleep 3" calls " deploy --stage prod"; sleep 1.5
  is "a container that was about to start does not" "no" "$([[ -f "$FAKE/begun" ]] && echo yes || echo no)"
  prepare=': > "$FAKE/hang"'; cancelled hang plan "echo x > \"\$FAKE/begun\"; sleep 9" begun x
  is "a Docker that hangs does not keep it" "failed: interrupted yes" "$(outcome) $((( took <= 7 )) && echo yes || echo "after $took s")"
  prepare=""
  new deploy; deploy
  is "nothing is cleared any more once done is written" "done, before the result" "$(grep '^done' "$FAKE/removed")"
  is "the containers go before the result is there" "0" "$(grep -c 'after the result' "$FAKE/removed")"
  # A step that was killed outright has ended nothing.
  new deploy; s "begin settings" "${have[@]}" "${vars[@]}"; setsid sleep 9 & echo $! > "$FAKE/up"; disown; s result
  is "a container left behind is gone before the result" "no" "$([[ -f "$FAKE/up" ]] && echo yes || echo no)"
}
results() {
  # A result that says too much, or what cannot be, is none.
  new plan; deploy; is "a result to change" done "$(outcome)"; [[ "$(outcome)" == done ]] || cat "$tmp/said"
  for wrong in '.extra = 1' '.plan.more = 1' '.outcome = "fine"' '.outcome = "failed: AXIOM"' '.changed = null' '.v = 2' '.image = "x"' '.install_s = 1.5' '.started = "now"' 'del(.plan)' '.records = []' '.mode = "deploy" | .plan.delete = 1'; do
    jq -c "$wrong" "$RT/ship-relay/result.json" > "$tmp/wrong.json"; node "$tmp/repo/fork/relay/result.mjs" check "$tmp/wrong.json" 2> /dev/null; is "no result: $wrong" 1 $?
  done
  node "$tmp/repo/fork/relay/result.mjs" check "$RT/ship-relay/result.json"; is "a result" 0 $?
}
roads() {
  # The two ways out as they are, with made-up answers for names and a far end on this machine. Each line: what the one
  # who asks hears, and where the connection went.
  local road="$tmp/repo/fork/relay" got
  got="$(node "$tmp/roads.mjs" "$road" proxy api.axiom.co:443 example.com:443 x.api.axiom.co:443 api.axiom.co:5432 other.pg.psdb.cloud:443 other.pg.psdb.cloud:5432 api.cloudflare.com:443 api.planetscale.com:443 GET)"
  line() { sed -n "$1p" <<< "$got"; }
  is "a listed address" "200 to 203.0.113.7:443" "$(line 1)"
  is "another address" "403 403" "$(line 2) $(line 3)"
  is "a listed address on another port" "403" "$(line 4)"
  is "another database" "403 403" "$(line 5) $(line 6)"
  is "a listed address that leads inside" "403 403" "$(line 7) $(line 8)"
  is "a request that is no tunnel" "403" "$(line 9)"
  is "the database" "open to 203.0.113.9:5432" "$(node "$tmp/roads.mjs" "$road" made-up.pg.psdb.cloud)"
  is "a database that leads inside" "closed" "$(node "$tmp/roads.mjs" "$road" inside.pg.psdb.cloud)"
  is "a database somewhere else" "ends with 2" "$(node "$tmp/roads.mjs" "$road" psdb.cloud.example.com)"
}
groups=(flow packing roads request plans deploys_all leaks_all results words walls hosts stops)
checks() { # <group>...
  failed="" fail=0; : > "$tmp/said"
  local group
  for group; do "$group"; done
}
mode=${1:-all}
packed
case "$mode" in
  all) checks "${groups[@]}" ;;
  checks) shift; named=(); for one; do [[ "$one" != deploys && "$one" != leaks ]] || one+=_all; named+=("$one"); done; (($#)) || named=("${groups[@]}"); checks "${named[@]}" ;;
  breaks) [[ "${2:-}" =~ ^[1-9][0-9]*/[1-9][0-9]*$ ]] || { echo "usage: steps-test.sh breaks <i>/<n>"; exit 2; } ;;
  *) echo "usage: steps-test.sh [checks [<group>...] | breaks <i>/<n>]"; exit 2 ;;
esac
[[ "$fail" == 0 ]] || exit 1

[[ "$mode" != checks ]] || exit 0

# --- one guard out at a time ----------------------------------------------------------------------------------------------
only=yes
# The group whose text holds the name of a check, without what a loop puts at its end.
group_of() {
  local group
  set -- "${1% in deploy}"; set -- "${1% in prepare}"; set -- "${1%% \'*}"
  for group in "${groups[@]}"; do [[ "$(declare -f "$group")" != *"${1%%:*}"* ]] || { echo "$group"; return; }; done
}
breaks=() # <file>|<what goes>|<what comes>|<the check that must notice>, each of one line or more
b() { breaks+=("$1"$'\x1f'"$2"$'\x1f'"$3"$'\x1f'"$4"); }
b steps.sh '[[ "$GITHUB_RUN_ATTEMPT" == 1 ]] ||' 'true ||' "a second attempt"
b steps.sh '((age <= 4200' '[[ "${1:-}" == settings ]] || ((age <= 4200' "asked too long ago in deploy"
b steps.sh '((age <= 4200' '[[ "${1:-}" != settings ]] || ((age <= 4200' "asked too long ago in prepare"
b steps.sh 'age <= 4200' 'age <= 4201' "asked too long ago in deploy"
b steps.sh 'age <= 4200' 'age < 4200' "asked 70 minutes ago in deploy"
b steps.sh '&& age >= -300' '' "asked too far ahead in deploy"
b steps.sh '&& "$ASKED" =~ ^[0-9]{1,12}$' '' "asked at '-5' in deploy"
b steps.sh '"$(stat -c %s "$list")" -lt 999000' '1 -lt 2' "a list that is too long"
b steps.sh '&& "$tip" == "$COMMIT" &&' '&&' "a master that went on"
b steps.sh '"$GITHUB_SHA" == "$COMMIT"' '-n "$COMMIT"' "another commit than GitHub's"
b steps.sh '"$GITHUB_REF" == refs/heads/master' '-n "$GITHUB_REF"' "another branch"
b steps.sh '[[ "${!have:-}" == true ]] ||' 'true ||' "a missing secret"
b steps.sh '[[ -n "${!name:-}" ]] ||' 'true ||' "an empty variable"
b steps.sh 'encrypt <<< try > /dev/null ||' 'true ||' "no certificate for the log"
b steps.sh '[[ "$(sha256sum "$tar" | cut -d'"' '"' -f1)" == "$TREE_SHA256" ]] ||' 'true ||' "a tree with another hash"
b steps.sh 'compared "$logs/install-tree.log" ||' 'true ||' "an install that does: echo new > planted"
b steps.sh 'diff <(rights "$pristine" "${prune[@]}") <(rights "$src" "${prune[@]}")' 'true' "an install that does: chmod 755 infra/relay/src/a"
b steps.sh '[[ "$(readlink -- "$link")" != /* && "$(realpath -m -- "$link")" == "$src"/* ]] ||' 'true ||' "a link out of the tree"
b steps.sh "jq -e '.plan.delete == 0 and .plan.replace == 0'" "jq -e '.plan.delete == 0'" "a replacement"
b steps.sh "jq -e '.plan.delete == 0 and .plan.replace == 0'" "jq -e '.plan.replace == 0'" "a deletion"
b steps.sh 'compared "$logs/plan-tree.log" .alchemy ||' 'true ||' "a plan that writes migrations again"
b steps.sh '((rc == 0 || rc == 3)) || stop' 'true' "7 failed and an exit of 0"
b steps.sh '((rc == 0)) || stop "failed: deploy went by another plan"' 'true' "a deploy by another plan"
b steps.sh 'compared "$logs/deploy-tree.log" .alchemy ||' 'true ||' "a deploy that changes the tree"
b steps.sh 'rm -f -- "$notes/changed" ||' 'true ||' "a deploy that ends with 1"
b steps.sh 'filter=(node "$here/redact.mjs" "${keys[@]}")' 'filter=(cat)' "a planted key gets out nowhere"
b steps.sh '--cap-drop ALL' '' "every container is hardened"
b steps.sh '--read-only' '' "every container is hardened"
b steps.sh 'network create --internal' 'network create' "that network has no way out"
b steps.sh '[[ "$name" == APNS_PRIVATE_KEY ||' 'echo "${!name}"; [[ "$name" == APNS_PRIVATE_KEY ||' "a wrong key is not quoted"
b steps.sh 'cut -d'"' '"' -f1)" "install_s' 'cut -c1-9)" "install_s' "the hash it hands on"
b steps.sh '"${filter[@]}" < "$lines"' 'cat "$lines"' "a list with a key in it"
b steps.sh '! -L "$list"' '-n "$list"' "a list that is a link"
b steps.sh "jq -ce 'arrays | .[]' \"\$list\" >" 'cat "$list" >' "a list with an escaped key in it"
b redact.mjs 'hide(line, name);' ';' "a planted key gets out nowhere"
b redact.mjs 'secrets.push([encoded, key]);' '' "a planted key gets out nowhere"
b proxy.mjs 'if (!allowed.has(host)) return' 'if (false) return' "another address"
b proxy.mjs 'if (!allowed.has(host)) return' 'if (!allowed.has(host.slice(-12))) return' "another address"
b proxy.mjs 'if (port !== 443) return' 'if (false) return' "a listed address on another port"
b proxy.mjs '!addresses.every((a) => isPublic(a.address))' 'false' "a listed address that leads inside"
b proxy.mjs 'if (a === 169 && b === 254) return false;' '' "a listed address that leads inside"
b pg-forward.mjs '!addresses.every((a) => isPublic(a.address))' 'false' "a database that leads inside"
b pg-forward.mjs '\.psdb\.cloud$/' '/' "a database somewhere else"
b plan.mjs 'counts.delete + counts.orphaned + removed' 'counts.delete + counts.orphaned' "a binding taken away"
b plan.mjs 'counts.delete + counts.orphaned + removed' 'counts.delete + removed' "a record let go"
b plan.mjs 'if (counts[name] !== seen[name])' 'if (false)' "a plan cut off"
b plan.mjs 'if (verb === "drop") removed += 1;' '' "a task dropped"
b plan.mjs 'if (at.length !== 1)' 'if (at.length === 0)' "a deploy with two ends"
b plan.mjs 'level === "ERROR" || level === "FATAL" || said.startsWith("Failed: ")' 'said.startsWith("Failed: ")' "an error beside Done"
b result.mjs 'Object.keys(value).length === Object.keys(fields).length &&' '' "no result: .extra = 1"
b result.mjs 'if (value.changed === null || value.image === null || value.alchemy_s === null) return false;' '' "no result: .changed = null"
b result.mjs 'value.plan.delete === 0 && value.plan.replace === 0' 'true' 'no result: .mode = "deploy" | .plan.delete = 1'
b steps.sh 'for job in $(jobs -pr); do kill -KILL -- "-$job"; done' '' "a container that was about to start does not"
kills='  for job in $(jobs -pr); do kill -KILL -- "-$job"; done' word='  put outcome "failed: interrupted"'
b steps.sh " 'STATE_STORE_HOST ^alchemy-state-store" " 'STATE_STORE_HOST ." "a wrong name for the state store: 'other.made-up-0.workers.dev'"
b steps.sh 'line="$STATE_STORE_HOST"' 'true' "the proxy gets the state store's name, and the same other hosts"
b steps.sh '|| "$name" == STATE_STORE_HOST ]]' ']]' "its name goes into no container and no command line"
b steps.sh '"$(grep -o STATE_STORE_HOST "$public" | wc -l)" == 1' '-n 1' "a list with the word twice"
b steps.sh '! grep -q STATE_STORE_HOST "$1"' 'true' "a list with the word beside something else"
b steps.sh 'ways_out "$work/hosts-deploy.txt"' 'ways_out "$here/hosts-deploy.txt"' "the proxy gets the state store's name, and the same other hosts"
b steps.sh "$kills"$'\n'"$word" "$word"$'\n'"$kills" "a container that was about to start does not"
b steps.sh 'return 1; done
  trap - EXIT' 'return 1; done' "nothing is cleared any more once done is written"
clears='  quiet timeout -k 5 60 docker rm -f "${containers[@]}"
  local rc=0' writes='  node "$here/result.mjs" write "$notes" "$work/result.json" || rc=$?'
b steps.sh "$clears"$'\n'"$writes" "$writes"$'\n'"$clears" "the containers go before the result is there"
b steps.sh '2>&1 < /dev/null)" || failing "$1" "$said"' '2>&1 < /dev/null)"' "the log says why there is no network"
b steps.sh '| filtered "$logs/network.log"' '> "$logs/network.log"' "a key in Docker's words gets out nowhere"
b steps.sh 'quiet timeout -k 1 5 docker rm' 'true docker rm' "it leaves no container"
b steps.sh 'timeout -k 1 5' 'timeout -k 1 50' "a Docker that hangs does not keep it"
b steps.sh 'trap on_signal INT TERM HUP' 'true' "a run that is cancelled in its deploy"
b steps.sh 'waited launch' 'launch' "a run that is cancelled in its plan"
b steps.sh 'result() {' 'result() { quiet() { :; }' "a container left behind is gone before the result"
b ship-relay.yml 'exec bash fork/relay/steps.sh alchemy' 'bash fork/relay/steps.sh alchemy' "a run that is cancelled in its plan"
b ship-relay.yml 'exec bash fork/relay/steps.sh alchemy' 'bash fork/relay/steps.sh alchemy' "every step of ours is the shell that hears the signals"
b ship-relay.yml '    environment: ship-relay' '    # none' "the keys come from the environment"
b ship-relay.yml 'cache-mode: none' 'cache-mode: read' "no cache"
b ship-relay.yml '  contents: read' '  contents: write' "it may read and nothing else"
b ship-relay.yml '  contents: read' '  contents: read
  id-token: write' "it may read and nothing else"
b ship-relay.yml 'cancel-in-progress: false' 'cancel-in-progress: true' "no run ends another"
b ship-relay.yml 'if: always()' 'if: success()' "the result and the log come always"
b steps.sh '-o "$mode=isolated"' '' "that network has no way out"
b steps.sh '((BASH_REMATCH[1] >= 28))' 'true' "a Docker too old to leave this machine out"
b steps.sh '"{{.Internal}} {{index .Options \"$mode\"}}" "$net")" == "true isolated"' '"x" "$net")" != "true "' "a network that is there already and open"
b steps.sh '"{{.Internal}} {{index .Options \"$mode\"}}" "$net")" == "true isolated"' '"x" "$net")" == "true "*' "a network that is there already, with this machine on it"
b steps.sh 'alchemy_run plan 900' 'alchemy_run plan 9000' "the time limits of a deploy"
b steps.sh 'alchemy_run deploy 1800' 'alchemy_run deploy 18000' "the time limits of a deploy"
b steps.sh 'alchemy_run state-list 600' 'alchemy_run state-list 6000' "the time limit of a list"
b steps.sh 'install.log" 1200' 'install.log" 12000' "the time limits of an install"
b steps.sh '-k 30 1200 docker build' '-k 30 12000 docker build' "the time limit of the image"
b steps.sh 'timeout --foreground -k 30 "$2" docker run' 'docker run' "a plan out of time"
b steps.sh '124) stop "failed: $name timeout" ;;' '' "a deploy out of time"
b steps.sh '((both[1] == 0)) || return 250' '' "the filter dies in the plan"
b steps.sh '250) stop "failed: logging" ;;' '' "the filter dies in the deploy"
b steps.sh '((both[1] == 0)) || stop "failed: logging"' '' "the filter dies in what differs"
b steps.sh 'wait "$one" || return 1' 'true' "the filter dies in the log of the ways out"
b steps.sh 'same_tree "${@:2}" 2>&1 | filtered "$1"' 'same_tree "${@:2}" 2>&1 | cat > "$1"' "a key in a file's name gets out nowhere"
b steps.sh 'exec 2> /dev/null' '' "the filter dies in the plan: only our words are public"
b steps.sh 'put "$@" || stop' 'put "$@"' "no room for a note"
b plan.mjs '|| !sameRows(deploy.rows, plan.rows)' '' "a deploy of another resource"
b plan.mjs 'length < 0 || last < start + length' 'length < 0' "a last word before the plan"
b plan.mjs 'one.toSorted()' 'one' "a deploy with its rows in another order"
b plan.mjs 'if (!found.isFile())' 'if (false)' "a log that is no plain file"
b plan.mjs 'if (found.size > mostBytes)' 'if (false)' "a log over 20 MB"
b result.mjs 'result.outcome = `failed: ${result.mode}`' 'result.outcome = "done"' "a record of another form"
part=${2:-1/1}; i=-1
missed=0
for one in "${breaks[@]}"; do
  i=$((i + 1)); ((i % ${part#*/} == ${part%/*} - 1)) || continue
  IFS=$'\x1f' read -r -d '' file from to check <<< "$one"; check="${check%$'\n'}"
  cp "$here"/*.{sh,mjs,txt} "$flow" "$tmp/repo/fork/relay/"
  FROM="$from" TO="$to" node -e 'const fs = require("node:fs"), f = process.argv[1], s = fs.readFileSync(f, "utf8");
    const n = s.replace(process.env.FROM, () => process.env.TO); if (n === s) process.exit(1); fs.writeFileSync(f, n);' "$tmp/repo/fork/relay/$file" ||
    { echo "FAIL the break is out of date: $file: $from"; missed=1; continue; }
  git -C "$tmp/repo" update-index -q --refresh
  group="$(group_of "$check")"; [[ -n "$group" ]] || { echo "FAIL no check is called \"$check\""; missed=1; continue; }
  checks "$group" > /dev/null 2>&1
  if [[ "$failed" == *"[$check]"* ]]; then echo "ok   noticed: $file without: ${from:0:70}"; else echo "FAIL not noticed by \"$check\": $file without: $from (failed: ${failed:-none})"; missed=1; fi
done
exit "$missed"
