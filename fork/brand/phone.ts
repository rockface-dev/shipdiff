// oxlint-disable effecttsgo/node-builtin-import -- Babel's settings load this before an Effect runtime exists.
// Our names in the phone app. Metro bundles it, not Vite, so fork/brand/vite-plugin.ts does not reach
// it: here the same names, by the same rules, go through a Babel plugin that sees every module. Why
// and how: fork/README.md, "The phone app". fork/phone.ts puts all of this into a build's checkout.
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { SITES, escapeRegExp } from "./sites.ts";
import {
  aloneLeft,
  checkOptions,
  type ForkBrandName,
  HASH_MODULE,
  placedWords,
  putBack,
  readForkBrandNames,
  readForkSettings,
  renameText,
  withWrittenForms,
  wrapperSource,
} from "./vite-plugin.ts";

// Real things of other people's, and texts another program compares, as in web.ts.
const KEEP = [
  "T3 Code for GitHub",
  "T3 Chat",
  "T3-Chat",
  "T3 Tools",
  "Unable to connect to the T3 server WebSocket",
];

// The licences the app shows name upstream's program for what it is.
const SKIP = "apps/mobile/.generated/third-party-licenses/index.js";

/** Where the build's checkout holds the wrapper round the translation library's hash module. */
export const WRAPPER_FILE = "apps/mobile/fork-hash.mjs";

const given = [...readForkBrandNames(), ...readForkSettings()];
checkOptions(given, KEEP);
const names = withWrittenForms(given);
// A setting or a tool may be a name in code too (a tool's key in a table, `env.T3CODE_HOME`).
const inCode = names.filter((name) => name.pattern !== undefined && name.sentence !== true);
// What a minified text can be searched for: no short name, which could be a variable there.
const whole = names.filter((name) => name.alone !== true && name.sentence !== true);
const placed = placedWords(names, SITES);

const MAY_HOLD = new RegExp(
  [...new Set(names.map((name) => name.upstream.slice(0, 2)))].map(escapeRegExp).join("|"),
);

function renamed(text: string, list: ReadonlyArray<ForkBrandName>, where: string): string {
  if (!MAY_HOLD.test(text)) return text;
  const result = renameText(text, list, KEEP);
  if (result.renamed === 0) return text;
  if (putBack(result.text, list, placed) !== text) {
    throw new Error(
      `fork-brand: putting the names back does not give ${JSON.stringify(text.slice(0, 200))} in ${where}`,
    );
  }
  return result.text;
}

/** A file of the app that no bundler reads as a module (a catalogue, a native source), with our names. */
export const renameFile = (text: string, file: string) => renamed(text, names, file);

/** Code that was made small, with our names where they cannot be mistaken for a variable. */
export const renameSmall = (text: string, file: string) => renamed(text, whole, file);

// The rules look at what stands round a name in a program's text: the quotes, and the key of a value
// that is a command alone (`children: "t3"`). So a string is looked at as it would be written.
function renameString(value: string, key: string, where: string): string {
  if (!MAY_HOLD.test(value)) return value;
  const before = `${key}${JSON.stringify(value)}`;
  const after = renamed(before, names, where);
  const missed = aloneLeft(after, names, KEEP);
  if (missed.length > 0) {
    throw new Error(`fork-brand: not renamed in ${where}: ${JSON.stringify(missed[0])}`);
  }
  return after === before ? value : (JSON.parse(after.slice(key.length)) as string);
}

function renameTemplate(text: string, where: string): string {
  const after = renamed(`\`${text}\``, names, where).slice(1, -1);
  const missed = aloneLeft(after, names, KEEP);
  if (missed.length > 0) {
    throw new Error(`fork-brand: not renamed in ${where}: ${JSON.stringify(missed[0])}`);
  }
  return after;
}

export const hashWrapper = () => wrapperSource(names, HASH_MODULE);

interface Resolved {
  readonly namespace: string;
  readonly resolveDir: string;
}
interface Bundler {
  readonly onResolve: (
    where: { readonly filter: RegExp },
    resolve: (args: Resolved) => object | undefined,
  ) => void;
  readonly onLoad: (
    where: { readonly filter: RegExp; readonly namespace: string },
    load: (args: { readonly pluginData?: unknown }) => object,
  ) => void;
}
const HASH_SPACE = "fork-hash";

/** The same wrapper for esbuild, which bundles the page of Wrapped (scripts/generate-mobile-wrapped.ts). */
export const hashPlugin = {
  name: "fork-hash",
  setup({ onResolve, onLoad }: Bundler) {
    onResolve({ filter: new RegExp(`^${escapeRegExp(HASH_MODULE)}$`) }, (from) =>
      from.namespace === HASH_SPACE
        ? undefined
        : { path: HASH_MODULE, namespace: HASH_SPACE, pluginData: from.resolveDir },
    );
    onLoad({ filter: /.*/, namespace: HASH_SPACE }, ({ pluginData }) => ({
      contents: hashWrapper(),
      resolveDir: pluginData,
    }));
  },
};

// The few parts of Babel's syntax tree this plugin touches.
interface TreePath<Node> {
  readonly node: Node;
  readonly parent: {
    readonly type: string;
    readonly key?: { readonly type: string; readonly name?: string };
    readonly value?: unknown;
  };
}
interface Babel {
  readonly traverse: (tree: unknown, visitor: Record<string, unknown>) => void;
}
interface BabelFile {
  readonly ast: unknown;
  readonly opts: { readonly filename?: string | null };
}

// The app does not have the library itself, only what it uses of it does: asked for from there.
const hashModule = (root: string) =>
  ["gt-react-native", "gt-i18n", HASH_MODULE].reduce(
    (from, name) => NodeModule.createRequire(from).resolve(name),
    NodePath.join(root, "apps/mobile/package.json"),
  );

/**
 * Runs when every other plugin is done with a module: the translation library's has then hashed each
 * sentence as upstream wrote it, which is the key its translation is found by. What it hashes while
 * the app runs goes through the wrapper, which puts upstream's names back first.
 */
export const phoneNamesPlugin = ({ traverse }: Babel) => ({
  name: "fork-phone-names",
  post(file: BabelFile) {
    const root = NodePath.join(import.meta.dirname, "../..");
    const where = NodePath.relative(root, file.opts.filename ?? "a module without a name");
    if (where === SKIP) return;
    const wrapper = NodePath.join(root, WRAPPER_FILE);
    traverse(file.ast, {
      noScope: true,
      StringLiteral({ node, parent }: TreePath<{ value: string }>) {
        if (node.value === HASH_MODULE) {
          node.value = where === WRAPPER_FILE ? hashModule(root) : wrapper;
          return;
        }
        const { key } = parent;
        const named = key?.type === "Identifier" && parent.value === node;
        node.value = renameString(node.value, named ? `${key.name}: ` : "", where);
      },
      TemplateElement({ node }: TreePath<{ value: { raw: string; cooked?: string | null } }>) {
        const { raw, cooked } = node.value;
        node.value = {
          raw: renameTemplate(raw, where),
          ...(typeof cooked === "string" ? { cooked: renameTemplate(cooked, where) } : {}),
        };
      },
      JSXText({ node }: TreePath<{ value: string }>) {
        node.value = renamed(node.value, names, where);
      },
      Identifier({ node }: TreePath<{ name: string }>) {
        node.name = renamed(node.name, inCode, where);
      },
    });
  },
});
