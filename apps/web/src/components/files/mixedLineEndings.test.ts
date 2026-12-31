import { uniformLineEndings } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import { keepLineEndings } from "./mixedLineEndings";

/** What the page saves after `edit`, which sees the text as the editor hands it out. */
const save = (loaded: string, edit: (text: string) => string) =>
  keepLineEndings(loaded, edit(uniformLineEndings(loaded)));

describe("keepLineEndings", () => {
  it.each([
    ["LF first", "one\ntwo\r\nthree\r\nfour\n"],
    ["CRLF first", "one\r\ntwo\nthree\r\nfour\n"],
    ["CR alone among LF", "one\ntwo\rthree\nfour\n"],
    ["no newline at the end", "one\r\ntwo\nthree\r\nfour"],
    ["empty lines", "one\r\n\n\r\ntwo\nthree\n\r\nfour\r\n"],
  ])("changes one line's text and no ending: %s", (_name, loaded) => {
    expect(save(loaded, (text) => text)).toBe(loaded);
    expect(save(loaded, (text) => text.replace("two", "twoX"))).toBe(loaded.replace("two", "twoX"));
    expect(save(loaded, (text) => `X${text}`)).toBe(`X${loaded}`);
    expect(save(loaded, (text) => `${text}X`)).toBe(`${loaded}X`);
    // Two places at once, with untouched lines between them.
    expect(save(loaded, (text) => text.replace("one", "1").replace("four", "4"))).toBe(
      loaded.replace("one", "1").replace("four", "4"),
    );
  });

  it("leaves a file with one kind of ending to the editor", () => {
    expect(keepLineEndings("a\r\nb\r\n", "a\r\nb\r\nc\r\n")).toBe("a\r\nb\r\nc\r\n");
    expect(keepLineEndings("a\nb", "a\nb\r\nc")).toBe("a\nb\r\nc");
  });

  it("gives pasted lines the ending of the line before them", () => {
    const loaded = "one\ntwo\r\nthree\nfour\r\n";
    expect(save(loaded, (text) => text.replace("two\n", "two\nnew 1\nnew 2\n"))).toBe(
      "one\ntwo\r\nnew 1\r\nnew 2\r\nthree\nfour\r\n",
    );
    expect(save("one\r\ntwo\nlast", (text) => `${text}\r\nnew`)).toBe("one\r\ntwo\nlast\nnew");
  });

  it("keeps a changed line's ending when a line is added after it", () => {
    expect(save("one\r\ntwo\nthree\r\n", (text) => text.replace("two", "2\r\nnew"))).toBe(
      "one\r\n2\nnew\nthree\r\n",
    );
  });

  it("keeps an empty line after a lone CR", () => {
    const saved = save("one\ntwo\rthree\nfour\n", (text) => text.replace("three", ""));
    expect(saved).toBe("one\ntwo\r\r\nfour\n");
    expect(uniformLineEndings(saved)).toBe("one\ntwo\n\nfour\n");
  });

  it("keeps the break that is left when lines are joined, split or deleted", () => {
    const loaded = "one\r\ntwo\nthree\r\nfour\n";
    expect(save(loaded, (text) => text.replace("one\r\ntwo", "onetwo"))).toBe(
      "onetwo\nthree\r\nfour\n",
    );
    expect(save(loaded, (text) => text.replace("three", "th\r\nree"))).toBe(
      "one\r\ntwo\nth\r\nree\r\nfour\n",
    );
    expect(save(loaded, (text) => text.replace("two\r\nthree\r\n", ""))).toBe("one\r\nfour\n");
  });

  it("matches a change of very many lines by place", () => {
    const loaded = Array.from({ length: 5_000 }, (_, line) => `${line}${line % 3 ? "\n" : "\r\n"}`);
    expect(save(loaded.join(""), (text) => text.replace(/^(?=\d)/gm, "x"))).toBe(
      loaded.map((line) => `x${line}`).join(""),
    );
  });
});
