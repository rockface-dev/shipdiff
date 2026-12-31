// oxlint-disable effecttsgo/node-builtin-import -- a card is made in one step: links are resolved and files read synchronously, as clientPolicy does
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  ACP_RAW_INPUT_PATH_KEYS,
  type AcpChangedPaths,
  type AcpRuntimePolicy,
  unknownRecord,
} from "./clientPolicy.ts";

/** The folder a thread works in, and the others it was given. */
export type ThreadFolders = Pick<AcpRuntimePolicy, "cwd" | "workspace">;

export interface TouchedPath {
  readonly path: string;
  /** Deleted or moved away: of a link, that is the link itself and not what it points to. */
  readonly removed?: boolean;
}

/** Of more, only what the names themselves say is read: the card must not wait for the disk. */
export const MOST_PATHS = 1_000;
const MOST_LINKS = 40;

const codeOf = (cause: unknown) => (cause as NodeJS.ErrnoException | undefined)?.code;

/**
 * Where a write to this full path lands. A link whose target does not exist yet is followed, since
 * a write creates that target; `acpCanonicalPathForContainment` calls it unknown.
 */
function realPlace(path: string, links = MOST_LINKS): string | undefined {
  const missing: string[] = [];
  for (let at = path; ;) {
    try {
      return NodePath.resolve(NodeFS.realpathSync.native(at), ...missing);
    } catch (cause) {
      if (codeOf(cause) !== "ENOENT") return undefined;
    }
    let target: string | undefined;
    try {
      target = NodeFS.readlinkSync(at);
    } catch (cause) {
      if (codeOf(cause) !== "ENOENT") return undefined;
    }
    const parent = NodePath.dirname(at);
    if (target !== undefined) {
      const from = NodePath.isAbsolute(target) ? target : `${parent}${NodePath.sep}${target}`;
      return links === 0 ? undefined : realPlace([from, ...missing].join(NodePath.sep), links - 1);
    }
    if (parent === at) return undefined;
    missing.unshift(NodePath.basename(at));
    at = parent;
  }
}

/** The full paths an agent may mean by this one. None when that cannot be told. */
export function fullPaths(path: string, cwd: string | null): ReadonlyArray<string> {
  if (path.trim() === "" || path.includes("\0")) return [];
  if (/^file:\/\//iu.test(path)) {
    let decoded: ReadonlyArray<string> = [];
    try {
      // An address of a file has no part after these, so they belong to the name.
      decoded = [NodeURL.fileURLToPath(path.replaceAll(/[#?]/gu, encodeURIComponent))];
    } catch {
      // Not a file of this computer, or no address at all.
    }
    // Some agents put a path there as it is, so a `%` in it may be one of the name.
    const plain = path.slice("file://".length);
    return NodePath.sep === "/" && plain.startsWith("/")
      ? [...new Set([plain, ...decoded])]
      : decoded;
  }
  if (/^~(?:[\\/]|$)/u.test(path)) return [`${NodeOS.homedir()}${path.slice(1)}`];
  if (NodePath.isAbsolute(path)) return [path];
  if (cwd === null || cwd.trim() === "" || /^[a-z][\w+.-]*:/iu.test(path)) return [];
  // Not `join`, which would take `link/..` away before the link is resolved.
  return [`${NodePath.resolve(cwd)}${NodePath.sep}${path}`];
}

const isWithin = (path: string, root: string) => {
  const relative = NodePath.relative(root, path);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
};

const isIn = (place: string, folders: ReadonlyArray<string>) =>
  folders.some((folder) => isWithin(place, folder));

interface Place {
  /** Where it lies by its own name, links in its folder resolved. A rename replaces what is there. */
  readonly own: string | undefined;
  /** Where a write lands. Undefined, as `own`, when nobody can tell. */
  readonly real: string | undefined;
  readonly asWritten: string;
}

type RealPlaces = Map<string, string | undefined>;

function placeOf(full: string, removed: boolean, known: RealPlaces): Place {
  const realOf = (path: string) => {
    if (!known.has(path)) known.set(path, realPlace(path));
    return known.get(path);
  };
  const folder = realOf(NodePath.dirname(full));
  const own = folder && NodePath.join(folder, NodePath.basename(full));
  return { own, real: removed ? own : realOf(full), asWritten: NodePath.resolve(full) };
}

/** Of two readings, those whose folder is there: the other one names nothing on this disk. */
function likely(readings: ReadonlyArray<string>): ReadonlyArray<string> {
  const there = readings.filter((full) => NodeFS.existsSync(NodePath.dirname(full)));
  return there.length === 0 ? readings : there;
}

/**
 * Which of these paths lie outside the thread's folders, by their real place. `inside` only when
 * every one of them is known to lie within: an automatic yes may rest on that, and on nothing less.
 */
export function reachOf(
  touched: ReadonlyArray<TouchedPath>,
  { cwd, workspace }: ThreadFolders,
): { readonly outside: ReadonlyArray<string>; readonly inside: boolean } {
  const folders = [cwd ?? "", ...(workspace?.extraRoots ?? [])].flatMap((folder) =>
    fullPaths(folder, cwd),
  );
  const roots = folders.flatMap((folder) => realPlace(folder) ?? []);
  // Without a folder there is no outside either.
  if (roots.length === 0) return { outside: [], inside: false };
  const asWritten = folders.map((folder) => NodePath.resolve(folder));
  const leaves = (place: Place) =>
    place.real === undefined
      ? !isIn(place.asWritten, [...roots, ...asWritten])
      : !isIn(place.real, roots);
  const outside = new Set<string>();
  // Many files lie in one folder, and each is asked about twice below.
  const known: RealPlaces = new Map();
  let inside = touched.length > 0;
  for (const [index, { path, removed }] of touched.entries()) {
    const onDisk = index < MOST_PATHS;
    // The system takes `link/..` from where the link leads, some programs from where it stands.
    const placesOf = (full: string) =>
      [...new Set([full, NodePath.resolve(full)])].map((each): Place =>
        onDisk
          ? placeOf(each, removed === true, known)
          : { own: undefined, real: undefined, asWritten: NodePath.resolve(each) },
      );
    const readings = fullPaths(path, cwd);
    inside &&=
      readings.length > 0 &&
      readings
        .flatMap(placesOf)
        .every(({ own, real }) => own && real && isIn(own, roots) && isIn(real, roots));
    // What only one reading says is no warning, nor what one of several leaves open.
    const meant = onDisk && readings.length > 1 ? likely(readings) : readings;
    const left = meant.map((full) => {
      const places = placesOf(full);
      const told = meant.length === 1 || places.every(({ real }) => real !== undefined);
      return told ? places.find(leaves) : undefined;
    });
    // Of two, the decoded one: that is what an address means.
    const last = left.at(-1);
    if (last !== undefined && !left.includes(undefined)) outside.add(last.real ?? last.asWritten);
  }
  return { outside: [...outside], inside };
}

interface NamingCall {
  readonly locations?: unknown;
  readonly content?: unknown;
  readonly rawInput?: unknown;
}

const listOf = (value: unknown): ReadonlyArray<Record<string, unknown> | undefined> =>
  Array.isArray(value) ? value.map(unknownRecord) : [];

/** Every path an ACP call names, also one that policy cannot check, such as `~/a` or an address. */
export function namedIn({ locations, content, rawInput }: NamingCall): ReadonlyArray<string> {
  const input = unknownRecord(rawInput);
  return [
    ...listOf(locations).map((location) => location?.path),
    ...listOf(content).flatMap((entry) =>
      entry?.type === "diff"
        ? [
            entry.path,
            ...listOf(entry.changes).flatMap((change) => [change?.path, change?.oldPath]),
          ]
        : [],
    ),
    ...ACP_RAW_INPUT_PATH_KEYS.map((key) => input?.[key]),
  ].filter((path) => typeof path === "string");
}

interface NamingState {
  readonly changedPaths?: AcpChangedPaths;
  readonly named?: ReadonlyArray<string>;
}

/** Every path the updates of a call have named so far. */
export const namedBy = (state: NamingState | undefined): ReadonlyArray<string> =>
  state?.named ?? (state?.changedPaths === "unknown" ? [] : (state?.changedPaths ?? []));

/** Keeps the names of a call whose changed paths are "unknown", which does not say one of them. */
export function namedField(
  changedPaths: AcpChangedPaths,
  ...named: ReadonlyArray<ReadonlyArray<string>>
): Pick<NamingState, "named"> {
  const names = new Set(changedPaths === "unknown" ? named.flat() : []);
  return names.size === 0 ? {} : { named: [...names].slice(0, MOST_PATHS) };
}
