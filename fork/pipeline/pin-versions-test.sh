#!/usr/bin/env bash
# Tests for fork/pipeline/pin-versions.cjs and pinned.sh, on a made-up lockfile; then the pin with one of its
# refusals taken out at a time, which the check of that name must notice. No network, nothing is installed,
# seconds. Usage: bash fork/pipeline/pin-versions-test.sh
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)" || exit 1; trap 'rm -rf "${tmp:?}"' EXIT
fail=0
co="$tmp/co" pin="$here/pin-versions.cjs"
# The yaml package is a stand-in that reads JSON, which is YAML too.
mkdir -p "$co/apps/server/node_modules/yaml" "$co/fork/pipeline"
echo 'exports.parseAllDocuments = (s) => s.split("\n---\n").map((d) => ({ toJS: () => JSON.parse(d) }));' > "$co/apps/server/node_modules/yaml/index.js"
cat > "$co/pnpm-lock.yaml" << 'JSON'
{"packages":{}}
---
{"importers":{
  "apps/server":{"dependencies":{"pty":{"specifier":"^1.0.0","version":"1.2.0(patch_hash=ab)"},"both":{"version":"1.0.0"}}},
  "apps/desktop":{"devDependencies":{"shell":{"version":"44.0.0(color@8.0.0)"}},"dependencies":{"both":{"version":"2.0.0"}}}},
 "packages":{"pty@1.2.0":{"resolution":{"integrity":"h1"}},"agent@4.1.8":{"resolution":{"integrity":"h2"}}},
 "snapshots":{"pty@1.2.0(patch_hash=ab)":{"dependencies":{"agent":"4.1.8(x@1.0.0)","math":"llm-math@3.1.0"},"optionalDependencies":{"native":"1.0.0"}}}}
JSON
# hook <code>: runs it with the hooks as `h`; prints its answer, or the error's text.
hook() { PIN_VERSIONS_TO="$co" node -e 'try { const h = require(process.argv[1]).hooks; console.log(JSON.stringify(eval(process.argv[2]))); } catch (e) { console.log(e.message); }' "$pin" "$1"; }
chosen() { hook "h.afterAllResolved({packages:{$1}}) && 'taken'"; }
is() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1"; printf '  want: %s\n  got:  %s\n' "$3" "$2"; fail=1; fi; }

another() { is "a version the lockfile does not have ends the install" "$(chosen '"agent@4.1.11":{resolution:{integrity:"h2"}}')" "pin-versions: agent@4.1.11 is not in the lockfile"; }
content() { is "so does other content under a known number" "$(chosen '"agent@4.1.8":{resolution:{integrity:"h9"}}')" "pin-versions: agent@4.1.8 has other content than the lockfile says"; }
nothing() { is "and an install in which nothing was chosen" "$(chosen '')" "pin-versions: no package was chosen"; }

is "the build's folder gets the apps' versions, and keeps what they do not agree on" \
  "$(hook 'h.readPackage({name:"t3-runtime",version:"0.0.1",dependencies:{pty:"^1.0.0",both:"^1.0.0",extra:"3.0.0"},devDependencies:{shell:"^44.0.0"}})')" \
  '{"name":"t3-runtime","version":"0.0.1","dependencies":{"pty":"1.2.0","both":"^1.0.0","extra":"3.0.0"},"devDependencies":{"shell":"44.0.0"}}'
is "a package gets the versions the lockfile has below it" \
  "$(hook 'h.readPackage({name:"pty",version:"1.2.0",dependencies:{agent:"^4.0.0",math:"^3.0.0"},optionalDependencies:{native:"^1.0.0"}})')" \
  '{"name":"pty","version":"1.2.0","dependencies":{"agent":"4.1.8","math":"npm:llm-math@3.1.0"},"optionalDependencies":{"native":"1.0.0"}}'
is "what is as the lockfile says is taken" "$(chosen '"pty@1.2.0(patch_hash=ab)":{resolution:{integrity:"h1"}},"agent@4.1.8":{resolution:{integrity:"h2"}}')" '"taken"'
another; content; nothing
is "without the checkout it does not start" "$(co="" hook 1)" "pin-versions: PIN_VERSIONS_TO is not set"
cp "$here/pinned.sh" "$co/fork/pipeline/"
is "pinned.sh hands both settings to the command, from any folder" \
  "$(cd / && bash "$co/fork/pipeline/pinned.sh" env | grep -E '^(PNPM_|PIN_)' | sort)" \
  "PIN_VERSIONS_TO=$(cd "$co" && pwd)"$'\n'"PNPM_CONFIG_GLOBAL_PNPMFILE=$(cd "$co" && pwd)/fork/pipeline/pin-versions.cjs"

# without <check> <text> <replacement>: the check must be red on a pin that says the replacement.
without() {
  pin="$tmp/broken.cjs"
  node -e 'const [from, to, text, other] = process.argv.slice(1), fs = require("node:fs"), s = fs.readFileSync(from, "utf8");
    if (s.split(text).length !== 2) process.exit(1); fs.writeFileSync(to, s.replace(text, () => other));' "$here/pin-versions.cjs" "$pin" "$2" "$3" ||
    { echo "FAIL the break no longer applies: $1"; fail=1; return; }
  if (fail=0; "$1" > /dev/null; ((fail == 1))); then echo "ok   red without its refusal: $1"; else echo "FAIL green without its refusal: $1"; fail=1; fi
}
without another 'if (!ours) wrong.push(`${bare(key)} is not in the lockfile`);' 'if (!ours) continue;'
without content 'resolution?.integrity !== ours' 'false'
without nothing '.length === 0) wrong.push' '.length < 0) wrong.push'

((fail == 0)) && echo "pin-versions: all passed" || echo "pin-versions: FAILED"
exit "$fail"
