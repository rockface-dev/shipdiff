/**
 * Whether a row of the changed files is left out of the commit. Git lists a folder with only new
 * files as one row, `folder/`, and its files one by one once it holds a tracked one, so a file that
 * was left out counts for its folder's row and the other way round.
 */
export function isLeftOut(leftOut: ReadonlySet<string>, path: string): boolean {
  if (leftOut.has(path)) return true;
  if (path.endsWith("/")) {
    for (const left of leftOut) if (left.startsWith(path)) return true;
  }
  for (let slash = path.indexOf("/"); slash !== -1; slash = path.indexOf("/", slash + 1)) {
    if (leftOut.has(path.slice(0, slash + 1))) return true;
  }
  return false;
}

/** Leaves a listed row out, or takes it back in. */
export function toggleLeftOut(
  leftOut: ReadonlySet<string>,
  path: string,
  listed: ReadonlyArray<{ readonly path: string }>,
): ReadonlySet<string> {
  if (!isLeftOut(leftOut, path)) return new Set([...leftOut, path]);
  return new Set([
    ...[...leftOut].filter((left) => !isLeftOut(new Set([left]), path)),
    // Files that were left out as one folder stay out when one of them is taken back in.
    ...listed
      .map((file) => file.path)
      .filter((other) => other !== path && isLeftOut(leftOut, other)),
  ]);
}
