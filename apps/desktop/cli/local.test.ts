import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImportSources, publishPortableDocument } from "../electron/portable-document";
import { runSigma } from "./sigma";
import { readSkill } from "./skill";
import { reservedBlocks } from "./pdf-export";
import * as preview from "./pdf-export";

let directory: string;
let file: string;
let revision: number;
const local = (...args: string[]) => runSigma(["local", ...args]);
const insert = (...flags: string[]) => local("call", file, "insert_content", "--input", JSON.stringify({
  expectedRevision: revision, targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown: "追記 $x^2$" },
}), ...flags);

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network"); }));
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-test-"));
  file = path.join(directory, "教材.sigma");
  const result = await local("create", file, "--title", "検査");
  revision = (result!.output as { data: { file: { revision: number } } }).data.file.revision;
});
afterEach(async () => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("explains flow-only constraints before starting a paper export", async () => {
  const render = vi.spyOn(preview, "renderDocumentPreview");
  for (const options of [
    [], ["--png-dir", "mobile", "--pdf", "paper.pdf"], ["--png-dir", "mobile", "--compare-dir", "old"],
  ]) {
    await expect(local("preview", file, "--flow-width", "360", "--output-profile", "student", ...options))
      .rejects.toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining("--png-dir"),
        nextAction: expect.stringContaining("--output-profile student") });
  }
  for (const width of ["239", "4097", "360.5", "abc"]) {
    await expect(local("preview", file, "--flow-width", width, "--png-dir", "mobile"))
      .rejects.toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining("240〜4096") });
  }
  expect(render).not.toHaveBeenCalled();
  render.mockRestore();
});

it("accepts the bundled skill's first problem on a new document", async () => {
  const start = (await readSkill()).split("## 手元の .sigma")[0];
  expect(start.split("## まず 1 問")[1].split("\n").slice(0, 45).join("\n")).toMatch(/targetId[\s\S]+spaceAfterPx[\s\S]+local fit[\s\S]+local check[\s\S]+画像/);
  const input = JSON.parse(start.split("call('edit_problem',")[1].split(")\n")[0]);
  const result = await local("call", file, "edit_problem", "--input", JSON.stringify({ ...input, expectedRevision: revision }));
  expect(result).toMatchObject({ output: { ok: true } });
  const saved = await readFile(file, "utf8");
  const doc = JSON.parse(saved);
  const mathId = doc.content[1].prompt[0].items[0].children.find((node: { type: string }) => node.type === "mathInline").id;
  expect(await local("actions", file, mathId)).toMatchObject({ output: { ok: true, data: {
    full: expect.arrayContaining(["italic", "boxed", "blocks"]),
    quick: ["bold", "italic", "underline", "boxed", "color", "highlight", "font", "size"],
  } } });
  expect(doc.content[1]).toMatchObject({
    type: "problem", frame: { enabled: true },
    prompt: [{ type: "list", listType: "ordered", markerStyle: "paren", items: [
      { children: expect.arrayContaining([expect.objectContaining({ type: "mathInline", tex: "x+2=5" })]) },
      { children: expect.arrayContaining([expect.objectContaining({ type: "mathInline", tex: "x^2" })]) },
    ] }],
    solution: [{ type: "heading", children: [{ text: "解法" }] }, { type: "list", listType: "ordered" },
      { type: "paragraph", children: [{ text: "答のまとめ" }] }],
  });
  doc.content.push({ id: "p_extra", type: "paragraph", children: [{ type: "text", text: "" }] });
  expect(reservedBlocks(doc)).toEqual([doc.content[0].id, doc.content[2].id]);
  expect(await local("check", file)).toMatchObject({ output: { ok: true, data: { warnings: [] } } });
});

it("rejects competing short answers before creating or updating a problem, including dry runs", async () => {
  const call = (edit: object, ...flags: string[]) => local("call", file, "edit_problem", "--input",
    JSON.stringify({ expectedRevision: revision, edit }), ...flags);
  const create = { action: "create", targetId: "END_OF_DOCUMENT", prompt: ["2 と 3 の和を英語で書け。"] };
  const saved = await call({ ...create, answerText: "five" });
  expect(saved).toMatchObject({ output: { ok: true } });
  revision = (saved!.output as { data: { revision: number } }).data.revision;
  const before = await readFile(file, "utf8");
  const problem = JSON.parse(before).content[1];
  expect(problem.answer).toEqual({ type: "text", expected: "five" });

  for (const edit of [create, { action: "update", targetId: problem.id }]) {
    for (const flags of [[], ["--dry-run"]]) {
      const rejected = await call({ ...edit, answerText: "five", answerTex: "5" }, ...flags);
      expect(rejected).toMatchObject({ exitCode: 1, output: { ok: false, error: {
        code: "DOCUMENT_INVALID", message: expect.stringContaining("answer、answerText、answerTex は同時に指定せず、いずれか1つ"),
        details: { file: { revision }, toolResult: { changedIds: [] } },
      } } });
      expect(await readFile(file, "utf8")).toBe(before);
    }
  }
  // An explicitly empty string is still an instruction, not an omitted field.
  expect(await call({ ...create, answerText: "", answerTex: "5" }))
    .toMatchObject({ exitCode: 1, output: { error: { code: "DOCUMENT_INVALID" } } });
  expect(await readFile(file, "utf8")).toBe(before);

  expect(await call({ ...create, answerTex: "5" })).toMatchObject({ output: { ok: true } });
  const after = JSON.parse(await readFile(file, "utf8"));
  expect(after.content.filter((block: { type: string }) => block.type === "problem")).toEqual([
    problem, expect.objectContaining({ answer: { type: "math", expected: "5" } }),
  ]);
}, 30000);

it("saves Japanese circled items as native lists and retains nonconsecutive numbering", async () => {
  const args = JSON.stringify({
    expectedRevision: revision, targetId: "END_OF_DOCUMENT", content: {
      format: "markdown", markdown: [
        "①　全角区切り $x+1$", "②　次の項目", "", "⑤ 番号を飛ばす", "", "① 番号を戻す", "",
        "$x+y=2$　……①", "", "答えは ① の通り", "", "①②③から選ぶ",
        "", "```", "①　コードの例", "```", "", "1. 通常", "3. 通常の連番",
      ].join("\n"),
    },
  });
  const before = await readFile(file, "utf8");
  expect(await local("call", file, "insert_content", "--input", args, "--dry-run")).toMatchObject({ output: { ok: true } });
  expect(await readFile(file, "utf8")).toBe(before);
  expect(await local("call", file, "insert_content", "--input", args)).toMatchObject({ output: { ok: true } });
  const reloaded = await local("read", file, "--full");
  expect(reloaded).toMatchObject({ output: { data: { document: { content: [
    { type: "paragraph" },
    { type: "list", listType: "ordered", markerStyle: "circled", items: [
      { children: [{ type: "text", text: "全角区切り " }, { type: "mathInline", tex: "x+1" }] },
      { children: [{ type: "text", text: "次の項目" }] },
    ] },
    { type: "list", listType: "ordered", markerStyle: "circled", start: 5, items: [{ children: [{ text: "番号を飛ばす" }] }] },
    { type: "list", listType: "ordered", markerStyle: "circled", items: [{ children: [{ text: "番号を戻す" }] }] },
    { type: "paragraph", children: [{ type: "mathInline", tex: "x+y=2" }, { type: "text", text: "　……①" }] },
    { type: "paragraph", children: [{ text: "答えは ① の通り" }] },
    { type: "paragraph", children: [{ text: "①②③から選ぶ" }] },
    { type: "codeBlock", children: [{ text: "①　コードの例" }] },
    { type: "list", listType: "ordered", items: [{ children: [{ text: "通常" }] }, { children: [{ text: "通常の連番" }] }] },
  ] } } } });
  const { content } = JSON.parse(await readFile(file, "utf8"));
  expect(content[1]).not.toHaveProperty("start"); // ① keeps the default start.
  expect(content[3]).not.toHaveProperty("start"); // ① here is an explicit restart.
  expect(content.at(-1)).not.toHaveProperty("markerStyle"); // Decimal Markdown unchanged.
});

it("warns without blocking on plain text equations, including styled runs and list items", async () => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  const t = (text: string) => ({ type: "text", text });
  doc.content = [
    { id: "question", type: "paragraph", children: [t("式 x+"), { ...t("2=5"), marks: ["bold"] }, t(" を解く。")] },
    { id: "list", type: "list", listType: "ordered", items: [{ id: "part", type: "listItem", children: [t("x^2 を求める。")] }] },
    { id: "prose", type: "paragraph", children: [t("A4 2024-04-01 C++ abc=123 3×4 https://example.com/?x=3")] },
    { id: "code", type: "codeBlock", children: [t("x=3")] },
    { id: "ambiguous", type: "paragraph", children: [t("ファイル名には x=3 と書く。")] },
  ];
  await writeFile(file, JSON.stringify(doc));
  const result = await local("check", file);
  expect(result?.exitCode ?? 0).toBe(0);
  expect(result).toMatchObject({ output: { ok: true, data: { issues: [], warnings: [
    { code: "PLAIN_TEXT_MATH", id: "question", offset: 2, text: "x+2=5" },
    { code: "PLAIN_TEXT_MATH", id: "part", offset: 0, text: "x^2" },
    { code: "PLAIN_TEXT_MATH", id: "ambiguous", text: "x=3" },
  ] } } });
});

it("only checks blank paragraphs in solutions included in the output profile", async () => {
  await local("call", file, "edit_problem", "--input", JSON.stringify({ expectedRevision: revision,
    edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: ["問題"], solution: ["解説"] } }));
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.content[1].solution.push({ id: "trailing", type: "paragraph", children: [{ type: "text", text: "" }] });
  await writeFile(file, JSON.stringify(doc));
  const mock = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue({
    pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, inspection: { issues: [], blocks: [], shapes: [] },
  });
  try {
    expect(await local("check", file, "--paper", "--output-profile", "teacher")).toMatchObject({
      exitCode: 1, output: { data: { issues: [{ code: "blank", id: "trailing" }] } },
    });
    expect(await local("check", file, "--paper", "--output-profile", "student")).toMatchObject({
      output: { ok: true, data: { issues: [] } },
    });
  } finally { mock.mockRestore(); }
});

it("reports the same clipped table on the settled preview and paper check, keeping the artifacts", async () => {
  expect(await local("call", file, "edit_problem", "--input", JSON.stringify({ expectedRevision: revision,
    edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: ["増減を調べよ。"], solution: ["増減表"] },
  }))).toMatchObject({ output: { ok: true } });
  const clip = { code: "clip" as const, id: "variation", page: 1 };
  const pdf = path.join(directory, "test.pdf");
  const pngDir = path.join(directory, "pages");
  const pngFiles = [path.join(pngDir, "page-1.png")];
  const render = vi.spyOn(preview, "renderDocumentPreview").mockImplementation(async request => ({
    pageCount: 1, pageWidthMm: 182, pageHeightMm: 257,
    ...(request.pdfPath ? { pdf, bytes: 300 } : {}),
    ...(request.pngDir ? { pngDir, pngFiles } : {}),
    ...(request.inspect ? { inspection: { issues: request.profile === "student" ? [] : [clip], blocks: [], shapes: [] } } : {}),
  }));
  try {
    for (const profile of ["teacher", "answerBook", "student"]) {
      const options = ["--output-profile", profile];
      const checked = await local("check", file, "--paper", ...options);
      const result = await local("preview", file, "--pdf", pdf, "--png-dir", pngDir, ...options);
      const issues = profile === "student" ? [] : [clip];
      expect(checked?.output).toMatchObject({ ok: !issues.length, data: { issues } });
      expect(result?.exitCode ?? 0).toBe(issues.length ? 1 : 0);
      expect(result?.output).toMatchObject({ ok: !issues.length, data: { outputProfile: profile, issues, pdf, bytes: 300, pngFiles } });
      expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ inspect: true, profile, pdfPath: pdf, pngDir }));
    }
    expect(render).toHaveBeenCalledTimes(6);
    await local("pdf", file, pdf);
    expect(render.mock.calls.at(-1)?.[0].inspect).toBeFalsy();
  } finally { render.mockRestore(); }
});

it("round-trips relative local column widths in the draft and on disk without moving content", async () => {
  const original = JSON.parse(await readFile(file, "utf8"));
  const blockIds = ["question", "note"];
  original.content = blockIds.map(id => ({ type: "paragraph", id, children: [{ type: "text", text: id }] }));
  await writeFile(file, JSON.stringify(original));
  const open = async () => (await local("read", file, "--full"))!.output as { data: { file: { revision: number } } };
  const call = (input: object, ...flags: string[]) => local("call", file, "update_column_layout", "--input",
    JSON.stringify({ expectedRevision: revision, ...input }), ...flags);
  revision = (await open()).data.file.revision;
  const wrap = { scope: "blocks", blockIds, columnCount: 2, columnGapMm: 8, columnWidths: [3000, 7000] };
  expect(await local("tools", "update_column_layout")).toMatchObject({ output: { tool: { inputSchema: {
    additionalProperties: false, properties: { columnWidths: { type: "array", maxItems: 4 } },
  } } } });
  expect((await call({ ...wrap, columnWidths: [3] }))?.exitCode).toBe(1);
  const draft = await call(wrap, "--dry-run");
  expect(draft?.output).toMatchObject({ ok: true, data: { draft: {
    mutationOperations: [{ operation: "wrapBlocksInColumns", columnWidths: [3000, 7000] }],
  } } });
  expect((await open()).data.file.revision).toBe(revision);
  expect((await call(wrap))?.output).toMatchObject({ ok: true });
  const saved = JSON.parse(await readFile(file, "utf8"));
  expect(saved.content[0]).toMatchObject({
    type: "layoutSection", children: original.content,
    layout: { columnCount: 2, columnWidths: [3000, 7000], columnStartIds: blockIds, columnGapMm: 8 },
  });
  const section = saved.content[0];
  section.layout.columnRule = { style: "solid", color: "#777777", widthPx: 1 };
  await writeFile(file, JSON.stringify(saved));
  revision = (await open()).data.file.revision;
  const target = { scope: "section", sectionId: section.id };
  const change = { ...target, columnWidths: [2, 3] };
  expect((await call(change, "--dry-run"))?.output).toMatchObject({ ok: true, data: { draft: {
    mutationOperations: [{ operation: "updateLayoutSection", columnWidths: [2, 3] }],
  } } });
  expect((await call(change))?.output).toMatchObject({ ok: true });
  section.layout.columnWidths = [2, 3];
  expect(await open()).toMatchObject({ data: { document: { content: saved.content, pageLayout: saved.pageLayout } } });
  revision = (await open()).data.file.revision;
  const stable = await readFile(file, "utf8");
  for (const input of [
    { ...target, columnWidths: [1] }, { ...target, columnWidths: [1, 1, 1] },
    { ...target, columnWidths: [0, 1] }, { ...target, columnWidths: [1, -1] },
    { ...target, columnWidths: [1e308, 1e308] }, { ...change, unwrap: true },
    { ...target, columnGapMm: 3, columnWidth: [1, 2] },
    { scope: "document", columnCount: 2, columnWidths: [1, 2] },
  ]) {
    expect((await call(input))?.exitCode, JSON.stringify(input)).toBe(1);
    expect(await readFile(file, "utf8")).toBe(stable);
  }
  expect((await open()).data.file.revision).toBe(revision);
});

it("reloads a two-column solution with a graph and variation table anchored to its paragraphs", async () => {
  const edit = async (name: string, args: object) => {
    const result = await local("call", file, name, "--input", JSON.stringify({ expectedRevision: revision, ...args }));
    expect(result, JSON.stringify(result?.output)).toMatchObject({ output: { ok: true } });
    revision = (result!.output as { data: { revision: number } }).data.revision;
    return JSON.parse(await readFile(file, "utf8"));
  };
  const doc = await edit("edit_problem", { edit: { action: "create", targetId: "END_OF_DOCUMENT",
    prompt: ["関数の増減を調べよ。"], frame: { enabled: true }, solution: [
      { type: "heading", level: 2, text: "解法" },
      { type: "paragraph", text: "増減表", spaceAfterPx: 140 },
      { type: "paragraph", text: "グラフ", spaceAfterPx: 200, pagination: { break: true } },
    ] } });
  const [, table, graph] = doc.content[1].solution;
  const columns = await edit("update_column_layout", { scope: "blocks", blockIds: [table.id, graph.id], columnCount: 2, columnWidths: [3, 7] });
  expect(columns.content[1].solution[1]).toMatchObject({ type: "layoutSection", layout: { columnWidths: [3, 7] } });
  const badGraph = await local("call", file, "insert_graph", "--input", JSON.stringify({
    expectedRevision: revision, targetId: graph.id, kind: "cartesian", curves: [{ expr: "x^2" }],
  }));
  expect(badGraph).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT", nextAction: expect.stringContaining("local tools insert_graph") } } });
  await edit("insert_table", { targetId: table.id, kind: "variation", criticalPoints: ["0"], intervalSigns: ["-", "+"],
    trends: ["down", "up"], criticalValues: ["0"], w: 260, h: 100 });
  const result = await edit("insert_graph", { targetId: graph.id, kind: "cartesian", w: 225, h: 155,
    viewBox: { xMin: "-2", xMax: "2", yMin: "-1", yMax: "4" }, curves: [{ id: "curve1", expr: "x^2", mode: "yOfX" }] });
  expect(result.pageLayout.overlay.overlaySnapshot.shapes).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "tableShape", anchor: expect.objectContaining({ blockId: table.id }) }),
    expect.objectContaining({ type: "graph2dShape", anchor: expect.objectContaining({ blockId: graph.id }) }),
  ]));
  const [tableShape, graphShape, label] = result.pageLayout.overlay.overlaySnapshot.shapes;
  const mock = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValueOnce({
    pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, inspection: {
      issues: [], blocks: [
        { id: table.id, page: 1, left: 60, width: 300, textBottom: 130 },
        { id: graph.id, page: 1, left: 380, width: 300, textBottom: 130 },
      ], shapes: [
        { id: tableShape.id, page: 1, x: 60, y: 124, left: 60, right: 320, top: 124 },
        { id: graphShape.id, page: 1, x: 380, y: 124, left: 380, right: 605, top: 124 },
        { id: label.id, page: 1, x: 370, y: 120, left: 370, right: 385, top: 120 },
      ],
    },
  });
  try {
    expect(await local("fit", file, "--revision", String(revision))).toMatchObject({ output: { ok: true } });
    const updated = JSON.parse(await readFile(file, "utf8")).pageLayout.overlay.overlaySnapshot.shapes;
    expect(updated[0].anchor).toMatchObject({ dy: tableShape.anchor.dy + 14, dx: 0 });
    expect(updated[1].anchor).toMatchObject({ dy: graphShape.anchor.dy + 18, dx: 10 });
    const missing = () => mock.mockResolvedValueOnce({
      pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, inspection: {
        issues: [], blocks: [{ id: graph.id, page: 1, left: 380, width: 300 }], shapes: [],
      },
    });
    missing();
    expect(await local("check", file, "--paper")).toMatchObject({ output: { data: {
      issues: expect.arrayContaining([expect.objectContaining({ code: "clip", page: 1, id: graphShape.id, otherId: graph.id })]),
    } } });
    missing();
    expect(await local("check", file, "--paper", "--output-profile", "student")).toMatchObject({ output: { data: {
      issues: expect.not.arrayContaining([expect.objectContaining({ code: "clip" })]),
    } } });
    missing();
    expect(await local("preview", file, "--png-dir", directory)).toMatchObject({
      exitCode: 1, output: { data: { issues: expect.arrayContaining([
        expect.objectContaining({ code: "clip", page: 1, id: graphShape.id, otherId: graph.id }),
      ]) } },
    });
    missing();
    expect(await local("preview", file, "--png-dir", directory, "--output-profile", "student"))
      .toMatchObject({ output: { ok: true, data: { issues: [] } } });
  } finally {
    mock.mockRestore();
  }
}, 30000);

it.each(["flexible", "capped", "fixed", "narrow"])("fits Japanese text in a %s table without rewriting cells", async mode => {
  const targetId = JSON.parse(await readFile(file, "utf8")).content[0].id;
  const w = mode === "narrow" ? 300 : 444;
  const columns = mode === "fixed" ? [{ width: { mode: "fixed", value: 48 } }, {}, {}, {}]
    : mode === "capped" ? [{ width: { mode: "auto", min: 48, max: 110 } }, {}, {}, {}] : undefined;
  const inserted = await local("call", file, "insert_table", "--input", JSON.stringify({
    expectedRevision: revision, targetId, w, h: 142, kind: "plain", columns, cells: [
      ["人数", "運動する", "運動しない", "計"], ["読書する", 24, 16, 40], ["読書しない", 12, 28, 40], ["計", 36, 44, 80],
    ],
  }));
  expect(inserted, JSON.stringify(inserted?.output)).toMatchObject({ output: { ok: true } });
  const readTable = async () => JSON.parse(await readFile(file, "utf8")).pageLayout.overlay.overlaySnapshot.shapes[0];
  const before = await readTable();
  const mock = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue({
    pageCount: 1, pageWidthMm: 182, pageHeightMm: 257, inspection: {
      issues: [{ code: "clip", page: 1, id: before.id, row: 2, col: 0, directions: ["top", "bottom"] }],
      blocks: [{ id: targetId, page: 1, left: 40, width: 500 }],
      shapes: [{ id: before.id, page: 1, x: 40, y: 100, left: 40, right: 40 + w, top: 100,
        tableText: { widths: [118, 98, 118, 38], heights: [34, 36, 32, 32] } }],
    },
  });
  try {
    const next = (inserted!.output as { data: { revision: number } }).data.revision;
    expect(await local("fit", file, "--revision", String(next))).toMatchObject({ output: { ok: true } });
    const { props } = await readTable();
    expect(props).toMatchObject({ w, h: 142 });
    expect(props.table.cells).toEqual(before.props.table.cells);
    expect(props.table.rows[1].height).toMatchObject({ mode: "auto", min: 36 });
    if (mode === "flexible") {
      expect(props.table.columns.map((c: { width: { min: number } }) => c.width.min)).toEqual([118, 98, 118, 64]);
    } else {
      expect(props.table.columns).toEqual(before.props.table.columns);
    }
  } finally { mock.mockRestore(); }
});

it("patches only the selected problem layout, retaining its answers, IDs and table anchors", async () => {
  const call = (name: string, input: object, ...flags: string[]) =>
    local("call", file, name, "--input", JSON.stringify({ expectedRevision: revision, ...input }), ...flags);
  const save = async (name: string, input: object) => {
    const result = await call(name, input);
    expect(result, JSON.stringify(result?.output)).toMatchObject({ output: { ok: true } });
    revision = (result!.output as { data: { revision: number } }).data.revision;
    return JSON.parse(await readFile(file, "utf8"));
  };
  const created = await save("edit_problem", { edit: { action: "create", targetId: "END_OF_DOCUMENT",
    prompt: ["表を読み取れ。"], answerText: "増加", solution: [{ type: "paragraph", text: "解説", spaceAfterPx: 120 }],
    frame: { enabled: false, styleId: "doublebox" } } });
  const targetId = created.content[1].solution[0].id;
  const original = await save("insert_table", { targetId, cells: [["x", "y"], ["1", "2"]], w: 140, h: 80 });
  const problem = original.content[1];
  const anchors = original.pageLayout.overlay.overlaySnapshot.shapes;
  expect(anchors).toContainEqual(expect.objectContaining({ type: "tableShape", anchor: expect.objectContaining({ blockId: targetId }) }));
  const update = (patch: object) => ({ edit: { action: "update", targetId, ...patch } });
  const before = await readFile(file);
  const height = { areaLayout: { prompt: { minHeightMm: 35 } } };
  const frame = { frame: { enabled: true } };
  const number = { numbering: { value: 3 } };
  for (const change of [height, frame, number]) {
    const preview = await call("edit_problem", update(change), "--dry-run");
    expect(preview).toMatchObject({ output: { ok: true, data: { draft: { operations: [{
      operation: "replace", targetId: problem.id, summary: expect.stringContaining(Object.keys(change)[0]!),
      replacementBlock: { ...change, prompt: problem.prompt, solution: problem.solution },
    }] } } } });
  }
  for (const bad of [
    { areaLayout: { prompt: { minHeightMm: -1 } } }, { areaLayout: { lead: {} } },
    { areaLayout: { solution: { paddingPx: { top: 257, left: 0, right: 0, bottom: 0 } } } },
    { numbering: { value: 0 } }, { frame: { enabled: "true" } }, { frame: { padding: 8 } },
  ]) {
    expect(await call("edit_problem", update(bad))).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT" } } });
  }
  expect(await readFile(file)).toEqual(before);
  expect(await local("read", file)).toMatchObject({ output: { data: { file: { revision } } } });

  const saved = await save("edit_problem", update({ ...height, ...frame, ...number }));
  expect(saved.content[1]).toEqual({ ...problem, ...height, numbering: { ...problem.numbering, ...number.numbering }, frame: { ...problem.frame, enabled: true } });
  expect(saved.pageLayout.overlay.overlaySnapshot.shapes).toEqual(anchors);
  const paddingPx = { top: 8, right: 12, bottom: 8, left: 12 };
  const next = await save("edit_problem", update({
    areaLayout: { prompt: { paddingPx }, solution: { minHeightMm: 6 } }, numbering: { value: null, format: "decimal" },
  }));
  expect(next.content[1]).toEqual({ ...saved.content[1], numbering: { ...problem.numbering, format: "decimal" },
    areaLayout: { prompt: { minHeightMm: 35, paddingPx }, solution: { minHeightMm: 6 } } });
  expect(next.pageLayout.overlay.overlaySnapshot.shapes).toEqual(anchors);
  const combined = await save("edit_problem", update({ frame: { enabled: false }, answerText: "減少" }));
  expect(combined.content[1]).toEqual({ ...next.content[1], frame: problem.frame, answer: { type: "text", expected: "減少" } });
}, 30000);

it("guides a local problem author to solution boxes and places SVG in reserved space", async () => {
  const help = JSON.stringify((await local("tools", "edit_problem"))?.output);
  expect(help).not.toContain("Pass expectedRevision and your runId");
  expect(help).toContain("boxBlock");
  const targetId = "END_OF_DOCUMENT";
  const rejected = await local("call", file, "edit_problem", "--input", JSON.stringify({
    expectedRevision: revision, edit: { action: "create", targetId,
      prompt: [{ type: "boxBlock", styleId: "fancybox", blocks: ["問題"] }] },
  }));
  expect(rejected).toMatchObject({ exitCode: 1, output: { error: { nextAction: expect.stringContaining("solution") } } });
  const created = await local("call", file, "edit_problem", "--input", JSON.stringify({
    expectedRevision: revision, edit: { action: "create", targetId, prompt: ["問題"],
      solution: [{ type: "heading", level: 2, text: "解法" }, { type: "paragraph", text: "図1", spaceAfterPx: 150 }] },
  }));
  const block = JSON.parse(await readFile(file, "utf8")).content[1].solution[1];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80"><rect x="5" y="5" width="30" height="20"/></svg>';
  const added = await local("call", file, "insert_svg_image", "--input", JSON.stringify({
    expectedRevision: (created!.output as { data: { revision: number } }).data.revision, targetId: block.id, w: 100, svg,
  }));
  expect(added?.output).toMatchObject({ ok: true });
  const [image] = JSON.parse(await readFile(file, "utf8")).pageLayout.overlay.overlaySnapshot.shapes;
  expect(image.anchor).toMatchObject({ blockId: block.id, dx: 0 });
  expect(image.anchor.dy).toBeGreaterThanOrEqual(24);
  expect(image.anchor.dy).toBeLessThan(150);
  const before = await readFile(file, "utf8");
  expect(await local("actions", file, image.id)).toMatchObject({ output: { ok: true, data: {
    full: expect.arrayContaining([expect.objectContaining({ id: "svgConvert" }), expect.objectContaining({ id: "imageNaturalSize" })]),
    quick: ["imageCrop", "imageReplace", "opacity"],
  } } });
  await expect(local("actions", file, "missing")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file, "utf8")).toBe(before);
}, 30000);

it("runs the public MCP tools offline, writes once, reloads and refuses stale edits", async () => {
  expect(await local("tools", "insert_graph3d")).toMatchObject({ output: { tool: { name: "insert_graph3d" } } });
  const before = await readFile(file, "utf8");
  expect(await insert("--dry-run")).toMatchObject({ output: { ok: true, data: { draft: expect.any(Object) } } });
  expect(await readFile(file, "utf8")).toBe(before);
  expect(await insert()).toMatchObject({ output: { ok: true, data: { revision: expect.any(Number) } } });
  const saved = await readFile(file, "utf8");
  expect(saved).toContain("追記");
  expect(JSON.stringify(await local("read", file, "--full"))).toContain("追記");
  expect(await local("check", file)).toMatchObject({ output: { ok: true } });
  expect(await insert()).toMatchObject({ exitCode: 1, output: { error: { code: "REVISION_MISMATCH" } } });
  expect(await readFile(file, "utf8")).toBe(saved);
});

// A file this CLI stripped would pass `create --from` without a trace of what it held.
it("refits the overhanging ticks of a previously fitted graph, preserving manual offsets", async () => {
  await local("call", file, "edit_problem", "--input", JSON.stringify({ expectedRevision: revision,
    edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: [{ type: "paragraph", text: "速度", spaceAfterPx: 254 }] } }));
  const read = async () => JSON.parse(await readFile(file, "utf8"));
  const targetId = (await read()).content[1].prompt[0].id;
  const current = async () => ((await local("read", file))!.output as { data: { file: { revision: number } } }).data.file.revision;
  await local("call", file, "insert_graph", "--input", JSON.stringify({ expectedRevision: await current(), targetId,
    w: 330, h: 190, axes: { showTicks: true }, curves: [{ id: "c", expr: "2*x" }] }));
  const doc = await read();
  const graph = doc.pageLayout.overlay.overlaySnapshot.shapes[0];
  graph.anchor.dy = 65;
  const mock = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue({
    pageCount: 1, pageWidthMm: 182, pageHeightMm: 257, inspection: {
      issues: [], blocks: [{ id: targetId, page: 1, left: 78, width: 500, textBottom: 220 }],
      shapes: [{ id: graph.id, page: 1, x: 78, y: 231, left: 54, right: 411, top: 224 }],
    },
  });
  try {
    for (const dx of [0, -8]) {
      graph.anchor.dx = dx;
      await writeFile(file, JSON.stringify(doc));
      expect(await local("fit", file, "--revision", String(await current()))).toMatchObject({ output: { ok: true } });
      const fitted = (await read()).pageLayout.overlay.overlaySnapshot.shapes[0];
      expect(fitted.anchor).toMatchObject({ dx: dx === 0 ? 24 : dx, dy: 65 });
      expect(fitted.props).toEqual(graph.props);
    }
  } finally { mock.mockRestore(); }
});

it("never writes back a material that holds a field this CLI does not know", async () => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.content = [{ id: "p_1", type: "paragraph", spaceAfterPx: 200, children: [{ type: "text", text: "本文" }], addedLater: "keep" }];
  const bytes = JSON.stringify(doc);
  await writeFile(file, bytes);
  const read = await local("read", file);
  expect(read).toMatchObject({ output: { ok: true } });
  revision = Number(/"revision":(\d+)/.exec(JSON.stringify(read!.output))![1]);
  const unsupported = { code: "DOCUMENT_UNSUPPORTED", details: { problems: ["content[0].addedLater"], problemCount: 1 } };
  expect(await insert()).toMatchObject({ exitCode: 1, output: { ok: false, error: unsupported } });
  expect(await insert("--dry-run")).toMatchObject({ exitCode: 1, output: { ok: false, error: unsupported } });
  await expect(local("fit", file, "--revision", String(revision))).rejects.toMatchObject(unsupported);
  await expect(local("image", file, "figure.png", "--revision", String(revision), "--input", '{"targetId":"p_1"}')).rejects.toMatchObject(unsupported);
  const copy = path.join(directory, "写し.sigma");
  await expect(local("create", copy, "--input-file", file)).rejects.toMatchObject(unsupported);
  expect(await readFile(file, "utf8")).toBe(bytes);
  expect(await readdir(directory)).toEqual([path.basename(file)]);
  expect(await local("check", file)).toMatchObject({ output: { ok: true } });
});

it("writes it without the field only when told to, and says where the field was", async () => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.content = [{ id: "p_1", type: "paragraph", children: [{ type: "text", text: "本文" }], addedLater: "keep" }];
  const bytes = JSON.stringify(doc);
  await writeFile(file, bytes);
  const read = JSON.stringify((await local("read", file))!.output);
  revision = Number(/"revision":(\d+)/.exec(read)![1]);
  expect(await insert()).toMatchObject({ output: { error: { nextAction: expect.stringMatching(/新しい版[\s\S]+--allow-loss/) } } });
  const lost = { ok: true, data: { lostFields: ["content[0].addedLater"], warnings: [expect.stringContaining("data.lostFields")] } };

  expect(await insert("--dry-run", "--allow-loss")).toMatchObject({ output: { ...lost, data: { ...lost.data, draft: expect.any(Object) } } });
  const fitted = await local("fit", file, "--revision", String(revision), "--allow-loss");
  expect(fitted).toMatchObject({ output: { ok: true, data: { changed: false } } });
  expect(JSON.stringify(fitted)).not.toContain("lostFields");
  expect(await readFile(file, "utf8")).toBe(bytes);

  const copy = path.join(directory, "写し.sigma");
  expect(await local("create", copy, "--input-file", file, "--allow-loss")).toMatchObject({ output: lost });
  const png = path.join(directory, "image.png");
  await writeFile(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvprgAAAABJRU5ErkJggg==", "base64"));
  expect(await local("image", file, png, "--revision", String(revision), "--input", '{"targetId":"p_1","w":80,"h":80}', "--allow-loss")).toMatchObject({ output: lost });
  await writeFile(file, bytes);
  expect(await insert("--allow-loss")).toMatchObject({ output: lost });
  for (const name of [file, copy]) {
    const saved = await readFile(name, "utf8");
    expect(saved).toContain("本文");
    expect(saved).not.toContain("addedLater");
  }
  revision = Number(/"revision":(\d+)/.exec(JSON.stringify((await local("read", file))!.output))![1]);
  const again = await insert("--allow-loss");
  expect(again).toMatchObject({ output: { ok: true } });
  expect(JSON.stringify(again)).not.toContain("lostFields");
});

it("names every field before any of them is given up", async () => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.content = Array.from({ length: 13 }, (_, index) => ({ id: `p_${index}`, type: "paragraph", children: [{ type: "text", text: "本文" }], addedLater: index }));
  const bytes = JSON.stringify(doc);
  await writeFile(file, bytes);
  revision = Number(/"revision":(\d+)/.exec(JSON.stringify((await local("read", file))!.output))![1]);
  const problems = Array.from({ length: 13 }, (_, index) => `content[${index}].addedLater`);
  const unsupported = {
    code: "DOCUMENT_UNSUPPORTED", message: expect.stringContaining("13件"), nextAction: expect.stringMatching(/error\.details\.problems[\s\S]+すべて[\s\S]+--allow-loss/),
    details: { problems, problemCount: 13 },
  };
  for (const flags of [[], ["--dry-run"]]) expect(await insert(...flags)).toMatchObject({ exitCode: 1, output: { error: unsupported } });
  await expect(local("fit", file, "--revision", String(revision))).rejects.toMatchObject(unsupported);
  await expect(local("image", file, "figure.png", "--revision", String(revision), "--input", '{"targetId":"p_1"}')).rejects.toMatchObject(unsupported);
  await expect(local("create", path.join(directory, "写し.sigma"), "--input-file", file)).rejects.toMatchObject(unsupported);
  expect(await readFile(file, "utf8")).toBe(bytes);
  expect(await insert("--allow-loss")).toMatchObject({ output: { ok: true, data: { lostFields: problems } } });
});

it("takes --allow-loss only where a material of this computer is written", async () => {
  for (const args of [["read", file], ["check", file], ["tools"], ["pdf", file, "a.pdf"], ["preview", file, "--png-dir", "pages"]]) {
    await expect(local(...args, "--allow-loss"), args[0]).rejects.toMatchObject({ code: "INVALID_INPUT" });
  }
  for (const args of [["create", "演習", "--from", file], ["call", "create_shared_document", "--input", "{}"], ["call", "edit_text"], ["mcp"]]) {
    expect(await runSigma([...args, "--allow-loss"]), args[0]).toMatchObject({ exitCode: 1, output: { error: { code: "INVALID_INPUT", message: expect.stringContaining("共有教材") } } });
  }
});

it.each([
  ["in place of", {}],
  ["beside", { overlaySnapshot: { version: 1, shapes: [], assets: {} } }],
])("edits and copies a material of before 2026-08, with a drawing %s the figures", async (_, figures) => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.pageLayout.overlay = { ...figures, previewSvg: "<svg/>", updatedAt: "2026-07-01T00:00:00.000Z" };
  await writeFile(file, JSON.stringify(doc));
  const copy = path.join(directory, "写し.sigma");
  expect(await local("create", copy, "--input-file", file)).toMatchObject({ output: { ok: true } });
  revision = Number(/"revision":(\d+)/.exec(JSON.stringify((await local("read", file))!.output))![1]);
  expect(await insert()).toMatchObject({ output: { ok: true } });
  for (const name of [file, copy]) expect(await readFile(name, "utf8")).not.toContain("previewSvg");
});

it("refuses replacement, changed bytes and symbolic links and cleans its stage", async () => {
  const before = await readFile(file);
  await expect(local("create", file)).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  await expect(publishPortableDocument(file, "x", Buffer.from("old"))).rejects.toThrow();
  await symlink(file, path.join(directory, "link.sigma"));
  await expect(local("read", path.join(directory, "link.sigma"))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file)).toEqual(before);
  expect(await readdir(directory)).toHaveLength(2);
});

it.skipIf(process.platform === "win32")("protects a source imported by an open desktop window", async () => {
  const sources = new ImportSources();
  const bytes = await sources.read(file);
  try {
    expect(await insert()).toMatchObject({ exitCode: 1, output: { error: { code: "LOCAL_CONFLICT" } } });
    expect(await readFile(file)).toEqual(bytes);
  } finally {
    await sources.close();
  }
  expect(await insert()).toMatchObject({ output: { ok: true } });
});

it("returns issues for invalid JSON, schema and undrawable TeX", async () => {
  const doc = JSON.parse(await readFile(file, "utf8"));
  doc.content = [{ type: "paragraph", id: "p1", children: [{ type: "mathInline", id: "m1", tex: "\\nCr{5}{2}", display: "inline" }] }];
  for (const value of ["{", "{}", JSON.stringify(doc)]) {
    await writeFile(file, value);
    expect(await local("check", file)).toMatchObject({ exitCode: 1, output: { data: { issues: expect.any(Array) } } });
    expect(await readFile(file, "utf8")).toBe(value);
  }
});

it("reports local persistence and validates a raster attachment before writing it", async () => {
  const tools = await local("tools", "edit_text");
  expect(tools).toMatchObject({ output: { nextAction: expect.stringContaining("local call") } });
  expect((tools!.output as { tool: { inputSchema: { required: string[] } } }).tool.inputSchema.required).not.toContain("fileId");
  const png = path.join(directory, "image.png");
  const changed = await insert();
  revision = (changed!.output as { data: { revision: number } }).data.revision;
  const before = await readFile(file, "utf8");
  const targetId = JSON.parse(before).content[0].id;
  const attach = () => local("image", file, png, "--revision", String(revision), "--input", JSON.stringify({ targetId, w: 80, h: 80 }));
  await writeFile(png, "bad");
  await expect(attach()).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file, "utf8")).toBe(before);
  await writeFile(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvprgAAAABJRU5ErkJggg==", "base64"));
  expect(await attach()).toMatchObject({ output: { ok: true } });
  expect(await readFile(file, "utf8")).toContain("data:image/png;base64,");
});
