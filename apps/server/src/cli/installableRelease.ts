import {
  CLI_RELEASE_BASE_URL_ENV,
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliArchivePlatformKey,
} from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

interface ListedRelease {
  readonly tag_name: string;
  readonly assets?: ReadonlyArray<{ readonly name: string }> | undefined;
}

/**
 * Tells whether a release in GitHub's list has the files this computer's update downloads. Not
 * every release is built for every platform. "any" takes each release: a server that answers for
 * other computers must not hide one of theirs. With a download mirror, GitHub's files say nothing.
 */
export const makeIsInstallableRelease = Effect.fnUntraced(function* (computer: "this" | "any") {
  const environment = yield* HostProcess.Environment;
  const key = cliArchivePlatformKey(yield* HostProcess.Platform, yield* HostProcess.Architecture);
  return ({ tag_name, assets }: ListedRelease) => {
    if (computer === "any" || key === undefined || !assets) return true;
    if (environment[CLI_RELEASE_BASE_URL_ENV]?.trim()) return true;
    const names = assets.map(({ name }) => name);
    return (
      names.includes(cliArchiveFileName(tag_name.replace(/^v/, ""), key)) &&
      names.includes(CLI_RELEASE_CHECKSUMS_FILE)
    );
  };
});
