import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarStageBackdrop, StageBackdropButtonArt } from "./SidebarStageBackdrop";

// stageBar.css finds upstream's drawings by these names. Without them they are painted again.
describe.each(["nightly", "dev"] as const)("a test build's bar, %s", (variant) => {
  it("is found in the sidebar's header", () => {
    const header = renderToStaticMarkup(<SidebarStageBackdrop variant={variant} />);
    expect(header).toMatch(/^<div[^>]* class="[^"]*\bsidebar-stage-backdrop\b/);
    expect(header).toContain('data-stage-art="');
  });

  it("is found in the send button", () => {
    expect(renderToStaticMarkup(<StageBackdropButtonArt variant={variant} />)).toContain(
      'data-stage-art="',
    );
  });
});
