import { mSource, msg, T } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { branchMismatchBannerItem } from "./ThreadActivityBanners";

/** The notice of a started thread, in the words for one that is still to start. */
export function draftBranchBannerItem(
  input: Parameters<typeof branchMismatchBannerItem>[0],
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const { currentBranch: current, threadBranch: named } = input.mismatch;
  return {
    ...branchMismatchBannerItem(input, resolve),
    title: resolve(msg`This thread will start on ${{ current }}, not on ${{ named }}.`),
    actions: (
      <Button size="xs" variant="ghost" disabled={input.restoreDisabled} onClick={input.onRestore}>
        <T>Switch branch</T>
      </Button>
    ),
  };
}
