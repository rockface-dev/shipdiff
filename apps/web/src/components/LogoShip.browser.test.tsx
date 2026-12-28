import { expect, it } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import "~/index.css";
import { darkTheme } from "../../test/contrast";
import { render } from "../../test/render";
import { LogoShip } from "./LogoShip";

const YELLOW = "rgb(255, 194, 26)";
const INK = "rgb(23, 20, 13)";
const NONE = "rgba(0, 0, 0, 0)";

const media = (features: { name: string; value: string }[]) =>
  cdp().send("Emulation.setEmulatedMedia", { features });

async function forcedColors(): Promise<AsyncDisposable> {
  await media([{ name: "forced-colors", value: "active" }]);
  return { [Symbol.asyncDispose]: async () => void (await media([])) };
}

it("is yellow on dark, and ink in a yellow square on light", async () => {
  await using screen = await render(
    <>
      <LogoShip size="sidebar" />
      <LogoShip size="sidebar" onDark />
    </>,
  );
  const look = () =>
    [...screen.container.querySelectorAll("span")].map((ship) => {
      const { color, backgroundColor } = getComputedStyle(ship);
      return [color, backgroundColor, ship.getBoundingClientRect().width];
    });
  const bare = [YELLOW, NONE, 16];
  expect(look()).toEqual([[INK, YELLOW, 20], bare]);
  {
    using _dark = darkTheme();
    expect(look()).toEqual([bare, bare]);
  }

  // Forced colors: no square, and the ship in the color of text.
  await using _forced = await forcedColors();
  const text = getComputedStyle(document.body).color;
  for (const [color, ground] of look()) {
    expect(color).toBe(text);
    expect(ground).not.toBe(YELLOW);
  }
});
