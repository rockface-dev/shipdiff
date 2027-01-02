#!/usr/bin/env bash
# Tests how fork/CHANGES.md is made (fork/changes.ts) and that fork/patches.sh export makes it, in a
# throwaway repository with two patches. Git and Node only, a few seconds. Usage: bash fork/changes-test.sh
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
fail=0
export GIT_CONFIG_GLOBAL=/dev/null GIT_AUTHOR_NAME=fork GIT_AUTHOR_EMAIL=fork@example.invalid
export GIT_COMMITTER_NAME=fork GIT_COMMITTER_EMAIL=fork@example.invalid
g() { git -C "$tmp/r" -c core.hooksPath=/dev/null "$@"; }
# t <what> <exit code wanted> <text the output must hold> <command...>, in the repository
t() {
  local what=$1 want=$2 text=$3 code
  shift 3
  (cd "$tmp/r" && "$@") > "$tmp/out" 2>&1
  code=$?
  if [[ $code == "$want" ]] && grep -qF -- "$text" "$tmp/out"; then echo "ok   $what"; else
    echo "FAIL $what: exit $code"
    sed 's/^/  /' "$tmp/out"
    fail=1
  fi
}
same() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: '$2', not '$3'"; fail=1; fi; }
sentences() { # sentences <name=sentence>...: the data file with these
  node -e 'const changes = Object.fromEntries(process.argv.slice(2).map((a) => a.split("=")));
    require("node:fs").writeFileSync(process.argv[1], JSON.stringify({ intro: ["What it is."], groups: [{ title: "Files", changes }], settings: ["Names."] }));' \
    "$tmp/r/fork/changes.json" "$@"
}

# Upstream, the fork branch on it, and fork-patches with one commit for each patch, as import leaves it.
git init -q -b work "$tmp/r" && echo one > "$tmp/r/a.txt" && echo two > "$tmp/r/b.txt" && g add -A && g commit -qm upstream
mkdir "$tmp/r/fork" && cp "$here/patches.sh" "$here/changes.ts" "$tmp/r/fork/" && sentences a.patch="A was lost; it now stays." &&
  g add -A && g commit -qm "fork: overlay files" && g update-ref refs/patches/upstream-head HEAD && g switch -qc fork-patches
echo 1 > "$tmp/r/a.txt" && g commit -qam "a" -m "Intent: a." -m "Kind: temporary, since #11. Goes when upstream does it." -m "Fork-Patch: a.patch"
echo 2 > "$tmp/r/b.txt" && g commit -qam "b" -m "Intent: b, see #99." -m "Kind: fork-only" -m "Fork-Patch: b.patch"
g switch -q work

t "a patch without a sentence stops the export, and says what to add" 1 'fork/changes.json: b.patch is missing. Add to the "changes"' bash fork/patches.sh export
same "and nothing was written" "$(g status --porcelain)" ""
sentences a.patch="A was lost; it now stays." b.patch="B is ours." gone.patch="It went."
t "a sentence without a patch stops it too" 1 "gone.patch is not in fork/patches/.patches: take its line out" bash fork/patches.sh export
sentences a.patch="A was lost; it now stays." b.patch="B is ours."
t "a temporary patch that says nothing of T3 Code's reports stops it" 1 'a.patch: temporary, so it needs a line of its own after "Kind:"' bash fork/patches.sh export
same "and nothing was written" "$(g status --porcelain)" " M fork/changes.json"
upstream() { # upstream <line>: gives a.patch's commit this Upstream line
  g switch -q -f fork-patches && g reset -q --hard "$(g rev-list --max-parents=1 --grep '^Fork-Patch: a.patch' HEAD)" &&
    g commit -q --amend -m "a" -m "Intent: a." -m "Kind: temporary, since #11. Goes when upstream does it." -m "$1" -m "Fork-Patch: a.patch" &&
    echo 2 > "$tmp/r/b.txt" && g commit -qam "b" -m "Intent: b, see #99." -m "Kind: fork-only" -m "Fork-Patch: b.patch" && g switch -q work
  sentences a.patch="A was lost; it now stays." b.patch="B is ours."
}
upstream "Upstream: none known."
t "and one that knows of none does not" 0 "exported 2 patch(es)" bash fork/patches.sh export
same "its line has no link" "$(grep '\[a\]' "$tmp/r/fork/CHANGES.md")" "- A was lost; it now stays. _Temporary._ [a](./patches/a.patch)"
g checkout -q -- fork && g clean -qfd fork && upstream "Upstream: #12, #34 (closed)."
t "the export writes the page, with the new sentence not yet committed" 0 "exported 2 patch(es)" bash fork/patches.sh export
same "a temporary patch, with its upstream issues, not its cause" "$(grep '\[a\]' "$tmp/r/fork/CHANGES.md")" \
  "- A was lost; it now stays. _Temporary._ See [T3 Code #12](https://github.com/pingdotgg/t3code/issues/12), [T3 Code #34](https://github.com/pingdotgg/t3code/issues/34). [a](./patches/a.patch)"
same "one of ours" "$(grep '\[b\]' "$tmp/r/fork/CHANGES.md")" "- B is ours. _Ours._ [b](./patches/b.patch)"
g add -A && g commit -qm exported
t "a second export" 0 "exported 2 patch(es)" bash fork/patches.sh export
same "changes nothing" "$(g status --porcelain)" ""

# The first two stood in patches on 1 January 2027, and the first of them in the notes of a release.
for subject in '"t3 uninstall" names the folders with your own files' "server: t3 update says what to do when GitHub or a version is not there" \
  "the files are kept in ~/.t3" "run ~/.local/bin/t3 again" \
  '=?UTF-8?q?server:=20t3=20update=20says=20=E2=86=92=20what=20to=20do?=' 'web: what a person does first\n =?UTF-8?q?=20and=20then=20t3?=\n =?UTF-8?q?=20update?='; do
  sed -i -z "s|\nSubject: .*\n\nIntent|\nSubject: [PATCH] $subject\n\nIntent|" "$tmp/r/fork/patches/b.patch"
  t "a subject with upstream's command or folder: $subject" 1 "b.patch: its subject names T3 Code's command or folder" node fork/changes.ts --check
done
for subject in "web: the command to copy for a server is shipdiff update, not npm's\n t3, nor t3-chat" \
  "the official \`~/.t3\` stays as it was, as does the official ~/.t3, and so does a project's .t3/sparse-checkout"; do
  sed -i -z "s|\nSubject: .*\n\nIntent|\nSubject: [PATCH] $subject\n\nIntent|" "$tmp/r/fork/patches/b.patch"
  t "what is upstream's by its own name is none: $subject" 0 "fork/CHANGES.md fits" node fork/changes.ts --check
done
sentences a.patch="A was lost; it now stays." b.patch='Run "t3 up" again.'
t "nor may a sentence say it" 1 "b.patch: its sentence names T3 Code's command or folder" node fork/changes.ts --check
g checkout -q -- fork

t "the page fits" 0 "fork/CHANGES.md fits" node fork/changes.ts --check
sed -i 's/^Kind: fork-only/Kind: temporary. Goes when upstream does it.\n\nUpstream: none known./' "$tmp/r/fork/patches/b.patch"
t "a page that no longer fits its patches fails the check" 1 "fork/CHANGES.md: does not fit" node fork/changes.ts --check
exit "$fail"
