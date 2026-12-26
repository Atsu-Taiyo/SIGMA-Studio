import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

import { addStroke } from "@/components/editor/overlay-canvas/ink-overlay";
import type { SigmaDocument } from "@/features/document";
import { INK_CHUNK_MAX_STROKES } from "@/features/document/model/notebook-validation";
import { createBlankDocument } from "@/lib/blank-document";
import { duplicateSheet } from "@/lib/notebook";
import { addInkStrokes, allInkStrokes, createInkLine, createInkStroke } from "@/lib/notebook-ink";

const asWritten = { addInkStrokes, addStroke, duplicateSheet };

/**
 * 同じ部品を、配布するアプリと同じ道具 (Next.js が持つ SWC) で縮めて動かす。縮め方の不具合で線が消えることがあり、
 * 元のコードの試験では見つからない (MISS.md R42)。
 */
async function asShipped(): Promise<typeof asWritten> {
  const src = fileURLToPath(new URL("../", import.meta.url));
  const { outputFiles: [{ text }] } = await build({
    stdin: {
      contents: `export { addInkStrokes } from "@/lib/notebook-ink"; export { duplicateSheet } from "@/lib/notebook";
        export { addStroke } from "@/components/editor/overlay-canvas/ink-overlay";`,
      resolveDir: src, loader: "ts",
    },
    alias: { "@": src }, bundle: true, write: false, format: "iife", globalName: "ink", platform: "browser", logLevel: "error",
  });
  const swc = createRequire(import.meta.url)("next/dist/build/swc") as {
    loadBindings(): Promise<unknown>; minify(source: string, options: object): Promise<{ code: string }>;
  };
  await swc.loadBindings();
  const { code } = await swc.minify(text, { compress: true, mangle: true });
  return new Function(`${code}\nreturn ink;`)() as typeof asWritten;
}

/** ページ「a」「b」のノート。 */
const note = {
  ...createBlankDocument("手書き"), version: "2.1",
  content: ["a", "b"].flatMap((id) => [{ type: "pageSection", id }, { type: "paragraph", id: `p_${id}`, children: [] }]),
} as SigmaDocument;
const strokes = (count: number, sectionId = "b") => Array.from({ length: count }, (_, n) =>
  createInkStroke([{ x: 0, y: 0 }, { x: 9, y: n % 7 }], "pen", "#222222", 2, { type: "sheet", sectionId, leaf: 0, dx: 0, dy: n % 800 }));
const names = (document: SigmaDocument) => allInkStrokes(document).map(({ id }) => id);

describe.each(["as written", "as the app ships it"])("strokes, %s", (kind) => {
  let ink = asWritten;
  beforeAll(async () => { if (kind !== "as written") ink = await asShipped(); });

  it("keeps the stroke that no longer fits into a full chunk", () => {
    const written = strokes(INK_CHUNK_MAX_STROKES), next = strokes(1), full = ink.addInkStrokes(note, written);
    expect(full.ink!.chunks).toHaveLength(1);
    expect(names(ink.addInkStrokes(full, next))).toEqual([...written, ...next].map(({ id }) => id));
    const line = createInkLine([{ x: 5, y: 5 }, { x: 9, y: 9 }], "pen", "#222222", 2);
    expect(names(ink.addStroke(full, line))).toHaveLength(INK_CHUNK_MAX_STROKES + 1);
  });

  it("copies every stroke of a page of a full note", () => {
    const full = ink.addInkStrokes(note, [...strokes(40, "a"), ...strokes(INK_CHUNK_MAX_STROKES - 40)]);
    const copied = ink.duplicateSheet(full, "a");
    expect(names(copied)).toHaveLength(INK_CHUNK_MAX_STROKES + 40);
  });

  it("keeps every one of many strokes that come at once", () => {
    const written = strokes(2_500);
    expect(names(ink.addInkStrokes(note, written))).toEqual(written.map(({ id }) => id));
  });
});
