// oxlint-disable effecttsgo/node-builtin-import -- Plain Node tooling used by fork/apply.ts before install: no Effect runtime, only built-ins.
// Puts this fork's pictures where upstream keeps its own, and says so when upstream adds, moves or
// resizes one. The pictures are made by fork/brand/render-icons.ts; why and how: fork/README.md, "Icons".
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const ICONS = "fork/brand/icons";

const PRODUCTION = "assets/prod";
const NIGHTLY = "assets/nightly";
const DEVELOPMENT = "assets/dev";
const WEB_PUBLIC = "apps/web/public";
const MOBILE = "apps/mobile/assets";
const NITRO_ANDROID = "apps/mobile-nitro/android/app/src/main/res";
const NITRO_IOS = "apps/mobile-nitro/ios";

/** The layers of the welcome that hold nothing here, and the size of upstream's picture of each. */
export const WELCOME_EMPTY = {
  orbits: "1920x810",
  trail: "240x12",
  light: "192x192",
  mark: "420x324",
  spark: "384x132",
} as const;

// Upstream's file, and the file of ours (under fork/brand/icons/files) that takes its place.
export const REPLACED: Readonly<Record<string, string>> = {
  [`${PRODUCTION}/black-universal-1024.png`]: "prod/tile-1024.png",
  [`${PRODUCTION}/black-macos-1024.png`]: "prod/macos-1024.png",
  [`${PRODUCTION}/black-ios-1024.png`]: "prod/square-1024.png",
  [`${PRODUCTION}/logo.svg`]: "prod/logo.svg",
  [`${PRODUCTION}/t3-black-web-icon-512x512.png`]: "prod/tile-512.png",
  [`${PRODUCTION}/t3-black-web-icon-192x192.png`]: "prod/tile-192.png",
  [`${PRODUCTION}/t3-black-web-apple-touch-180.png`]: "prod/square-180.png",
  [`${PRODUCTION}/t3-black-web-favicon-32x32.png`]: "prod/tile-32.png",
  [`${PRODUCTION}/t3-black-web-favicon-16x16.png`]: "prod/tile-16.png",
  [`${PRODUCTION}/t3-black-web-favicon.ico`]: "prod/tile.ico",
  [`${PRODUCTION}/t3-black-windows.ico`]: "prod/tile.ico",
  [`${PRODUCTION}/app-icon.icon/icon.json`]: "prod/icon.json",
  [`${PRODUCTION}/app-icon.icon/Assets/text.svg`]: "prod/composer-mark.svg",
  // Made by Xcode from the project above (fork/README.md, "Icons"); macOS 26 and newer show it.
  [`${PRODUCTION}/Assets.car`]: "prod/Assets.car",

  [`${NIGHTLY}/nightly-universal-1024.png`]: "nightly/tile-1024.png",
  [`${NIGHTLY}/nightly-macos-1024.png`]: "nightly/macos-1024.png",
  [`${NIGHTLY}/nightly-ios-1024.png`]: "nightly/square-1024.png",
  [`${NIGHTLY}/nightly-web-icon-512x512.png`]: "nightly/tile-512.png",
  [`${NIGHTLY}/nightly-web-icon-192x192.png`]: "nightly/tile-192.png",
  [`${NIGHTLY}/nightly-web-apple-touch-180.png`]: "nightly/square-180.png",
  [`${NIGHTLY}/nightly-web-favicon-32x32.png`]: "nightly/tile-32.png",
  [`${NIGHTLY}/nightly-web-favicon-16x16.png`]: "nightly/tile-16.png",
  [`${NIGHTLY}/nightly-web-favicon.ico`]: "nightly/tile.ico",
  [`${NIGHTLY}/nightly-windows.ico`]: "nightly/tile.ico",
  [`${NIGHTLY}/app-icon.icon/icon.json`]: "nightly/icon.json",
  [`${NIGHTLY}/app-icon.icon/Assets/text.svg`]: "nightly/composer-mark.svg",
  [`${NIGHTLY}/Assets.car`]: "nightly/Assets.car",
  // Layers our icon does not have. A sync cannot delete a file, so each becomes an empty picture.
  [`${NIGHTLY}/app-icon.icon/Assets/background.svg`]: "shared/empty.svg",
  [`${NIGHTLY}/app-icon.icon/Assets/cloud-lower-left.svg`]: "shared/empty.svg",
  [`${NIGHTLY}/app-icon.icon/Assets/cloud-upper-right.svg`]: "shared/empty.svg",

  [`${DEVELOPMENT}/blueprint-universal-1024.png`]: "dev/tile-1024.png",
  [`${DEVELOPMENT}/blueprint-macos-1024.png`]: "dev/macos-1024.png",
  [`${DEVELOPMENT}/blueprint-ios-1024.png`]: "dev/square-1024.png",
  [`${DEVELOPMENT}/blueprint-web-icon-512x512.png`]: "dev/tile-512.png",
  [`${DEVELOPMENT}/blueprint-web-icon-192x192.png`]: "dev/tile-192.png",
  [`${DEVELOPMENT}/blueprint-web-apple-touch-180.png`]: "dev/square-180.png",
  [`${DEVELOPMENT}/blueprint-web-favicon-32x32.png`]: "dev/tile-32.png",
  [`${DEVELOPMENT}/blueprint-web-favicon-16x16.png`]: "dev/tile-16.png",
  [`${DEVELOPMENT}/blueprint-web-favicon.ico`]: "dev/tile.ico",
  [`${DEVELOPMENT}/blueprint-windows.ico`]: "dev/tile.ico",
  [`${DEVELOPMENT}/app-icon.icon/icon.json`]: "dev/icon.json",
  [`${DEVELOPMENT}/app-icon.icon/Assets/text.svg`]: "dev/composer-mark.svg",
  [`${DEVELOPMENT}/app-icon.icon/Assets/background.svg`]: "shared/empty.svg",
  [`${DEVELOPMENT}/app-icon.icon/Assets/annotations.svg`]: "shared/empty.svg",

  // The web app's own copies are the development icon; a release build overwrites them.
  [`${WEB_PUBLIC}/icon-512x512.png`]: "dev/tile-512.png",
  [`${WEB_PUBLIC}/icon-192x192.png`]: "dev/tile-192.png",
  [`${WEB_PUBLIC}/apple-touch-icon.png`]: "dev/square-180.png",
  [`${WEB_PUBLIC}/favicon-32x32.png`]: "dev/tile-32.png",
  [`${WEB_PUBLIC}/favicon-16x16.png`]: "dev/tile-16.png",
  [`${WEB_PUBLIC}/favicon.ico`]: "dev/tile.ico",

  // Screenshots that say upstream's name. No page of ours shows them, so each becomes an empty picture.
  ".github/readme/hero.webp": "shared/empty.svg",
  "docs/user/images/drag-to-settle.webp": "shared/empty.svg",
  "docs/user/images/right-panel.webp": "shared/empty.svg",

  // The window the Mac installer opens.
  "apps/desktop/resources/dmg/dmg-background-latest.svg": "prod/dmg.svg",
  "apps/desktop/resources/dmg/dmg-background-nightly.svg": "nightly/dmg.svg",

  [`${MOBILE}/android-icon-foreground.png`]: "shared/android-foreground.png",
  [`${MOBILE}/android-icon-mark.png`]: "shared/android-mark.png",
  [`${MOBILE}/android-icon-background-nightly.png`]: "nightly/android-background.png",
  [`${MOBILE}/android-icon-background-dev.png`]: "dev/android-background.png",
  [`${MOBILE}/android-notification-icon.png`]: "shared/android-notification.png",
  [`${MOBILE}/splash/welcome-dark.png`]: "shared/splash-dark.png",
  [`${MOBILE}/splash/welcome-light.png`]: "shared/splash-light.png",
  // The welcome is one ship on a plain ground, in the layer that was upstream's sky. What moved over the
  // sky is empty.
  [`${MOBILE}/welcome.jpg`]: "shared/welcome-dark.jpg",
  ...Object.fromEntries(
    (["", "light/"] as const).flatMap((look) => [
      [
        `${MOBILE}/welcome-motion/${look}horizon.jpg`,
        look === "" ? "shared/welcome-dark.jpg" : "shared/welcome-light.jpg",
      ],
      ...Object.entries(WELCOME_EMPTY).map(([layer, size]) => [
        `${MOBILE}/welcome-motion/${look}${layer}.png`,
        `shared/empty-${size}.png`,
      ]),
    ]),
  ),
  [`${MOBILE}/widget/T3Mark.svg`]: "shared/widget-mark.svg",
  "apps/mobile/modules/t3-agent-notifications/android/src/main/res/drawable/agent_activity_mark.xml":
    "shared/status-mark.xml",

  [`${NITRO_ANDROID}/drawable/ic_launcher_foreground.xml`]: "shared/launcher-mark.xml",
  [`${NITRO_ANDROID}/drawable/ic_launcher_monochrome.xml`]: "shared/launcher-mark.xml",
  [`${NITRO_ANDROID}/drawable/agent_activity_mark.xml`]: "shared/status-mark.xml",
  [`${NITRO_ANDROID}/drawable/ic_t3_wordmark.xml`]: "shared/title-mark.xml",
  [`${NITRO_IOS}/ReactNitro/AppIcon.icon/icon.json`]: "prod/icon.json",
  [`${NITRO_IOS}/ReactNitro/AppIcon.icon/Assets/text.svg`]: "prod/composer-mark.svg",
  [`${NITRO_IOS}/ReactNitro/AppIcon.icon/Assets/nitro-badge.svg`]: "shared/empty.svg",
  [`${NITRO_IOS}/ReactNitro/Assets.xcassets/T3Wordmark.imageset/wordmark.svg`]:
    "shared/title-mark.svg",
  [`${NITRO_IOS}/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/T3Mark.svg`]:
    "shared/widget-mark.svg",
};

/**
 * Pictures upstream has none of: the web app's maskable icons, for Android, which cuts its own shape out
 * of them. A release build overwrites them, as it does the web app's other icons (`applyIcons` in apply.ts).
 */
export const ADDED: Readonly<Record<string, string>> = {
  [`${WEB_PUBLIC}/icon-maskable-192x192.png`]: "dev/maskable-192.png",
  [`${WEB_PUBLIC}/icon-maskable-512x512.png`]: "dev/maskable-512.png",
};

// Other companies' logos stay, and a new one of theirs stops nothing. A file there that is named for
// upstream does: it would be upstream's own logo.
const OTHERS_LOGOS =
  /^apps\/(?:mobile\/assets\/(?:antigravity\.png$|(?:context-chip|file|link)-icons\/|icons\/)|mobile-nitro\/src\/|web\/src\/components\/mcp\/logos\/)/;
const NAMED_FOR_UPSTREAM = /(?:^|[^a-z0-9])t3|t3code|pingdotgg/i;

// Upstream's screenshots of its own app. Three say its name and are replaced above. Our pages show none
// (applyScreenshots in fork/apply.ts), and a page that does again stops the sync.
const NOT_SHOWN = ["hero", "drag-to-settle", "provider-instance-card", "right-panel"].map(
  (name) => `/${name}.webp`,
);

// Pictures that stay upstream's, by where they are and why. A sync names one in no line and goes on, and
// our builds stop at it, so a picture upstream adds is looked at before any app of ours holds it.
const KEPT: ReadonlyArray<readonly [why: string, where: RegExp]> = [
  [
    "a site or folder this fork neither builds nor publishes",
    /^(?:apps\/(?:docs|marketing)|\.agents|evals|native|oxlint-plugin-t3code)\//,
  ],
  [
    "a screenshot without a name that no page of ours shows",
    /^docs\/user\/images\/provider-instance-card\.webp$/,
  ],
  ["a plain diagram, with our names in it", /^docs\/user\/images\/how-it-works\.svg$/],
  ["icons of file types, tools and other companies' services", OTHERS_LOGOS],
  ["glyphs of the mobile app's native controls", /^apps\/mobile\/modules\/t3-native-controls\//],
  [
    "a hatch pattern",
    /^apps\/mobile\/modules\/t3-widget-expiry\/.*\/t3_widget_hatch(?:_tile)?\.(?:png|xml)$/,
  ],
  [
    "interface glyphs, layouts and widget backgrounds of the Android app",
    /^apps\/mobile-nitro\/android\/app\/src\/main\/res\/(?:drawable\/(?:ic_(?:pierre|t3)_(?!wordmark)|widget_)|(?:layout|mipmap-anydpi-v26|values(?:-[a-z0-9]+)?|xml)\/)/,
  ],
  ["a test's input", /(?:^|\/)(?:fixtures|__fixtures__|test|tests)\//],
];
const PICTURE =
  /\.(?:png|ico|icns|car|svg|webp|jpe?g|gif|avif|bmp|heic|jxl|tiff?|mp4|webm|mov)$|\.icon\/|\/res\/drawable[^/]*\//i;

// Upstream's letters are one drawing, written out in every file that shows them. This stretch of
// it reads the same as an SVG path and as an Android vector.
const UPSTREAM_LETTERS = "V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509Z";
// The same logo in block characters, as the install scripts print it in a terminal.
const UPSTREAM_BLOCKS = ["██████████ ████████", "########## ########"];
// Files that keep them: sites this fork does not publish, and a script that stages upstream's own demo.
const LETTERS_KEPT =
  /^(?:\.repos|\.agents|fork|apps\/docs|apps\/marketing|infra\/status)\/|^scripts\/mobile-showcase-environment\.ts$/;

// A picture loaded from upstream's own site. The one there is stands in the relay's account e-mail,
// which this fork never sends (relay-no-account-email.patch). A link in a document shows nothing in
// a program, so it stops nothing.
const REMOTE_PICTURE =
  /https:\/\/(?:[a-z0-9-]+\.)*t3\.(?:codes|tools|chat)\/[^\s"'`)]*\.(?:png|ico|svg|webp|jpe?g|gif)/;
const REMOTE_KEPT = /^infra\/relay\/src\/accounts\/AccountEmails\.ts$|^docs\/|\.mdx?$/;
// A page that people read on GitHub, and a picture in it that comes from elsewhere: none today.
const READ_PAGE = /^(?:[^/]+|(?:docs|\.github)\/.+)\.mdx?$/;
const EMBEDDED =
  /!\[[^\]]*\]\(\s*(https?:\/\/[^\s)]+)|<img\b[^>]*\bsrc=["']?(https?:\/\/[^\s"'>]+)/;

// A picture's size, so that one upstream makes for another size is noticed; nothing for a drawing.
function pictureSize(content: Buffer): string {
  if (content.subarray(1, 4).toString("latin1") === "PNG") {
    return `${content.readUInt32BE(16)}x${content.readUInt32BE(20)}`;
  }
  if (content.length > 6 && content.readUInt32LE(0) === 0x00010000) {
    // Sorted, because the order of an .ico's pictures means nothing.
    const sizes = Array.from({ length: content.readUInt16LE(4) }, (_, index) => {
      const at = 6 + index * 16;
      return [content[at] || 256, content[at + 1] || 256] as const;
    }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return `icons of ${sizes.map((size) => size.join("x")).join(", ")}`;
  }
  // A JPEG is a row of parts, each with its length; its size stands in the one called C0 to C2.
  for (let at = 2; content.readUInt16BE(0) === 0xffd8 && at + 9 <= content.length;) {
    const part = content.readUInt16BE(at);
    if (part >= 0xffc0 && part <= 0xffc2) {
      return `${content.readUInt16BE(at + 7)}x${content.readUInt16BE(at + 5)}`;
    }
    at += 2 + content.readUInt16BE(at + 2);
  }
  return "";
}

/** The pictures to write, by upstream's path; what stands in the way goes to `failures`. */
export function iconFiles(root: string, failures: Array<string>): ReadonlyMap<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const [target, source] of Object.entries(REPLACED)) {
    const path = NodePath.join(root, target);
    const ours = NodePath.join(root, ICONS, "files", source);
    if (!NodeFS.existsSync(path)) {
      failures.push(`${target}: upstream's icon is gone; find where it went (fork/brand/icons.ts)`);
      continue;
    }
    if (!NodeFS.existsSync(ours)) {
      failures.push(
        `${ICONS}/files/${source}: missing; ${source.endsWith(".car") ? 'made on a Mac: fork/README.md, "Icons"' : "run fork/brand/render-icons.ts"}`,
      );
      continue;
    }
    const content = NodeFS.readFileSync(ours);
    const theirs = pictureSize(NodeFS.readFileSync(path));
    if (theirs !== pictureSize(content)) {
      failures.push(
        `${target}: upstream's icon is ${theirs || "a drawing"}, ours is ${pictureSize(content) || "a drawing"}`,
      );
      continue;
    }
    files.set(target, content);
  }
  for (const [target, source] of Object.entries(ADDED)) {
    const ours = NodePath.join(root, ICONS, "files", source);
    if (NodeFS.existsSync(NodePath.join(root, target))) {
      failures.push(`${target}: upstream has a picture of this name now (ADDED in ${ICONS}.ts)`);
    } else if (!NodeFS.existsSync(ours)) {
      failures.push(`${ICONS}/files/${source}: missing; run fork/brand/render-icons.ts`);
    } else {
      files.set(target, NodeFS.readFileSync(ours));
    }
  }
  return files;
}

/**
 * Holds the whole tree to the lists above: none of upstream's letters left, no picture loaded from
 * its site, and no page that shows a screenshot of upstream's app. A picture that is in neither list
 * is a new place, which stops our builds only. `read` gives a file as the edits leave it.
 */
export function checkIconsInTree(
  tracked: ReadonlyArray<string>,
  read: (file: string) => string | Buffer | undefined,
  failures: Array<string>,
  newPlaces: Array<string>,
): void {
  for (const file of tracked) {
    if (file === "" || /^(?:\.repos|fork)\//.test(file)) continue;
    const upstreams = OTHERS_LOGOS.test(file) && NAMED_FOR_UPSTREAM.test(NodePath.basename(file));
    const stays = !upstreams && KEPT.some(([, where]) => where.test(file));
    if (PICTURE.test(file) && !(file in REPLACED) && !(file in ADDED) && !stays) {
      newPlaces.push(
        `${file}: a picture of upstream's that fork/brand/icons.ts does not know; replace it or say why it stays`,
      );
    }
    if (LETTERS_KEPT.test(file)) continue;
    const content = read(file);
    if ([UPSTREAM_LETTERS, ...UPSTREAM_BLOCKS].some((logo) => content?.includes(logo) === true)) {
      failures.push(`${file}: still draws upstream's logo after the edits`);
    }
    const shown = /\.(?:mdx?|html)$/.test(file)
      ? NOT_SHOWN.find((name) => content?.includes(name) === true)
      : undefined;
    if (shown !== undefined) {
      failures.push(
        `${file}: shows a screenshot of upstream's app, ${shown.slice(1)} (applyScreenshots)`,
      );
    }
    const embedded = READ_PAGE.test(file) ? EMBEDDED.exec(content?.toString() ?? "") : null;
    if (embedded !== null) {
      newPlaces.push(`${file}: shows a picture from elsewhere, ${embedded[1] ?? embedded[2]}`);
    }
    if (REMOTE_KEPT.test(file) || content?.includes("https://") !== true) continue;
    const remote = REMOTE_PICTURE.exec(content.toString());
    if (remote !== null) failures.push(`${file}: loads a picture of upstream's, ${remote[0]}`);
  }
}

function paths(root: string, name: string, count: number): ReadonlyArray<string> {
  const svg = NodeFS.readFileSync(NodePath.join(root, ICONS, name), "utf8");
  const found = [...svg.matchAll(/ d="([^"]+)"/g)].flatMap((match) => match[1] ?? []);
  if (found.length !== count) {
    throw new Error(`${ICONS}/${name}: expected ${count} path(s), found ${found.length}`);
  }
  return found;
}

/** The one path of fork/brand/icons/mark.svg. */
export const markPath = (root: string): string => paths(root, "mark.svg", 1).join("");

/** What our mark covers of its 128 units (fork/brand/icons/mark.svg); its middle is the middle of the picture. */
export const MARK_BOX = { x: 8, y: 8, width: 112, height: 112 } as const;
/** The box of upstream's letters. */
export const LETTERS_BOX = { x: 15.5309, y: 37, width: 94.3941, height: 56.96 } as const;

/**
 * Our mark as tall as upstream's letters, on their left and bottom edges, for code that places the
 * letters by their box (Wrapped's start page, its mirror image, its picture). Absolute M L H V Q C Z.
 */
export function markInLettersBox(root: string): string {
  const scale = LETTERS_BOX.height / MARK_BOX.height;
  const x = (value: number) => LETTERS_BOX.x + (value - MARK_BOX.x) * scale;
  const y = (value: number) => LETTERS_BOX.y + (value - MARK_BOX.y) * scale;
  const number = (value: number) => String(Number(value.toFixed(4)));
  const source = markPath(root);
  const commands = [...source.matchAll(/([MLHVQCZ])([\d\s.,]*)/g)];
  if (commands.map((command) => command[0]).join("") !== source) {
    throw new Error(`${ICONS}/mark.svg: a command other than absolute M L H V Q C Z`);
  }
  return commands
    .map(([, command = "", rest = ""]) => {
      const values =
        rest.trim() === ""
          ? []
          : rest
              .trim()
              .split(/[\s,]+/)
              .map(Number);
      if (command === "H") return `H${values.map((value) => number(x(value))).join(" ")}`;
      if (command === "V") return `V${values.map((value) => number(y(value))).join(" ")}`;
      // Every other command's numbers are points, x before y: a curve's too.
      const points = values.map((value, index) => number(index % 2 === 0 ? x(value) : y(value)));
      return `${command}${points.join(" ")}`;
    })
    .join("");
}

/** The web app draws the name inline (web-brand-wordmark.patch): it must be the drawing here. */
export function checkWebWordmark(
  root: string,
  file: string,
  source: string,
  failures: Array<string>,
): void {
  for (const path of paths(root, "wordmark.svg", 2)) {
    if (!source.includes(`d="${path}"`)) {
      failures.push(
        `${file}: does not draw fork/brand/icons as they are now (${path.slice(0, 24)}...)`,
      );
    }
  }
}
