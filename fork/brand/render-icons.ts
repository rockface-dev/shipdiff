// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node tooling run by hand when the design changes: no Effect runtime.
// Makes every picture in fork/brand/icons/files from mark.svg, wordmark.svg and tagline.svg beside it:
//   node fork/brand/render-icons.ts [--check]
// It needs an installed checkout (upstream's sharp). `--check` writes nothing and fails when a file
// differs from what the drawings give now. How to run it: fork/README.md, "Icons".
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { duration, layers, motion } from "../../packages/client-runtime/src/welcomeMotion.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "../../scripts/lib/icon-export.ts";
import { ICONS, MARK_BOX as BOX, markPath, WELCOME_EMPTY } from "./icons.ts";

const root = NodePath.join(import.meta.dirname, "../..");
// sharp is a dependency of upstream's scripts package, so it is resolved from there.
const requireFromScripts = NodeModule.createRequire(NodePath.join(root, "scripts/package.json"));
interface Picture {
  readonly png: (options: { compressionLevel: number; effort: number }) => Picture;
  readonly jpeg: (options: {
    quality: number;
    mozjpeg: boolean;
    chromaSubsampling: string;
  }) => Picture;
  readonly removeAlpha: () => Picture;
  readonly toBuffer: () => Promise<Buffer>;
}
const sharp = requireFromScripts("sharp") as (
  input: Buffer,
  options: { readonly unlimited: boolean },
) => Picture;

const YELLOW = "#FFC21A";
const INK = "#17140D";
const ORANGE = "#E5431B";
const WHITE = "#FFFFFF";
const CREAM = "#FFF6DD";

interface Variant {
  readonly folder: "prod" | "nightly" | "dev";
  readonly tile: string;
  // The tile's light from top to bottom, too little to see as a gradient.
  readonly light: readonly [string, string];
  readonly mark: string;
}
// Night turns the colors round, and a development build wears a third color: the three differ in
// lightness as well as in hue, so nobody has to tell yellow from orange.
const VARIANTS: ReadonlyArray<Variant> = [
  { folder: "prod", tile: YELLOW, light: ["#FFCB3A", "#FFBA05"], mark: INK },
  { folder: "nightly", tile: INK, light: ["#29241A", "#100E08"], mark: YELLOW },
  { folder: "dev", tile: ORANGE, light: ["#EE5329", "#DB3A13"], mark: WHITE },
];

const MARK = markPath(root);
const shapes = (name: string) =>
  NodeFS.readFileSync(NodePath.join(root, ICONS, name), "utf8").replace(
    /^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g,
    "",
  );
const LETTERS = shapes("wordmark.svg");

const svg = (width: number, height: number, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${inner}</svg>`;
const PRODUCT = (
  JSON.parse(NodeFS.readFileSync(NodePath.join(root, "fork/identity.json"), "utf8")) as {
    readonly names: { readonly productLabel: string };
  }
).names.productLabel;
const number = (value: number) => String(Number(value.toFixed(3)));

/** The mark, `width` wide, with its middle at (x, y). */
function mark(x: number, y: number, width: number, color: string): string {
  const scale = width / BOX.width;
  return `<path fill="${color}" transform="translate(${number(x - 64 * scale)} ${number(y - 64 * scale)}) scale(${number(scale)})" d="${MARK}"/>`;
}

/**
 * The mark and the name as our logo, `scale` of the name's own units, its letters beginning at x on the
 * baseline y: on dark a yellow ship and a white name, on light both in ink, the ship in a yellow square.
 */
function logo(x: number, y: number, scale: number, dark: boolean): string {
  const [middle, height, side] = [x - 117 * scale, y - 39 * scale, 158 * scale] as const;
  const square = `<rect x="${number(middle - side / 2)}" y="${number(height - side / 2)}" width="${number(side)}" height="${number(side)}" rx="${number(35 * scale)}" fill="${YELLOW}"/>`;
  const ship = mark(middle, height, (dark ? 141 : 97) * scale, dark ? YELLOW : INK);
  const name = `<g transform="translate(${number(x)} ${number(y)}) scale(${scale})" fill="none" stroke="${dark ? WHITE : INK}" stroke-width="12">${LETTERS.replace(/\s*\n\s*/g, "")}</g>`;
  return `${dark ? "" : square}${ship}${name}`;
}

const gradient = (variant: Variant) =>
  `<defs><linearGradient id="light" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${variant.light[0]}"/><stop offset="1" stop-color="${variant.light[1]}"/></linearGradient></defs>`;

// A small icon needs a bigger mark: 14 of 16 pixels, down to two thirds of a large tile. At that share the
// edges of the drawing's gaps and of its one small pixel fall on whole pixels at 16 and 32, and stay sharp.
function markShare(size: number): number {
  if (size <= 32) return 0.875;
  if (size <= 64) return 0.74;
  return 0.66;
}

// A thin edge of light, so the night tile keeps its shape on a dark dock.
function edge(variant: Variant, at: number, size: number, radius: number): string {
  if (variant.folder !== "nightly" || size < 48) return "";
  const width = size / 128;
  const side = number(size - width);
  return `<rect x="${number(at + width / 2)}" y="${number(at + width / 2)}" width="${side}" height="${side}" rx="${number(radius - width / 2)}" fill="none" stroke="#FFF6DD" stroke-opacity=".2" stroke-width="${number(width)}"/>`;
}

/** The icon on a tile with round corners, or on a full square for a system that cuts its own. */
function tile(variant: Variant, size: number, corner: number, share = markShare(size)): string {
  return svg(
    size,
    size,
    `${gradient(variant)}<rect width="${size}" height="${size}" rx="${number(size * corner)}" fill="${size < 48 ? variant.tile : "url(#light)"}"/>${corner > 0 ? edge(variant, 0, size, size * corner) : ""}${mark(size / 2, size / 2, size * share, variant.mark)}`,
  );
}

// macOS before 26 draws the picture as it is: a body of 824 in 1024, with its own shadow.
const macos = (variant: Variant) =>
  svg(
    1024,
    1024,
    `${gradient(variant)}<defs><filter id="shadow" x="-10%" y="-10%" width="120%" height="125%"><feGaussianBlur stdDeviation="13"/></filter></defs><rect x="100" y="112" width="824" height="824" rx="185" fill="#000" opacity=".32" filter="url(#shadow)"/><rect x="100" y="100" width="824" height="824" rx="185" fill="url(#light)"/>${edge(variant, 100, 824, 185)}${mark(512, 512, 824 * 0.66, variant.mark)}`,
  );

// Icon Composer names colors in Display P3.
function displayP3(hex: string): string {
  const linear = [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const rows = [
    [0.8224621, 0.177538, 0],
    [0.0331942, 0.9668058, 0],
    [0.0170826, 0.0723974, 0.9105199],
  ];
  const channels = rows.map((row) => {
    const value = row.reduce((sum, part, index) => sum + part * (linear[index] ?? 0), 0);
    const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
    return Math.min(1, Math.max(0, encoded)).toFixed(5);
  });
  return `display-p3:${channels.join(",")},1.00000`;
}

// Named icon.json like the files it replaces: upstream's formatter lays composer.json out differently.
const composer = (variant: Variant) => `{
  "fill": {
    "solid": "${displayP3(variant.tile)}"
  },
  "groups": [
    {
      "layers": [
        {
          "image-name": "text.svg",
          "name": "Mark",
          "position": {
            "scale": 8,
            "translation-in-points": [0, 0]
          }
        }
      ],
      "shadow": {
        "kind": "neutral",
        "opacity": 0.5
      },
      "translucency": {
        "enabled": false,
        "value": 0.5
      }
    }
  ],
  "supported-platforms": {
    "circles": ["watchOS"],
    "squares": "shared"
  }
}
`;

/**
 * The Mac installer's window: 640 by 432, the app at (166, 214) and Applications at (474, 214).
 * The Finder writes their names at y 291, and black in the dark look too: a window with a picture
 * is always a light one to it. So the sea begins above the names at night, and is light.
 */
function dmg(variant: Variant): string {
  const night = variant.folder === "nightly";
  const [paper, sea, shore, ink, quiet] = night
    ? [INK, CREAM, 274, CREAM, "#B9AF97"]
    : ["#F7F5EF", YELLOW, 322, INK, "#6B6555"];
  const small = `fill="${quiet}" font-family="Helvetica" font-size="12"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="864" viewBox="0 0 640 432">
  <rect width="640" height="432" fill="${paper}"/>
  <path fill="${sea}" d="M0 ${shore}H640V432H0Z"/>
${night ? `  <path fill="${YELLOW}" d="M0 ${shore}H640V${shore + 3}H0Z"/>\n` : ""}  ${logo(67.3, 39.5, 0.17, night)}
${night ? `  <text x="608" y="38" ${small} text-anchor="end">Nightly</text>\n` : ""}  <text x="320" y="104" fill="${ink}" font-family="Helvetica" font-size="23" font-weight="700" text-anchor="middle">Drag ${PRODUCT} into Applications.</text>
  <path d="M272 204H368M352 190L368 204L352 218" stroke="${ink}" stroke-width="4" fill="none"/>
  <text x="320" y="367" fill="${INK}" font-family="Helvetica" font-size="12" text-anchor="middle">Once copied, open it from Applications.</text>
</svg>
`;
}

const vector = (size: string, viewport: string, x: number, y: number, color = "#FFFFFFFF") =>
  `<!-- Made by fork/brand/render-icons.ts from fork/brand/icons/mark.svg. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    ${size}
    ${viewport}>
    <group android:translateX="${x}" android:translateY="${y}">
        <path
            android:fillColor="${color}"
            android:pathData="${MARK.replace(/(\d) (\d)/g, "$1,$2")}" />
    </group>
</vector>
`;
const drawing = (width: number, height: number, viewBox: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}"><path fill="#000" d="${MARK}"/></svg>\n`;

// The phone's first picture, 640 by 380 of upstream's units at three pixels each. On a phone the ship is as
// wide as the name below it.
const WELCOME_SHIP = 940;
const horizon = layers.find((layer) => layer.name === "horizon");
if (horizon === undefined) throw new Error("render-icons: the welcome has no layer 'horizon'");

/** The welcome at one moment: upstream's movement lifts the whole picture into its place. */
function welcome(dark: boolean, at: number): string {
  const ship = mark(960, 570 + motion(horizon!, at).y * 3, WELCOME_SHIP, dark ? YELLOW : INK);
  return svg(
    1920,
    1140,
    `<rect width="1920" height="1140" fill="${dark ? "#000" : "#fff"}"/>${ship}`,
  );
}

/** What a chat shows of a link to the web app: our name, the tagline, and the ship as wide as the name. */
function linkPicture(): string {
  const [width, height, edge, wide] = [1200, 630, 70, 464] as const;
  const scale = number(wide / 612);
  const name = `<g transform="translate(${edge} ${height / 2 - 2}) scale(${scale})" fill="none" stroke="${WHITE}" stroke-width="12">${LETTERS.replace(/\s*\n\s*/g, "")}</g>`;
  const line = `<g transform="translate(${edge} ${height / 2 + 62}) scale(.36)" fill="#CFCABD">${shapes("tagline.svg").trim()}</g>`;
  const ship = mark(width - edge - wide / 2, height / 2, wide, YELLOW);
  return svg(
    width,
    height,
    `<rect width="${width}" height="${height}" fill="#000"/>${name}${line}${ship}`,
  );
}

const picture = (source: string) => sharp(Buffer.from(source), { unlimited: true });
const png = (source: string) => picture(source).png({ compressionLevel: 9, effort: 10 }).toBuffer();
const opaquePng = (source: string) =>
  picture(source).removeAlpha().png({ compressionLevel: 9, effort: 10 }).toBuffer();

const files = new Map<string, Buffer>();
const text = (name: string, content: string) => files.set(name, Buffer.from(content));

for (const variant of VARIANTS) {
  const { folder } = variant;
  for (const size of [16, 32, 192, 512, 1024]) {
    files.set(`${folder}/tile-${size}.png`, await png(tile(variant, size, 0.225)));
  }
  files.set(`${folder}/square-1024.png`, await opaquePng(tile(variant, 1024, 0)));
  // The web app on a phone's home screen. An iPhone fills see-through corners with black and Android puts
  // such an icon on a plate, so these have none. Android may cut all but the middle circle of 80 %.
  files.set(`${folder}/square-180.png`, await opaquePng(tile(variant, 180, 0, 0.63)));
  for (const size of [192, 512]) {
    files.set(`${folder}/maskable-${size}.png`, await opaquePng(tile(variant, size, 0, 0.5075)));
  }
  files.set(`${folder}/macos-1024.png`, await png(macos(variant)));
  const sizes = WINDOWS_ICON_SIZES.map(async (size) => ({
    size,
    contents: await png(tile(variant, size, 0.225)),
  }));
  files.set(`${folder}/tile.ico`, encodePngIco(await Promise.all(sizes)));
  text(`${folder}/icon.json`, composer(variant));
  text(`${folder}/composer-mark.svg`, `${svg(128, 128, mark(64, 64, 128 * 0.66, variant.mark))}\n`);
  if (folder === "prod") {
    text(
      "prod/logo.svg",
      `${svg(128, 128, `<rect width="128" height="128" rx="28.8" fill="${variant.tile}"/>${mark(64, 64, 128 * 0.66, variant.mark)}`)}\n`,
    );
  }
  if (folder !== "dev") text(`${folder}/dmg.svg`, dmg(variant));
}

// Android lays one foreground, the ink mark, over every variant. At night it stands before a
// yellow moon, because ink on ink would not show.
const ADAPTIVE = 432;
const adaptive = (inner: string) => svg(ADAPTIVE, ADAPTIVE, inner);
const field = (color: string) => `<rect width="${ADAPTIVE}" height="${ADAPTIVE}" fill="${color}"/>`;
const centered = (width: number, color: string) => mark(ADAPTIVE / 2, ADAPTIVE / 2, width, color);
files.set("shared/android-foreground.png", await png(adaptive(centered(188, INK))));
files.set("shared/android-mark.png", await png(adaptive(centered(188, WHITE))));
files.set(
  "nightly/android-background.png",
  await opaquePng(adaptive(`${field(INK)}<circle cx="216" cy="216" r="122" fill="${YELLOW}"/>`)),
);
files.set("dev/android-background.png", await opaquePng(adaptive(field(ORANGE))));
files.set("shared/android-notification.png", await png(svg(96, 96, mark(48, 48, 84, WHITE))));

text("shared/empty.svg", `${svg(128, 128, "")}\n`);
// The widgets stretch this one to a box half as wide again as it is high.
text("shared/widget-mark.svg", drawing(111, 74, "-26 4 180 120"));
text(
  "shared/title-mark.svg",
  drawing(BOX.width, BOX.height, `${BOX.x} ${BOX.y} ${BOX.width} ${BOX.height}`),
);
text(
  "shared/title-mark.xml",
  vector(
    'android:width="15dp"\n    android:height="15dp"',
    `android:viewportWidth="${BOX.width}"\n    android:viewportHeight="${BOX.height}"`,
    -BOX.x,
    -BOX.y,
  ),
);
text(
  "shared/status-mark.xml",
  vector(
    'android:width="24dp"\n    android:height="24dp"',
    'android:viewportWidth="120"\n    android:viewportHeight="120"',
    -4,
    -4,
  ),
);
// The second Android app's launcher: the mark as large as in android-foreground.png. Where Android
// takes a color of its own for it, only the shape counts.
const LAUNCHER = Number(number((ADAPTIVE * BOX.width) / 188));
const MIDDLE = Number(number(LAUNCHER / 2 - 64));
text(
  "shared/launcher-mark.xml",
  vector(
    'android:width="108dp"\n    android:height="108dp"',
    `android:viewportWidth="${LAUNCHER}"\n    android:viewportHeight="${LAUNCHER}"`,
    MIDDLE,
    MIDDLE,
    INK,
  ),
);

// The launch splash is the welcome's first moment, so nothing jumps when it starts. The layer itself is
// drawn in its place.
for (const [look, dark] of [
  ["dark", true],
  ["light", false],
] as const) {
  files.set(`shared/splash-${look}.png`, await opaquePng(welcome(dark, 0)));
  files.set(
    `shared/welcome-${look}.jpg`,
    await picture(welcome(dark, duration))
      .removeAlpha()
      .jpeg({ quality: 92, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer(),
  );
}
for (const size of Object.values(WELCOME_EMPTY)) {
  const [width = 0, height = 0] = size.split("x").map(Number);
  files.set(`shared/empty-${size}.png`, await png(svg(width, height, "")));
}
files.set("shared/link-1200x630.png", await opaquePng(linkPicture()));

const directory = NodePath.join(root, ICONS, "files");
const present = NodeFS.existsSync(directory)
  ? NodeFS.readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => NodePath.relative(directory, NodePath.join(entry.parentPath, entry.name)))
  : [];
// Only Xcode makes the Mac's icon catalogs (fork/README.md, "Icons"). Beside each stands what it was made from. One
// stays as long as that is true; after that both go, and a sync stops until there is a new one.
const read = (name: string) =>
  present.includes(name) ? NodeFS.readFileSync(NodePath.join(directory, name)) : undefined;
const sum = (content: Buffer | undefined) =>
  content && NodeCrypto.createHash("sha256").update(content).digest("hex");
const catalogs = ["nightly", "prod"].map((folder) => {
  const name = `${folder}/Assets.car`;
  const catalog = read(name);
  const made = read(`${name}.sha256`);
  const now = [
    [catalog, "Assets.car"],
    [files.get(`${folder}/composer-mark.svg`), "composer-mark.svg"],
    [files.get(`${folder}/icon.json`), "icon.json"],
  ] as const;
  const there =
    catalog !== undefined &&
    made?.toString() === now.map(([content, file]) => `${sum(content)}  ${file}\n`).join("");
  if (there) files.set(name, catalog).set(`${name}.sha256`, made);
  return { name, there };
});
const missing = catalogs.flatMap(({ name, there }) => (there ? [] : [name]));
if (missing.length > 0) {
  console.error(
    `render-icons: to be made on a Mac (fork/README.md, "Icons"): ${missing.join(", ")}`,
  );
}
if (process.argv.includes("--check")) {
  const differing = [...files.keys()].filter(
    (name) =>
      !present.includes(name) ||
      !NodeFS.readFileSync(NodePath.join(directory, name)).equals(files.get(name) ?? Buffer.of()),
  );
  const unknown = present.filter((name) => !files.has(name));
  if (differing.length + unknown.length + missing.length > 0) {
    console.error(
      `render-icons: not what the drawings give: ${[...new Set([...differing, ...unknown, ...missing])].join(", ")}`,
    );
    process.exit(1);
  }
  console.log(`render-icons: ${files.size} file(s) are what the drawings give.`);
} else {
  NodeFS.rmSync(directory, { recursive: true, force: true });
  for (const [name, content] of files) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(directory, name)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(directory, name), content);
  }
  console.log(`render-icons: wrote ${files.size} file(s).`);
}
