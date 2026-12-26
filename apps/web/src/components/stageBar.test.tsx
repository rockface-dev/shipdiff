import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarStageBackdrop, StageBackdropButtonArt } from "./SidebarStageBackdrop";

// stageBar.css finds upstream's night sky by these names. Without them the sky is painted again.
describe("a test build's bar", () => {
  it("is found in the sidebar's header", () => {
    const header = renderToStaticMarkup(<SidebarStageBackdrop variant="nightly" />);
    expect(header).toMatch(/^<div[^>]* class="[^"]*\bsidebar-stage-backdrop\b/);
    expect(header).toContain('data-stage-art="nightly"');
  });

  it("is found in the send button", () => {
    expect(renderToStaticMarkup(<StageBackdropButtonArt variant="nightly" />)).toContain(
      'data-stage-art="nightly"',
    );
  });
});
