import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_BODY_FONT_FAMILY as gothic, DEFAULT_SERIF_BODY_FONT_FAMILY as mincho, TEX_BODY_FONT_FAMILY as tex,
  type OverlayShape, type ParagraphNode, type SigmaDocument,
} from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { BOOK_MARKS_FONT_FAMILY } from "@/lib/reference-book-box-styles";
import { futureFigureDocument } from "../tests/helpers/future-figure";
import { planTypography } from "./local-typography";
import * as preview from "./pdf-export";
import { runSigma } from "./sigma";

const text = (value = "整数") => ({ type: "text" as const, text: value });
const paragraph = (id: string, value?: string): ParagraphNode => ({ type: "paragraph", id, children: [text(value)] });
const formula = { type: "mathInline" as const, id: "math", display: "inline" as const, tex: "a_n=n^2", fontFamily: "serif" };
const label = (id: string): OverlayShape => ({
  id, type: "text", x: 22, y: 80,
  props: { w: 70, h: 20, color: "black", size: "m", blocks: [paragraph("p_" + id, "頂点")] },
});

function material() {
  const doc = createBlankDocument("数列");
  doc.content = [
    { type: "heading", id: "title", level: 2, children: [text("数列と二次関数")] },
    { type: "problem", id: "problem", tags: [], lead: [], hints: [],
      numbering: { value: 7, fontSize: 11 }, prompt: [{
        type: "paragraph", id: "p", children: [
          { ...text(), reference: { kind: "document", id: "other" }, marks: ["bold"], fontSize: 12 },
          formula, { ...text("手動指定"), fontFamily: "monospace" },
        ],
      }], solution: [{ type: "list", id: "steps", listType: "ordered", items: [
        { type: "listItem", id: "step", children: [text()], continuations: [paragraph("more")] },
      ] }] },
  ];
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [label("caption"), {
    id: "table", type: "tableShape", x: 0, y: 100, props: { w: 120, h: 32, table: {
      version: 1, kind: "plain", grid: { borderColor: "#000000", borderWidth: 1 }, defaultCellStyle: {},
      columns: ["a", "b"].map(id => ({ id, width: { mode: "auto" } })),
      rows: [{ id: "r", height: { mode: "auto" } }],
      cells: [
        { id: "label", rowId: "r", columnId: "a", content: [paragraph("col1", "項数")] },
        { id: "value", rowId: "r", columnId: "b", content: [paragraph("col2", "=1+2")] },
      ],
    } },
  }] } };
  return doc;
}

it("changes only text families and number typography, preserving formulas, references and manual choices", () => {
  const source = material();
  const before = structuredClone(source);
  const { document, typography } = planTypography(source, "juku-print");
  expect(source).toEqual(before);
  expect(typography).toMatchObject({
    targets: {
      heading: { fontFamily: gothic, changed: 1 }, number: { changed: 1 },
      body: { fontFamily: mincho, changed: 3, preserved: 1, firstPreserved: { id: "p", fontFamily: "monospace" } },
      figure: { changed: 1 }, table: { changed: 1 },
    }, math: { mode: "preserve", runs: 1 }, formulaCells: 1,
  });
  expect(document.content[1]).toMatchObject({
    numbering: { value: 7, fontSize: 11, fontFamily: gothic },
    prompt: [{ children: [
      { fontFamily: mincho, fontSize: 12, reference: { kind: "document", id: "other" }, marks: ["bold"] },
      formula, { text: "手動指定", fontFamily: "monospace" },
    ] }],
  });
  const [figure, table] = document.pageLayout!.overlay!.overlaySnapshot!.shapes;
  expect(figure).toMatchObject({ x: 22, y: 80, props: { blocks: [{ children: [{ fontFamily: gothic }] }] } });
  expect(table).toMatchObject({ props: { table: { cells: [
    { content: [{ children: [{ fontFamily: gothic }] }] }, { content: [paragraph("col2", "=1+2")] },
  ] } } });
  expect(planTypography(document, "juku-print").document).toEqual(document);
  const switched = planTypography(document, "tex-print", '{"roles":["body"],"replace":"bundled"}');
  expect(switched.typography.targets.body).toMatchObject({ fontFamily: tex, changed: 3, preserved: 1 });
  expect(switched.typography.changedIds).toEqual(["p", "step", "more"]);
});

it("sets a textbook page: TeX faces for text, figures and tables, and sizes only where none is given", () => {
  const source = material();
  source.pageLayout!.footer = { enabled: true, heightMm: 8, offsetMm: 5, showOnFirstPage: true, blocks: [paragraph("page", "{page}")] };
  const { document, typography } = planTypography(source, "textbook");
  expect(typography).toMatchObject({ targets: { body: { fontFamily: tex }, heading: { fontFamily: gothic }, figure: { fontFamily: tex }, table: { fontFamily: tex } } });
  expect(document.content).toMatchObject([
    { children: [{ fontFamily: gothic, fontSize: 12 }] },
    { prompt: [{ children: [{ fontFamily: tex, fontSize: 12 }, { tex: "a_n=n^2", fontSize: 10.5 }, { fontFamily: "monospace", fontSize: 10.5 }] }],
      solution: [{ items: [{ children: [{ fontFamily: tex, fontSize: 10.5 }] }] }] },
  ]);
  expect(document.pageLayout!.footer).toMatchObject({ blocks: [{ children: [{ fontFamily: tex, fontSize: 9 }] }] });
  const table = (doc: SigmaDocument) => doc.pageLayout!.overlay!.overlaySnapshot!.shapes.find((shape) => shape.type === "tableShape")!.props.table.defaultCellStyle;
  expect(table(document).fontSize).toBe(10.5);
  table(source).fontSize = 12;
  expect(table(planTypography(source, "textbook").document).fontSize).toBe(12);
  expect(planTypography(document, "textbook")).toMatchObject({ document, typography: { sizedRuns: 0, changedIds: [] } });
});

it("honors role boundaries, inherited fonts, special marker faces, code and protected shapes", () => {
  const source = material();
  source.content = [
    { type: "boxBlock", id: "box", styleId: "plain", frame: { bodyFontFamily: "monospace" },
      title: [{ ...text("★"), fontFamily: BOOK_MARKS_FONT_FAMILY }], subtitle: [text("鉄則")], blocks: [paragraph("inside")] },
    { type: "problem", id: "manual", tags: [], fontFamily: "serif", lead: [], prompt: [paragraph("q")],
      numbering: { enabled: false }, solution: [], hints: [] },
    { type: "codeBlock", id: "code", children: [text("a = 2")] },
  ];
  source.pageLayout!.overlay!.overlaySnapshot!.shapes = [
    { id: "group", type: "group", locked: true, x: 0, y: 0, props: { w: 100, h: 100 } },
    { ...label("grouped"), parentId: "group" }, { ...label("hidden"), hidden: true },
    { ...label("anchor"), anchor: { type: "shape", shapeId: "grouped", dx: 1, dy: 2 } },
  ];
  const result = planTypography(source, "juku-print", '{"replace":"bundled"}');
  expect(result.typography).toMatchObject({ changedIds: ["box"], skippedShapes: 3,
    targets: { body: { preserved: 2 }, heading: { preserved: 1 } } });
  const expected = structuredClone(source);
  if (expected.content[0].type === "boxBlock") expected.content[0].subtitle = [{ ...text("鉄則"), fontFamily: gothic }];
  expect(result.document).toEqual(expected);
  expect(planTypography(source, "juku-print", '{"roles":["body"]}').document).toEqual(source);
});

let directory: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

async function localFile(doc: SigmaDocument = material()) {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-typography-"));
  const file = path.join(directory, "教材.sigma");
  await writeFile(file, JSON.stringify(doc));
  return { file, plan: (...args: string[]) => runSigma(["local", "typography", file, "juku-print", ...args]) };
}

it("probes the proposed paper without saving, checks revision, reopens and does not rewrite twice", async () => {
  const { file, plan } = await localFile();
  const initial = await readFile(file);
  const probe = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue({
    pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, inspection: { issues: [], blocks: [], shapes: [
      { id: "table", page: 1, x: 0, y: 100, left: 0, top: 100, right: 120 },
    ] },
    fontFallbacks: [{ id: "p", page: 1, font: "monospace", fallback: "Noto Serif JP" }],
  });
  const dry = await plan("--dry-run", "--paper");
  expect(dry?.output, JSON.stringify(dry?.output)).toMatchObject({ ok: true, data: {
    changed: false, wouldChange: true, pageCount: 1, fontFallbacks: [{ id: "p", fallback: "Noto Serif JP" }],
  } });
  expect((await probe.mock.calls[0][0].load()).document.content[0]).toMatchObject({ children: [{ fontFamily: gothic }] });
  const revision = String((dry!.output as { data: { file: { revision: number } } }).data.file.revision);
  await expect(plan()).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
  await expect(plan("--dry-run", "--revision", "0")).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
  expect(await readFile(file)).toEqual(initial);
  const result = await plan("--revision", revision);
  expect(result?.output).toMatchObject({ ok: true, data: { changed: true } });
  const next = (result!.output as { data: { file: { revision: number } } }).data.file.revision;
  const saved = await readFile(file);
  expect(JSON.parse(saved.toString()).content[1].prompt[0].children[1]).toEqual(formula);
  expect((await runSigma(["local", "read", file, "--full"]))?.output).toMatchObject({ ok: true, data: { file: { revision: next } } });
  await expect(plan("--revision", revision)).rejects.toMatchObject({ code: "REVISION_MISMATCH" });
  expect((await plan("--revision", String(next)))?.output).toMatchObject({ ok: true, data: { changed: false } });
  expect(await readFile(file)).toEqual(saved);
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects unknown settings, unsupported fields and figures before writing", async () => {
  const { file, plan } = await localFile();
  for (const input of ["{", '{"roles":[]}', '{"roles":["math"]}', '{"replace":"all"}', '{"fontFamily":"serif"}']) {
    await expect(plan("--dry-run", "--input", input)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  }
  await expect(runSigma(["local", "typography", file, "unknown", "--dry-run"])).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(plan("--paper", "--revision", "1")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  const unknown = JSON.stringify({ ...material(), futureField: "keep" });
  await writeFile(file, unknown);
  await expect(plan("--dry-run")).rejects.toMatchObject({ code: "DOCUMENT_UNSUPPORTED" });
  expect(await readFile(file, "utf8")).toBe(unknown);
  const future = JSON.stringify(futureFigureDocument());
  await writeFile(file, future);
  expect((await plan("--dry-run"))?.output).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FIGURES" } });
  expect(await readFile(file, "utf8")).toBe(future);
});
