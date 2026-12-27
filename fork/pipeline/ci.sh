#!/usr/bin/env bash
# What .github/workflows/fork-ci.yml runs, on GitHub's ubuntu-24.04 machines: after a push to master on
# what was pushed, and started by hand with a commit of upstream's (UPSTREAM) on our fork/ put onto that
# commit, as the next sync will do it. Such an early run says what the next sync will meet.
#
#   fork/pipeline/ci.sh setup <part>   the tools and packages that part needs
#   fork/pipeline/ci.sh <part>         check | test | web <i>/<n> | server <i>/<n>
#
# Upstream's code and its packages' install scripts run here with an open network. So a job holds
# nothing worth taking: no secret, a token that can only read this public repository and is not left in
# the checkout, and no cache is written or read. It judges what was pushed and publishes nothing.
# The parts share no machine and need nothing of each other. Every step of a part runs, also after one
# that failed, so that one run names everything that is wrong.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
export VP_GIT_HOOKS=0
die() { echo "ci.sh: $*" >&2; exit 1; }

failed=()
# step <name> <command...>
step() {
  local name=$1 rc start=$SECONDS
  shift
  echo "::group::$name"
  "$@" < /dev/null
  rc=$?
  echo "::endgroup::"
  echo "$name: exit $rc after $((SECONDS - start)) s"
  ((rc == 0)) || { failed+=("$name"); echo "::error::$name failed (exit $rc)"; }
  return "$rc"
}

# The upstream commit of an early run. It must be one of upstream's main: GitHub hands out any commit of
# any fork or pull request under this address. A run started again some days later may find it too old.
early_fetch() {
  [[ "$UPSTREAM" =~ ^[0-9a-f]{40}$ ]] || { echo "UPSTREAM is not the full id of a commit"; return 1; }
  git fetch --quiet --no-tags --depth 100 https://github.com/pingdotgg/t3code.git +refs/heads/main:refs/early/main || return 1
  git merge-base --is-ancestor "$UPSTREAM" refs/early/main 2> /dev/null ||
    { echo "$UPSTREAM is not among the newest 100 commits of upstream's main"; return 1; }
  git update-ref refs/early/upstream "$UPSTREAM"
}
# fork/sync.sh as a sync runs it. Its last reason is said as an error of its own, so that the run's page
# and whoever asks GitHub about it have the name of the patch or the file.
early_build() {
  local log rc
  log="$(mktemp)" || return 1
  UPSTREAM_URL=. UPSTREAM_REF=refs/early/upstream GIT_AUTHOR_NAME=early GIT_AUTHOR_EMAIL=early@example.invalid \
    GIT_COMMITTER_NAME=early GIT_COMMITTER_EMAIL=early@example.invalid bash fork/sync.sh 2>&1 | tee "$log"
  rc=${PIPESTATUS[0]}
  ((rc == 0)) || awk '/^fork\/(patches\.sh|apply\.ts): / { why = $0; more = /:$/; next }
    more { sub(/^[ -]+/, ""); why = why " " $0; more = 0 }
    END { if (why != "") print "::error::" why }' "$log"
  return "$rc"
}
# The versions a commit names, as in linux.Dockerfile: the exact Node (a build refuses any other),
# and the pnpm that vite-plus takes from PATH.
tools() {
  local at=$1 node vp pnpm name dir="$HOME/ci-tools"
  local form='^[0-9]+\.[0-9]+\.[0-9]+$'
  node="$(git show "$at:package.json" | jq -r '.engines.node')"
  pnpm="$(git show "$at:package.json" | jq -r '.packageManager | ltrimstr("pnpm@")')"
  vp="$(git show "$at:pnpm-workspace.yaml" | sed -nE 's/^  vite-plus: ([0-9][^ ]*)$/\1/p')"
  [[ "$node" =~ $form && "$pnpm" =~ $form && "$vp" =~ $form ]] ||
    { echo "cannot read the versions: node '$node', pnpm '$pnpm', vite-plus '$vp'"; return 1; }
  if [[ "$(node --version)" != "v$node" || "$(pnpm --version 2> /dev/null)" != "$pnpm" ]] || ! command -v vp > /dev/null; then
    name="node-v$node-linux-x64.tar.xz"
    mkdir -p "$dir" &&
      curl -fsSL --retry 3 -o "$dir/$name" "https://nodejs.org/dist/v$node/$name" &&
      curl -fsSL --retry 3 -o "$dir/sums" "https://nodejs.org/dist/v$node/SHASUMS256.txt" &&
      (cd "$dir" && grep " $name\$" sums | sha256sum -c -) &&
      tar -xJf "$dir/$name" -C "$dir" --no-same-owner --strip-components=1 || return 1
    export PATH="$dir/bin:$PATH"
    npm install --global "vite-plus@$vp" "pnpm@$pnpm" || return 1
    [[ -z "${GITHUB_PATH:-}" ]] || echo "$dir/bin" >> "$GITHUB_PATH"
  fi
  echo "node $(node --version), pnpm $(pnpm --version)" && vp --version
}
chromium() {
  local browser
  node apps/web/node_modules/playwright/cli.js install --only-shell chromium || return 1
  browser="$(find "$HOME/.cache/ms-playwright" -name chrome-headless-shell -type f -print -quit)"
  [[ -n "$browser" ]] || { echo "no browser was installed"; return 1; }
  ! ldd "$browser" | grep '=> not found' || node apps/web/node_modules/playwright/cli.js install-deps chromium
}
# The desktop tests compile a helper against it.
libsecret() {
  dpkg -s libsecret-1-dev > /dev/null 2>&1 ||
    { sudo apt-get update && sudo apt-get install -y --no-install-recommends libsecret-1-dev pkg-config; }
}
setup() {
  if [[ -n "${UPSTREAM:-}" ]]; then
    # The order of a sync: its formatter needs packages before it has the new ones, and the tools are the new ones' throughout.
    step "upstream's commit" early_fetch && step tools tools refs/early/upstream && step "the packages before" vp i &&
      step "our changes on upstream's commit" early_build || return
  else
    step tools tools HEAD || return
  fi
  step install vp i || return
  case "$1" in
    test) step libsecret libsecret ;;
    *) step chromium chromium ;;
  esac
}

# The packed server starts in an empty home and says who it is. A circle of imports passes every other check.
server_starts() {
  local home pid i up=1 at="http://127.0.0.1:38196/.well-known/t3/environment"
  (cd apps/server && timeout -k 5 120 vp pack) || return 1
  home="$(mktemp -d)" || return 1
  HOME="$home" timeout -k 5 90 node apps/server/dist/bin.mjs serve --port 38196 > "$home/log" 2>&1 &
  pid=$!
  for ((i = 0; i < 60; i++)); do
    kill -0 "$pid" 2> /dev/null || break
    curl -fsS -m 2 "$at" 2> /dev/null | grep '"environmentId"' > /dev/null && { up=0; break; }
    sleep 1
  done
  kill "$pid" 2> /dev/null
  wait "$pid" 2> /dev/null
  # This log is public: the server's words without its pairing link.
  ((up == 0)) || { echo "no answer from the server; its words:"; grep -viE 'token|pair|▀|▄|█' "$home/log" | tail -n 30; }
  rm -rf "$home" apps/server/dist
  return "$up"
}
# Upstream's own fast checks, on everything that differs from the upstream commit this build stands on.
changed() {
  local upstream
  upstream="$(git log -1 --format='%(trailers:key=Upstream-Commit,valueonly)' | head -n 1)"
  [[ "$upstream" =~ ^[0-9a-f]{40}$ ]] || { echo "the newest commit names no Upstream-Commit"; return 1; }
  git merge-base --is-ancestor "$upstream" HEAD ||
    { echo "$upstream is not among the commits fetched: raise fetch-depth in fork-ci.yml"; return 1; }
  vp run check:changed "$upstream"
}
# A sync refuses a generated file that upstream's formatter changed after fork/apply.ts wrote it.
generated() {
  local dir commit rc
  commit="$(git log -1 --format=%H --grep='^Overlay-Tree: ')" && dir="$(mktemp -d)" || return 1
  git worktree add --quiet --detach "$dir/t" "$commit^" && (cd "$dir/t" && node fork/apply.ts) &&
    git -C "$dir/t" add -A && git --no-pager -C "$dir/t" diff --cached --exit-code "$commit"
  rc=$?
  git worktree remove --force "$dir/t"
  return "$rc"
}
# What every release build does, up to its finished files: the version, our hosts and settings, the desktop
# app's and the server's programs, the web app. They go through the build that puts our names in, which no
# test and no check above does.
release_begins() { bash fork/pipeline/version-test.sh && bash -c 'source fork/pipeline/version.sh "" && echo "$version"'; }
release_programs() {
  bash -c 'source fork/pipeline/version.sh "$(cat fork-out/VERSION)" &&
    node scripts/update-release-package-versions.ts "$version" && vp run build:desktop:bundle'
}
check() {
  step "the server starts" server_starts
  step "fork/: lint and types" vp exec effect-tsgo vp check --no-fmt fork
  step "fork/: icons" bash fork/brand/icons-test.sh
  step "fork/: names" node --test fork/brand/sites-test.ts
  step "fork/: format" vp fmt --check fork
  # Of a published commit the sync has seen to it.
  ! git rev-parse --quiet --verify refs/early/upstream > /dev/null || step "fork/: generated files" generated
  step "check:changed" changed
  # Last, because it writes our hosts and settings into this checkout.
  if step "a release: its version" release_begins; then
    step "a release: the programs" release_programs
    step "a release: the web app" bash fork/pipeline/web-steps.sh "$(cat fork-out/VERSION)" "$(git rev-parse HEAD)" &&
      step "a release: upstream's names in the web app" node fork/brand/audit.ts web=fork-out/web
  fi
}

# The files upstream's CI hands to `node --test`. ci.yml is read as lines, so one form only: one line that
# mentions the command, with nothing after it but test files of that folder, by name or with a `*`, and no
# next line that goes on with it (indented deeper than the `run` key, or with a tab). Any other form fails
# here, instead of a shorter list.
release_checks() {
  local files
  files="$(awk '
    /node[[:space:]]+--test/ { mentions++; line = $0; next }
    mentions && after == "" && !/^[[:space:]]*(#.*)?$/ { after = $0 }
    END {
      name = "\\.github/scripts/[A-Za-z0-9._*-]+\\.test\\.[cm]?js"
      if (mentions != 1 || line !~ ("^ *(- +)?run: node --test " name "( +" name ")* *$")) exit 1
      match(after, /^[[:space:]]*/)
      lead = substr(after, 1, RLENGTH)
      if (lead ~ /\t/ || length(lead) > index(line, "run:") - 1) exit 1
      sub(/^.*run: node --test /, "", line)
      print line
    }' .github/workflows/ci.yml)" ||
    { echo "ci.yml has not one whole line 'run: node --test .github/scripts/...' that ends there"; return 1; }
  # A pattern that finds no file stops here: node would run nothing and end with 0.
  # shellcheck disable=SC2086 # split and filled in as in upstream's step; held to that form above
  (shopt -s failglob && node --test $files)
}
tests() {
  step "Electron" vp run --filter @t3tools/desktop ensure:electron
  step "preview artifact" python3 -B .github/scripts/stage-preview-bundle.test.py
  step "release checks" release_checks
  # Two suites at a time: with four, the machine is busy enough for tests to run into their time limits.
  step "all packages but web and server" vp run --no-cache --parallel --concurrency-limit 2 \
    --filter '!t3' --filter '!@t3tools/monorepo' --filter '!@t3tools/web' test
}
web() { step "web $1" vp run --filter @t3tools/web test --shard "$1"; }
# One process per test file, four at a time. The two that measure run without the cache of results.
server() {
  local dir name name_setting_prefix=""
  # shellcheck source=fork/pipeline/names.sh
  source fork/pipeline/names.sh
  dir="$(mktemp -d)" || exit 1
  for name in TRANSFER_BUDGET_REPORT TRANSFER_BUDGET_RESULT TRANSFER_BUDGET_SCENARIOS WIRE_BENCHMARK_REPORT WIRE_BENCHMARK_RESULT; do
    export "$name_setting_prefix${name}_PATH=$dir/$name"
  done
  step "server $1" node scripts/test-cached.ts --shard "$1" --concurrency 4 \
    --uncached apps/server/benchmarks/transferBudgetV2.integration.test.ts \
    --uncached apps/server/benchmarks/wireTransferBenchmark.integration.test.ts apps/server
}

part="${1:-}" shard="${2:-}"
if [[ "$part" == setup ]]; then
  [[ "$shard" =~ ^(check|test|web|server)$ ]] || die "setup for which part?"
  setup "$shard"
else
  [[ "$part" == check || "$part" == test || ("$part" =~ ^(web|server)$ && "$shard" =~ ^[1-9]/[1-9]$) ]] ||
    die "usage: ci.sh setup <part> | check | test | web <i>/<n> | server <i>/<n>"
  # The project's own vp, as upstream's test tasks expect it.
  [[ "$part" == check ]] || export PATH="$PWD/node_modules/.bin:$PATH"
  case "$part" in
    check) check ;;
    test) tests ;;
    *) "$part" "$shard" ;;
  esac
fi
((${#failed[@]} == 0)) || die "failed: $(printf '%s; ' "${failed[@]}")"
