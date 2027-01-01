// A pnpmfile that holds an install to the pnpm-lock.yaml of the checkout named by PIN_VERSIONS_TO.
// pinned.sh, beside this file, uses it and says why.
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");

const checkout = process.env.PIN_VERSIONS_TO;
if (!checkout) throw new Error("pin-versions: PIN_VERSIONS_TO is not set");
// The server's own yaml package, from the checkout's install.
const { parseAllDocuments } = createRequire(`${checkout}/apps/server/package.json`)("yaml");
// pnpm 12 puts a document about itself in front; the project's is the last.
const lockfile = parseAllDocuments(readFileSync(`${checkout}/pnpm-lock.yaml`, "utf8"))
  .at(-1)
  .toJS();
const bare = (key) => key.replace(/\(.*$/s, ""); // "a@1.0.0(b@2.0.0)": without the peers it was joined with

// What the lockfile chose for each package's dependencies: "a@1.0.0" -> { b: Set("2.0.0") }.
const chosen = {};
const add = (key, dependencies) => {
  for (const [name, said] of Object.entries(dependencies ?? {})) {
    const version = bare(typeof said === "string" ? said : said.version);
    ((chosen[key] ??= {})[name] ??= new Set()).add(
      version.includes("@") ? `npm:${version}` : version,
    );
  }
};
for (const [key, { dependencies, optionalDependencies }] of Object.entries(lockfile.snapshots)) {
  add(bare(key), { ...dependencies, ...optionalDependencies });
}
// The build's folder joins the two apps' own lists, so it has their choices.
for (const app of ["apps/server", "apps/desktop"]) {
  const { dependencies, devDependencies, optionalDependencies } = lockfile.importers[app];
  add("the build's folder", { ...dependencies, ...devDependencies, ...optionalDependencies });
}

module.exports = {
  hooks: {
    readPackage(manifest) {
      const key = `${manifest.name}@${manifest.version}`;
      const choice = chosen[lockfile.packages[key] ? key : "the build's folder"];
      for (const kind of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const name of Object.keys(manifest[kind] ?? {})) {
          const versions = [...(choice?.[name] ?? [])];
          // None or two: left as it is. If that brings in another version, the check below names it.
          if (versions.length === 1) manifest[kind][name] = versions[0];
        }
      }
      return manifest;
    },
    afterAllResolved(resolved) {
      const wrong = [];
      for (const [key, { resolution }] of Object.entries(resolved.packages ?? {})) {
        const ours = lockfile.packages[bare(key)]?.resolution.integrity;
        if (!ours) wrong.push(`${bare(key)} is not in the lockfile`);
        else if (resolution?.integrity !== ours)
          wrong.push(`${bare(key)} has other content than the lockfile says`);
      }
      if (Object.keys(resolved.packages ?? {}).length === 0) wrong.push("no package was chosen");
      if (wrong.length > 0) throw new Error(`pin-versions: ${wrong.sort().join("; ")}`);
      return resolved;
    },
  },
};
