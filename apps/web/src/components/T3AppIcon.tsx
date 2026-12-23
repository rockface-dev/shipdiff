import { GitHubIcon } from "./Icons";

// "T3 Code for GitHub" is upstream's own app, so this build's mark beside it would say it is ours.
export function T3AppIcon(props: { readonly className?: string }) {
  return <GitHubIcon aria-hidden className={props.className} />;
}
