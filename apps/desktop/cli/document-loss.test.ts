import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { sameValue } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument, SigmaDocumentSchema } from "@/lib/sigma-doc-schema";
import { lostFields, REWRITES } from "./document-loss";

type Json = Record<string, unknown>;
const text = { type: "text", text: "本文" };
const formula = { type: "mathInline", id: "m_1", tex: "x", display: "inline" };
const paragraph = { type: "paragraph", id: "p_1", children: [text, formula] };
const item = { type: "listItem", id: "i_1", children: [text] };
const list = { type: "list", id: "l_1", listType: "bullet", items: [item] };
const problem = { type: "problem", id: "q_1", tags: [], lead: [], prompt: [], solution: [], hints: [] };
const rule = { style: "double", widthPx: 3, color: "#111111" };
const box = { id: "box_1", type: "geo", x: 0, y: 0, props: {
  w: 20, h: 20, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m",
} };
const image = { id: "a_1", type: "image", props: {
  w: 1, h: 1, mimeType: "image/png", name: "figure", fileSize: 68, isAnimated: false, src: "data:image/png;base64,iVBORw0KGgo=",
} };
const graph = { id: "g_1", type: "graph2dShape", x: 10, y: 20, anchor: { type: "block", blockId: "p_1", dx: 4, dy: 5, line: { index: 0, dy: 1 } }, props: {
  w: 360, h: 240, spec: { kind: "cartesian", title: "", width: 300, height: 200, viewBox: { xMin: "-5", xMax: "5", yMin: "-5", yMax: "5" }, axes: { grid: false }, curves: [] },
} };
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>';
const date = "2026-07-01T00:00:00.000Z";

const blank = JSON.parse(JSON.stringify(createBlankDocument("原本"))) as Json & { metadata: Json; pageLayout: Json & { header: Json } };
const material = (change: Json): Json => ({ ...blank, ...change });
const withContent = (...content: Json[]) => material({ content });
const withPage = (page: Json) => material({ pageLayout: { ...blank.pageLayout, ...page } });
const withHeader = (header: Json) => withPage({ header: { ...blank.pageLayout.header, ...header } });
const withFigures = (figures: Json) => withPage({ overlay: { overlaySnapshot: { version: 1, shapes: [], assets: {}, ...figures } } });
const figures = "pageLayout.overlay.overlaySnapshot";

const at = (value: unknown, path: string): unknown =>
  path.split(/[.[\]]+/).filter(Boolean).reduce<unknown>((inside, key) => (inside as Json | undefined)?.[key], value);

/**
 * Everything reading leaves out, renames or merges on purpose: where it was, and a material that has it there.
 * A change of `sigma-doc-schema.ts` or what it calls that adds to this list needs its place in `document-loss.ts`.
 */
const FORMER: readonly [place: string, material: Json][] = [
  ["chapters", material({ content: undefined, chapters: [{ id: "c_1", content: [paragraph] }, { id: "c_2", content: [list] }] })],
  ["metadata.styleUnits.fontSize", material({ metadata: { ...blank.metadata, styleUnits: { fontSize: "px" } } })],
  ["content[0].children[0].fontSize", material({ metadata: { title: "原本" }, content: [{ ...paragraph, children: [{ ...text, fontSize: 16 }] }] })],
  ["content[0].pagination", withContent({ ...paragraph, pagination: {} })],
  ["content[0].pagination.keepTogether", withContent({ ...paragraph, pagination: { break: true, keepTogether: true } })],
  ["content[0].pagination.keepWithNext", withContent({ ...paragraph, pagination: { keepWithNext: true } })],
  ["content[0].pageBreak", withContent({ ...paragraph, pageBreak: {} })],
  ["content[0].pageBreak.avoidInside", withContent({ ...paragraph, pageBreak: { avoidInside: true } })],
  ["content[0].pageBreak.keepWithNext", withContent({ ...paragraph, pageBreak: { keepWithNext: true } })],
  ["content[0].pageBreak.breakBefore", withContent({ ...paragraph, pageBreak: { breakBefore: "always" } })],
  ["content[0].pageBreak.breakAfter", withContent({ ...paragraph, pageBreak: { breakAfter: "auto" } })],
  ["content[0].spaceAfterPx", withContent({ ...paragraph, spaceAfterPx: 0 })],
  ["content[0].spaceAfterPx", withContent({ ...paragraph, spaceAfterPx: 12.4 })],
  ["content[0].lineHeight", withContent({ ...paragraph, lineHeight: "1.50" })],
  ["content[0].indentEm", withContent({ ...list, indentEm: 1.3 })],
  ["content[0].kind", withContent({ ...problem, kind: "practice" })],
  ["content[0].difficulty", withContent({ ...problem, difficulty: 2 })],
  ["content[0].points", withContent({ ...problem, points: 5 })],
  ["content[0].numbering.format", withContent({ ...problem, numbering: { format: "fullwidthSingleDigit" } })],
  ["content[0].numbering.fullwidthSingleDigit", withContent({ ...problem, numbering: { format: "fullwidthSingleDigit", fullwidthSingleDigit: false } })],

  ["pageLayout.header.blocks[0].children[0].marks", withHeader({ blocks: [{ ...paragraph, children: [{ ...text, marks: [] }] }] })],
  ["pageLayout.header.blocks[0].children[0].marks", withHeader({ blocks: [{ ...paragraph, children: [{ ...formula, marks: ["boxed", "underline", "boxed"] }] }] })],
  ["pageLayout.header.blocks[0].children[0].boxedRoundness", withHeader({ blocks: [{ ...paragraph, children: [{ ...text, marks: ["boxed"], boxedRoundness: 140 }] }] })],
  ["pageLayout.header.blocks[0].children[0].boxedPaddingY", withHeader({ blocks: [{ ...paragraph, children: [{ ...formula, boxedPaddingY: 2 }] }] })],
  ["pageLayout.header.blocks[0].items[0].continuations", withHeader({ blocks: [{ ...list, items: [{ ...item, continuations: [] }] }] })],
  ["pageLayout.header.blocks[0].items[0].nested", withHeader({ blocks: [{ ...list, items: [{ ...item, nested: [] }] }] })],
  ["pageLayout.header.blocks[0].markerStyle", withHeader({ blocks: [{ ...list, markerStyle: "paren" }] })],

  ["pageLayout.pageNumberStart", withPage({ pageNumberStart: 1 })],
  ["pageLayout.header.showOnLaterPages", withHeader({ showOnLaterPages: true })],
  ["pageLayout.header.hiddenPages", withHeader({ hiddenPages: [4, 2, 2] })],
  ["pageLayout.header.shownPages", withHeader({ shownPages: [2] })],
  ["pageLayout.header.hiddenPages", withHeader({ showOnLaterPages: false, hiddenPages: [2] })],
  ["pageLayout.header.showOnFirstPage", withHeader({ showOnFirstPage: true, hiddenPages: [1] })],
  ["pageLayout.header.showOnFirstPage", withHeader({ showOnFirstPage: false, showOnLaterPages: false, shownPages: [3, 1] })],
  ["pageLayout.header.pageContents", withHeader({ pageContents: [] })],
  ["pageLayout.header.pageContents[0]", withHeader({ pageContents: [{ page: 4, blocks: [] }, { page: 2, blocks: [] }, { page: 4, blocks: [paragraph] }] })],
  ["pageLayout.flow.columnRule.widthPx", withPage({ flow: { type: "columns", columnCount: 2, columnGapMm: 8, columnRule: { ...rule, widthPx: 1 } } })],
  ["pageLayout.flow.pageColumnRules[0]", withPage({ flow: { type: "columns", columnCount: 2, columnGapMm: 8, pageColumnRules: [{ page: 2, rule: { ...rule, style: "solid" } }, { page: 2, rule }] } })],
  ["pageLayout.pageSize", withPage({ preset: "A4", pageSize: { widthMm: 100, heightMm: 100 } })],
  ["pageLayout.marginsMm.top", withPage({ marginsMm: { top: 2, right: 10, bottom: 10, left: 10 }, header: { ...blank.pageLayout.header, enabled: true } })],
  ...["header", "footer", "pageNumberStart", "flow", "marginsMm"].map((key): [string, Json] => [`pageLayout.${key}`, material({ content: [], pageLayout: {
    preset: "whiteboard", header: { enabled: true, blocks: [paragraph] }, footer: { enabled: true, overlay: { previewSvg: svg } }, pageNumberStart: 3,
    flow: { type: "columns", columnCount: 2, columnGapMm: 12, columnRule: rule }, marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
  } })]),

  ["pageLayout.overlay", withPage({ overlay: {} })],
  ["pageLayout.overlay.previewSvg", withPage({ overlay: { previewSvg: svg, updatedAt: date } })],
  ["pageLayout.overlay.updatedAt", withPage({ overlay: { previewSvg: svg, updatedAt: date } })],
  ["pageLayout.overlay.previewSvg", withPage({ overlay: { previewSvg: svg, updatedAt: date, overlaySnapshot: { version: 1, shapes: [box], assets: {} } } })],
  ["pageLayout.header.overlay.previewSvg", withHeader({ overlay: { previewSvg: svg, updatedAt: date } })],
  [`${figures}.extensions`, withFigures({ extensions: {} })],
  [`${figures}.shapes[0].meta`, withFigures({ shapes: [{ ...box, meta: { source: "pptx", fontSize: 12 } }] })],
  [`${figures}.shapes[0].meta`, withFigures({ shapes: [{ ...box, meta: {} }] })],
  [`${figures}.assets.a_1.meta`, withFigures({ assets: { a_1: { ...image, meta: { source: "pptx" } } } })],
  [`${figures}.assets.a_1.props.src`, withFigures({ assets: { a_1: { ...image, props: { ...image.props, src: `${image.props.src}\n` } } } })],
  [`${figures}.shapes[0].groupId`, withFigures({ shapes: [{ ...box, groupId: "g_1" }, { ...box, id: "box_2", x: 40, groupId: "g_1" }] })],
  [`${figures}.shapes[0].groupId`, withFigures({ shapes: [{ ...box, groupId: "alone" }] })],
  [`${figures}.shapes[0].parentId`, withFigures({ shapes: [{ ...box, parentId: "gone" }] })],
  [`${figures}.shapes[0]`, withFigures({ shapes: [{ id: "g_1", type: "group", x: 0, y: 0, props: { w: 20, h: 20, name: "組" } }, { ...box, parentId: "g_1" }] })],
  [`${figures}.shapes[0].props.w`, withFigures({ shapes: [{ id: "g_1", type: "group", x: 5, y: 5, props: { w: 1, h: 1 } }, { ...box, parentId: "g_1" }, { ...box, id: "box_2", parentId: "g_1" }] })],
  [`${figures}.shapes[0].x`, withFigures({ shapes: [graph, { ...box, anchor: { type: "shape", shapeId: "g_1", dx: 1, dy: 1 } }] })],
];

it.each(FORMER)("finds nothing lost when reading rewrites %s", (place, source) => {
  const document = parseSigmaDocument(source);
  expect(at(source, place)).toBeDefined();
  expect(sameValue(at(document, place), at(source, place))).toBe(false);
  expect(lostFields(source, document)).toEqual([]);
});

it("has an old material for every place it lets reading rewrite", () => {
  const unused = new Set(REWRITES.flatMap(({ in: places, key }) => [places].flat().map((place) => `${place}.${key}`)));
  expect([...unused].filter((name) => !FORMER.some(([place]) => place.endsWith(`.${name.split(".").pop()}`)))).toEqual([]);
});

it.each<[string, Json]>([
  ["chapters[0].title", material({ content: undefined, chapters: [{ id: "c_1", title: "第1章", content: [paragraph] }] })],
  ["content[0].kind", withContent({ ...problem, kind: "addedLater" })],
  ["content[0].difficulty", withContent({ ...problem, difficulty: "3" })],
  ["content[0].pagination.keepTogether", withContent({ ...paragraph, pagination: { keepTogether: "column" } })],
  ["content[0].pagination.breakBefore", withContent({ ...paragraph, pagination: { breakBefore: "always" } })],
  ["content[0].pageBreak.breakBefore", withContent({ ...paragraph, pageBreak: { breakBefore: "addedLater" } })],
  ["content[0].pageBreak.addedLater", withContent({ ...paragraph, pageBreak: { addedLater: true } })],
  ["pageLayout.header.blocks[0].pageBreak", withHeader({ blocks: [{ ...paragraph, pageBreak: { breakBefore: "always" } }] })],
  ["content[0].language", withContent({ id: "cb_1", type: "codeBlock", language: "text", children: [text] })],
  ["content[0].spaceAfterPx", withContent({ ...paragraph, spaceAfterPx: "12" })],
  ["content[0].indentEm", withContent({ ...list, indentEm: "1em" })],
  ["pageLayout.pageNumberStart", withPage({ pageNumberStart: 10_000 })],
  ["pageLayout.pageSize.addedLater", withPage({ preset: "A4", pageSize: { widthMm: 100, heightMm: 100, addedLater: 1 } })],
  ["pageLayout.header.blocks[0].markerStyle", withHeader({ blocks: [{ ...list, markerStyle: "addedLater" }] })],
  ["pageLayout.header.blocks[0].addedLater", material({ content: [], pageLayout: { preset: "whiteboard", header: { enabled: true, blocks: [{ ...paragraph, addedLater: 1 }] } } })],
  // The last setting of a page counts, and the ones before it are no less a part of the material.
  ["pageLayout.header.pageContents[0].blocks[0].addedLater", withHeader({ pageContents: [{ page: 2, blocks: [{ ...paragraph, addedLater: 1 }] }, { page: 2, blocks: [paragraph] }] })],
  ["pageLayout.header.pageContents[1].addedLater", withHeader({ pageContents: [{ page: 2, blocks: [] }, { page: 1, blocks: [], addedLater: 1 }, { page: 1, blocks: [] }] })],
  ["pageLayout.footer.pageContents[0].blocks[0].children[0].addedLater", withPage({ footer: { pageContents: [{ page: 2, blocks: [{ ...paragraph, children: [{ ...text, addedLater: 1 }] }] }, { page: 2, blocks: [] }] } })],
  ["pageLayout.flow.pageColumnRules[0].rule.addedLater", withPage({ flow: { type: "columns", columnCount: 2, columnGapMm: 8, pageColumnRules: [{ page: 2, rule: { ...rule, addedLater: 1 } }, { page: 2, rule }] } })],
  ["pageLayout.flow.pageColumnRules[0].addedLater", withPage({ flow: { type: "columns", columnCount: 2, columnGapMm: 8, pageColumnRules: [{ page: 2, rule, addedLater: 1 }, { page: 2, rule }] } })],
  ["pageLayout.overlay.previewSvg", withPage({ overlay: { previewSvg: { addedLater: svg } } })],
  ["pageLayout.overlay.addedLater", withPage({ overlay: { previewSvg: svg, addedLater: 1 } })],
  [`${figures}.shapes[0].props.addedLater`, withFigures({ shapes: [{ id: "g_1", type: "group", x: 0, y: 0, props: { w: 20, h: 20, addedLater: 1 } }, { ...box, parentId: "g_1" }] })],
  [`${figures}.shapes[1]`, withFigures({ shapes: [box, { ...box, x: 40 }] })],
])("finds %s lost, as no former version wrote it", (place, source) => {
  expect(new Set(lostFields(source, parseSigmaDocument(source)).map((lost) => lost.slice(0, place.length)))).toEqual(new Set([place]));
});

// People copy and edit these, and a field in them that no app has read would stop the CLI from writing the copy.
it("can write back every material of this repository", () => {
  const root = path.resolve(__dirname, "../../..");
  const files = execFileSync("git", ["ls-files", "-z", "*.sigma", "*.sigmadoc.json", "*sample-document.json"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  expect(files.length).toBeGreaterThan(10);
  expect(Object.fromEntries(files.map((file) => {
    const source = JSON.parse(readFileSync(path.join(root, file), "utf8")) as Json;
    return [file, lostFields(source, parseSigmaDocument(source))];
  }))).toEqual(Object.fromEntries(files.map((file) => [file, []])));
});

const running = { ...blank.pageLayout.header, enabled: true, showOnLaterPages: false, shownPages: [3], blocks: [paragraph, list, { ...paragraph, type: "heading", level: 1 }], pageContents: [{ page: 2, blocks: [] }],
  overlay: { overlaySnapshot: { version: 1, shapes: [], assets: {} } } };
const comment = { id: "t_1", anchor: { type: "block", blockId: "p_1" }, messages: [{ id: "n_1", body: [text], createdAt: date }], createdAt: date };
/** One of everything a field could sit in. */
const everything = {
  ...withPage({
    flow: { type: "columns", columnCount: 2, columnGapMm: 8, columnRule: rule, pageColumnRules: [{ page: 2, rule }] }, header: running,
    overlay: { updatedAt: date, overlaySnapshot: {
      version: 1, assets: { a_1: image }, shapes: [
        { ...box, anchor: { type: "page" } }, { id: "t_1", type: "text", x: 0, y: 0, props: { w: 20, h: 20, color: "black", size: "m", blocks: [paragraph, { ...list, items: [item] }] } },
        { ...graph, props: { ...graph.props, boundsMode: "plot" } },
      ],
    } },
  }),
  metadata: { ...blank.metadata, source: { format: "pptx" }, headingNumbering: { enabled: true } },
  content: [
    { ...paragraph, pagination: { break: true } }, { ...paragraph, id: "h_1", type: "heading", level: 1, pageBreak: { breakBefore: "auto" } }, { id: "s_1", type: "section", title: "章" }, { ...list, items: [{ ...item, continuations: [paragraph], nested: [list] }] },
    { id: "cb_1", type: "codeBlock", children: [text] }, { id: "d_1", type: "divider" }, { id: "qb_1", type: "quote", blocks: [paragraph] },
    { ...problem, prompt: [paragraph], numbering: { enabled: true }, frame: { enabled: true }, areaLayout: { prompt: { minHeightMm: 10 } } },
    { id: "b_1", type: "boxBlock", styleId: "plain", title: [text], blocks: [paragraph], frame: { titleVisible: true, decorations: [{ type: "leftBar", widthPx: 1, color: "#000000" }] } },
    { id: "ls_1", type: "layoutSection", layout: { columnCount: 2, columnRule: rule }, children: [paragraph] },
  ],
  comments: [comment],
};

/** Every object in `value`, with where it is. */
function owners(value: unknown, path = ""): [path: string, owner: Json][] {
  if (Array.isArray(value)) return value.flatMap((inside, index) => owners(inside, `${path}[${index}]`));
  if (value === null || typeof value !== "object") return [];
  return [[path, value as Json], ...Object.entries(value).flatMap(([key, inside]) => owners(inside, path ? `${path}.${key}` : key))];
}
/** `body paragraph`, `header list`, `figure text`, or the path of what has no type. Headers and footers are read alike. */
const nameOf = (path: string, { type }: Json) => {
  const name = path.replace(/\[\d+\]/g, "").replace(/\.footer/, ".header").replace(figures, "figures").replace(/\.a_1/, "");
  if (typeof type !== "string" || name === "pageLayout.flow") return name;
  return `${/^pageLayout\.header/.test(name) ? "header" : /^content/.test(name) ? "body" : /^figures\.shapes\.props/.test(name) ? "figure" : name} ${type}`;
};

it("lets a field go only in the places where reading rewrites it", () => {
  const quiet: Record<string, Set<string>> = {};
  const clean = JSON.stringify(everything);
  expect(lostFields(JSON.parse(clean), parseSigmaDocument(JSON.parse(clean)))).toEqual([]);
  for (const [place, former] of FORMER) {
    const key = /(\w+)(?:\[\d+\])?$/.exec(place)![1];
    const value = at(former, place.replace(/\[\d+\]$/, ""));
    for (const [path, owner] of owners(everything)) {
      const source = JSON.parse(clean) as Json;
      (at(source, path) as Json)[key] = value;
      const put = path ? `${path}.${key}` : key;
      let document;
      try { document = parseSigmaDocument(source); } catch { continue; }
      if (sameValue(at(document, put), value) || lostFields(source, document).some((lost) => lost.startsWith(put))) continue;
      (quiet[key] ??= new Set()).add(nameOf(path, owner));
    }
  }
  const blocks = (text: string, ...types: string[]) => types.map((type) => `${text} ${type}`);
  const everyBlock = blocks("body", "boxBlock", "codeBlock", "divider", "heading", "layoutSection", "list", "paragraph", "problem", "quote", "section");
  const shapes = blocks("figures.shapes", "geo", "graph2dShape", "text");
  expect(Object.fromEntries(Object.entries(quiet).map(([key, places]) => [key, [...places].sort()]))).toEqual({
    fontSize: ["metadata.styleUnits"],
    pagination: [...everyBlock, ...blocks("header", "heading", "list", "paragraph")],
    keepTogether: ["content.pagination"],
    keepWithNext: ["content.pageBreak", "content.pagination"],
    pageBreak: everyBlock,
    avoidInside: ["content.pageBreak"],
    breakBefore: ["content.pageBreak"],
    breakAfter: ["content.pageBreak"],
    spaceAfterPx: [...everyBlock, "body listItem", ...blocks("header", "heading", "list", "listItem", "paragraph"), ...blocks("figure", "list", "listItem", "paragraph")].sort(),
    lineHeight: [...blocks("body", "heading", "paragraph", "section"), ...blocks("header", "heading", "paragraph")],
    indentEm: ["body list", "header list"],
    kind: ["body problem"],
    difficulty: ["body problem"],
    points: ["body problem"],
    format: ["content.numbering"],
    marks: blocks("header", "mathInline", "text"),
    boxedRoundness: blocks("header", "mathInline", "text"),
    boxedPaddingY: ["header mathInline"],
    continuations: ["header listItem"],
    nested: ["header listItem"],
    markerStyle: ["header list"],
    pageNumberStart: ["pageLayout"],
    showOnLaterPages: ["pageLayout.header"],
    hiddenPages: ["pageLayout.header"],
    shownPages: ["pageLayout.header"],
    pageContents: ["pageLayout.header"],
    widthPx: ["pageLayout.flow.columnRule", "pageLayout.flow.pageColumnRules.rule"],
    pageColumnRules: ["pageLayout.flow"],
    pageSize: ["pageLayout"],
    top: ["pageLayout.marginsMm"],
    header: ["pageLayout"],
    footer: ["pageLayout"],
    overlay: ["pageLayout", "pageLayout.header"],
    previewSvg: ["pageLayout.header.overlay", "pageLayout.overlay"],
    extensions: ["figures", "pageLayout.header.overlay.overlaySnapshot"],
    meta: ["figures.assets image", ...shapes],
    src: ["figures.assets.props"],
    groupId: shapes,
    parentId: shapes,
    shapes: ["figures", "pageLayout.header.overlay.overlaySnapshot"],
  });
}, 30_000);

interface Schema { def: { type: string } & Record<string, unknown> }

/** The fields of every part of a material, with `*` on what reading rewrites. Figures are read by hand, not by this schema. */
function fieldsOf(root: Schema): string {
  const fields = new Map<string, string[]>();
  const seen = new Set<Schema>();
  const isRewritten = ({ def }: Schema): boolean => ["pipe", "catch", "transform"].includes(def.type)
    || (def.innerType !== undefined && isRewritten(def.innerType as Schema));
  const visit = (schema: Schema, name: string): void => {
    const { def } = schema;
    if (seen.has(schema)) return;
    seen.add(schema);
    const inside = [def.innerType, def.element, def.in, def.out, ...(def.options as Schema[] | undefined ?? []), def.type === "lazy" ? (def.getter as () => Schema)() : undefined];
    for (const other of inside) if (other) visit(other as Schema, name);
    if (def.type !== "object") return;
    const shape = def.shape as Record<string, Schema>;
    const type = (shape.type?.def.values as string[] | undefined)?.[0];
    const here = type === undefined ? name : fields.has(type) ? `${name} ${type}` : type;
    fields.set(here, Object.entries(shape).map(([key, value]) => isRewritten(value) ? `${key}*` : key));
    for (const [key, value] of Object.entries(shape)) visit(value, `${here}.${key}`);
  };
  visit(root, "document");
  return [...fields].map(([name, keys]) => `${name}: ${keys.join(" ")}`).join("\n");
}

// When a field is gone or has a new `*`, materials that hold the old one stop being written unless its place is in
// `REWRITES`. Decide that first (and add it to `FORMER`), then update the list with `vitest -u`.
it("knows every field of the schema, so that none is abolished or rewritten unnoticed", () => {
  expect(fieldsOf(SigmaDocumentSchema as unknown as Schema)).toMatchInlineSnapshot(`
    "document: version docId metadata content outputProfiles comments pageLayout* ink updatedAt
    document.metadata: title source styleUnits mathFractionSizing headingNumbering texPreamble tikzEnvironment
    document.metadata.source: format layoutMode printFlowContent originalFileName importedAt slideCount pageSize
    document.metadata.source.pageSize: widthPx heightPx widthMm heightMm
    document.metadata.styleUnits: fontSize
    document.metadata.headingNumbering: enabled style depth
    document.metadata.tikzEnvironment: packages libraries preamble
    pageSection: type id background
    section: id pagination* spaceAfterPx* type title align lineHeight*
    section.pagination: break
    heading: id pagination* spaceAfterPx* type level children align lineHeight*
    text: type text mentionUserId reference marks color backgroundColor fontFamily fontSize letterSpacingPx fontKerning baselineShiftPx underlineStyle boxedPaddingY boxedVariant boxedTone boxedRoundness
    text.reference: kind id
    mathInline: type id tex display marks color backgroundColor fontFamily fontSize underlineStyle boxedPaddingY boxedVariant boxedTone boxedRoundness semanticRole altText
    paragraph: id pagination* spaceAfterPx* type children align lineHeight* fixedLine*
    paragraph.fixedLine: length lines
    paragraph.fixedLine.lines: start page column baselinePx
    codeBlock: id pagination* spaceAfterPx* type children language* theme*
    divider: id pagination* spaceAfterPx* type
    list: id pagination* spaceAfterPx* type listType start markerStyle* indentEm* items
    listItem: type id children align spaceAfterPx* continuations nested nestedAfter*
    quote: id pagination* spaceAfterPx* type blocks
    problem: id pagination* spaceAfterPx* type tags lead prompt answer solution hints areaLayout fontFamily numbering* frame
    layoutSection: id pagination* spaceAfterPx* type layout children
    layoutSection.layout: columnCount columnGapMm columnRule columnStartIds columnWidths
    layoutSection.layout.columnRule: style widthPx color
    boxBlock: id pagination* spaceAfterPx* type styleId title subtitle blocks frame
    boxBlock.frame: titleVisible borderWidthPx borderColor borderStyle backgroundColor titleBackgroundColor titleColor titleAlign titlePosition titleFontWeight titleFontFamily titleFontSizePx titleLineHeight bodyColor bodyAlign bodyFontFamily bodyFontSizePx bodyLineHeight cornerStyle radiusPx marginPx paddingPx decorations custom
    boxBlock.frame.marginPx: left right top bottom
    boxBlock.frame.paddingPx: top right bottom left
    cornerSquares: type sizePx color
    doubleRule: type offsetPx widthPx color
    titleDoubleRule: type ruleWidthPx ruleColor guideColor
    titleBand: type heightPx backgroundColor ruleWidthPx ruleColor
    titleSplit: type subtitleShare gapPx order subtitleBackgroundColor subtitleColor subtitleAlign
    titleTab: type heightPx radiusPx offsetXPx paddingPx backgroundColor
    titlePlate: type borderColor radiusPx paddingPx
    leftBar: type widthPx color
    shadow: type offsetXPx offsetYPx blurPx spreadPx color
    horizontalRules: type widthPx color
    notebookRules: type baseBodyWidthPx frameLeftPx frameHeightPx frameStrokeOpacity lineColor lineGapPx lineWidthPx lineOffsetPx bindingColor bindingWidthPx bindingXPx bindingStrokeOpacity ringColor ringWidthPx ringHeightPx ringStrokePx ringGapPx ringTopPx ringCount ringLeftOverhangPx minHeightPx
    boxBlock.frame.custom: svg width height slice borderPx paddingPx tikz
    boxBlock.frame.custom.tikz: source environment
    boxBlock.frame.custom.tikz.environment: packages libraries preamble
    problem.answer: type expected
    problem.areaLayout: lead prompt solution hints
    problem.areaLayout.lead: minHeightMm paddingPx marginTopPx marginBottomPx widthMm rightOverhangPx offsetXPx columnSpan hidden
    problem.areaLayout.lead.paddingPx: top right bottom left
    problem.areaLayout.prompt: minHeightMm paddingPx marginTopPx marginBottomPx widthMm rightOverhangPx offsetXPx columnSpan
    problem.numbering: enabled fontSize value fontFamily fontWeight format fullwidthSingleDigit widthPx heightPx gapPx borderWidthPx borderRadiusPx borderStyle outlineWidthPx outlineOffsetPx textAlign textOffsetXPx textOffsetYPx offsetXPx offsetYPx
    problem.frame: enabled styleId custom borderWidthPx borderRadiusPx
    document.outputProfiles: student teacher answerBook
    document.outputProfiles.student: showSolutions showHints includeAnswers onlySolutions includeComments
    document.outputProfiles.teacher: showSolutions showHints includeAnswers onlySolutions includeComments
    document.outputProfiles.answerBook: showSolutions showHints includeAnswers onlySolutions includeComments
    document.comments: id anchor messages reactions resolved color createdAt updatedAt
    textRange: type start end quote mathInlineIds mathTex
    textRange.start: blockId offset
    inlineMath: type blockId mathInlineId quote tex
    block: type blockId quote
    document.comments.anchor document: type quote
    canvasRegion: type bounds quote
    canvasRegion.bounds: x y w h
    overlayShape: type shapeIds quote
    overlayMath: type shapeId mathInlineId quote tex
    document.comments.messages: id authorId authorName agent body reactions createdAt updatedAt
    document.comments.messages.agent: vendor model
    document.comments.messages.reactions: id emoji authorId authorName createdAt
    document.pageLayout: preset orientation pageSize marginsMm flow header footer overlay background pageNumberStart*
    document.pageLayout.pageSize: widthMm heightMm
    document.pageLayout.marginsMm: top right bottom left
    document.pageLayout.flow: type columnCount columnGapMm columnRule pageColumnRules
    document.pageLayout.flow.pageColumnRules: page rule
    document.pageLayout.header: enabled heightMm offsetMm showOnFirstPage showOnLaterPages hiddenPages shownPages pageContents blocks overlay
    document.pageLayout.header.pageContents: page blocks
    document.pageLayout.header.overlay: overlaySnapshot* updatedAt
    document.ink: chunks
    document.ink.chunks: id strokes
    document.ink.chunks.strokes: id brush color width pin data
    document.ink.chunks.strokes.pin text: type blockId offset dx dy edge
    formula: type mathInlineId rx ry
    figure: type shapeId rx ry
    sheet: type sectionId leaf dx dy
    free: type"
  `);
});
