// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { classifyPastedDocumentText, pastedDocumentFile } from "@/lib/document-text-transfer";
import { allInkStrokes, createInkLine, inkShapes } from "@/lib/notebook-ink";
import { addStroke } from "@/lib/notebook-pages";
import { importPowerPointPptxBuffer } from "@/lib/powerpoint-import";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { readDocumentFile } from "../../read-file";
import { deck } from "../deck";

const types = (doc: SigmaDocument) => doc.content.map(block => block.type);
const read = async (file: File) => {
  const { json, ...rest } = await readDocumentFile(file);
  return { ...rest, doc: parseSigmaDocument(JSON.parse(json)) };
};
/** What was copied somewhere else, as the dialog of the library hands it on. */
const pasted = (text: string) => {
  const found = classifyPastedDocumentText(text);
  if (found.kind !== "sigmadoc" && found.kind !== "tex") throw new Error(found.kind);
  return pastedDocumentFile(found, "貼り付けた教材");
};
const material: SigmaDocument = {
  version: "2.0", docId: "doc_pc", metadata: { title: "二次関数" }, updatedAt: "2026-12-01T00:00:00.000Z",
  content: [{ type: "paragraph", id: "p_1", children: [{ type: "text", text: "頂点を求めよ。" }] }],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
};

it("makes a sheet of each slide, with the figures which the PC makes of it", async () => {
  const bytes = await deck(["はじめに", "例題", "まとめ"]);
  const { doc, ...rest } = await read(new File([bytes as BlobPart], "授業.pptx"));
  const onPc = await importPowerPointPptxBuffer(bytes, "授業.pptx", { locale: "ja" });
  expect(rest).toEqual({ name: "授業", warning: undefined });
  expect(doc).toMatchObject({ version: "2.1", metadata: { title: "授業" }, pageLayout: { pageSize: onPc.pageLayout!.pageSize } });
  expect(types(doc)).toEqual(["pageSection", "paragraph", "pageSection", "paragraph", "pageSection", "paragraph"]);
  const figures = (note: SigmaDocument) => inkShapes(note).map(({ meta: _meta, ...shape }) => shape);
  expect(figures(doc)).toHaveLength(6);
  expect(figures(doc)).toEqual(figures(onPc));
});

it("reads a TeX source into one note to write on", async () => {
  const { doc, name } = await read(new File([String.raw`\documentclass{article}\begin{document}\section{極限}次の極限 $\lim_{x\to 0}\frac{\sin x}{x}$ を求めよ。\end{document}`], "問題.tex"));
  expect(name).toBe("問題");
  expect(doc.version).toBe("2.1");
  expect(types(doc)).toEqual(["pageSection", "section", "paragraph"]);
  expect(JSON.stringify(doc.content)).toContain(String.raw`\\lim_{x\\to 0}\\frac{\\sin x}{x}`);
});

it("keeps a pasted material in the version it has, as a material of its own", async () => {
  const plain = await read(pasted(JSON.stringify(material)));
  expect(plain.name).toBe("二次関数");
  expect(plain.doc).toMatchObject({ version: "2.0", content: material.content });
  expect(plain.doc.docId).not.toBe(material.docId);

  const line = createInkLine([{ x: 100, y: 100, pressure: .5 }, { x: 180, y: 140, pressure: .5 }], "pen", "#111111", 3);
  const note = addStroke({ ...material, version: "2.1", content: [{ type: "pageSection", id: "page_section_1" }, ...material.content] }, line);
  const written = await read(pasted(JSON.stringify(note)));
  expect(written.doc.version).toBe("2.1");
  expect(allInkStrokes(written.doc)).toEqual(allInkStrokes(note));
  expect(allInkStrokes(note)).toHaveLength(1);
});

it("keeps the figures of a later version to the letter", async () => {
  const later = { id: "later", type: "hologram", x: 10, y: 20, props: { depth: 3 } };
  const text = JSON.stringify({ ...material, pageLayout: { overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [later] } } } });
  const { json, name } = await readDocumentFile(pasted(text));
  expect(name).toBe("二次関数");
  expect(JSON.parse(json).pageLayout.overlay.overlaySnapshot.shapes).toEqual([later]);
  expect(JSON.parse(json).docId).not.toBe(material.docId);
});

it("says why a file cannot be read", async () => {
  await expect(readDocumentFile(new File(["broken"], "授業.pptx"))).rejects.toThrow("PowerPointのファイルを開けませんでした。");
  await expect(readDocumentFile(new File(["% only a comment"], "問題.tex"))).rejects.toThrow("取り込める本文が見つかりませんでした");
});
