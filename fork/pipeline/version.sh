# shellcheck shell=bash
# Sourced by the steps scripts after `vp install`. Sets $version from "$1", or makes one in the form of
# upstream's nightlies: X.Y.Z, the day, and a run number, 900000+HHMM UTC, which sorts above upstream's
# nightly of the same day. (Until 2026-12-26 a script of upstream's made it; upstream took it away, and no
# release could be built.) With the word "finished" for "$1" it makes a finished release's: X.Y.Z alone,
# which is higher than every test build that had the same three numbers.
# X.Y.Z is the patch after the one in apps/desktop/package.json, or after our own last finished release,
# whichever is higher: upstream's number alone would name the same X.Y.Z again after a finished release
# of ours, and a test build with it would be older than that release. GitHub knows the last one, by the
# address the install script asks too; an answer that is neither a release nor "none yet" ends the build.
version="${1:-}"
if [[ -z "$version" || "$version" == finished ]]; then
  kind="$version" version="" next=()
  latest="https://github.com/$(node -p 'JSON.parse(require("node:fs").readFileSync("fork/identity.json", "utf8")).releaseRepository')/releases"
  answer="$(curl -sS --max-time 30 --retry 3 -o /dev/null -w '%{http_code} %{redirect_url}' "$latest/latest")"
  if [[ "$answer" == "302 $latest/tag/v"* && "${answer##*/v}" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    next+=("${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((10#${BASH_REMATCH[3]} + 1))")
  elif [[ "$answer" != "302 $latest" ]]; then
    echo "version.sh: cannot read which finished release is our last one: $latest/latest answers ${answer:-nothing}" >&2
    exit 1
  fi
  desktop_version="$(node -p 'JSON.parse(require("node:fs").readFileSync("apps/desktop/package.json", "utf8")).version')"
  read -r build_day build_time <<< "$(date -u '+%Y%m%d %H%M')" # read once: midnight may fall between two readings
  if [[ "$desktop_version" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)([-+].*)?$ ]]; then
    next+=("${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((10#${BASH_REMATCH[3]} + 1))")
    version="$(printf '%s\n' "${next[@]}" | sort -V | tail -n 1)"
    [[ "$kind" == finished ]] || version+="-nightly.$build_day.$((900000 + 10#$build_time))"
  fi
fi
[[ -n "$version" ]] || { echo "version.sh: apps/desktop/package.json has no version to follow." >&2; exit 1; }
# Each write is checked here: this file is sourced, mostly without `set -e`, and what follows would
# hide a failure.
{ mkdir -p fork-out && echo "$version" > fork-out/VERSION; } ||
  { echo "version.sh: could not write fork-out/VERSION." >&2; exit 1; }

# These are the builds we publish: a change of upstream's privacy page that nobody read stops them.
# Asked each time, whatever an earlier run left in this checkout; fork/apply.ts says what to do.
node fork/apply.ts --privacy-page-read >&2 ||
  { echo "version.sh: our privacy page is not ready to be published." >&2; exit 1; }
# Nor may one go out with a place upstream added since that still names its program.
node fork/apply.ts --new-places >&2 ||
  { echo "version.sh: upstream names its program in a place nobody decided (above)." >&2; exit 1; }

# Every build sources this file first, so the build checkout gets our client settings here: our
# hosts in the source (never committed; the branch keeps upstream's, which its tests name) and the
# public identifiers in .env. Sourced again, both are left alone. A variable set by the caller
# wins over .env.
domain="$(node -p 'JSON.parse(require("node:fs").readFileSync("fork/identity.json", "utf8")).domain')"
grep -qF "DEFAULT_HOSTED_APP_URL = \"https://app.$domain\"" packages/shared/src/connectAuth.ts ||
  node fork/apply.ts --client-hosts >&2 || { echo "version.sh: could not write our hosts." >&2; exit 1; }
# The settings' names start with the build's own prefix (names.sh, from this commit's block).
source fork/pipeline/names.sh
[[ -e .env ]] || sed -E "s/^([A-Z][A-Z0-9_]*=)/${name_setting_prefix}\1/" fork/pipeline/client.env > .env ||
  { echo "version.sh: could not write .env." >&2; exit 1; }
# The hosts are not written again when they are there, and a run that ended halfway may have left just
# them. So each app's build settings are looked at every time: ours, and upstream's beside them.
for prepared_app in web desktop server; do
  [[ -f "apps/$prepared_app/vite.config.upstream.ts" ]] &&
    [[ "$(tail -n 1 "apps/$prepared_app/vite.config.ts")" == 'export default fork'*'Settings(upstream);' ]] ||
    { echo "version.sh: apps/$prepared_app does not have our build settings; throw this checkout away and build in a fresh one." >&2; exit 1; }
done
# So is what fork/apply.ts writes last, the software our downloads leave out (its applyLeftOut).
grep -q "leaveOutUnusedLibraries" scripts/linux-after-pack.ts 2> /dev/null ||
  { echo "version.sh: this checkout would build with software we leave out; throw it away and build in a fresh one." >&2; exit 1; }
# The desktop app's update feed (scripts/build-desktop-artifact.ts); unset, it never finds updates.
# Read first and exported after: `export "x=$(...)"` succeeds whatever the command did, and node
# prints "undefined" for a key that is not there, so the form is checked too.
update_repository="$(node -p 'JSON.parse(require("node:fs").readFileSync("fork/identity.json", "utf8")).releaseRepository')" &&
  [[ "$update_repository" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] ||
  { echo "version.sh: fork/identity.json has no releaseRepository of the form owner/name." >&2; exit 1; }
export "${name_setting_prefix}DESKTOP_UPDATE_REPOSITORY=$update_repository"
