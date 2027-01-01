// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node tooling run in a build's checkout: no Effect runtime, only built-ins.
// Makes a build's checkout into our phone app's (fork/README.md, "The phone app"):
// `node fork/phone.ts`, after `node fork/apply.ts --client-hosts` and once for each checkout. What it
// writes is never committed. `--check` writes nothing and says what a build would stop at.
// The sync runs that and goes on, whatever it says: the phone app is not in our releases, and a line
// upstream moves in it must not hold those back. Its own build stops.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { hashWrapper, renameFile, WRAPPER_FILE } from "./brand/phone.ts";
import { applySites, SITES, type Site } from "./brand/sites.ts";

const checkOnly = process.argv.includes("--check");
const root = NodePath.join(import.meta.dirname, "..");
const APP = "apps/mobile";
const CONFIG = `${APP}/app.config.ts`;
const identity = JSON.parse(
  NodeFS.readFileSync(NodePath.join(root, "fork/identity.json"), "utf8"),
) as {
  readonly domain: string;
  readonly releaseRepository: string;
  readonly telemetry: { readonly privacyUrl: string };
  readonly mobile: { readonly projectId: string };
  readonly tools: { readonly server: string };
};
const releases = `https://github.com/${identity.releaseRepository}/releases`;
const expoProject = "d763fcb8-d37c-41ea-a773-b54a0ab4a454";

type Line = readonly [from: string, to: string, count?: Site["count"]];

const LINES: Readonly<Record<string, ReadonlyArray<Line>>> = {
  [CONFIG]: [
    // Expo's account, project and update service are upstream's. We use none: a new version is a new
    // build. The id is ours and only names the app in the address its crash reports go to, our relay.
    ['  owner: "pingdotgg",\n', ""],
    [`      projectId: "${expoProject}",`, `      projectId: "${identity.mobile.projectId}",`],
    [
      `    enabled: repoEnv.T3CODE_MOBILE_UPDATES_ENABLED !== "0",
    url: "https://u.expo.dev/${expoProject}",
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
`,
      "    enabled: false,\n",
    ],
    ['slug: "t3-code"', 'slug: "ship-different"'],
    ['scheme: "t3code-dev"', 'scheme: "shipdiff-dev"'],
    ['scheme: "t3code-preview"', 'scheme: "shipdiff-preview"'],
    ['scheme: "t3code"', 'scheme: "shipdiff"'],
    // Both from outside: fork/pipeline/phone-steps.sh.
    [
      "    bundleIdentifier: iosBundleIdentifier,\n    // Avoid",
      `    bundleIdentifier: iosBundleIdentifier,
    buildNumber: repoEnv.T3CODE_IOS_BUILD_NUMBER ?? "1",
    // Avoid`,
    ],
    ['appleTeamId: ""', "appleTeamId: repoEnv.T3CODE_APPLE_TEAM_ID"],
    // The plugin's own sentence takes the name of the Xcode project, which has no space in it. Written
    // with upstream's name, as the sentences beside it: the names go in afterwards.
    [
      '    "expo-secure-store",\n',
      `    [
      "expo-secure-store",
      { faceIDPermission: "Allow T3 Code to access your Face ID biometric data." },
    ],
`,
    ],
  ],
  // Apple wants SDWebImage's privacy manifest in a new app. Expo's ready-built copy inside these two
  // packages lacks it; built from source, the library brings its own.
  [`${APP}/package.json`]: [
    [
      '        "expo-sharing"\n      ],',
      '        "expo-sharing",\n        "expo-image",\n        "expo-image-manipulator"\n      ],',
    ],
  ],
  // The app's own links. One of the official app's is not ours to open.
  [`${APP}/src/App.tsx`]: [
    ['    "t3code://",\n', '    "shipdiff://",\n'],
    ['    "t3code-dev://",\n', '    "shipdiff-dev://",\n'],
    ['    "t3code-preview://",\n', '    "shipdiff-preview://",\n'],
  ],
  [`${APP}/src/lib/appLinking.ts`]: [["/^t3code(", "/^shipdiff(", 2]],
  // A code from a computer on the official build is read too, as in the web app.
  [`${APP}/src/features/connection/pairing.ts`]: [
    [
      '  "t3code:",\n',
      '  "shipdiff:",\n  "shipdiff-dev:",\n  "shipdiff-preview:",\n  "t3code:",\n',
    ],
  ],
  [`${APP}/src/features/agent-awareness/androidNotifications.ts`]: [
    ['?? "t3code"', '?? "shipdiff"'],
  ],
  [`${APP}/src/widgets/AgentActivity.tsx`]: [["`t3code://${", "`shipdiff://${"]],
  [`${APP}/src/widgets/AgentActivityWidget.tsx`]: [["`t3code://${", "`shipdiff://${"]],
  [`${APP}/src/features/triage/useStartTriage.ts`]: [
    ['const CLI_COMMAND = "npx t3 triage";', 'const CLI_COMMAND = "t3 triage";'],
  ],
  // Samples on the two pages that set how the app looks: a terminal's line and a thread's row.
  [`${APP}/src/features/settings/appearance/components/AppearancePreviews.tsx`]: [
    [">t3code </Text>", ">shipdiff </Text>"],
  ],
  [`${APP}/src/features/settings/SettingsThreadRowsRouteScreen.tsx`]: [
    ['title: "t3code"', 'title: "shipdiff"'],
    ['projectDisplayName: "t3code"', 'projectDisplayName: "shipdiff"'],
    ['kind: "monogram", text: "T3"', 'kind: "monogram", text: "SD"'],
    ['"t3/mobile-workflows"', '"shipdiff/mobile-workflows"', 2],
  ],
  // What a tool's own page is told about the program that shows it, as in the web app.
  [`${APP}/src/features/threads/McpAppWebView.tsx`]: [
    ["userAgent: `t3-code/${", `userAgent: \`${identity.tools.server}/\${`],
  ],
  [`${APP}/src/features/observability/tracing.ts`]: [["t3code-mobile", "shipdiff-mobile"]],
  [`${APP}/src/features/wrapped/WrappedRouteScreen.tsx`]: [
    ["`t3-code-wrapped-${", "`ship-different-wrapped-${"],
  ],
  // One page says who gets what this build sends. The other three are upstream's company's.
  [`${APP}/src/features/settings/lib/legal-document-url.ts`]: [
    [
      'const DEFAULT_MARKETING_SITE_URL = "https://t3.codes";',
      `const DEFAULT_MARKETING_SITE_URL = "https://${identity.domain}";`,
    ],
    [
      'export const LEGAL_URL = marketingSiteDocumentUrl("legal");',
      `export const LEGAL_URL = "${identity.telemetry.privacyUrl}";`,
    ],
  ],
  // A server is offered a newest version only when its updater looks where this build's does, as in the
  // web app (update-own-releases.patch).
  [`${APP}/src/features/settings/useEnvironmentUpdate.ts`]: [
    [
      'import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";\n',
      'import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";\nimport { sharesReleaseRepository } from "@t3tools/shared/cliRelease";\n',
    ],
    [
      "(allowed && config !== null && managedUpdatesDenial(config.managedPolicy, m) === undefined);",
      `(allowed &&
      config !== null &&
      sharesReleaseRepository(config.environment) &&
      managedUpdatesDenial(config.managedPolicy, m) === undefined);`,
    ],
  ],
  // The app is in no store: a rating would go to upstream's.
  [`${APP}/src/features/settings/SettingsAboutRouteScreen.tsx`]: [
    ['import { storeReviewUrl } from "@t3tools/client-runtime/app-store";\n', ""],
    ['import { tryOpenExternalUrl } from "../../lib/openExternalUrl";\n', ""],
    [
      "import { openStorePage, storePlatform, storeUpdateAtom }",
      "import { openStorePage, storeUpdateAtom }",
    ],
    [
      `      <SettingsRow
        icon="star"
        label={gt\`Rate T3 Code\`}
        onPress={() => void tryOpenExternalUrl(storeReviewUrl(storePlatform))}
      />
`,
      "",
    ],
  ],
  "packages/client-runtime/src/appStore.ts": [
    ['"https://apps.apple.com/app/id6787819824"', `"${releases}"`],
    ['"https://play.google.com/store/apps/details?id=com.t3tools.t3code"', `"${releases}"`],
  ],
  // A thread's address, pasted into the composer, becomes a chip.
  [`${APP}/modules/t3-composer-editor/ios/T3ComposerEditorModule.swift`]: [
    ["https://app.t3.codes/threads/", `https://app.${identity.domain}/threads/`],
  ],
  // The page Wrapped shows in the app is the web app's, bundled ahead by this script. Our build runs
  // it again, with our names in the page, its translations and the hashes they are found by.
  "scripts/generate-mobile-wrapped.ts": [
    [
      'import gtConfig from "../apps/web/gt.config.json" with { type: "json" };\n',
      `import { hashPlugin, renameFile, renameSmall } from "../fork/brand/phone.ts";
import gtConfig from "../apps/web/gt.config.json" with { type: "json" };
`,
    ],
    ["plugins: [providerLogos]", "plugins: [hashPlugin, providerLogos]"],
    [
      'const js = result.outputFiles[0]?.text ?? "";',
      'const js = renameSmall(result.outputFiles[0]?.text ?? "", "the page of Wrapped");',
    ],
    [
      "      .readFileString(path.join(catalogs, `${locale}.json`))\n      .pipe(",
      '      .readFileString(path.join(catalogs, `${locale}.json`))\n      .pipe(Effect.map((text) => renameFile(text, "a catalogue of the web app")), ',
    ],
  ],
};

// Text that people read and no bundler does: iOS shows the first, the others are the app's own.
const RENAMED = [
  CONFIG,
  // Expo's plugin makes a widget's layout into one long text before ours sees it.
  `${APP}/src/widgets/AgentActivityWidget.tsx`,
  `${APP}/modules/t3-native-controls/ios/T3NativeControlsModule.swift`,
  `${APP}/modules/t3-native-controls/ios/T3NativeImageViewer.swift`,
];
const CATALOGUES = `${APP}/src/i18n/translations`;
const PROTOCOL = "packages/contracts/src/environment.ts";

const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
const exists = (file: string) => NodeFS.existsSync(NodePath.join(root, file));
const problems: Array<string> = [];
const staged = new Map<string, string>();
const current = (file: string) => staged.get(file) ?? read(file);

function lines(file: string, sites: ReadonlyArray<Site>) {
  if (!exists(file)) {
    problems.push(`${file}: is gone`);
    return;
  }
  const result = applySites(file, current(file), new Map([[file, sites]]));
  problems.push(...result.problems);
  staged.set(file, result.text);
}

for (const [file, list] of Object.entries(LINES)) {
  lines(
    file,
    list.map(([from, to, count]) => ({ from, to, ...(count === undefined ? {} : { count }) })),
  );
}
// The names the system keeps, in what the phone app shares with the others.
for (const [file, sites] of SITES) {
  if (/^(?:packages\/|apps\/web\/src\/components\/wrapped\/)/.test(file)) lines(file, sites);
}
for (const file of [
  ...RENAMED,
  ...NodeFS.readdirSync(NodePath.join(root, CATALOGUES))
    .filter((name) => name.endsWith(".json"))
    .map((name) => `${CATALOGUES}/${name}`),
]) {
  if (!exists(file)) problems.push(`${file}: is gone`);
  else staged.set(file, renameFile(current(file), file));
}

const babel = `${APP}/babel.config.js`;
const upstreamBabel = `${APP}/babel.config.upstream.js`;
if (!/^module\.exports = function \(api\) \{\n {2}api\.cache\(true\);$/m.test(read(babel))) {
  problems.push(`${babel}: is no longer a function that caches for good; read what changed`);
}
staged.set(upstreamBabel, read(babel));
staged.set(
  babel,
  `// Written by fork/phone.ts into this build's checkout.
const upstream = require("./babel.config.upstream.js");
const { phoneNamesPlugin } = require("../../fork/brand/phone.ts");

module.exports = function (api) {
  const settings = upstream(api);
  return { ...settings, plugins: [...settings.plugins, phoneNamesPlugin] };
};
`,
);
staged.set(WRAPPER_FILE, hashWrapper());

// The app connects only to a computer with its own number, and only a new build changes the app's.
// Not asked in a build: that is the cure. The number here is that of the last build in TestFlight.
if (checkOnly && !/^export const ORCHESTRATION_PROTOCOL_VERSION = 2;$/m.test(read(PROTOCOL))) {
  problems.push(
    `${PROTOCOL}: new protocol number; a new phone build goes out before the next release`,
  );
}
if (!checkOnly) {
  if (exists(upstreamBabel)) {
    problems.push("this checkout was prepared before; throw it away and take a fresh one");
  }
  if (!read(CONFIG).includes(`"app.${identity.domain}"`)) {
    problems.push("this checkout does not have our hosts: node fork/apply.ts --client-hosts");
  }
}
if (problems.length > 0) {
  console.error(`fork/phone.ts: ${problems.length} place(s) of the phone app to look at:`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
if (!checkOnly) {
  for (const [file, content] of staged) NodeFS.writeFileSync(NodePath.join(root, file), content);
}
console.log(`fork/phone.ts: ${staged.size} file(s) ${checkOnly ? "would be" : "are"} ours.`);
