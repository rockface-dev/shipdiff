#!/usr/bin/env bash
# What .github/workflows/ship-relay.yml runs, step by step, on GitHub's machines ("Deploying the relay on GitHub" in
# fork/README.md). Its words are public: nothing a tool prints reaches them, only fixed words of this script and
# result.json. What the tools print goes into files, and out only encrypted (seal).
#
#   job prepare, which has no secret:   begin | image | install | pack | test | seal
#   job deploy, which has the keys:     begin | unpack | image | alchemy | result | seal
#
# Environment: MODE, COMMIT, REQUEST, ASKED, GitHub's own variables, and per step what the workflow gives it.
set +x # a trace would print the keys
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
work="${RUNNER_TEMP:?}/ship-relay"
notes="$work/notes" logs="$work/logs" src="$work/src" pristine="$work/pristine" tar="$work/tar/relay-tree.tar.zst"
umask 022

# note <name> <text>: the result is made of these. Each is there whole, or the step ends.
put() { printf '%s\n' "$2" > "$work/note" && mv -f -- "$work/note" "$notes/$1"; }
note() { put "$@" || stop; }
# The outcome is written down before the thing is tried: a step that is killed leaves the word for its failure.
trying() { note outcome "$1"; }
# stop [<outcome>]: ends the step, by default with what was being tried.
stop() {
  [[ -z "${1:-}" ]] || put outcome "$1"
  echo "::error::${1:-$(cat "$notes/outcome")}"
  exit 1
}
names() { sed -n "s/^$1 //p" "$here/settings.txt"; }
quiet() { "$@" > /dev/null 2>&1 < /dev/null; }

# --- begin ------------------------------------------------------------------------------------------------------------
begin() {
  rm -rf -- "$work"
  mkdir -p "$notes" "$logs" "$work/tar" || exit 1
  trying "failed: setup"
  note started "$(date -u +%FT%TZ)"
  # "changed" is known until Alchemy's deploy itself begins.
  [[ "$MODE" != deploy ]] || note changed false
  [[ "$MODE" == plan || "$MODE" == deploy || "$MODE" == state-list ]] && [[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] &&
    [[ "$REQUEST" =~ ^[0-9a-f]{16}$ && "$ASKED" =~ ^[0-9]{1,12}$ && "$GITHUB_EVENT_NAME" == workflow_dispatch ]] ||
    stop "refused: request"
  # A run can wait for hours for a machine. Whoever asked has stopped waiting by then, and may have deployed by another
  # way. In the job with the keys this counts: 70 minutes, and the 75 that job may take.
  local age=$(($(date +%s) - 10#$ASKED))
  ((age <= 4200 && age >= -300)) || stop "refused: too late"
  # A second attempt would run again what somebody decided once.
  [[ "$GITHUB_RUN_ATTEMPT" == 1 ]] || stop "refused: second attempt"
  local tip
  tip="$(git -C "$repo" ls-remote --exit-code "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" refs/heads/master 2> /dev/null | cut -f1)" || stop
  [[ "$GITHUB_REF" == refs/heads/master && "$GITHUB_SHA" == "$COMMIT" && "$tip" == "$COMMIT" &&
    "$(git -C "$repo" rev-parse HEAD)" == "$COMMIT" ]] || stop "refused: not the tip of master"
  # Without it nobody could read why a deploy failed.
  encrypt <<< try > /dev/null || stop "refused: log certificate"
  # The deploy's job alone: is each setting there? Of a secret this step gets "true" or "false", never the value.
  if [[ "${1:-}" == settings ]]; then
    local name have
    for name in $(names secret); do have="HAVE_$name"; [[ "${!have:-}" == true ]] || stop "refused: setting $name"; done
    for name in $(names variable); do [[ -n "${!name:-}" ]] || stop "refused: setting $name"; done
  fi
  echo "the request is in order"
}
# The padding belongs to the certificate named before it.
encrypt() {
  openssl cms -encrypt -binary -stream -aes-256-gcm -outform DER -recip "$here/log-cert.pem" -keyopt rsa_padding_mode:oaep 2> /dev/null
}

# --- the image --------------------------------------------------------------------------------------------------------
# The commit's own Node, pnpm and vite-plus, from the Dockerfile our releases are built in.
image() {
  trying "failed: image"
  local node vp pnpm id dir="$work/image" form='^[0-9]+\.[0-9]+\.[0-9]+$'
  node="$(jq -r .engines.node "$repo/package.json")"
  pnpm="$(jq -r '.packageManager | ltrimstr("pnpm@")' "$repo/package.json")"
  vp="$(sed -nE 's/^  vite-plus: ([0-9][^ ]*)$/\1/p' "$repo/pnpm-workspace.yaml")"
  [[ "$node" =~ $form && "$pnpm" =~ $form && "$vp" =~ $form ]] || stop
  mkdir "$dir" && cp "$repo/fork/pipeline/linux.Dockerfile" "$dir/Dockerfile" &&
    cp "$repo/fork/pipeline/tools.cjs" "$repo/pnpm-lock.yaml" "$dir/" || stop
  id="$(cat "$dir/Dockerfile" "$dir/tools.cjs" "$dir/pnpm-lock.yaml" | sha256sum | cut -c1-12)"
  local tag="relay-build:node$node-vp$vp-pnpm$pnpm-$id"
  quiet docker image inspect "$tag" ||
    waited timeout --foreground -k 30 1200 docker build -t "$tag" --build-arg "NODE_VERSION=$node" --build-arg "VP_VERSION=$vp" \
      --build-arg "PNPM_VERSION=$pnpm" "$dir" > "$logs/image.log" 2>&1 < /dev/null || stop
  note image "$tag"
  echo "the image is there"
}

# --- containers -------------------------------------------------------------------------------------------------------
# Each runs as this machine's user, because Docker's root is the real one here and, without its rights, could not write
# into our folders. No rights, nothing of its own to write to but the folders it is given.
hard=(--user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --log-driver none)
net=ship-relay-net
containers=(ship-relay-run ship-relay-proxy ship-relay-database)
# The containers go, and the last of what they said is written.
clear_containers() {
  quiet timeout -k 5 60 docker rm -f "${containers[@]}"
  local _
  for _ in {1..50}; do [[ -n "$(jobs -pr)" ]] || return 0; sleep 0.2; done
  return 1
}
guard() { trap clear_containers EXIT; }
# beside <command...>: runs it beside this script, in a process group of its own. waited: that, and waits for its end.
# So a signal is heard at once, and not when the command ends.
beside() {
  set -m
  (set +m; "$@") &
  set +m
}
waited() { beside "$@"; wait "$!"; }
# GitHub cancels a step with INT, 7.5 seconds later TERM, 2.5 later the end. First whatever could still start a container
# goes, then the word is written, and then the containers go. The word before it was that of a failure already.
on_signal() {
  trap '' INT TERM HUP
  trap - EXIT
  local job
  for job in $(jobs -pr); do kill -KILL -- "-$job"; done
  put outcome "failed: interrupted"
  quiet timeout -k 1 5 docker rm -f "${containers[@]}"
  stop "failed: interrupted"
}
# filter: what stands between a container and its log. Without keys there is nothing to take out. It is in no group of
# ours, so it writes what it has when the rest is ended.
filter=(cat)
filtered() { setsid -w "${filter[@]}" > "$1"; }
# boxed <log> <seconds> <docker run arguments...>: one container, until it ends or its time is up. 0, its own exit
# status, 124 out of time, 250 its log was not written whole.
launch() {
  timeout --foreground -k 30 "$2" docker run --rm --sig-proxy=false --name ship-relay-run "${hard[@]}" --pids-limit 4096 \
    --memory 8g --memory-swap 8g "${@:3}" 2>&1 < /dev/null | filtered "$1"
  local both=("${PIPESTATUS[@]}")
  ((both[1] == 0)) || return 250
  return "${both[0]}"
}
boxed() {
  local most=$2 rc=0 start=$SECONDS
  waited launch "$@" || rc=$?
  quiet docker rm -f ship-relay-run
  ((SECONDS - start < most)) || rc=124
  return "$rc"
}
# failing <what> [<Docker's words>]: says in a log what failed of the network, and fails.
failing() {
  printf '%s\n' "failed: $1" "${2:-}" | filtered "$logs/network.log"
  return 1
}
# docked <what> <docker arguments...>: one step of Docker's, explained if it fails.
docked() {
  local said
  said="$(docker "${@:2}" 2>&1 < /dev/null)" || failing "$1" "$said"
}
# A network without a way out, and on it the proxy with one list of hosts. "isolated": this machine has no address on
# it either. Docker knows that word since version 28; version 26 takes it, shows it, and changes nothing.
ways_out() { # <list of hosts> <log>
  local mode=com.docker.network.bridge.gateway_mode_ipv4 version
  version="$(docker version -f '{{.Server.Version}}')" && [[ "$version" =~ ^([0-9]{1,4})\. ]] && ((BASH_REMATCH[1] >= 28)) ||
    { failing "Docker 28 or newer" "$version $(docker version 2>&1)"; return 1; }
  quiet docker network inspect "$net" || docked "create the network" network create --internal -o "$mode=isolated" "$net" || return 1
  [[ "$(docker network inspect -f "{{.Internal}} {{index .Options \"$mode\"}}" "$net")" == "true isolated" ]] ||
    { failing "a closed network without this machine" "$(docker network inspect "$net" 2>&1)"; return 1; }
  docked "create the proxy" create --name ship-relay-proxy --network bridge "${hard[@]}" --memory 512m --pids-limit 256 \
    -v "$here/proxy.mjs:/proxy.mjs:ro" -v "$1:/hosts.txt:ro" "$(cat "$notes/image")" node /proxy.mjs || return 1
  docked "connect the proxy" network connect "$net" ship-relay-proxy || return 1
  listening ship-relay-proxy "$2" || failing "start the proxy"
}
# listening <container> <log>: starts it, and waits for its first word. What it prints goes through the filter too:
# the other side decides what stands in a request.
listeners=()
listen() {
  docker start -a "$1" 2>&1 < /dev/null | filtered "$2"
  return "${PIPESTATUS[1]}"
}
listening() {
  local _
  beside listen "$@"
  listeners+=("$!")
  for _ in {1..100}; do ! grep -q ' READY ' "$2" 2> /dev/null || return 0; sleep 0.2; done
  return 1
}
# The ways out are closed, and what they said was written whole. Then nothing is left to clear at the step's end.
ways_closed() {
  clear_containers || return 1
  local one
  for one in "${listeners[@]}"; do wait "$one" || return 1; done
  trap - EXIT
}
by_proxy=()
for name in HTTPS_PROXY HTTP_PROXY https_proxy http_proxy; do by_proxy+=(-e "$name=http://ship-relay-proxy:3128"); done
by_proxy+=(-e NO_PROXY=localhost,127.0.0.1,::1 -e no_proxy=localhost,127.0.0.1,::1 -e NODE_USE_ENV_PROXY=1)
# folders <name>: the tree, and a home and a /tmp of their own for each kind of container.
folders() {
  mkdir -p "$work/$1/home" "$work/$1/tmp" || return 1
  mounts=(-v "$src:/src" -v "$work/$1/home:/relay-home" -v "$work/$1/tmp:/tmp" -e HOME=/relay-home)
}
# same_tree [<name to leave out>...]: the tree is still the commit's, outside node_modules/: content, links and rights.
same_tree() {
  local out=(-x node_modules) prune=(-name node_modules) name
  for name; do out+=(-x "$name"); prune+=(-o -name "$name"); done
  diff -rq --no-dereference "${out[@]}" "$pristine" "$src" &&
    diff <(rights "$pristine" "${prune[@]}") <(rights "$src" "${prune[@]}")
}
# compared <log> [<name to leave out>...]: the same, and what differs is written down through the filter.
compared() {
  same_tree "${@:2}" 2>&1 | filtered "$1"
  local both=("${PIPESTATUS[@]}")
  ((both[1] == 0)) || stop "failed: logging"
  return "${both[0]}"
}
rights() { local dir=$1; shift; (cd "$dir" && find . \( "$@" \) -prune -o -printf '%y %m %P %l\n' | LC_ALL=C sort); }

# --- prepare ----------------------------------------------------------------------------------------------------------
install() {
  trying "failed: setup"
  guard
  # git archive does what the tree's own attributes say; none may rewrite a file or leave one out.
  git -C "$repo" grep -qE 'export-subst|export-ignore|filter=' "$COMMIT" -- '*.gitattributes' ':(exclude).repos'
  (($? == 1)) || stop
  local dir start=$SECONDS
  for dir in "$src" "$pristine"; do
    mkdir "$dir" && git -C "$repo" -c tar.umask=0022 archive --format=tar "$COMMIT" -- . ':(exclude).repos' | tar -xp -C "$dir" || stop
  done
  ways_out "$here/hosts-install.txt" "$logs/install-proxy.log" && folders install || stop
  boxed "$logs/install.log" 1200 --network "$net" "${by_proxy[@]}" "${mounts[@]}" -e CI=1 -e VP_GIT_HOOKS=0 -w /src \
    "$(cat "$notes/image")" vp install --frozen-lockfile --ignore-scripts --filter=t3code-relay... || stop
  [[ -x "$src/infra/relay/node_modules/.bin/alchemy" ]] || stop
  compared "$logs/install-tree.log" || stop
  ways_closed || stop "failed: logging"
  note install_s "$((SECONDS - start))"
  echo "the relay's packages are installed, and the source is unchanged"
}
# One archive of the tree, before any of its code has run. Its hash goes to the next job by GitHub's own way; the tests
# that come after it see neither.
pack() {
  trying "failed: setup"
  local link
  # Nothing in it may lead out of it.
  while IFS= read -r -d '' link; do
    [[ "$(readlink -- "$link")" != /* && "$(realpath -m -- "$link")" == "$src"/* ]] || stop
  done < <(find "$src" -type l -print0)
  tar -C "$src" --numeric-owner -cf - . 2> "$logs/pack.log" | zstd -q -3 -T0 -o "$tar" 2>> "$logs/pack.log" || stop
  printf '%s\n' "sha256=$(sha256sum "$tar" | cut -d' ' -f1)" "install_s=$(cat "$notes/install_s")" >> "$GITHUB_OUTPUT" || stop
  echo "the tree is packed"
}
# The relay's own tests, without any network. An exit of 0 alone could be a run that found none.
tests() {
  trying "failed: setup"
  guard
  folders test || stop
  boxed "$logs/tests.log" 900 --network none "${mounts[@]}" -e CI=1 -e VP_GIT_HOOKS=0 -w /src/infra/relay \
    "$(cat "$notes/image")" sh -c 'PATH="$PWD/node_modules/.bin:$PATH" exec vp run --no-cache test' || stop
  [[ "$(sed 's/\x1b\[[0-9;]*m//g' "$logs/tests.log" | grep -cE '^ *Tests +[1-9][0-9]* passed( \| [0-9]+ skipped)? \([0-9]+\) *$')" == 1 ]] || stop
  echo "the relay's tests passed"
}

# --- deploy -----------------------------------------------------------------------------------------------------------
unpack() {
  trying "failed: tree"
  [[ "${TREE_SHA256:-}" =~ ^[0-9a-f]{64}$ && -f "$tar" && ! -L "$tar" ]] || stop
  [[ "$(sha256sum "$tar" | cut -d' ' -f1)" == "$TREE_SHA256" ]] || stop
  {
    mkdir "$src" "$pristine" && zstd -qdc "$tar" | tar -xp --no-same-owner -C "$src" &&
      zstd -qdc "$tar" | tar -xp --no-same-owner --exclude=node_modules -C "$pristine"
  } 2> "$logs/unpack.log" || stop
  rm -f -- "$tar"
  echo "the tree is the one that was prepared"
}
# Each value in the one form it can have. None is quoted, whatever is wrong with it.
fitting() {
  local name key pem
  # As Apple gives it, or with the line end at its end that a copy brings along; the relay gets the plain form.
  pem="$(node -e '
    const text = (process.env.APNS_PRIVATE_KEY ?? "").replace(/\r\n/g, "\n").trimEnd();
    const key = require("node:crypto").createPrivateKey(text);
    const lines = text.split("\n"), body = lines.slice(1, -1).join(""), name = "PRIVATE KEY-----";
    if (lines[0] !== "-----BEGIN " + name || lines.at(-1) !== "-----END " + name) process.exit(1);
    if (!/^[A-Za-z0-9+\/]+={0,2}$/.test(body) || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") process.exit(1);
    process.stdout.write(text);' 2> /dev/null)" && [[ -n "$pem" ]] || stop "refused: setting APNS_PRIVATE_KEY"
  export APNS_PRIVATE_KEY="$pem"
  for name in $(names secret); do
    [[ "$name" == APNS_PRIVATE_KEY || "${!name:-}" =~ ^[A-Za-z0-9_.:/+=-]{8,}$ ]] || stop "refused: setting $name"
  done
  key="${CLERK_WEBHOOK_SIGNING_SECRET#whsec_}"
  [[ "$CLERK_WEBHOOK_SIGNING_SECRET" == whsec_* && "$key" =~ ^[A-Za-z0-9+/]{16,}={0,2}$ ]] && ((${#key} % 4 == 0)) ||
    stop "refused: setting CLERK_WEBHOOK_SIGNING_SECRET"
  local form
  for form in 'RELAY_PG_HOST ^[a-z0-9-]+(\.[a-z0-9-]+)*\.psdb\.cloud$' 'PLANETSCALE_ORGANIZATION ^[a-z0-9-]+$' \
    'STATE_STORE_HOST ^alchemy-state-store\.[a-z0-9]([a-z0-9-]*[a-z0-9])?\.workers\.dev$' \
    'CLERK_PUBLISHABLE_KEY ^pk_live_[A-Za-z0-9]+$' 'RELAY_API_ZONE_NAME ^[a-z0-9-]+(\.[a-z0-9-]+)+$' \
    'APNS_ENABLED ^(true|false)$' 'APNS_ENVIRONMENT ^(sandbox|production)$' 'APNS_TEAM_ID ^[A-Z0-9]{10}$' \
    'APNS_KEY_ID ^[A-Z0-9]{10}$' 'APNS_BUNDLE_ID ^[A-Za-z0-9.-]+$'; do
    name="${form%% *}"
    [[ "${!name:-}" =~ ${form#* } ]] || stop "refused: setting $name"
  done
  for name in $(names variable); do [[ "${!name:-}" =~ ^[A-Za-z0-9_.:/+=-]+$ ]] || stop "refused: setting $name"; done
}
# The deploy's list of hosts: the public one, with the state store's name in the place of the word for it. That word
# must be there once, as a line of its own.
deploy_hosts() { # <new list>
  local line public="$here/hosts-deploy.txt"
  [[ "$(grep -o STATE_STORE_HOST "$public" | wc -l)" == 1 ]] &&
    while IFS= read -r line; do
      [[ "$line" != STATE_STORE_HOST ]] || line="$STATE_STORE_HOST"
      printf '%s\n' "$line" || return 1
    done < "$public" > "$1" &&
    ! grep -q STATE_STORE_HOST "$1" || failing "the list of hosts"
}
alchemy() {
  trying "failed: setup"
  guard
  fitting
  local image address name value keys=() start=$SECONDS
  image="$(cat "$notes/image")" || stop
  mapfile -t keys < <(names secret)
  filter=(node "$here/redact.mjs" "${keys[@]}")

  trying "failed: network"
  deploy_hosts "$work/hosts-deploy.txt" && ways_out "$work/hosts-deploy.txt" "$logs/proxy.log" || stop
  export PG_HOST="$RELAY_PG_HOST"
  docked "create the way to the database" create --name ship-relay-database --network bridge "${hard[@]}" --memory 256m --pids-limit 128 \
    -e PG_HOST -v "$here/pg-forward.mjs:/pg-forward.mjs:ro" "$image" node /pg-forward.mjs &&
    docked "connect the way to the database" network connect "$net" ship-relay-database &&
    { listening ship-relay-database "$logs/database.log" || failing "start the way to the database"; } || stop
  address="$(docker inspect -f "{{(index .NetworkSettings.Networks \"$net\").IPAddress}}" ship-relay-database 2> /dev/null)"
  [[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    { failing "the address of the way to the database" "$(docker inspect -f '{{json .NetworkSettings}}' ship-relay-database 2>&1)"; stop; }
  folders alchemy && mkdir "$work/out" || stop

  # Docker takes each value from this step's environment, by name: no key stands in a file or in a command line.
  # The two host names are not passed on. The client configuration holds two tokens, and no build of ours
  # reads it: it is written into memory and is gone with the container.
  with=(--network "$net" "${by_proxy[@]}" "${mounts[@]}" --add-host "$RELAY_PG_HOST:$address" -w /src/infra/relay
    --tmpfs "/client:mode=1777,size=1m" -e T3CODE_RELAY_CLIENT_CONFIG_ENV=/client/relay-client-config.env)
  for name in "${keys[@]}" $(names variable); do [[ "$name" == RELAY_PG_HOST || "$name" == STATE_STORE_HOST ]] || with+=(-e "$name"); done

  # Docker carries a container's two streams beside each other, and a warning could land in the middle of the plan.
  local said=("$image" sh -c 'exec "$@" 2>&1' sh)
  if [[ "$MODE" == state-list ]]; then
    alchemy_run state-list 600 -v "$here/relay-state.mjs:/relay-state.mjs:ro" -v "$work/out:/out" "${said[@]}" \
      node /relay-state.mjs /out/records
    # It becomes public. A plain file, and one in which the filter finds nothing, also not behind JSON's own escapes:
    # it gets one record a line, as jq writes it. The result around the list stays under 1,000,000 bytes.
    local list="$work/out/records" lines="$work/lines"
    [[ -f "$list" && ! -L "$list" && "$(stat -c %s "$list")" -lt 999000 ]] &&
      jq -ce 'arrays | .[]' "$list" > "$lines" 2> /dev/null &&
      "${filter[@]}" < "$lines" | cmp -s "$lines" - && value="$(jq -sc . "$lines")" || stop
    note records "$value"
    note changed false
  else
    # It always comes first: a deploy goes on only from a plan that was read and takes nothing away.
    alchemy_run plan 900 "${said[@]}" node_modules/.bin/alchemy plan --stage prod --detailed --env-file /dev/null --no-input
    # A plan can write migrations again that no longer fit the schema.
    trying "failed: plan changed the tree"
    compared "$logs/plan-tree.log" .alchemy || stop
    node "$here/plan.mjs" plan "$logs/plan.log" > "$work/plan.json" 2> "$logs/plan-read.log" || stop "refused: plan unreadable"
    value="$(jq -c .plan "$work/plan.json")" || stop
    note plan "$value"
    if [[ "$MODE" == plan ]]; then
      value="$(jq .changed "$work/plan.json")" || stop
      note changed "$value"
    else
      jq -e '.plan.delete == 0 and .plan.replace == 0' "$work/plan.json" > /dev/null || stop "refused: plan deletes or replaces"
      rm -f -- "$notes/changed" || stop
      alchemy_run deploy 1800 "${said[@]}" node_modules/.bin/alchemy deploy --stage prod --yes --env-file /dev/null --no-input
      local rc=0 changed
      changed="$(node "$here/plan.mjs" deploy "$logs/deploy.log" "$work/plan.json" 2> "$logs/deploy-read.log")" || rc=$?
      ((rc == 0 || rc == 3)) || stop
      note changed "$changed"
      ((rc == 0)) || stop "failed: deploy went by another plan"
      trying "failed: deploy changed the tree"
      compared "$logs/deploy-tree.log" .alchemy || stop
    fi
  fi
  ways_closed || stop "failed: logging"
  note alchemy_s "$((SECONDS - start))"
  trying "done"
  echo "done"
}
# alchemy_run <name> <seconds> <docker run arguments...>: Alchemy once; anything but a good end ends the step.
alchemy_run() {
  local name=$1 rc=0
  trying "failed: $name"
  boxed "$logs/$name.log" "$2" "${with[@]}" "${@:3}" || rc=$?
  note alchemy_s "$((SECONDS - start))"
  case "$rc" in
    0) ;;
    124) stop "failed: $name timeout" ;;
    250) stop "failed: logging" ;;
    *) stop ;;
  esac
}

# --- the end, always --------------------------------------------------------------------------------------------------
# A step that was killed can have left its container: nothing may work on once the result is there.
result() {
  quiet timeout -k 5 60 docker rm -f "${containers[@]}"
  local rc=0
  node "$here/result.mjs" write "$notes" "$work/result.json" || rc=$?
  cat "$work/result.json"
  ((rc == 0)) || { echo "::error::$(jq -r .outcome "$work/result.json" || echo "no result")"; exit 1; }
}
# The logs as one text, encrypted to the certificate beside this file. To read it, with its key:
#   openssl cms -decrypt -binary -inform DER -in relay-log.cms -inkey <key>
seal() {
  local file
  for file in "$logs"/*.log; do
    [[ ! -f "$file" ]] || { echo "==> ${file##*/}"; cat "$file"; echo; }
  done | encrypt > "$work/relay-log.cms" || { rm -f "$work/relay-log.cms"; echo "::error::the log was not encrypted"; exit 1; }
  echo "the log is encrypted"
}

# What the tools of this script itself say of an error is not for the public either: it goes into a log, and from the
# step with the keys nowhere, because a filter that dies quotes what it was reading.
exec 2> /dev/null
case "${1:-}" in
  begin | alchemy) ;;
  *) [[ ! -d "$logs" ]] || exec 2>> "$logs/steps.log" ;;
esac
[[ "${1:-}" == result || "${1:-}" == seal ]] || trap on_signal INT TERM HUP
case "${1:-}" in
  begin) begin "${2:-}" ;;
  image | install | pack | unpack | alchemy | result | seal) "$1" ;;
  test) tests ;;
  *) echo "usage: steps.sh begin [settings] | image | install | pack | test | unpack | alchemy | result | seal"; exit 2 ;;
esac
