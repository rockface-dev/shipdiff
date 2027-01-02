#!/usr/bin/env bash
# What .github/workflows/fork-ci.yml runs, on GitHub's ubuntu-24.04 machines: after a push to master on
# what was pushed, and started by hand with a commit of upstream's (UPSTREAM) on our fork/ put onto that
# commit, as the next sync will do it. Such an early run says what the next sync will meet.
#
#   fork/pipeline/ci.sh setup <part>   the tools and packages that part needs
#   fork/pipeline/ci.sh <part>         check | build | phone | test | web <i>/<n> | server <i>/<n>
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
# with_reason <command...>: runs it, and when it fails says the last reason one of our scripts gave as an
# error of its own, so that the run's page and whoever asks GitHub about it have the name of the patch or
# the file.
with_reason() {
  local log rc
  log="$(mktemp)" || return 1
  "$@" 2>&1 | tee "$log"
  rc=${PIPESTATUS[0]}
  ((rc == 0)) || awk '/^(fork\/(patches\.sh|apply\.ts|phone\.ts)|phone-steps\.sh): / { why = $0; more = /:$/; next }
    more { sub(/^[ -]+/, ""); why = why " " $0; more = 0 }
    END { if (why != "") print "::error::" why }' "$log"
  return "$rc"
}
# fork/sync.sh as a sync runs it.
early_build() {
  UPSTREAM_URL=. UPSTREAM_REF=refs/early/upstream GIT_AUTHOR_NAME=early GIT_AUTHOR_EMAIL=early@example.invalid \
    GIT_COMMITTER_NAME=early GIT_COMMITTER_EMAIL=early@example.invalid with_reason bash fork/sync.sh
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
    # Of the commit's own lockfile. Rust is the one GitHub's machine brings: nothing built here is published.
    git show "$at:pnpm-lock.yaml" > "$dir/pnpm-lock.yaml" &&
      node fork/pipeline/tools.cjs "$dir/pnpm-lock.yaml" "$pnpm" "$vp" "$dir/made" || return 1
    export PATH="$dir/made/bin:$PATH"
    [[ -z "${GITHUB_PATH:-}" ]] || printf '%s\n' "$dir/bin" "$dir/made/bin" >> "$GITHUB_PATH"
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
packages() {
  dpkg -s "$@" > /dev/null 2>&1 ||
    { sudo apt-get update && sudo apt-get install -y --no-install-recommends "$@"; }
}
setup() {
  if [[ -n "${UPSTREAM:-}" ]]; then
    # The order of a sync: its formatter needs packages before it has the new ones, and the tools are the new ones' throughout.
    step "upstream's commit" early_fetch && step tools tools refs/early/upstream && step "the packages before" vp i &&
      step "our changes on upstream's commit" early_build || return
  else
    step tools tools HEAD || return
  fi
  # phone-steps.sh installs what the iPhone app needs, and no more, by itself.
  [[ "$1" != phone ]] || return 0
  step install vp i || return
  case "$1" in
    # The desktop tests compile a helper against it.
    test) step libsecret packages libsecret-1-dev pkg-config ;;
    # What scripts/build-desktop-artifact.ts and build-cli-archive.ts ask for; GitHub's machine brings Rust.
    build) step "the build's libraries" packages libsecret-1-dev pkg-config imagemagick patchelf ;;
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
# What upstream's own Check step in ci.yml asks of the whole tree. Not check:changed: it also runs every test
# our changes reach, and the parts test, web and server run every test already. A sync asks it before its push.
whole_tree() {
  # The three parts of its `check` one by one: joined, the first fault hides the others.
  step "format of every file" vp fmt --check
  step "lint and types of every file" vp exec effect-tsgo vp check --no-fmt
  step "types of the marketing site" vp run --filter @t3tools/marketing typecheck
  step "unused code" vp run knip:check
  step "the texts' catalogs" vp run i18n:check
  step "HTML preview assets" vp run html-render:generate --check
  step "GitHub's GraphQL operations" vp run --filter @t3tools/source-control-github generate --check
  step "Expo's GraphQL operations" vp run --filter t3 generate --check
  step "Linear's GraphQL operations" vp run --filter @t3tools/issue-tracker-linear generate --check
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
check() {
  step "the server starts" server_starts
  step "fork/: lint and types" vp exec effect-tsgo vp check --no-fmt fork
  step "fork/: icons" bash fork/brand/icons-test.sh
  step "fork/: names" node --test fork/brand/sites-test.ts
  step "fork/: the page of our changes" node fork/changes.ts --check
  step "fork/: how that page is made" bash fork/changes-test.sh
  step "fork/: the privacy page" bash fork/privacy/page-test.sh
  step "fork/: the deploy of the relay" bash fork/relay/steps-test.sh checks
  step "fork/: format" vp fmt --check fork
  # Of a published commit the sync has seen to it.
  ! git rev-parse --quiet --verify refs/early/upstream > /dev/null || step "fork/: generated files" generated
  whole_tree
}

# A release for Linux x64, as upstream's release.yml and release-desktop.yml build it with our version and
# settings: the command line's archive, the desktop app and the web app. Then the finished files are read
# for upstream's names ("The audit" in fork/README.md). Nothing before a release reads them otherwise, and
# no test and no check goes through the build that puts our names in. Nothing built leaves this machine.
release_begins() { bash fork/pipeline/version-test.sh && bash fork/pipeline/pin-versions-test.sh && bash fork/pipeline/tools-test.sh && bash -c 'source fork/pipeline/version.sh "" && echo "$version"'; }
# release <command>: with the release's $version and settings. In a shell of its own: version.sh ends the
# shell that reads it when something is wrong, and a part goes on after a failed step.
release() (
  source fork/pipeline/version.sh "$(cat fork-out/VERSION)" || exit 1
  export "${name_setting_prefix}TELEMETRY_CHANNEL=dev" # what upstream's workflows set outside its own repository
  "$@"
)
# shellcheck disable=SC2154 # $version comes from version.sh
programs() { node scripts/update-release-package-versions.ts "$version" && vp run build:desktop:bundle; }
# By its exact name, as a release opens it: one that upstream renames is red here first.
archive() { echo "release-cli/$(jq -er .names.cliArchive fork/identity.json)-$(cat fork-out/VERSION)-linux-x64.tar.gz"; }
command_line() {
  local target=x86_64-unknown-linux-gnu brand=production monitor
  [[ "$version" =~ -nightly\.[0-9]{8}\.[0-9]+$ ]] && brand=nightly
  monitor="$(mktemp -d)" && mkdir "$monitor/linux-x64" &&
    cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target "$target" &&
    node scripts/apply-web-brand-assets.ts "$brand" apps/server/dist/client &&
    node apps/server/scripts/cli.ts build-exe --verbose &&
    cp "native/resource-monitor/target/$target/release/t3-resource-monitor" "$monitor/linux-x64/" &&
    fork/pipeline/pinned.sh node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$version" \
      --resource-monitor-dir "$monitor" --output-dir release-cli &&
    node scripts/smoke-cli-archive.ts --archive "$(archive)" --expect-version "$version"
}
desktop_app() {
  fork/pipeline/pinned.sh vp run dist:desktop:artifact --platform linux --target AppImage --arch x64 \
    --build-version "$version" --skip-build --verbose
}
# upstreams_names <cli|desktop|web>...: the audit of those, each opened as a user has it.
upstreams_names() {
  local dir rc part opened=()
  dir="$(mktemp -d)" || return 1
  for part; do
    case "$part" in
      cli) mkdir "$dir/cli" && tar -xzf "$(archive)" -C "$dir/cli" && opened+=(cli="$dir/cli") ;;
      desktop)
        cp release/*.AppImage "$dir/app" && chmod +x "$dir/app" && (cd "$dir" && ./app --appimage-extract > /dev/null) &&
          opened+=(desktop="$dir/squashfs-root")
        ;;
      web) opened+=(web=fork-out/web) ;;
    esac || return 1
  done
  node fork/brand/audit.ts --report "$dir/report.json" "${opened[@]}"
  rc=$?
  ((rc != 1)) || audit_error "$dir/report.json"
  rm -rf "$dir"
  return "$rc"
}
# What the audit found, said as errors of its own: each file with the name in it, one of a kind (the three
# builds hold much of the same code), eight at most. The code around a name is in the log alone.
audit_error() {
  jq -r 'def some: if length > 8 then .[:8] + ["and \(length - 8) more"] else . end;
    ([.unexpected[][]] | length) as $places
    | [.unexpected | to_entries[] | .key as $file | .value[] | split(" in \"")[0] | {file: $file, name: .}]
    | unique_by([(.file | split("/")[-1]), .name]) | map("\(.file): \(.name)") | some | join("; ")
    | select($places > 0) | "::error::fork/brand/audit.ts: \($places) place(s) that no line of the table expects: \(gsub("%"; "%25") | gsub("\u0000"; ""))"' "$1"
  jq -r 'select(.stale != []) | "::error::fork/brand/audit.ts: \(.stale | length) line(s) of the table that nothing matches any more: \(.stale[:8] | join(", "))"' "$1"
}
build() {
  local built=()
  step "a release: its version" release_begins || return
  # The desktop app holds the server's files as the command line's step leaves them.
  if step "a release: the programs" release programs && step "a release: the command line" release command_line; then
    built+=(cli)
    step "a release: the desktop app" release desktop_app && built+=(desktop)
  fi
  step "a release: the web app" bash fork/pipeline/web-steps.sh "$(cat fork-out/VERSION)" "$(git rev-parse HEAD)" && built+=(web)
  # One that failed is an error already; the others are read all the same.
  ((${#built[@]} == 0)) || step "a release: upstream's names" upstreams_names "${built[@]}"
}

# The iPhone app as far as Linux makes it (fork/README.md, "The phone app"): the project for Xcode, the
# app's code and its settings, each read for upstream's names and ids. Red here is what would stop the
# next build of that app; no update and no release needs it. It changes the checkout, so it has a job of its own.
phone() { step "an iPhone build: its project, code and settings" phone_app; }
phone_app() {
  local rc names=fork-out/phone/names.json
  with_reason bash fork/pipeline/phone-steps.sh prepare
  rc=$?
  ((rc == 0)) || [[ ! -s "$names" ]] || audit_error "$names"
  return "$rc"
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
  local dir name
  dir="$(mktemp -d)" || exit 1
  for name in TRANSFER_BUDGET_REPORT TRANSFER_BUDGET_RESULT TRANSFER_BUDGET_SCENARIOS WIRE_BENCHMARK_REPORT WIRE_BENCHMARK_RESULT; do
    export "T3CODE_${name}_PATH=$dir/$name"
  done
  step "server $1" node scripts/test-cached.ts --shard "$1" --concurrency 4 \
    --uncached apps/server/benchmarks/transferBudgetV2.integration.test.ts \
    --uncached apps/server/benchmarks/wireTransferBenchmark.integration.test.ts apps/server
}

part="${1:-}" shard="${2:-}"
if [[ "$part" == setup ]]; then
  [[ "$shard" =~ ^(check|build|phone|test|web|server)$ ]] || die "setup for which part?"
  setup "$shard"
else
  [[ "$part" =~ ^(check|build|phone|test)$ || ("$part" =~ ^(web|server)$ && "$shard" =~ ^[1-9]/[1-9]$) ]] ||
    die "usage: ci.sh setup <part> | check | build | phone | test | web <i>/<n> | server <i>/<n>"
  # The project's own vp, as upstream's test tasks expect it.
  [[ "$part" =~ ^(check|phone)$ ]] || export PATH="$PWD/node_modules/.bin:$PATH"
  case "$part" in
    check | build | phone) "$part" ;;
    test) tests ;;
    *) "$part" "$shard" ;;
  esac
fi
((${#failed[@]} == 0)) || die "failed: $(printf '%s; ' "${failed[@]}")"
