#!/usr/bin/env bash
# Adds a built Linux x64 server/CLI archive to an update mirror directory, laid out the way
# upstream's managed policy `limits.updates.feedUrl` expects (docs/user/managed-policy.md,
# "Updates"): the archive and SHA256SUMS under v<version>/, and the channel's feed file at the root.
# Serve the directory over HTTPS and point a machine's policy at it; `shipdiff update` then installs
# from it.
#
# Usage: fork/pipeline/mirror.sh <build folder> <mirror dir> [<archive file name>]
#        fork/pipeline/mirror.sh --upstream <version> <mirror dir>
# The build folder holds the archive, SHA256SUMS (what `sha256sum <archive>` prints) and VERSION. A
# build runs other people's code, so nothing in its folder is trusted: each of the three must be a
# file of its own, never a link to something else on this machine, and hold what it should.
# Tests: fork/pipeline/mirror-test.sh.
# The archive's name is what the build calls it, as <name>-<version>-linux-x64.tar.gz: an installed
# program asks the mirror for its own name. Without it, <name> is this checkout's (the block "names"
# of fork/identity.json, cliArchive); pass it for a build of another commit.
# --upstream copies one of upstream's own releases into the mirror without touching the feed, for a
# machine whose official app has a policy that points here: `t3 update <version> --allow-downgrade`.
set -euo pipefail

version_pattern='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$'
if [[ "${1:-}" == "--upstream" ]]; then
  version="$2"
  mirror="$(realpath -m "$3")"
  [[ "$version" =~ $version_pattern ]] || { echo "mirror.sh: refusing version '$version'." >&2; exit 1; }
  archive="t3-$version-linux-x64.tar.gz"
  base="https://github.com/pingdotgg/t3code/releases/download/v$version"
  staging="$(mktemp -d)"
  trap 'rm -rf "$staging"' EXIT
  curl -fsSL --retry 3 -o "$staging/$archive" "$base/$archive"
  curl -fsSL --retry 3 -o "$staging/SHA256SUMS" "$base/SHA256SUMS"
  (cd "$staging" && sha256sum --check --quiet --ignore-missing SHA256SUMS)
  mkdir -p "$mirror/v$version"
  cp "$staging/$archive" "$staging/SHA256SUMS" "$mirror/v$version/"
  echo "mirrored upstream $version to $mirror (feed unchanged)"
  exit 0
fi

src="$(realpath "$1")"
mirror="$(realpath -m "$2")"
# Before anything is read: a link would be followed to a file outside the folder, and a pipe or a
# device would be read for ever.
own_file() {
  [[ -f "$src/$1" && ! -L "$src/$1" ]] || { echo "mirror.sh: refusing $src/$1: not a regular file." >&2; exit 1; }
}
own_file VERSION
own_file SHA256SUMS
# The shell drops NUL bytes and closing line ends as it reads, so the file is compared with the
# version that was understood: it must be that one line and nothing more.
version="$(head -c 200 "$src/VERSION" | tr -d '\0')"
[[ "$version" =~ $version_pattern ]] && cmp -s <(printf '%s\n' "$version") "$src/VERSION" || {
  echo "mirror.sh: refusing version '$version'." >&2
  exit 1
}
# A preview or a release candidate has no feed. In the finished releases' feed an installed program refuses a preview,
# and then finds no update at all.
channel=latest
[[ "$version" =~ -nightly\.[0-9]{8}\.[0-9]+$ ]] && channel=nightly
[[ "$channel" == nightly || "$version" != *-* ]] || {
  echo "mirror.sh: refusing version '$version': neither a finished release nor a nightly, so no feed is for it." >&2
  exit 1
}
archive="${3:-}"
if [[ -z "$archive" ]]; then
  name="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).names.cliArchive' \
    "$(dirname "${BASH_SOURCE[0]}")/../identity.json")" || {
    echo "mirror.sh: fork/identity.json does not say what the archive is called." >&2
    exit 1
  }
  archive="$name-$version-linux-x64.tar.gz"
fi
[[ "$archive" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ && "$archive" == *"-$version-linux-x64.tar.gz" ]] || {
  echo "mirror.sh: refusing archive name '$archive' for $version." >&2
  exit 1
}
own_file "$archive"
# The list must be the archive's own line and nothing more. `sha256sum --check` is not used: it
# opens every file a list names, wherever on this machine that is.
sums="$(cd "$src" && sha256sum "$archive")" && cmp -s <(printf '%s\n' "$sums") "$src/SHA256SUMS" || {
  echo "mirror.sh: $archive is not verified by $src/SHA256SUMS." >&2
  exit 1
}

mkdir -p "$mirror/v$version"
cp "$src/$archive" "$src/SHA256SUMS" "$mirror/v$version/"
# Written last and renamed into place: a client that reads the feed must find the archive.
feed="$mirror/$channel-linux.yml"
printf 'version: %s\nreleaseDate: %s\n' "$version" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$feed.tmp"
mv "$feed.tmp" "$feed"
echo "mirrored $version to $mirror ($channel-linux.yml)"
