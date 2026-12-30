#!/usr/bin/env bash
# fork/pipeline/pinned.sh <command...>: runs one of upstream's two packing scripts (build-cli-archive.ts,
# build-desktop-artifact.ts) so that the packages it installs beside the program are the versions of
# pnpm-lock.yaml. Those scripts make a folder with only a package.json and install there, so what the
# packages need themselves came in the newest version of the day: another one in each build, and one that
# no test here has run with. Every build of ours that packs a download starts them through this.
#
# pnpm loads pin-versions.cjs as its global pnpmfile (pnpm.io/pnpmfile, "globalPnpmfile" and "Hooks"), and
# stops when it is not there. Every range becomes the version the lockfile has at that same place. When all
# is chosen, each package is held to the lockfile's hash, so a version that slipped through, or other
# content under a known number, ends the install with its name (pnpm 12 has downloaded it by then).
# Bash 3.2, which macOS has, is enough.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PNPM_CONFIG_GLOBAL_PNPMFILE="$here/pin-versions.cjs" PIN_VERSIONS_TO="$(cd "$here/../.." && pwd)" exec "$@"
