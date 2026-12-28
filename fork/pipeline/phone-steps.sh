#!/usr/bin/env bash
# Our iPhone app (fork/README.md, "The phone app"), in a fresh checkout of this commit that is thrown
# away afterwards. It runs upstream's code and its packages' install scripts, so nothing secret is on
# the machine: signing and the upload to Apple happen elsewhere, with what `archive` leaves.
#
#   fork/pipeline/phone-steps.sh prepare [version]   on Linux or macOS: the native project, the app's
#                                                    code and its settings, each read for upstream's names
#   fork/pipeline/phone-steps.sh archive             then, on macOS: fork-out/phone/app.xcarchive, and beside it
#                                                    main.jsbundle.map, which reads its crash reports
#
# The last thing `prepare` writes is fork-out/phone/settings.env: every setting the app was prepared
# with. `archive` builds with those alone, and refuses when the environment says something else.
# From outside: <prefix>APPLE_TEAM_ID for `archive`, and, if wanted, <prefix>IOS_BUILD_NUMBER for
# `prepare` (Apple takes each number once; made from the version if unset).
# macOS brings bash 3.2: no associative array, no mapfile.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
die() { echo "phone-steps.sh: $*" >&2; exit 1; }
out="$PWD/fork-out/phone" app="$PWD/apps/mobile"
prepared="$out/settings.env"
# What must be nowhere: upstream's Apple team, store entry, Expo account and project, and hosts.
upstreams='ARK85ZXQ4Z|6787819824|pingdotgg/t3code/releases|u\.expo\.dev|d763fcb8-d37c-41ea|com\.t3tools\.t3code|(app|clerk|relay)\.t3\.codes'
no_upstream_ids() {
  local found rc=0
  found="$(grep -rlaE "$upstreams" "$1")" || rc=$?
  ((rc != 0)) || die "upstream's ids or hosts are in:"$'\n'"$found"
  ((rc == 1)) || die "could not read all of $1 (grep: exit $rc)"
}
# Expo's bundler puts these into the app's code by itself, whatever the settings say.
no_public_settings() {
  local name
  for name in $(compgen -e | grep '^EXPO_PUBLIC_'); do
    die "$name is set: unset it, Expo would build it into the app"
  done
}
# The sentences the phone asks its owner's leave with. A plugin that is given none, or under a name it
# does not know, writes the Xcode project's name, which has no space in it: as $(PRODUCT_NAME), which
# only Xcode fills in. Asked here, before anything is bundled.
permission_texts() {
  local project texts wrong
  project="$(basename "$app"/ios/*.xcodeproj .xcodeproj)"
  texts="$(tr '\n' ' ' < "$app/ios/$project/Info.plist" |
    grep -oE '<key>NS[A-Za-z]+UsageDescription</key>[[:space:]]*<string>[^<]*</string>')" ||
    die "no sentence to ask leave with in $app/ios/$project/Info.plist"
  wrong="$(grep -E "\\$\(|$project" <<< "$texts" || true)"
  [[ -z "$wrong" ]] || die "the phone would ask with the project's name, not ours (fork/phone.ts):"$'\n'"$wrong"
  grep -qE '<key>NSFaceIDUsageDescription</key>[[:space:]]*<string>[^<]*[^<[:space:]][^<]*</string>' <<< "$texts" ||
    die "the app has no sentence for Face ID (fork/phone.ts)"
}
# What Xcode has Expo put into the app as its settings, made the same way.
app_settings() {
  mkdir -p "$1"
  node "$app/node_modules/expo-constants/scripts/getAppConfig.js" "$app" "$1" ios false production
}

prepare() {
  rm -f "$prepared"
  no_public_settings
  # No account, no question, no word to Expo; and the version in place of a fingerprint of the native
  # code, which only updates over the air need.
  export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 EXPO_OFFLINE=1 APP_VARIANT=production \
    MOBILE_VERSION_POLICY=appVersion NODE_ENV=production
  vp install --filter=@t3tools/scripts... --filter=@t3tools/web... --filter=@t3tools/mobile...
  # shellcheck source=version.sh
  source fork/pipeline/version.sh "${1:-}"
  local number="${name_setting_prefix}IOS_BUILD_NUMBER"
  # The App Store's version is three numbers alone; the day and run of a nightly make the build number.
  export "${name_setting_prefix}MOBILE_VERSION=${version%%-*}"
  [[ -n "${!number:-}" ]] || {
    [[ "$version" =~ -nightly\.([0-9]{8}\.[0-9]+)$ ]] || die "$version is no nightly: give $number"
    export "$number=${BASH_REMATCH[1]}"
  }
  unset "${name_setting_prefix}APPLE_TEAM_ID"
  node fork/phone.ts
  node scripts/generate-mobile-wrapped.ts
  rm -rf "$out" "$app/ios"
  mkdir -p "$out/read"
  (
    cd "$app"
    npx --no-install expo prebuild --platform ios --no-install
    permission_texts
    # As text, not as the phone's bytecode, so that it can be read below. --clear: Metro's cache does
    # not notice that the renaming changed.
    npx --no-install expo export --clear --platform ios --no-bytecode --output-dir "$out/read/js"
    # What Xcode has Expo make of the widgets for the Home Screen.
    node node_modules/expo-widgets/scripts/build-layout-registry.mjs . ios "$out/read/widgets.json"
  )
  app_settings "$out/read/settings"
  cp -R "$app/ios" "$out/read/ios"
  no_upstream_ids "$out/read"
  node fork/brand/audit.ts --report "$out/names.json" phone="$out/read"
  node fork/phone-settings.ts write "$out/read/settings/app.config" "$version" > "$prepared.partial"
  mv "$prepared.partial" "$prepared"
  echo "phone-steps.sh: $version (${!number}) is prepared; what was read is in fork-out/phone/read"
}

archive() {
  # It has its name only once it is checked.
  local unchecked="$out/unchecked.xcarchive" map="$out/main.jsbundle.map"
  rm -rf "$out/app.xcarchive" "$unchecked" "$map"
  no_public_settings
  [[ "$(uname -s)" == Darwin ]] || die "only a Mac can build this"
  [[ -d "$app/ios" && -s "$prepared" ]] || die "nothing is prepared here: run prepare to its end first"
  source fork/pipeline/names.sh
  local team_setting="${name_setting_prefix}APPLE_TEAM_ID" name value line version="" number="" all
  local team="${!team_setting:-}"
  [[ "$team" =~ ^[A-Z0-9]{10}$ ]] || die "give $team_setting, ten capitals and digits"
  # Any setting of the app's kind that is not what it was prepared with, one it did not have included.
  all=$'\n'"$(cat "$prepared")"$'\n'
  for name in $(compgen -e | grep -E "^($name_setting_prefix|T3CODE_|T3_SHOWCASE_|VITE_|EXPO_)|^(APP_VARIANT|MOBILE_VERSION_POLICY|NODE_ENV)\$"); do
    [[ "$name" == "$team_setting" || "$all" == *$'\n'"$name=${!name}"$'\n'* ]] ||
      die "the environment's $name is not what the app was prepared with (fork-out/phone/settings.env)"
  done
  # Xcode has Expo read the settings again, and its scripts read this file first.
  local handed="$app/ios/.xcode.env.local"
  printf 'export NODE_BINARY=%q\n' "$(command -v node)" > "$handed"
  # React Native writes the map there, outside the app (react-native-xcode.sh).
  printf 'export SOURCEMAP_FILE=%q\n' "$map" >> "$handed"
  export "$team_setting=$team"
  printf 'export %s=%q\n' "$team_setting" "$team" >> "$handed"
  while IFS= read -r line; do
    name="${line%%=*}" value="${line#*=}"
    case "$name" in
      PREPARED_VERSION) version="$value" ;;
      *)
        [[ "$name" != "${name_setting_prefix}IOS_BUILD_NUMBER" ]] || number="$value"
        export "$name=$value"
        printf 'export %s=%q\n' "$name" "$value" >> "$handed"
        ;;
    esac
  done < "$prepared"
  [[ -n "$version" && -n "$number" ]] || die "$prepared has no version or no build number"
  (cd "$app/ios" && pod install)
  local workspaces=("$app"/ios/*.xcworkspace)
  [[ ${#workspaces[@]} == 1 && -d "${workspaces[0]}" ]] || die "not one workspace in $app/ios"
  # As upstream archives its other phone app (mobile-nitro-cd.yml): signed by nobody, with what each
  # part may do still in it, for `xcodebuild -exportArchive` to sign where the team's key is.
  xcodebuild archive -workspace "${workspaces[0]}" -scheme "$(basename "${workspaces[0]}" .xcworkspace)" \
    -configuration Release -destination "generic/platform=iOS" -archivePath "$unchecked" \
    CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- PROVISIONING_PROFILE_SPECIFIER= PROVISIONING_PROFILE_REQUIRED=NO \
    PROVISIONING_PROFILE_SUPPORTED=NO AD_HOC_CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO \
    DEVELOPMENT_TEAM="$team" AppIdentifierPrefix="$team." CURRENT_PROJECT_VERSION="$number"
  [[ -s "$map" ]] || die "Xcode's build wrote no $map"
  no_upstream_ids "$unchecked"
  node fork/phone-settings.ts same "$out/read/settings/app.config" "$unchecked" "$team"
  mv "$unchecked" "$out/app.xcarchive"
  echo "phone-steps.sh: $version ($number) is in fork-out/phone/app.xcarchive, not signed"
}

case "${1:-}" in
  prepare | archive) "$@" ;;
  *) die "usage: phone-steps.sh prepare [version] | archive" ;;
esac
