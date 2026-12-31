import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { SourceControlProviderContext } from "@t3tools/source-control-core/server/SourceControlProvider";

/** Why no pull request can be made here, and what a person can do about it. */
export function noPullRequestsDetail(
  kind: SourceControlProviderKind,
  context: SourceControlProviderContext | undefined,
): string {
  if (kind !== "unknown") return `No ${kind} source control provider is registered.`;
  const host = context?.provider.name ?? "this repository's host";
  return `Pull requests are not set up for ${host}. Connect that host under Settings → Source control & issues, or open the pull request on its website.`;
}
