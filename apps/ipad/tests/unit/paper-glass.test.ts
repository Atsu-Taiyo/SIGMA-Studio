import { expect, it } from "vitest";
import { rules } from "./screens";

/** The glass over the paper (`paper-glass.ts`) carries what a hand moves there, at the places of the paper. */
const own = rules.filter(({ path }) => path.startsWith("apps/ipad/"));

it("紙に重なるガラスは、紙と同じだけ余白を空ける。違うと、投げ縄や光が紙からずれる", () => {
  const room = own.filter(({ selector, sets }) => selector.includes(".page-stack") && sets.some(name => /^(min-width|padding|margin|inset|top|left)/.test(name)));
  expect(room.length).toBeGreaterThan(3);
  expect(room.filter(({ selector }) => !/:is\(\.page-stack:not\(\.whiteboard-page-stack\), \.page-glass\)$/.test(selector))).toEqual([]);
});

it("紙に自分の面を持たせるのは、ページの一覧を送っている間だけ。いつも持つと、拡大した紙がぼやける", () => {
  const surfaces = own.filter(({ selector, body }) => /\.(editor-canvas|page-|whiteboard-)/.test(selector) && /will-change\s*:/.test(body)).flatMap(({ selector }) => selector.split(/,\s*/));
  expect(surfaces.length).toBeGreaterThan(0);
  expect(surfaces.filter(selector => !selector.includes(".page-stack[data-page-list-scrolling]"))).toEqual([]);
});

it("紙の倍率を読むのは、紙とガラスと、紙の操作の層だけ。紙の上のほかの物へは届かない", () => {
  const readers = own.filter(({ body }) => body.includes("var(--editor-zoom")).map(({ selector }) => selector.replace(/^.* /, ""));
  expect(new Set(readers)).toEqual(new Set([".page-glass)", ".page-running-options-toggle"]));
});
