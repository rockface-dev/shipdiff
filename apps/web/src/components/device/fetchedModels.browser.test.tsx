import { RegistryContext } from "@effect/atom-react";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { modelFiles } from "./deviceModels";
import { useDeviceModels, useFetchOn3D } from "./fetchedModels";

function View(props: { readonly name: string }) {
  const { deviceModel, deviceKeyboard } = useDeviceModels();
  const [, show] = useState<"phone" | "flat">("flat");
  const setPresentation = useFetchOn3D("ios", props.name, show);
  const model = deviceModel("ios", props.name);
  const keyboard = deviceKeyboard("ios", props.name);
  return (
    <>
      {/* As in the device view: pressed again, it shows what is already shown. */}
      <button type="button" onClick={() => setPresentation("phone")}>
        3D
      </button>
      <output>{[model?.id ?? "plain body", keyboard?.id].filter(Boolean).join(" + ")}</output>
      <a href={model?.url}>file</a>
    </>
  );
}

const screenOf = (name: string) =>
  render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <View name={name} />
    </RegistryContext.Provider>,
    { router: false },
  );

// The real browser asks for these bytes and holds them against the sha256 it is given.
const BYTES = "a model";
function answering(integrityOf: (pinned: string, url: string) => string) {
  const address = URL.createObjectURL(new Blob([BYTES]));
  const real = globalThis.fetch;
  const asked: Array<string> = [];
  const stub = stubGlobal("fetch", (url: string, init: RequestInit) => {
    asked.push(`${init.cache} ${url}`);
    return real(address, { integrity: integrityOf(init.integrity ?? "", url) });
  });
  return { asked, [Symbol.dispose]: () => stub[Symbol.dispose]() };
}

it("keeps the plain body when the file is not the pinned one, and asks again at the next press", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  using net = answering((pinned) => pinned);
  await using screen = await screenOf("iPhone Duo");
  const press = screen.getByRole("button", { name: "3D" });
  expect(net.asked).toEqual([]);

  await press.click();
  await vi.waitFor(() => expect(warned).toHaveBeenCalledOnce());
  const { url } = modelFiles["iphone-duo"]!;
  expect(net.asked).toEqual([`force-cache ${url}`, `reload ${url}`]);
  await expect.element(screen.getByText("plain body", { exact: true })).toBeVisible();

  await press.click();
  await vi.waitFor(() => expect(warned).toHaveBeenCalledTimes(2));
  warned.mockRestore();
});

it("offers the iPad's keyboard only with the iPad, and asks once for a file that came", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(BYTES)),
  );
  const right = `sha256-${btoa(String.fromCharCode(...digest))}`;
  let bodyComes = false;
  using net = answering((pinned, url) =>
    bodyComes || url.endsWith("-magic-keyboard.glb") ? right : pinned,
  );
  await using screen = await screenOf("iPad Pro 13-inch (M5)");
  const press = screen.getByRole("button", { name: "3D" });
  await press.click();
  await vi.waitFor(() => expect(warned).toHaveBeenCalledOnce());
  await expect.element(screen.getByText("plain body", { exact: true })).toBeVisible();

  bodyComes = true;
  await press.click();
  await expect
    .element(screen.getByText("ipad-pro-13-m5 + ipad-pro-13-m5-magic-keyboard"))
    .toBeVisible();
  await press.click();
  expect(net.asked.filter((line) => line.endsWith("-magic-keyboard.glb"))).toHaveLength(1);
  expect(net.asked).toHaveLength(4);
  expect(screen.container.querySelector("a")!.href).toMatch(/^blob:/);
  warned.mockRestore();
});
