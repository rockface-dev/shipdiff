import type { VirtualizedFile } from "@pierre/diffs";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// Loads the lazy chat route and Diff page before the test's own time starts.
import "~/components/ChatView";
import "~/components/DiffPanel";
import "~/index.css";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
import { act } from "../../../test/render";
import { lineInViewer } from "./viewerLine";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const scroller = () => document.querySelector<HTMLElement>(".file-preview-virtualizer");

/** The first line whose end is below the top edge, once the panel shows the file. */
function firstLineInView() {
  const view = scroller();
  if (view === null || view.style.opacity === "0") return undefined;
  const top = view.getBoundingClientRect().top;
  const rows = view
    .querySelector("diffs-container")
    ?.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]");
  const first = [...(rows ?? [])].find((row) => row.getBoundingClientRect().bottom > top);
  return first && Number(first.dataset.line);
}

/** The app with a file in its panel that the read-only viewer shows, as it does one over 1 MB. */
async function openReadOnlyFile(name: string) {
  const cleanup = new AsyncDisposableStack();
  const thread = threadWithHistory(name, 1);
  // Lines of several lengths, so that some wrap.
  const line = (at: number) => `Line ${at} ${"notes that wrap ".repeat((at * 7) % 12)}`;
  const contents = Array.from({ length: 3000 }, (_, at) => line(at + 1)).join("\n");
  cleanup.use(installFakeEnvironment([thread]));
  cleanup.use(
    answerRpc(WS_METHODS.projectsReadFile, ({ relativePath }: { readonly relativePath: string }) =>
      Effect.succeed({
        relativePath,
        contents,
        byteLength: contents.length,
        truncated: false,
        exists: true,
        readOnly: true,
      }),
    ),
  );
  await page.viewport(1400, 900);
  cleanup.use(await openApp(`/${ENVIRONMENT_ID}/${thread.id}`));
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const panel = useRightPanelStore.getState();
  return {
    showFile: () => act(() => panel.openFile(ref, "app.log")),
    showDiff: () => act(() => panel.open(ref, "diff")),
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

/** The first line in view once it has stayed the same for a while, so that no scroll is under way. */
async function settledLine() {
  let line: number | undefined;
  let looks = 0;
  await vi.waitFor(() => {
    const now = firstLineInView();
    looks = now !== undefined && now > 1 && now === line ? looks + 1 : 0;
    line = now;
    expect(looks).toBeGreaterThan(8);
  }, 3000);
  return line;
}

it("comes back from the Diff tab to the same line each time", async () => {
  await using app = await openReadOnlyFile("reading-place");
  await app.showFile();
  await vi.waitFor(() => expect(scroller()?.scrollHeight).toBeGreaterThan(30_000), 5000);
  scroller()!.scrollTop = 20_000;
  const line = await settledLine();
  expect(line).toBeGreaterThan(500);
  const seen: (number | undefined)[] = [];
  for (let round = 0; round < 4; round += 1) {
    await app.showDiff();
    await vi.waitFor(() => expect(scroller()).toBeNull());
    await app.showFile();
    seen.push(await settledLine());
  }
  expect(seen).toEqual([line, line, line, line]);
});

it("tells the line that is cut by the top edge, and nothing when the layout does not fit", () => {
  const viewer = {
    top: 100,
    getLinePosition: (line: number) => ({ top: (line - 1) * 20, height: 20 }),
    getNumericScrollAnchor: (top: number) => {
      const lineNumber = Math.max(Math.ceil(top / 20), 0) + 1;
      return { lineNumber, top: (lineNumber - 1) * 20 };
    },
  } satisfies Pick<VirtualizedFile<unknown>, "top" | "getLinePosition" | "getNumericScrollAnchor">;
  const file = document.createElement("div");
  file.style.paddingTop = "8px";
  document.body.append(file);
  using _file = { [Symbol.dispose]: () => file.remove() };
  expect(lineInViewer(viewer, file, 515)).toBeNull();
  file.append(document.createElement("p"));
  file.firstElementChild!.setAttribute("data-line", "15");
  (file.firstElementChild as HTMLElement).style.margin = "0";
  expect(lineInViewer(viewer, file, 0)).toBeNull();
  expect(lineInViewer(viewer, file, 515)).toEqual({ line: 21, offset: 7 });
  expect(lineInViewer(viewer, file, 508)).toEqual({ line: 21, offset: 0 });
  const elsewhere = { ...viewer, getNumericScrollAnchor: () => ({ lineNumber: 90, top: 1780 }) };
  expect(lineInViewer(elsewhere, file, 515)).toBeNull();
  const unknown = { ...viewer, getNumericScrollAnchor: () => undefined };
  expect(lineInViewer(unknown, file, 515)).toBeNull();
});
