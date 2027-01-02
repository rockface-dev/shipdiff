#!/usr/bin/env bash
# Tests fork/brand/icons.ts, the part of fork/apply.ts that puts our icons over upstream's and
# stops when upstream moves or resizes one, and names one it adds. Each case changes one thing in a small tree made
# from this checkout's lists; Node and git only, about three seconds. Usage: fork/brand/icons-test.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT

cat > "$tmp/case.ts" << 'TS'
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
const [here, tree] = process.argv.slice(2) as [string, string];
const { ADDED, checkIconsInTree, iconFiles, REPLACED } = await import(`${here}/fork/brand/icons.ts`);
if (process.argv[4] === "make") {
  // Upstream's side of the tree: our own pictures under upstream's names, which have its sizes.
  for (const [target, source] of Object.entries(REPLACED as Record<string, string>)) {
    NodeFS.mkdirSync(NodePath.dirname(`${tree}/${target}`), { recursive: true });
    NodeFS.copyFileSync(`${here}/fork/brand/icons/files/${source}`, `${tree}/${target}`);
  }
  NodeFS.cpSync(`${here}/fork/brand/icons`, `${tree}/fork/brand/icons`, { recursive: true });
  console.log(Object.keys(REPLACED).length + Object.keys(ADDED).length);
} else {
  const failures: Array<string> = [];
  const added: Array<string> = [];
  const pictures: Map<string, Buffer> = iconFiles(tree, failures);
  const tracked = NodeFS.readdirSync(tree, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => NodePath.relative(tree, NodePath.join(entry.parentPath, entry.name)));
  const read = (file: string) => pictures.get(file) ?? NodeFS.readFileSync(`${tree}/${file}`);
  checkIconsInTree(tracked, read, failures, added);
  failures.push(...added.map((place) => `only named: ${place}`));
  console.log(failures.length === 0 ? `clean ${pictures.size}` : failures.join("\n"));
}
TS
clean="clean $(node "$tmp/case.ts" "$here" "$tmp/base" make)"

passed=0 failed=0
# expect <name> <text the answer must hold, and nothing else be wrong> <change, run in the tree>
expect() {
  local tree="$tmp/tree" said
  rm -rf "$tree" && cp -r "$tmp/base" "$tree"
  (cd "$tree" && eval "$3")
  said="$(node "$tmp/case.ts" "$here" "$tree")"
  if [[ "$said" == *"$2"* && "$(wc -l <<< "$said")" == 1 ]]; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
    printf 'FAIL %s\n  wanted: %s\n  got: %s\n' "$1" "$2" "$said"
  fi
}
letters='M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509Z'
expect "an unchanged tree" "$clean" :
expect "upstream adds an icon" "only named: assets/prod/watch-1024.png: a picture of upstream's that" \
  'cp assets/prod/black-ios-1024.png assets/prod/watch-1024.png'
expect "upstream makes a maskable icon of its own" "icon-maskable-192x192.png: upstream has a picture of this name now" \
  'cp fork/brand/icons/files/dev/maskable-192.png apps/web/public/icon-maskable-192x192.png'
expect "upstream adds a Mac icon catalog" "only named: assets/dev/Assets.car: a picture of upstream's that" \
  'cp assets/nightly/Assets.car assets/dev/Assets.car'
expect "upstream adds a layer" "only named: assets/prod/app-icon.icon/Assets/ring.svg: a picture of upstream's that" \
  'echo "<svg/>" > assets/prod/app-icon.icon/Assets/ring.svg'
expect "upstream adds an icon in the web app" "only named: apps/web/src/assets/badge.webp: a picture of" \
  'mkdir -p apps/web/src/assets; echo x > apps/web/src/assets/badge.webp'
expect "upstream removes an icon" "assets/nightly/nightly-windows.ico: upstream's icon is gone" \
  'rm assets/nightly/nightly-windows.ico'
expect "upstream makes an icon another size" "icon is 32x32, ours is 180x180" \
  'cp assets/dev/blueprint-web-favicon-32x32.png assets/dev/blueprint-web-apple-touch-180.png'
expect "upstream makes an .ico of other sizes" "icon is 32x32, ours is icons of 16x16" \
  'cp assets/dev/blueprint-web-favicon-32x32.png assets/dev/blueprint-windows.ico'
# An .ico's list: 16 bytes for each picture from byte 6 on, its width first and then its height.
# (head before tail: the other way round, tail is now and then killed by the pipe head has left.)
expect "upstream orders an .ico's pictures another way" "$clean" \
  'f=assets/prod/t3-black-windows.ico; { head -c 6 "$f"; head -c 38 "$f" | tail -c 16; head -c 22 "$f" | tail -c 16; tail -c +39 "$f"; } > x; mv x "$f"'
expect "upstream makes one picture of an .ico less high" "icon is icons of 16x15, " \
  'printf "\x0f" | dd of=assets/prod/t3-black-windows.ico bs=1 seek=7 conv=notrunc status=none'
expect "one of our pictures is missing" "prod/logo.svg: missing; run" \
  'rm fork/brand/icons/files/prod/logo.svg'
expect "upstream draws its letters somewhere new" "Boot.tsx: still draws upstream's logo" \
  'mkdir -p apps/web/src; echo "<path d=\"$letters\"/>" > apps/web/src/Boot.tsx'
expect "the letters as an Android vector" "splash.kt: still draws upstream's logo" \
  'mkdir -p apps/mobile; echo "${letters/ /,}" > apps/mobile/splash.kt'
expect "the logo in block characters" "setup.sh: still draws upstream's logo" \
  'mkdir -p scripts; echo "echo \"██████████ ████████ \"" > scripts/setup.sh'
expect "the logo in the signs PowerShell turns into blocks" "setup.ps1: still draws upstream's logo" \
  'mkdir -p scripts; echo "\"########## ######## \"," > scripts/setup.ps1'
expect "the letters on a site this fork does not publish" "$clean" \
  'mkdir -p apps/docs; echo "$letters" > apps/docs/logo.astro'
expect "a picture loaded from upstream's site" "Mail.ts: loads a picture of upstream's, https://t3.codes/a.png" \
  'mkdir -p infra; echo "const a = \"https://t3.codes/a.png\";" > infra/Mail.ts'
expect "a link to upstream's picture in the documentation" "$clean" \
  'mkdir -p docs/user infra; echo "[a](https://t3.codes/a.png)" | tee docs/user/a.html infra/README.md > /dev/null'
expect "another company's logo" "$clean" \
  'mkdir -p apps/web/src/components/mcp/logos; echo x > apps/web/src/components/mcp/logos/gpt3.png'
for file in docs/user/images/new.webp .github/readme/film.mp4 docs/internals/images/a.png; do
  expect "upstream adds a picture to its pages: $file" "only named: $file: a picture of upstream's that" \
    "mkdir -p ${file%/*}; echo x > $file"
done
expect "the pictures of its pages that are known" "$clean" \
  'mkdir -p docs/user/images; touch docs/user/images/{how-it-works.svg,provider-instance-card.webp}'
expect "a page shows a screenshot of upstream's app again" "docs/user/faq.md: shows a screenshot of upstream's app, right-panel.webp" \
  'mkdir -p docs/user; echo "![x](./images/right-panel.webp)" > docs/user/faq.md'
expect "a new picture whose name ends like one of them, and a page that only names one" "only named: docs/user/images/bottom-right-panel.webp: a picture of upstream's that" \
  'mkdir -p docs/user/images; touch docs/user/images/bottom-right-panel.webp; echo "![x](./images/bottom-right-panel.webp) once right-panel.webp" > docs/user/faq.md'
expect "one of them in a folder our programs are built from" "only named: apps/web/public/docs/user/images/right-panel.webp: a picture of upstream's that" \
  'mkdir -p apps/web/public/docs/user/images; touch apps/web/public/docs/user/images/right-panel.webp'
expect "a page shows a picture from elsewhere" "only named: README.md: shows a picture from elsewhere, https://t3.codes/a.png" \
  'echo "<img width=\"9\" src=\"https://t3.codes/a.png\" />" > README.md'
for name in t3.png app-T3Mark.svg myt3code.png pingdotgg.webp; do
  expect "upstream's own among the other companies' logos: $name" "only named: apps/web/src/components/mcp/logos/$name: a picture of upstream's that" \
    "mkdir -p apps/web/src/components/mcp/logos; echo x > apps/web/src/components/mcp/logos/$name"
done
expect "a file type's icon" "$clean" \
  'mkdir -p apps/mobile/assets/file-icons; echo x > apps/mobile/assets/file-icons/new.png'
# Wrapped places the letters by their box (fork/apply.ts): our mark fills it, left, top and bottom, and is as
# wide as its own shape says. A curve never leaves the box of its points, so their box is enough here.
said="$(node -e 'import(process.argv[1]).then(({ LETTERS_BOX, MARK_BOX, markInLettersBox }) => {
  const x = [], y = [];
  for (const [, c, rest] of markInLettersBox(process.argv[2]).matchAll(/([MLHVQCZ])([^MLHVQCZ]*)/g)) {
    const v = rest.trim() ? rest.trim().split(" ").map(Number) : [];
    v.forEach((n, i) => (c === "V" || (c !== "H" && i % 2) ? y : x).push(n));
  }
  const right = LETTERS_BOX.x + (LETTERS_BOX.height * MARK_BOX.width) / MARK_BOX.height;
  const wide = Math.abs(Math.max(...x) - right) < 0.001 ? "as wide" : `${Math.max(...x)}, not ${right}`;
  console.log([Math.min(...x), Math.min(...y), Math.max(...y), wide].join(" "));
})' "$here/fork/brand/icons.ts" "$here")"
if [[ "$said" == "15.5309 37 93.96 as wide" ]]; then passed=$((passed + 1)); else
  failed=$((failed + 1)); printf 'FAIL our mark in the letters'"'"' box\n  got: %s\n' "$said"; fi
# boxed <name> <a drawing's path> <what comes back, or what it stops with>
boxed() {
  local said
  mkdir -p "$tmp/drawing/fork/brand/icons"
  printf '<svg viewBox="0 0 128 128"><path d="%s"/></svg>\n' "$2" > "$tmp/drawing/fork/brand/icons/mark.svg"
  said="$(node -e 'import(process.argv[1]).then(({ markInLettersBox }) => console.log(markInLettersBox(process.argv[2])))
    .catch((error) => console.log(error.message))' "$here/fork/brand/icons.ts" "$tmp/drawing")"
  if [[ "$said" == "$3" ]]; then passed=$((passed + 1)); else
    failed=$((failed + 1)); printf 'FAIL %s\n  wanted: %s\n  got: %s\n' "$1" "$3" "$said"; fi
}
boxed "both kinds of curve" "M8 8Q8 120 120 120C120 64 64 8 8 8Z" \
  "M15.5309 37Q15.5309 93.96 72.4909 93.96C72.4909 65.48 44.0109 37 15.5309 37Z"
boxed "an arc, whose numbers are not all points" "M8 8A56 56 0 0 1 120 120Z" \
  "fork/brand/icons/mark.svg: a command other than absolute M L H V Q C Z"
echo "icons-test: $passed passed, $failed failed"
((failed == 0))
