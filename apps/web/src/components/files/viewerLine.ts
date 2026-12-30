import type { VirtualizedFile } from "@pierre/diffs";

type Viewer = Pick<
  VirtualizedFile<unknown, undefined>,
  "top" | "getLinePosition" | "getNumericScrollAnchor"
>;

/**
 * The first line in view and how far the view is scrolled past its top, by the viewer's own
 * layout. When a CodeView is taken down its rows can already stand elsewhere on the screen than
 * where the reader saw them. Null when the layout does not tell, as before the first render.
 */
export function lineInViewer(
  viewer: Viewer,
  fileContainer: HTMLElement,
  scrollTop: number,
): { readonly line: number; readonly offset: number } | null {
  if (scrollTop <= 0) return null;
  const firstRow = (fileContainer.shadowRoot ?? fileContainer).querySelector("[data-line]");
  if (firstRow === null) return null;
  // The layout leaves out the space the styles put above the rows, which moves along with them.
  const space = firstRow.getBoundingClientRect().top - fileContainer.getBoundingClientRect().top;
  const viewportTop = scrollTop - (viewer.top ?? 0) - space;
  // The first line that begins in view; the one above it may still show its end.
  const next = viewer.getNumericScrollAnchor(viewportTop);
  if (next === undefined) return null;
  for (const line of [next.lineNumber - 1, next.lineNumber]) {
    const position = line < 1 ? undefined : viewer.getLinePosition(line);
    if (position === undefined) continue;
    const offset = viewportTop - position.top;
    if (offset >= 0 && offset < position.height) return { line, offset };
  }
  return null;
}
