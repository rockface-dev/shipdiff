import { expect, it } from "vite-plus/test";

import { resolveSvgColorScheme } from "./projectFaviconColorScheme.ts";

const styled = (css: string) => `<svg><style>${css}</style></svg>`;

it("keeps what never ends in a stylesheet", () => {
  expect(resolveSvgColorScheme(styled("a{}/*/ b{} /* c"), "dark")).toBe(styled("a{}/*/ b{} /* c"));
  expect(resolveSvgColorScheme(styled("/* x */svg{color:red}@a @b;"), "dark")).toBe(
    `<svg color="red"><style>svg{color:red}@a @b;</style></svg>`,
  );
});

it("reads a CDATA section as text", () => {
  const icon = (color: string) =>
    `<svg${color}><desc><![CDATA[<!-- <svg> <style>]]></desc><style>svg{color:red}</style></svg>`;
  expect(resolveSvgColorScheme(icon(""), "dark")).toBe(icon(' color="red"'));
  expect(resolveSvgColorScheme(styled("<![CDATA[svg{color:red}]]>"), "dark")).toBe(
    `<svg color="red"><style><![CDATA[svg{color:red}]]></style></svg>`,
  );
});

// A repository's own icon, of any size. Long enough that looking for the end from every opening would
// not finish.
it.each([
  ["comments", "<!--".repeat(300_000)],
  ["CDATA sections", "<![CDATA[".repeat(300_000)],
  ["styles", "<style>".repeat(200_000)],
  ["style tags", "<style ".repeat(200_000)],
  ["tags", styled("svg{color:red}") + "<svg ".repeat(200_000)],
  ["spaces in a style tag", `<style${" ".repeat(1_000_000)}x></style>`],
  ["spaces in the root", `<svg${" ".repeat(1_000_000)}x>${styled("svg{color:red}")}`],
  ["comments in a style", styled("/* ".repeat(300_000))],
  ["rules in a style", styled("@".repeat(1_000_000))],
  ["words in a style", styled("a".repeat(1_000_000))],
])("reads an icon with a long run of %s", (_name, svg) => {
  expect(resolveSvgColorScheme(svg, "dark").length).toBeGreaterThanOrEqual(svg.length);
});
