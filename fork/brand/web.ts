import type { ConfigEnv, UserConfig } from "vite-plus";

import { forkNotices, NOTICES_FILE } from "../licences/notices";
import { forkNothingLeftOut } from "../left-out";
import { forkNoDeviceModels } from "../no-device-models";
import { forkLinkPreview } from "./link-preview";
import {
  forkBrandPlugin,
  readForkBrandNames,
  readForkSettings,
  readSearchWords,
} from "./vite-plugin";

// Names of things outside this build: upstream's GitHub App, and its other product (also as
// translators hyphenate it: "T3-Chat-Konto"). And two texts another program compares: the global a
// workflow file reads, in the starter file the server later runs, and an older error text that the
// client still matches.
const keep = [
  "T3 Code for GitHub",
  "T3 Chat",
  "T3-Chat",
  "stop } = T3;",
  "Unable to connect to the T3 server WebSocket",
];

// Its other product again, in small letters: a word the settings search knows.
const keepIfThere = ["t3 chat"];

const names = [...readForkBrandNames(), ...readForkSettings(), readSearchWords()];

// These let upstream's phone apps open this app's links. Every copy of the web app is built here,
// the desktop app's and the command line's too; ours come with our first phone app.
const emptied = {
  ".well-known/apple-app-site-association.json": '{"applinks":{"details":[]}}\n',
  ".well-known/assetlinks.json": "[]\n",
};

const forkBrandWeb = () => [
  forkBrandPlugin({
    translations: true,
    copiedFiles: true,
    skipFiles: ["third-party-licenses.json", NOTICES_FILE],
    keep,
    keepIfThere,
    names,
    emptied,
  }),
  forkLinkPreview(),
  forkNoDeviceModels(),
  forkNotices(),
  forkNothingLeftOut(),
];

// A worker is bundled apart from the page and named before the page's build sees it.
const forkBrandWebWorker = () => forkBrandPlugin({ keep });

/** Upstream's build settings of the web app, with ours around them (applyBuildSettings in fork/apply.ts). */
export const forkWebSettings =
  (upstream: (env: ConfigEnv) => UserConfig | Promise<UserConfig>) =>
  async (env: ConfigEnv): Promise<UserConfig> => {
    const settings = await upstream(env);
    const { worker } = settings;
    return {
      ...settings,
      plugins: [forkBrandWeb(), settings.plugins],
      worker: {
        ...worker,
        plugins: () => [...(worker?.plugins?.() ?? []), forkBrandWebWorker()],
      },
    };
  };
