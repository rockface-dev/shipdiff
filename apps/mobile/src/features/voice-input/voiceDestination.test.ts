import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import { setManagedRelaySession } from "@t3tools/client-runtime/relay";
import { RemoteEnvironmentAuthFetchError } from "@t3tools/client-runtime/rpc";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { resetVoiceInputGlobalsForTests } from "../../../../../packages/client-runtime/src/voice-input/controller";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import {
  chooseVoiceDestination,
  disconnectedVoiceDestinationAtom,
  voiceGrantAtom,
  voiceRouteAtom,
} from "./voiceDestination";
import { readVoiceGrant } from "./voiceGrantStorage";
import { voiceInputAtom } from "./VoiceInputProvider";
import { createVoiceInputTarget } from "./voiceInputSession";
import { throughReconnects } from "./voiceReconnect";

const mocks = vi.hoisted(() => ({
  read: vi.fn<() => Promise<string | null>>(async () => null),
  write: vi.fn(),
  markerRead: vi.fn<() => string>(),
  markerWrite: vi.fn<(id: string) => void>(),
  probe: vi.fn(),
  fetch: vi.fn<typeof fetch>(),
  decode: vi.fn(async () => new Uint8Array([0, 0])),
  deleted: vi.fn<(uri: string) => void>(),
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ decodeRecording: mocks.decode }),
}));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: "ios" },
}));
vi.mock("react-native-reanimated", () => ({ makeMutable: () => ({ set: () => {} }) }));
vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: async () => {},
  deactivateKeepAwake: async () => {},
}));
vi.mock("expo-audio", () => ({
  RecordingPresets: { HIGH_QUALITY: { extension: ".m4a", ios: {}, android: {} } },
  requestRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  setAudioModeAsync: async () => {},
  setIsAudioActiveAsync: async () => {},
  AudioModule: {
    AudioRecorder: class {
      uri = "file:///voice.m4a";
      prepareToRecordAsync = async () => {};
      record = () => {};
      stop = async () => {};
      getStatus = () => ({ isRecording: true, durationMillis: 0 });
      addListener = () => ({ remove: () => {} });
      getAvailableInputs = () => [];
      release = () => {};
    },
  },
}));
vi.mock("expo/fetch", () => ({ fetch: mocks.fetch }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "file:///app/" },
  File: class {
    constructor(readonly uri: string) {}
    delete() {
      mocks.deleted(this.uri);
    }
    textSync = mocks.markerRead;
    writeSync = mocks.markerWrite;
    write(id: string) {
      return Promise.resolve().then(() => mocks.markerWrite(id));
    }
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: mocks.read,
  setItem: mocks.write,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}));
vi.mock("../../lib/uuid", () => {
  let nextGrant = 0;
  return { uuidv4: () => `test-grant-${++nextGrant}` };
});
vi.mock("../../lib/protectedData", () => ({ whenProtectedDataAvailable: async () => {} }));
vi.mock("../../connection/runtime", async () => ({
  connectionAtomRuntime: Atom.runtime((await import("effect/http")).FetchHttpClient.layer),
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
  saveMobilePreferences: {},
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationAtom: Atom.family((id: string) => {
      mocks.probe(id);
      return Atom.make({
        entry: { target: { label: id } },
        connection: { phase: id === "offline" ? "offline" : "connected" },
        serverConfig: {
          environment: {
            capabilities: { voiceTranscription: true, cloudVoiceTranscription: true },
          },
        },
      });
    }),
  },
}));
vi.mock("../../state/session", async () => {
  const Option = await import("effect/Option");
  return {
    environmentSession: {
      preparedConnectionValueAtom: Atom.family((environmentId: string) =>
        Atom.make(
          Option.some({
            environmentId,
            httpBaseUrl: `https://${environmentId}.test`,
            httpAuthorization: { _tag: "Bearer", token: "fixture" },
          }),
        ),
      ),
      sessionStateAtom: Atom.family((_id: string) => Atom.make(true)),
    },
    sessionHasScope: () => true,
  };
});

it.each(["secure store", "marker"])(
  "revokes across restarts when writing the %s fails",
  async (failedStore) => {
    let saved: string | null = null;
    let marker = "";
    mocks.read.mockImplementation(async () => saved);
    mocks.write.mockImplementation((_key: string, value: string) => {
      saved = value;
    });
    mocks.markerRead.mockImplementation(() => marker);
    mocks.markerWrite.mockImplementation((id) => {
      marker = id;
    });
    const host = EnvironmentId.make("my-server");
    try {
      chooseVoiceDestination(host);
      expect(marker).toBe(appAtomRegistry.get(voiceGrantAtom)?.id);
      expect((await readVoiceGrant())?.destination.environmentId).toBe(host);
      mocks.markerRead.mockReturnValueOnce("");
      expect(await readVoiceGrant()).toBeNull();
      const old = { saved, marker };
      const failedWrite = failedStore === "secure store" ? mocks.write : mocks.markerWrite;
      failedWrite.mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
      chooseVoiceDestination(null);
      expect(failedStore === "secure store" ? saved : marker).toBe(
        failedStore === "secure store" ? old.saved : old.marker,
      );
      expect(await readVoiceGrant()).toBeNull();
      chooseVoiceDestination(host);
      failedWrite.mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
      expect(() => chooseVoiceDestination(EnvironmentId.make("other-host"))).toThrow();
      expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
      expect(await readVoiceGrant()).toBeNull();
    } finally {
      mocks.read.mockReset();
      mocks.write.mockReset();
      mocks.markerRead.mockReset();
      mocks.markerWrite.mockReset();
      appAtomRegistry.reset();
    }
  },
);

it("keeps local as the default and never reuses consent for an offline or reselected host", async () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    expect(mocks.probe).not.toHaveBeenCalled();
    chooseVoiceDestination(EnvironmentId.make("offline"));
    expect(appAtomRegistry.get(voiceRouteAtom)).toEqual({ transcriber: null });
    // Its keys cannot be read while it is offline, which must not hide the mic.
    chooseVoiceDestination(EnvironmentId.make("offline"), "openai");
    expect(appAtomRegistry.get(disconnectedVoiceDestinationAtom)).toBe("offline");
    const host = EnvironmentId.make("my-server");
    chooseVoiceDestination(host);
    const first = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    expect(first).toBeTruthy();
    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    chooseVoiceDestination(host);
    const current = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    await expect(first!.prepare({ signal: new AbortController().signal })).rejects.toThrow(
      "Your transcription choice changed.",
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json({
          supported: true,
          state: "ready",
          modelId: "fixture",
          model: "Fixture",
          size: 1,
          supportsStreaming: false,
          supportsTranslation: false,
          acceleration: "cpu",
          modelUnloadTimeout: "never",
          gpuDevices: [],
          benchmarkTier: "cpu",
        }),
      )
      .mockResolvedValueOnce(Response.json({ text: "hello" }));
    const options = { signal: new AbortController().signal };
    const recording = await current!.prepare(options);
    await expect(recording.transcribe("file:///voice.m4a", options)).resolves.toBe("hello");
    expect(mocks.fetch.mock.calls.map(([url, init]) => [String(url), init?.redirect])).toEqual([
      ["https://my-server.test/api/voice/status", "error"],
      ["https://my-server.test/api/voice/transcribe", "error"],
    ]);
    chooseVoiceDestination(host, "openai");
    const cloud = appAtomRegistry.get(voiceRouteAtom)!.transcriber!;
    mocks.fetch.mockResolvedValueOnce(Response.json({ openai: false, xai: true }));
    const missingKey = await cloud.prepare(options);
    await expect(missingKey.start?.("file:///voice.m4a", options)).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("Add your OpenAI API key"),
    });
    mocks.fetch.mockResolvedValueOnce(Response.json({ openai: true, xai: true }));
    const recorded = await cloud.prepare(options);
    chooseVoiceDestination(host, "xai");
    await expect(recorded.transcribe("file:///voice.m4a", options)).rejects.toThrow(
      "Your transcription choice changed.",
    );
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ openai: true, xai: true }))
      .mockResolvedValueOnce(Response.json({ text: "cloud" }));
    const next = await appAtomRegistry.get(voiceRouteAtom)!.transcriber!.prepare(options);
    await expect(next.transcribe("file:///voice.m4a", options)).resolves.toBe("cloud");
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        {
          _tag: "CloudSpeechError",
          provider: "xai",
          reason: "rejected-key",
        },
        { status: 422 },
      ),
    );
    await expect(next.transcribe("file:///voice.m4a", options)).rejects.toMatchObject({
      _tag: "VoiceTranscriptionError",
      code: "transcription-failed",
      message: expect.stringContaining("rejected this API key"),
    });
    expect(mocks.fetch.mock.calls.slice(2).map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/api/voice/cloud/keys",
      "/api/voice/cloud/keys",
      "/api/voice/cloud/keys",
      "/api/voice/cloud/xai/transcribe",
      "/api/voice/cloud/xai/transcribe",
    ]);
    // OpenRouter without a model is no destination; with one, the exact id travels with the audio.
    chooseVoiceDestination(host, "openrouter");
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    chooseVoiceDestination(host, "openrouter", "acme/transcribe-1");
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ openai: true, xai: true, openrouter: true }))
      .mockResolvedValueOnce(Response.json({ text: "routed" }));
    const routed = await appAtomRegistry.get(voiceRouteAtom)!.transcriber!.prepare(options);
    await expect(routed.transcribe("file:///voice.m4a", options)).resolves.toBe("routed");
    const upload = new URL(String(mocks.fetch.mock.lastCall![0]));
    expect(upload.pathname).toBe("/api/voice/cloud/openrouter/transcribe");
    expect(upload.searchParams.get("model")).toBe("acme/transcribe-1");
    const failWrite = () => {
      throw new Error("Device storage is unavailable");
    };
    mocks.markerWrite.mockImplementationOnce(failWrite);
    mocks.write.mockImplementationOnce(failWrite);
    expect(() => chooseVoiceDestination(null)).toThrow("Device storage is unavailable");
    expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
    await expect(current!.prepare(options)).rejects.toThrow("Your transcription choice changed.");
  } finally {
    unmount();
    appAtomRegistry.reset();
  }
});

describe("a dictation whose connection changes", () => {
  const ready = () =>
    Response.json({
      supported: true,
      state: "ready",
      modelId: "fixture",
      model: "Fixture",
      size: 1,
      supportsStreaming: false,
      supportsTranslation: false,
      acceleration: "cpu",
      modelUnloadTimeout: "never",
      gpuDevices: [],
      benchmarkTier: "cpu",
    });
  const host = EnvironmentId.make("traveling-server");
  const write = (atom: Atom.Atom<unknown>, value: unknown) =>
    appAtomRegistry.set(atom as Atom.Writable<unknown>, value);
  const presentation = environmentPresentations.presentationAtom(host);
  const present = (phase: "connected" | "reconnecting") =>
    write(presentation, {
      entry: { target: { label: host } },
      connection: { phase },
      serverConfig: {
        environment: { capabilities: { voiceTranscription: true, cloudVoiceTranscription: true } },
      },
    });
  const drop = () => present("reconnecting");
  /** Every connection has an address of its own, so a request shows which one it used. */
  const connect = (address: string) => {
    write(
      environmentSession.preparedConnectionValueAtom(host),
      Option.some({
        environmentId: host,
        httpBaseUrl: `https://${address}.test`,
        httpAuthorization: { _tag: "Bearer", token: "fixture" },
      }),
    );
    present("connected");
  };
  const uploads = () =>
    mocks.fetch.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter(({ pathname }) => pathname.endsWith("/transcribe"))
      .map(({ hostname }) => hostname);

  async function record(run: (dictation: Awaited<ReturnType<typeof start>>) => Promise<void>) {
    try {
      await run(await start());
    } finally {
      appAtomRegistry.reset();
      mocks.fetch.mockReset();
      mocks.deleted.mockReset();
    }
  }
  async function start() {
    resetVoiceInputGlobalsForTests();
    mocks.fetch.mockReset();
    mocks.fetch.mockImplementation(async (url) =>
      String(url).endsWith("/status") ? ready() : Response.json({ text: "spoken words" }),
    );
    setManagedRelaySession(appAtomRegistry, {
      accountId: "account-a",
      readClerkToken: async () => null,
    });
    connect("first");
    chooseVoiceDestination(host);
    const { session } = appAtomRegistry.get(voiceInputAtom);
    const draft = { text: "" };
    const begin = () =>
      session.start(
        createVoiceInputTarget(
          "draft",
          () => draft.text,
          (text) => {
            draft.text = text;
          },
          { start: 0, end: 0 },
        ),
      );
    return { session, draft, begin, state: () => session.controller.currentState };
  }

  it("goes on recording and sends the words over the connection of now", () =>
    record(async ({ session, draft, begin, state }) => {
      await begin();
      drop();
      expect(state().phase).toBe("recording");
      connect("second");
      expect(state().phase).toBe("recording");
      await session.controller.stop();
      expect(state()).toMatchObject({ phase: "idle", error: null });
      expect(draft.text).toBe("spoken words");
      expect(uploads()).toEqual(["second.test"]);
      expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a");
    }));

  it("keeps the recording for Retry while there is no connection, and after it is back", () =>
    record(async ({ session, draft, begin, state }) => {
      await begin();
      drop();
      await session.controller.stop();
      const kept = {
        phase: "error",
        error: "The connection dropped before this finished.",
        errorAction: "retry",
      };
      expect(state()).toMatchObject(kept);
      connect("second");
      drop();
      connect("third");
      expect(state()).toMatchObject(kept);
      expect(uploads()).toEqual([]);
      expect(mocks.deleted).not.toHaveBeenCalled();
      await session.retry();
      expect(draft.text).toBe("spoken words");
      expect(uploads()).toEqual(["third.test"]);
      expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a");
    }));

  it("sends nothing over a connection that ended while the phone read the recording", () =>
    record(async ({ session, draft, begin, state }) => {
      await begin();
      mocks.decode.mockImplementationOnce(async () => {
        drop();
        connect("second");
        return new Uint8Array([0, 0]);
      });
      await session.controller.stop();
      expect(state()).toMatchObject({ phase: "error", errorAction: "retry" });
      expect(uploads()).toEqual([]);
      await session.retry();
      expect(draft.text).toBe("spoken words");
      expect(uploads()).toEqual(["second.test"]);
    }));

  it("goes on recording when the drop also fails the first status request", () =>
    record(async ({ session, draft, begin, state }) => {
      const status = Promise.withResolvers<Response>();
      mocks.fetch.mockImplementation(() => status.promise);
      await begin();
      drop();
      status.reject(new TypeError("Network request failed"));
      await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
      await session.controller.stop();
      expect(state()).toMatchObject({ phase: "error", errorAction: "retry" });
      expect(mocks.deleted).not.toHaveBeenCalled();
      mocks.fetch.mockImplementation(async (url) =>
        String(url).endsWith("/status") ? ready() : Response.json({ text: "spoken words" }),
      );
      connect("second");
      await session.retry();
      expect(draft.text).toBe("spoken words");
    }));

  it("never sends a retried recording to a service chosen while the new connection answers", () =>
    record(async ({ session, draft, begin, state }) => {
      await begin();
      drop();
      await session.controller.stop();
      const status = Promise.withResolvers<Response>();
      mocks.fetch.mockImplementation(async (url) =>
        String(url).endsWith("/status") ? status.promise : Response.json({ text: "leaked" }),
      );
      connect("second");
      const retry = session.retry();
      expect(state().phase).toBe("transcribing");
      chooseVoiceDestination(host, "openai");
      status.resolve(ready());
      await retry;
      expect(state()).toMatchObject({ phase: "idle", error: null });
      expect(draft.text).toBe("");
      expect(uploads()).toEqual([]);
      expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a");
    }));

  const words = async (url: unknown) =>
    String(url).endsWith("/status") ? ready() : Response.json({ text: "spoken words" });
  const never = new Promise<Response>(() => {});
  const listeners = () => appAtomRegistry.getNodes().get(voiceRouteAtom)?.listeners.size;
  const changes: ReadonlyArray<readonly [string, () => void]> = [
    ["drops", drop],
    [
      "drops and returns",
      () => {
        drop();
        connect("second");
      },
    ],
    ["moves to another address", () => connect("second")],
  ];

  it.each(changes)("ends an upload under way when the connection %s", (_name, change) =>
    record(async ({ session, draft, begin, state }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const before = listeners();
        await begin();
        mocks.fetch.mockImplementation((url) =>
          String(url).endsWith("/status") ? words(url) : never,
        );
        const stopped = session.controller.stop();
        await vi.waitFor(() => expect(uploads()).toEqual(["first.test"]));
        await vi.advanceTimersByTimeAsync(60_000);
        expect(state().phase).toBe("transcribing");
        change();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(state()).toMatchObject({
          phase: "error",
          error: "The connection dropped before this finished.",
          errorAction: "retry",
        });
        await stopped;
        const upload = mocks.fetch.mock.calls.find(([url]) => String(url).endsWith("/transcribe"));
        expect(upload?.[1]?.signal?.aborted).toBe(true);
        expect(mocks.deleted).not.toHaveBeenCalled();
        mocks.fetch.mockImplementation(words);
        connect("second");
        await session.retry();
        expect(draft.text).toBe("spoken words");
        expect(uploads()).toEqual(["first.test", "second.test"]);
        expect(listeners()).toBe(before);
      } finally {
        vi.useRealTimers();
      }
    }),
  );

  it("does not wait at Stop for a status request of a connection that ended", () =>
    record(async ({ session, begin, state }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mocks.fetch.mockImplementation(() => never);
        await begin();
        const stopped = session.controller.stop();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(state().phase).toBe("transcribing");
        drop();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(state()).toMatchObject({ phase: "error", errorAction: "retry" });
        await stopped;
        expect(mocks.deleted).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }));

  it("still cancels an upload under way when the person does", () =>
    record(async ({ session, draft, begin, state }) => {
      const before = listeners();
      await begin();
      mocks.fetch.mockImplementation((url) =>
        String(url).endsWith("/status") ? words(url) : never,
      );
      const stopped = session.controller.stop();
      await vi.waitFor(() => expect(uploads()).toEqual(["first.test"]));
      session.cancel("draft");
      await stopped;
      expect(state()).toMatchObject({ phase: "idle", error: null });
      expect(draft.text).toBe("");
      expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a");
      expect(listeners()).toBe(before);
    }));

  const answers: ReadonlyArray<readonly [string, number, object | null, boolean]> = [
    [
      "a rejected sign-in",
      401,
      {
        _tag: "EnvironmentAuthInvalidError",
        code: "auth_invalid",
        reason: "invalid_credential",
        traceId: "trace",
      },
      true,
    ],
    [
      "a missing permission",
      403,
      {
        _tag: "EnvironmentScopeRequiredError",
        code: "insufficient_scope",
        requiredScope: "orchestration:operate",
        traceId: "trace",
      },
      true,
    ],
    ["an undeclared refusal", 403, null, true],
    ["a tunnel that cannot reach the computer", 502, null, false],
  ];
  it.each(
    answers.flatMap((answer) => [["computer", ...answer] as const, ["cloud", ...answer] as const]),
  )(
    "for a %s, %s (%i) stops the recording at once only when it is a no",
    (service, _name, status, body, stops) =>
      record(async ({ session, draft, begin, state }) => {
        if (service === "cloud") chooseVoiceDestination(host, "openai");
        mocks.fetch.mockReset();
        mocks.fetch.mockImplementation(async () =>
          body ? Response.json(body, { status }) : new Response(null, { status }),
        );
        await begin();
        if (stops) {
          await vi.waitFor(() => expect(state().phase).toBe("error"));
          expect(state().error).toBe("Could not transcribe this recording.");
          await vi.waitFor(() => expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a"));
          return;
        }
        await session.controller.stop();
        expect(state()).toMatchObject({ phase: "error", errorAction: "retry" });
        mocks.fetch.mockImplementation(async (url) =>
          String(url).includes("/cloud/keys")
            ? Response.json({ openai: true, xai: true })
            : words(url),
        );
        await session.retry();
        expect(draft.text).toBe("spoken words");
      }),
  );

  it("tells a refused renewal of the sign-in from one that got no answer", () =>
    record(async () => {
      const failure = (cause: unknown) =>
        new RemoteEnvironmentAuthFetchError({ message: "Could not authorize.", cause });
      const startWith = async (error: unknown) => {
        const options = { signal: new AbortController().signal };
        const prepared = await throughReconnects(appAtomRegistry, {
          prepare: async () => ({
            locale: "auto",
            start: () => Promise.reject(error),
            transcribe: async () => "",
          }),
        }).prepare(options);
        return prepared.start!("file:///voice.m4a", options);
      };
      const detail = "fixture";
      const refusal = failure(
        new ConnectionBlockedError({ reason: "authentication", detail, hop: "server" }),
      );
      await expect(startWith(refusal)).rejects.toBe(refusal);
      const passing = [
        new ConnectionBlockedError({ reason: "authentication", detail, hop: "device" }),
        new ConnectionTransientError({ reason: "timeout", detail }),
      ];
      for (const cause of passing) await expect(startWith(failure(cause))).resolves.toBeNull();
    }));

  const endings: ReadonlyArray<readonly [string, () => void]> = [
    ["another service is chosen", () => chooseVoiceDestination(host, "openai")],
    ["the computer is removed", () => write(presentation, null)],
    ["the person signs out", () => setManagedRelaySession(appAtomRegistry, null)],
    [
      "the account changes",
      () =>
        setManagedRelaySession(appAtomRegistry, {
          accountId: "account-b",
          readClerkToken: async () => null,
        }),
    ],
  ];
  it.each(endings)("deletes the recording when %s", (_name, end) =>
    record(async ({ begin, state }) => {
      await begin();
      end();
      expect(state().phase).toBe("idle");
      await vi.waitFor(() => expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a"));

      // The same for one that waits for Retry.
      appAtomRegistry.reset();
      const next = await start();
      mocks.deleted.mockReset();
      await next.begin();
      drop();
      await next.session.controller.stop();
      expect(next.state().phase).toBe("error");
      expect(mocks.deleted).not.toHaveBeenCalled();
      end();
      expect(next.state().phase).toBe("idle");
      expect(mocks.deleted).toHaveBeenCalledWith("file:///voice.m4a");
      connect("second");
      await next.session.retry();
      expect(uploads()).toEqual([]);
    }),
  );
});
