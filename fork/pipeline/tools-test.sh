#!/usr/bin/env bash
# Tests for fork/pipeline/tools.cjs with made-up packages, a made-up Rust and a lockfile that names them; then the tool
# with one of its refusals taken out at a time, which the check of that name must notice. No network, seconds.
# Usage: bash fork/pipeline/tools-test.sh
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)" || exit 1; trap 'rm -rf "${tmp:?}"' EXIT
fail=0
ok() { echo "ok   $1"; }
no() { echo "FAIL $1"; shift; printf '  %s\n' "$@"; fail=1; }

# What the network would give, by the last part of its address.
mkdir -p "$tmp/net" "$tmp/make/package" "$tmp/make/rust-x"
cat > "$tmp/net.cjs" << 'JS'
const fs = require("node:fs"), path = require("node:path");
globalThis.fetch = async (url) => {
  fs.appendFileSync(process.env.FAKE_NET + "/asked", `${url}\n`);
  const file = path.join(process.env.FAKE_NET, path.basename(url));
  return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response("", { status: 404 });
};
JS
export FAKE_NET="$tmp/net" SEEN="$tmp/seen"
platform="$(node -p 'process.platform + "-" + process.arch')"
packed() { tar -czf "$tmp/net/$1" -C "$tmp/make" package && rm -r "$tmp/make/package" && mkdir "$tmp/make/package"; }
sum() { node -p 'require("node:crypto").createHash(process.argv[2]).update(require("node:fs").readFileSync(process.argv[1])).digest(process.argv[3])' "$tmp/net/$1" "$2" "$3"; }
# pnpm's install.js puts its program in place, and that one notes how it is called.
echo 'require("node:fs").copyFileSync(`node_modules/@pnpm/exe.${process.platform}-${process.arch}/pnpm`, "pnpm");' > "$tmp/make/package/install.js"
for name in pnpm pn pnpx pnx; do printf '#!/bin/sh\necho "not in place" >&2; exit 1\n' > "$tmp/make/package/$name"; done
chmod +x "$tmp/make/package"/p*; packed pnpm-3.2.1.tgz
cat > "$tmp/make/package/pnpm" << 'SH'
#!/bin/sh
mkdir -p "$SEEN" && printf '%s\n' "$@" > "$SEEN/args" && cp pnpm-lock.yaml pnpm-workspace.yaml "$SEEN/" && mkdir -p node_modules/vite-plus/bin || exit 1
for name in vp vpr vpx; do echo "#!/bin/sh" > "node_modules/vite-plus/bin/$name"; chmod +x "node_modules/vite-plus/bin/$name"; done
exit "${FAKE_PNPM:-0}"
SH
chmod +x "$tmp/make/package/pnpm"; packed "exe.$platform-3.2.1.tgz"
cat > "$tmp/make/rust-x/install.sh" << 'SH'
for word; do case "$word" in --prefix=*) to="${word#*=}" ;; esac; done
mkdir -p "$to/bin" && touch "$to/bin/cargo" "$to/bin/rustc"
SH
target="$(node -e 'const s = require("node:fs").readFileSync(process.argv[1], "utf8"); console.log(new RegExp(`"${process.argv[2]}": \\[\\s*"([^"]+)"`).exec(s)?.[1] ?? "")' "$here/tools.cjs" "$platform")"
[[ -n "$target" ]] || { echo "FAIL tools.cjs has no Rust for $platform"; exit 1; }
rust="rust-$(sed -nE 's/^  version: "([0-9.]+)",$/\1/p' "$here/tools.cjs")-$target.tar.xz"
tar -cJf "$tmp/net/$rust" -C "$tmp/make" rust-x || exit 1
# The tool knows the made-up Rust's checksum in place of the real one, and nothing else is changed.
node -e 'const [from, to, target, is] = process.argv.slice(1), fs = require("node:fs"), s = fs.readFileSync(from, "utf8");
  const other = s.replace(new RegExp(`("${target}",\\s*")[0-9a-f]{64}"`), (all, before) => `${before}${is}"`); if (other === s) process.exit(1); fs.writeFileSync(to, other);' \
  "$here/tools.cjs" "$tmp/whole.cjs" "$target" "$(sum "$rust" sha256 hex)" || { echo "FAIL fixture: Rust's checksum"; exit 1; }

any="sha512-$(printf 'A%.0s' {1..86})=="
cat > "$tmp/lock.yaml" << YAML
---
lockfileVersion: '9.0'

packages:

  '@pnpm/exe.$platform@3.2.1':
    resolution: {integrity: sha512-$(sum "exe.$platform-3.2.1.tgz" sha512 base64)}

  pnpm@3.2.1:
    resolution: {integrity: sha512-$(sum pnpm-3.2.1.tgz sha512 base64)}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

overrides:
  left: 1.0.0

importers:

  .:
    devDependencies:
      other:
        specifier: ^1.0.0
        version: 1.0.0
      vite-plus:
        specifier: 'catalog:'
        version: 1.2.3(other@1.0.0(patch_hash=ab12))

  apps/web:
    dependencies:
      other:
        specifier: ^1.0.0
        version: 1.0.0

packages:

  '@our/folder@file:apps/folder':
    resolution: {directory: apps/folder, type: directory}

  far@3.0.0:
    resolution: {integrity: $any}

  other@1.0.0:
    resolution: {integrity: $any}

  real@2.0.0:
    resolution: {integrity: $any}

  vite-plus@1.2.3:
    resolution: {integrity: $any}

snapshots:

  '@our/folder@file:apps/folder':
    dependencies:
      far: 3.0.0

  far@3.0.0: {}

  other@1.0.0(patch_hash=ab12):
    optionalDependencies:
      '@short/name': real@2.0.0

  real@2.0.0:
    optional: true

  vite-plus@1.2.3(other@1.0.0(patch_hash=ab12)):
    dependencies:
      other: 1.0.0(patch_hash=ab12)
    transitivePeerDependencies:
      - far
YAML

tool="$tmp/whole.cjs"
# run [<lockfile>] [<vite-plus version>]: $rc, $said and what is in $tmp/new
run() {
  rm -rf "${tmp:?}/new" "$SEEN" "$tmp/net/asked"
  said="$(node --require "$tmp/net.cjs" "$tool" "${1:-$tmp/lock.yaml}" 3.2.1 "${2:-1.2.3}" "$tmp/new" rust 2>&1)"; rc=$?
}
# stops <name> <words>: the last run stopped with them, and left no program that a build would find.
stops() { [[ $rc == 1 && "$said" == *"$2"* && ! -e "$tmp/new/rust" ]] && ok "$1" || no "$1" "exit $rc" "$said"; }
# other <file> <words...>: that file from the network is another one while the words run.
other() { local file="$tmp/net/$1"; shift; cp "$file" "$tmp/keep"; echo "one more line" >> "$file"; "$@"; mv "$tmp/keep" "$file"; }
# lock <sed's words>: a lockfile changed that way, which must differ.
lock() { sed -E "$1" "$tmp/lock.yaml" > "$tmp/other.yaml"; ! cmp -s "$tmp/lock.yaml" "$tmp/other.yaml" || no "fixture: $1 changes nothing"; }

run
[[ $rc == 0 && -z "$(for name in bin/{pnpm,pn,pnpx,pnx,vp,vpr,vpx} rust/bin/{cargo,rustc}; do [[ -e "$tmp/new/$name" ]] || echo "$name"; done)" ]] &&
  ok "all the tools are there" || no "all the tools are there" "exit $rc" "$said" "$(ls "$tmp/new" "$tmp/new/bin" 2>&1)"
[[ "$(sort "$tmp/net/asked")" == "$(printf '%s\n' "https://registry.npmjs.org/@pnpm/exe.$platform/-/exe.$platform-3.2.1.tgz" https://registry.npmjs.org/pnpm/-/pnpm-3.2.1.tgz "https://static.rust-lang.org/dist/$rust" | sort)" ]] &&
  ok "from npm's and Rust's own addresses" || no "from npm's and Rust's own addresses" "$(cat "$tmp/net/asked")"
flags() { grep -qx -- --frozen-lockfile "$SEEN/args" && grep -qx -- --ignore-scripts "$SEEN/args"; }
flags && ok "vite-plus comes by the lockfile alone, and no install script runs" || no "vite-plus comes by the lockfile alone, and no install script runs" "$(cat "$SEEN/args")"
[[ "$(sed -n '/^importers:/,/^packages:/p' "$SEEN/pnpm-lock.yaml")" == $'importers:\n\n  .:\n    dependencies:\n      vite-plus:\n        specifier: 1.2.3\n        version: 1.2.3(other@1.0.0)\n\npackages:' ]] &&
  ! grep -q 'patch_hash\|^overrides' "$SEEN/pnpm-lock.yaml" && [[ "$(grep -c "integrity: $any" "$SEEN/pnpm-lock.yaml")" == 3 ]] &&
  ok "that lockfile is upstream's for vite-plus alone, with its checksums" || no "that lockfile is upstream's for vite-plus alone, with its checksums" "$(cat "$SEEN/pnpm-lock.yaml")"
# Every package below it once, by dependencies, optional ones and other names, and none that only the project needs.
below() { [[ "$(sed -nE "s/^  ([^ .].*):( \\{\\})?$/\1/p" "$SEEN/pnpm-lock.yaml" | tr '\n' ' ')" == "other@1.0.0 real@2.0.0 vite-plus@1.2.3 other@1.0.0 real@2.0.0 vite-plus@1.2.3(other@1.0.0) " ]] || no "$1" "$(cat "$SEEN/pnpm-lock.yaml" 2>&1)"; }
name="it has every package below vite-plus and no other"; before=$fail; below "$name"; ((fail > before)) || ok "$name"

content() { run; stops "another file than the lockfile's or Rust's ends it" "is not the file we know"; }
pnpm_other() { other pnpm-3.2.1.tgz content; }; pnpm_other
other "exe.$platform-3.2.1.tgz" content; other "$rust" content
no_sum() { lock '/^  pnpm@3.2.1:/,/^$/ s/integrity: [^}]*/tarball: x/'; run "$tmp/other.yaml"; stops "no checksum for pnpm: it stops" "no single checksum for pnpm@3.2.1"; }; no_sum
two_sums() { { cat "$tmp/lock.yaml"; } | awk '{print} /^  pnpm@3.2.1:/ {print "    resolution: {integrity: '"$any"'}"; print ""; print "  pnpm@3.2.1:"}' > "$tmp/other.yaml"; run "$tmp/other.yaml"; stops "two checksums for pnpm: it stops" "no single checksum for pnpm@3.2.1"; }; two_sums
unheld() { lock '/^  other@1.0.0:/,/^$/ s/integrity: [^}]*/tarball: https:\/\/example.invalid\/x.tgz/'; run "$tmp/other.yaml"; stops "a package without a checksum: it stops" "no single checksum for other@1.0.0"; }; unheld
more_lines() { lock '/^  real@2.0.0:/,/^$/ s/(resolution:) [{](integrity: [^}]*)[}]/\1\n      \2/'; run "$tmp/other.yaml"; stops "a checksum in another form than the one line: it stops" "no single checksum for real@2.0.0"; }; more_lines
no_entry() { lock '/^snapshots:/,$ s/^  real@2.0.0:/  real@2.0.1:/'; run "$tmp/other.yaml"; stops "a package that has no entry: it stops" "no entry for real@2.0.0"; }; no_entry
run "$tmp/lock.yaml" 1.2.4; stops "another vite-plus than the lockfile's: it stops" "the lockfile's own vite-plus is not 1.2.4"
FAKE_PNPM=1 run; stops "an install that failed ends it" "Command failed"
mkdir "$tmp/there"; said="$(node --require "$tmp/net.cjs" "$tool" "$tmp/lock.yaml" 3.2.1 1.2.3 "$tmp/there" 2>&1)"; rc=$?; stops "a folder that is there already is not used" "EEXIST"

# hash [<lockfile>]: $said, the hash alone, and $rc.
hash() { rm -rf "${tmp:?}/new" "$SEEN" "$tmp/net/asked"; said="$(node --require "$tmp/net.cjs" "$tool" --hash "${1:-$tmp/lock.yaml}" 3.2.1 1.2.3 2> "$tmp/err")"; rc=$?; }
hash; whole="$said"
[[ $rc == 0 && "$whole" =~ ^[0-9a-f]{64}$ && ! -e "$tmp/net/asked" && ! -e "$SEEN" ]] && ok "the hash of its list alone: nothing is fetched or installed" || no "the hash of its list alone: nothing is fetched or installed" "exit $rc" "$said" "$(cat "$tmp/err")"
# changes <name> <yes or no> <sed's words>: whether the hash is another one for that lockfile.
changes() { hash; whole="$said"; lock "$3"; hash "$tmp/other.yaml"; [[ $rc == 0 && "$said" =~ ^[0-9a-f]{64}$ && "$([[ "$said" == "$whole" ]] && echo no || echo yes)" == "$2" ]] && ok "$1" || no "$1" "exit $rc" "$said, before: $whole" "$(cat "$tmp/err")"; }
hash_below() { changes "another package below vite-plus: another hash" yes '/^  real@2.0.0:/,/^$/ s/sha512-A/sha512-B/'; }; hash_below
hash_pnpm() { changes "another pnpm: another hash" yes '/^  pnpm@3.2.1:/,/^$/ s/sha512-..../sha512-AbCd/'; }; hash_pnpm
hash_far() { changes "another package that only the project needs: the same hash" no '/^  far@3.0.0:/,/^$/ s/sha512-A/sha512-B/'; }; hash_far
hash_none() { lock '/^  real@2.0.0:/,/^$/ s/integrity: [^}]*/tarball: x/'; hash "$tmp/other.yaml"; [[ $rc == 1 && -z "$said" ]] && ok "a list that is refused has no hash" || no "a list that is refused has no hash" "exit $rc" "$said"; }; hash_none
for words in "--hash $tmp/lock.yaml 3.2.1 1.2.3 $tmp/new" "$tmp/lock.yaml 3.2.1 1.2.3"; do
  # shellcheck disable=SC2086
  said="$(node --require "$tmp/net.cjs" "$tool" $words 2>&1)"; rc=$?; stops "a hash into a folder, or tools into none: it stops" "usage:"
done

# without <check> <text> <replacement>: the check must be red on a tool that says the replacement.
without() {
  tool="$tmp/broken.cjs"
  node -e 'const [from, to, text, other] = process.argv.slice(1), fs = require("node:fs"), s = fs.readFileSync(from, "utf8");
    if (s.split(text).length !== 2) process.exit(1); fs.writeFileSync(to, s.replace(text, () => other));' "$tmp/whole.cjs" "$tool" "$2" "$3" ||
    { echo "FAIL the break no longer applies: $1"; fail=1; return; }
  if (fail=0; "$1" > /dev/null; ((fail == 1))); then echo "ok   red without its refusal: $1"; else echo "FAIL green without its refusal: $1"; fail=1; fi
}
frozen() { run; flags || no "flags"; }
without pnpm_other 'if (is !== checksum) stop(' 'if (false) stop('
without no_sum 'if (found.length !== 1) stop(' 'if (false) stop('
without two_sums 'if (found.length !== 1) stop(' 'if (found.length === 0) stop('
without unheld 'integrity(project, of);' ''
without more_lines 'integrity(project, of);' ''
without no_entry 'if (!lines || !packages.has(of)) stop(' 'if (!lines) continue; if (!packages.has(of)) stop('
followed() { run; below "followed"; }
without followed '(?:d|optionalD)ependencies' 'dependencies'
without followed '/^@|^[^(:]*@/.test(to) ? to : ' ''
without followed 'names.has(name) ?' 'true ?'
without hash_below '[...sums, lock]' '[...sums]'
without hash_pnpm '[...sums, lock]' '[lock]'
without hash_far 'names.has(name) ?' 'true ?'
without frozen '"--frozen-lockfile",' ''
without frozen '"--ignore-scripts",' ''

((fail == 0)) && echo "tools: all passed" || echo "tools: FAILED"
exit "$fail"
