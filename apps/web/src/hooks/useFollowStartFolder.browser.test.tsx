import type { ConnectionAttemptError } from "@t3tools/client-runtime/connection";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerLifecycleStreamEvent } from "@t3tools/contracts/server";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loads the lazy chat route before the test's own time starts.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useUiStateStore } from "~/uiStateStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  fakeDriver,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { FOLLOWED_START_STORAGE_KEY } from "./useFollowStartFolder";

// The socket is the only fake layer, as in upstream's own tests of the whole app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment is reached only so.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const WORKSHOP = ProjectId.make("workshop");
const phase = () => {
  const state = appAtomRegistry.get(environmentCatalog.stateAtom(ENVIRONMENT_ID));
  return Option.getOrNull(AsyncResult.value(state))?.phase;
};

/** The server's line, and what it says about its start: nothing until `says`. */
const server = (() => {
  const connect = fakeDriver.connect;
  let cut = Deferred.makeUnsafe<never, ConnectionAttemptError>();
  let connections = 0;
  let welcome: ServerLifecycleStreamEvent | null = null;
  let listener: Queue.Queue<ServerLifecycleStreamEvent> | null = null;
  vi.spyOn(fakeDriver, "connect").mockImplementation((entry) =>
    Effect.suspend(() => {
      connections += 1;
      cut = Deferred.makeUnsafe();
      const closed = Deferred.await(cut);
      return connect(entry).pipe(
        Effect.map((lease) => ({ ...lease, session: { ...lease.session, closed } })),
      );
    }),
  );
  answerRpc(WS_METHODS.subscribeServerLifecycle, () =>
    Stream.unwrap(
      Effect.map(Queue.unbounded<ServerLifecycleStreamEvent>(), (queue) => {
        listener = queue;
        if (welcome !== null) Queue.offerUnsafe(queue, welcome);
        return Stream.fromQueue(queue);
      }),
    ),
  );
  return {
    /** Started at `startedAt` in the folder of `project`, or by a command that names none. */
    says: (startedAt: string, project: ProjectId | null) => {
      welcome = {
        version: 1,
        sequence: 1,
        type: "welcome",
        payload: {
          environment: {
            environmentId: ENVIRONMENT_ID,
            label: "Render scenarios",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: true },
          },
          cwd: `/workspace/${project ?? "home"}`,
          projectName: project ?? "home",
          startedAt,
          ...(project === null
            ? {}
            : {
                bootstrapProjectId: project,
                // As real ones: with a colon.
                bootstrapThreadId: ThreadId.make(`thread:welcome-${project}`),
                bootstrapProjectCreated: false,
                bootstrapThreadCreated: false,
              }),
        },
      };
      if (listener !== null) Queue.offerUnsafe(listener, welcome);
    },
    forget: () => {
      welcome = null;
    },
    /** Drops the line and resolves once the page is connected again. */
    reconnect: async () => {
      const before = connections;
      Deferred.doneUnsafe(
        cut,
        Effect.fail(new ConnectionTransientError({ reason: "transport", detail: "Gone." })),
      );
      await vi.waitFor(() => expect(phase()).not.toBe("connected"));
      // At once: the wait before a try grows with each one.
      await runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, ENVIRONMENT_ID);
      await vi.waitFor(
        () => {
          expect(connections).toBeGreaterThan(before);
          expect(phase()).toBe("connected");
        },
        { timeout: 8_000 },
      );
    },
  };
})();

const draftOf = (pathname: string) => DraftId.make(pathname.slice("/draft/".length));
const editor = page.getByTestId("composer-editor");

/** The page of a browser that used the project "render" last. */
async function openPage(path = "/") {
  const environment = installFakeEnvironment([threadWithHistory("earlier", 1)], {
    extraProjects: [{ id: WORKSHOP, title: "workshop" }],
  });
  // Wide enough for the list of threads.
  await page.viewport(1400, 900);
  const app = await openApp(path);
  const pathname = () => app.router.state.location.pathname;
  const project = () =>
    pathname().startsWith("/draft/")
      ? useComposerDraftStore.getState().getDraftSession(draftOf(pathname()))?.projectId
      : undefined;
  if (path === "/") {
    await vi.waitFor(() => expect(project()).toBe(PROJECT_ID), { timeout: 5_000 });
    await expect.element(editor).toBeVisible();
  }
  return {
    router: app.router,
    pathname,
    project,
    /** Resolves once the page has heard the server, with whether it took that start for its own. */
    hears: async (speak: () => void | Promise<void>) => {
      using write = vi.spyOn(Storage.prototype, "setItem");
      useUiStateStore.setState({ projectExpandedById: {} });
      await speak();
      // What the page does with every such word, wherever it stands.
      await vi.waitFor(() =>
        expect(Object.values(useUiStateStore.getState().projectExpandedById)).toContain(true),
      );
      return write.mock.calls.some(([key]) => key === FOLLOWED_START_STORAGE_KEY);
    },
    async [Symbol.asyncDispose]() {
      // A new connection has not heard the last word, as for a page that is loaded again.
      server.forget();
      try {
        await server.reconnect();
      } finally {
        await app[Symbol.asyncDispose]();
        environment[Symbol.dispose]();
      }
    },
  };
}

// The first test of the file: later ones find the list of projects here already.
it("counts a start whose word came before the list, so that a second tab stays", async () => {
  const start = () => server.says("2026-01-12T00:00:00.000Z", WORKSHOP);
  {
    using _environment = installFakeEnvironment([]);
    using _list = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () => Stream.never);
    start();
    await using app = await openApp("/");
    await vi.waitFor(() => expect(app.router.state.location.pathname).toContain("welcome"));
  }
  server.forget();
  await server.reconnect();
  await using second = await openPage();
  expect(await second.hears(start)).toBe(false);
  expect(second.project()).toBe(PROJECT_ID);
});

it("goes from the empty thread it opened by itself to the project the server was started in", async () => {
  await using app = await openPage();
  const before = app.router.history.length;
  // A click into the field is no choice yet.
  await userEvent.click(editor);

  server.says("2026-01-01T00:00:00.000Z", WORKSHOP);

  await vi.waitFor(() => expect(app.project()).toBe(WORKSHOP));
  await expect.element(page.getByRole("combobox", { name: "workshop" })).toBeVisible();
  expect(app.router.history.length).toBe(before);
});

it("does so once: a tab opened later in the same browser stays", async () => {
  localStorage.removeItem(FOLLOWED_START_STORAGE_KEY);
  {
    await using first = await openPage();
    server.says("2026-01-02T00:00:00.000Z", WORKSHOP);
    await vi.waitFor(() => expect(first.project()).toBe(WORKSHOP));
  }
  await using second = await openPage();
  expect(await second.hears(() => server.says("2026-01-02T00:00:00.000Z", WORKSHOP))).toBe(false);
  expect(second.project()).toBe(PROJECT_ID);
});

it("stays where there is text in the field", async () => {
  await using app = await openPage();
  const before = app.pathname();
  await userEvent.click(editor);
  // As dictation and an input method write it: no key goes down.
  await cdp().send("Input.insertText", { text: "my words" });
  await expect.element(editor).toHaveTextContent("my words");

  expect(await app.hears(() => server.says("2026-01-03T00:00:00.000Z", WORKSHOP))).toBe(false);

  expect(app.pathname()).toBe(before);
  await expect.element(editor).toHaveTextContent("my words");
  useComposerDraftStore.getState().setPrompt(draftOf(before), "");
});

it("stays with a person who has done something on the page", async () => {
  await using app = await openPage();
  const before = app.pathname();
  await userEvent.keyboard("{Escape}");
  expect(await app.hears(() => server.says("2026-01-04T00:00:00.000Z", WORKSHOP))).toBe(false);
  expect(app.pathname()).toBe(before);
});

it("stays with a person whose screen reader presses something: a click with no pointer", async () => {
  await using app = await openPage();
  const before = app.pathname();
  document.querySelector("h1")?.click();
  expect(await app.hears(() => server.says("2026-01-13T00:00:00.000Z", WORKSHOP))).toBe(false);
  expect(app.pathname()).toBe(before);
});

it("stays in a thread that a person opened from the list", async () => {
  await using app = await openPage();
  await userEvent.click(page.getByText("Thread earlier").first());
  await vi.waitFor(() => expect(app.pathname()).toBe(`/${ENVIRONMENT_ID}/earlier`));
  expect(await app.hears(() => server.says("2026-01-05T00:00:00.000Z", WORKSHOP))).toBe(false);
  expect(app.pathname()).toBe(`/${ENVIRONMENT_ID}/earlier`);
});

it("stays on a link to a certain thread, and on a new thread that was loaded again", async () => {
  let draft: string;
  {
    await using app = await openPage(`/${ENVIRONMENT_ID}/earlier`);
    expect(await app.hears(() => server.says("2026-01-06T00:00:00.000Z", WORKSHOP))).toBe(false);
    expect(app.pathname()).toBe(`/${ENVIRONMENT_ID}/earlier`);
  }
  {
    await using app = await openPage();
    draft = app.pathname();
  }
  await using app = await openPage(draft);
  expect(await app.hears(() => server.says("2026-01-07T00:00:00.000Z", WORKSHOP))).toBe(false);
  expect(app.pathname()).toBe(draft);
});

it("stays when the line comes back, also to a server that was started again elsewhere", async () => {
  await using app = await openPage();
  // `serve`, the background service and the desktop app name no project.
  server.says("2026-01-08T00:00:00.000Z", null);
  await server.reconnect();
  expect(app.project()).toBe(PROJECT_ID);

  const follows = await app.hears(async () => {
    server.says("2026-01-09T00:00:00.000Z", WORKSHOP);
    await server.reconnect();
  });
  expect(follows).toBe(false);
  expect(app.project()).toBe(PROJECT_ID);
});

it("stays when the server was started in the same project, and when it starts anew in another", async () => {
  await using app = await openPage();
  const before = app.pathname();
  expect(await app.hears(() => server.says("2026-01-10T00:00:00.000Z", PROJECT_ID))).toBe(true);
  expect(app.pathname()).toBe(before);
  expect(await app.hears(() => server.says("2026-01-11T00:00:00.000Z", WORKSHOP))).toBe(false);
  expect(app.pathname()).toBe(before);
});
