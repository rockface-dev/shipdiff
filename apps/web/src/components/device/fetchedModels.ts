import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  resolveDeviceModelId,
  type DeviceAccessorySource,
  type DeviceAssetSource,
  type DeviceModelSource,
} from "@t3tools/client-runtime/device/model";
import type { DevicePlatform } from "@t3tools/contracts/device";
import * as Atom from "effect/reactivity/Atom";

import { modelFiles } from "./deviceModels";

type Sources = ReadonlyMap<DeviceAssetSource["id"], DeviceAssetSource>;

// What arrived since the page was opened. A device whose file is not here has no model: it opens
// flat, and its 3D view is the plain body.
const arrivedAtom = Atom.make<Sources>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("device-models:arrived"),
);

const requests = new Map<DeviceAssetSource["id"], Promise<string | null>>();

async function requestFile(id: DeviceAssetSource["id"]): Promise<string | null> {
  const file = modelFiles[id];
  if (!file) return null;
  // The browser itself refuses a file with another sha256.
  const ask = async (cache: RequestCache) => {
    const options = { integrity: file.integrity, cache, referrerPolicy: "no-referrer" } as const;
    return (await fetch(file.url, options)).blob();
  };
  // The address names one commit, so a kept copy never gets old. The second question is for a kept
  // answer that is not the file.
  const blob = await ask("force-cache").catch(() => ask("reload"));
  return URL.createObjectURL(blob);
}

/** One request for a file while the page is open; one that failed is made again at the next press. */
function fileAddress(id: DeviceAssetSource["id"]): Promise<string | null> {
  const known = requests.get(id);
  if (known) return known;
  const request = requestFile(id).catch((cause: unknown) => {
    requests.delete(id);
    console.warn("Device 3D model could not be fetched", cause);
    return null;
  });
  requests.set(id, request);
  return request;
}

/** The models that are here, by the two questions upstream's deviceModels.ts answers. */
export function useDeviceModels() {
  const arrived = useAtomValue(arrivedAtom);
  return {
    deviceModel(platform: DevicePlatform, name: string): DeviceModelSource | null {
      const id = resolveDeviceModelId(platform, name);
      const source = id ? arrived.get(id) : undefined;
      return source && !("modelId" in source) ? source : null;
    },
    deviceKeyboard(platform: DevicePlatform, name: string): DeviceAccessorySource | null {
      const source = arrived.get("ipad-pro-13-m5-magic-keyboard");
      // Without the iPad's own body there is nothing to put into the keyboard.
      if (!source || !("modelId" in source) || !arrived.has(source.modelId)) return null;
      return source.modelId === resolveDeviceModelId(platform, name) ? source : null;
    },
  };
}

/**
 * Wraps what shows the 3D or the flat view: each press on 3D also asks for the device's model, and
 * for the iPad's keyboard. The press itself asks, so one on a 3D view that is already on tries again.
 */
export function useFetchOn3D(
  platform: DevicePlatform,
  name: string,
  show: (view: "phone" | "flat") => void,
) {
  const setArrived = useAtomSet(arrivedAtom);
  const add = async (source: (url: string) => DeviceAssetSource, file: DeviceAssetSource["id"]) => {
    const url = await fileAddress(file);
    if (url) setArrived((all) => (all.has(file) ? all : new Map(all).set(file, source(url))));
  };
  return (view: "phone" | "flat") => {
    show(view);
    const id = view === "phone" ? resolveDeviceModelId(platform, name) : null;
    if (!id) return;
    void add((url) => ({ id, url }), id);
    if (id !== "ipad-pro-13-m5") return;
    const keyboard = "ipad-pro-13-m5-magic-keyboard";
    void add((url) => ({ id: keyboard, modelId: id, url }), keyboard);
  };
}
