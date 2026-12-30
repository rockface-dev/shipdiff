import "~/index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { dispatchCommandPalette, useCommandPaletteStore } from "../commandPaletteStore";
import { act, render } from "../../test/render";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { CommandPaletteResults } from "./CommandPaletteResults";
import { CommandPaletteThreadQueryContext } from "./CommandPaletteThreadItems";
import {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "./settings/settingsScopeNavigation";
import { CommandDialog, CommandDialogPopup } from "./ui/command";

// The link shares the sentence's element, so an exact text would not match.
const NOTHING_FOUND = /No matching commands, projects, or threads\./;

const nothingFound = (query: string, isActionsOnly = false) => (
  <CommandDialog open>
    <CommandDialogPopup aria-label="Command palette">
      <CommandPaletteContent items={[]} inputProps={{}}>
        <CommandPaletteThreadQueryContext value={query}>
          <CommandPaletteResults
            groups={[]}
            isActionsOnly={isActionsOnly}
            keybindings={[]}
            onExecuteItem={() => {}}
          />
        </CommandPaletteThreadQueryContext>
      </CommandPaletteContent>
    </CommandDialogPopup>
  </CommandDialog>
);
const link = () => page.getByRole("button", { name: "Search archived threads" });

const setOpen = (open: boolean) => act(() => dispatchCommandPalette({ _tag: "SetOpen", open }));
const openedPalette = async () => {
  await setOpen(true);
  return { [Symbol.asyncDispose]: () => setOpen(false) };
};

// Settings routes that keep the scope of the address, as the app's do.
const scope = { project: "repository:app", machine: "remote-server" };
const scopedSettings = async () => {
  const root = createRootRoute({ component: () => nothingFound("login form") });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "settings",
    validateSearch: validateSettingsRouteSearch,
    search: { middlewares: [retainSettingsScope] },
  });
  const general = createRoute({ getParentRoute: () => settings, path: "general" });
  const archived = createRoute({ getParentRoute: () => settings, path: "archived" });
  const router = createRouter({
    routeTree: root.addChildren([settings.addChildren([general, archived])]),
    history: createMemoryHistory({
      initialEntries: [`/settings/general?${new URLSearchParams(scope)}`],
    }),
  });
  await router.load();
  return router;
};

describe("a search that finds nothing", () => {
  it("leads to all archived threads, also from settings scoped to one project", async () => {
    const router = await scopedSettings();
    // What a link that says nothing about the scope would do.
    expect(router.buildLocation({ to: "/settings/archived" }).search).toEqual(scope);
    await using _palette = await openedPalette();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });

    await expect.element(page.getByText(NOTHING_FOUND)).toBeVisible();
    await link().click();

    await expect.poll(() => router.state.location.pathname).toBe("/settings/archived");
    expect(router.state.location.search).toEqual({});
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("does not name the archive where threads were not searched", async () => {
    await using screen = await render(nothingFound(""));
    await expect.element(page.getByText(NOTHING_FOUND)).toBeVisible();
    expect(link().elements()).toHaveLength(0);

    await screen.rerender(nothingFound("login form", true));
    await expect.element(page.getByText("No matching actions.")).toBeVisible();
    expect(link().elements()).toHaveLength(0);
  });
});
