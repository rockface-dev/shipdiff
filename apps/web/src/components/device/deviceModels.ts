import type { DeviceAssetSource } from "@t3tools/client-runtime/device/model";

// Written by fork/apply.ts: upstream's models have no license to pass them on, so this build holds
// none. fetchedModels.ts fetches one from upstream's repository when somebody presses 3D.
const FOLDER =
  "https://raw.githubusercontent.com/pingdotgg/t3code/18066087247987cbd3fd3881e46bba342d1a3c82/apps/web/src/components/device/models";

/** Where each file is, and the sha256 it must have. A device that is not here has a plain body. */
export const modelFiles: Partial<
  Record<DeviceAssetSource["id"], { readonly url: string; readonly integrity: string }>
> = {
  "iphone-18-pro": {
    url: `${FOLDER}/iphone-18-pro.glb`,
    integrity: "sha256-DgY2S3aKnCt3nMTcGwg27GuAEd45DXLofXVuycCpn5s=",
  },
  "iphone-18-pro-max": {
    url: `${FOLDER}/iphone-18-pro-max.glb`,
    integrity: "sha256-ajjCm5LUfnnNyZvRk9TuFeelKWHQM1xDIZQOv+d0eA0=",
  },
  "iphone-duo": {
    url: `${FOLDER}/iphone-duo.glb`,
    integrity: "sha256-pbyTg9fTyjP3QLa8L3d8t7PYjvxjMtT8Id3w1gEPDBw=",
  },
  "ipad-pro-13-m5": {
    url: `${FOLDER}/ipad-pro-13-m5.glb`,
    integrity: "sha256-1QrLAjEb21sprN/iC7B6/3M88vgGuGrBOhYdVKUyuc4=",
  },
  "ipad-pro-13-m5-magic-keyboard": {
    url: `${FOLDER}/ipad-pro-13-m5-magic-keyboard.glb`,
    integrity: "sha256-DGtrq/L7JmZQn8ooMkHO54alUpRk+CoLw53azUWoSaA=",
  },
};
