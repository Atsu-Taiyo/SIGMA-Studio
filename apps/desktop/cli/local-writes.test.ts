import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayShape } from "@/features/document";
import { futureFigureDocument } from "../tests/helpers/future-figure";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { getPrintableDocument } from "../src/lib/print-renderer";
import { runSigma } from "./sigma";
import * as preview from "./pdf-export";
import * as chromium from "./chromium";
import * as graphPreview from "../mcp/sigma-doc-mcp-graph3d-preview";
import { interruptedExitCode } from "./interruption";

let directory: string;
let file: string;
let revision: number;
const local = (...args: string[]) => runSigma(["local", ...args]);
const used = new Set<string>();
const read = async () => JSON.parse(await readFile(file, "utf8"));
async function write(name: string, input: object) {
  const args = ["call", file, name, "--input", JSON.stringify({ expectedRevision: revision, ...input })];
  const initial = await readFile(file);
  const dryRun = (await local(...args, "--dry-run"))?.output;
  expect(dryRun, name + " " + JSON.stringify(dryRun).slice(0, 800)).toMatchObject({ ok: true, data: { draft: { plan: expect.arrayContaining([expect.any(String)]) } } });
  expect(await readFile(file)).toEqual(initial);
  const result = await local(...args, "--yes");
  expect(result?.output, name + " " + JSON.stringify(result?.output).slice(0, 400)).toMatchObject({ ok: true, data: { revision: expect.any(Number) } });
  const next = (result!.output as { data: { revision: number } }).data.revision;
  expect(next, name).not.toBe(revision);
  revision = next;
  expect((await local("read", file, "--full"))?.output, name).toMatchObject({ ok: true, data: { file: { revision } } });
  used.add(name);
  return read();
}

beforeEach(async () => {
  vi.stubEnv("SIGMA_AGENT_TOKEN", undefined);
  vi.stubEnv("SIGMA_COLLABORATION_URL", "invalid");
  directory = await mkdtemp(path.join(os.tmpdir(), "sigma-writes-"));
  file = path.join(directory, "教材.sigma");
  const result = await local("create", file);
  revision = (result!.output as { data: { file: { revision: number } } }).data.file.revision;
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it("warns on reading unknown figures and refuses edits even with --allow-loss", async () => {
  const raw = JSON.stringify(futureFigureDocument());
  await writeFile(file, raw);
  const opened = (await local("read", file, "--full"))!.output;
  expect.soft(opened).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining("図")] } });
  vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue({
    pageCount: 1, pageWidthMm: 210, pageHeightMm: 297, inspection: { issues: [], blocks: [], shapes: [] },
  });
  for (const args of [["check", file], ["pdf", file, path.join(directory, "out.pdf")], ["preview", file, "--png-dir", directory]]) {
    expect((await local(...args))?.output).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining("図")] } });
    expect(await readFile(file, "utf8")).toBe(raw);
  }
  const expectedRevision = (opened as { data?: { file?: { revision: number } } }).data?.file?.revision ?? revision;
  const input = { expectedRevision, targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown: "書き込み" } };
  for (const args of [["call", file, "insert_content", "--input", JSON.stringify(input)], ["fit", file, "--revision", String(expectedRevision)]]) {
    expect.soft((await local(...args, "--allow-loss"))?.output).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FIGURES" } });
    expect(await readFile(file, "utf8")).toBe(raw);
  }
});

const insert = () => write("insert_content", { targetId: "END_OF_DOCUMENT", content: { format: "markdown", markdown: "追記" } });

it.skipIf(process.platform !== "darwin")("keeps Finder attributes, ACL and owner on replacement", async () => {
  execFileSync("xattr", ["-w", "org.example.review", "persist", file]);
  execFileSync("chmod", ["+a", os.userInfo().username + " allow readattr", file]);
  const acl = () => execFileSync("ls", ["-le", file], { encoding: "utf8" }).split("\n").slice(1);
  const before = acl();
  const { uid, gid, mode } = await stat(file);
  await insert();
  expect.soft(acl()).toEqual(before);
  expect(await stat(file)).toMatchObject({ uid, gid, mode });
  expect(execFileSync("xattr", ["-p", "org.example.review", file], { encoding: "utf8" }).trim()).toBe("persist");
});

it.each(["move", "delete"])("saves organize_blocks %s", async action => {
  const { content: [first, second] } = await insert();
  const edit = { action, blockIds: [second.id], ...(action === "move" ? { targetId: first.id, position: "before" } : {}) };
  const { content } = await write("organize_blocks", { edit });
  expect(content.map((block: { id: string }) => block.id)).toEqual(action === "move" ? [second.id, first.id] : [first.id]);
});

it("saves organize_blocks unwrap_box without changing ordered child ids, math, or formatting", async () => {
  const id = (await read()).content[0].id;
  const added = await write("insert_content", { targetId: id, content: { format: "blocks", blocks: [{
    id: "frame", type: "boxBlock", styleId: "fancybox", title: [{ type: "text", text: "Idea" }],
    blocks: [{ id: "steps", type: "list", listType: "ordered", markerStyle: "circled", start: 2, items: [
      { id: "step", type: "listItem", children: [{ type: "mathInline", id: "eq", display: "inline", tex: "x+1", fontSize: 17 }] },
    ] }, { id: "explanation", type: "paragraph", children: [{ type: "text", text: "keep", marks: ["bold"] }] }],
  }] } });
  const before = added.content.find((block: { type: string }) => block.type === "boxBlock");
  expect((await local("actions", file, before.id))?.output).toMatchObject({ ok: true, data: {
    full: expect.arrayContaining([{ kind: "item", id: "unwrap", disabled: false }]), quick: [],
  } });
  const result = await write("organize_blocks", { edit: { action: "unwrap_box", boxId: before.id } });
  expect(result.content).toEqual([added.content[0], { type: "paragraph", id: before.id, children: before.title }, ...before.blocks]);
  expect((await local("call", file, "organize_blocks", "--input", JSON.stringify({
    expectedRevision: revision, edit: { action: "unwrap_box", boxId: before.id },
  }), "--yes"))?.output).toMatchObject({ ok: false });
  expect(await read()).toEqual(result);
});

it("refuses patches under merged headers even when a placeholder exists, but updates their origins", async () => {
  const targetId = (await read()).content[0].id;
  const inserted = await write("insert_table", {
    targetId, kind: "plain",
    cells: [[{ text: "組", rowSpan: 2 }, { text: "課題提出", colSpan: 2 }, null], [null, "あり", "なし"], ["A", 12, 8], ["B", 6, 14]],
  });
  const shape = inserted.pageLayout.overlay.overlaySnapshot.shapes[0];
  const table = shape.props.table;
  // Real CLI tables keep a physical cell for each coordinate, including the two hidden by spans.
  expect(table.cells).toHaveLength(12);
  const before = await readFile(file);
  for (const [row, col, origin] of [[0, 2, "row:0, col:1"], [1, 0, "row:0, col:0"]] as const) {
    const input = JSON.stringify({ expectedRevision: revision, shapeId: shape.id, cellPatches: [
      { row: 2, col: 1, content: 13 }, { row, col, content: "後期課題" },
    ] });
    for (const flag of ["--dry-run", "--yes"]) {
      const result = await local("call", file, "update_table", "--input", input, flag);
      expect(result?.output).toMatchObject({ ok: false, error: { code: "INVALID_INPUT", message: expect.stringContaining(origin) } });
      expect(await readFile(file)).toEqual(before);
    }
  }
  const saved = await write("update_table", { shapeId: shape.id, cellPatches: [
    { row: 0, col: 1, content: "前期課題" }, { row: 0, col: 0, content: "学級" },
  ] });
  const next = saved.pageLayout.overlay.overlaySnapshot.shapes[0];
  expect(next.anchor).toEqual(shape.anchor);
  expect(next.props.table.cells[0]).toMatchObject({ id: table.cells[0].id, rowSpan: 2, content: [{ children: [{ text: "学級" }] }] });
  expect(next.props.table.cells[1]).toMatchObject({ id: table.cells[1].id, colSpan: 2, content: [{ children: [{ text: "前期課題" }] }] });
  expect(next.props.table.cells.slice(2)).toEqual(table.cells.slice(2));
});

it("publishes and edits running text without replacing IDs, body, columns or the other region", async () => {
  const schema = (await local("tools", "update_page_layout"))!.output;
  expect(schema).toMatchObject({ tool: { inputSchema: { properties: {
    header: { properties: { text: { type: "string" }, showOnFirstPage: { type: "boolean" } } },
    footer: { properties: { align: { enum: ["left", "center", "right"] } } },
    pageNumberStart: { type: "integer", minimum: 0, maximum: 9999 },
  } } } });
  const original = await write("update_column_layout", { scope: "document", columnCount: 2 });
  const first = await write("update_page_layout", {
    preset: "B5", pageNumberStart: 0,
    header: { enabled: true, text: "数学III　{title}", align: "right", showOnFirstPage: false, heightMm: 9, offsetMm: 4.5 },
    footer: { enabled: true, text: "{page}/{total}", showOnFirstPage: false },
  });
  const { header, footer } = first.pageLayout;
  expect(first.pageLayout).toMatchObject({
    preset: "B5", pageNumberStart: 0, flow: original.pageLayout.flow, marginsMm: original.pageLayout.marginsMm,
    header: { enabled: true, showOnFirstPage: false, heightMm: 9, offsetMm: 4.5,
      blocks: [{ id: original.pageLayout.header.blocks[0].id, align: "right", children: [{ text: "数学III　{title}" }] }] },
    footer: { enabled: true, showOnFirstPage: false,
      blocks: [{ id: original.pageLayout.footer.blocks[0].id, align: "center", children: [{ text: "{page}/{total}" }] }] },
  });
  const hidden = await write("update_page_layout", { header: { enabled: false } });
  expect(hidden.pageLayout.header).toEqual({ ...header, enabled: false });
  const cleared = await write("update_page_layout", { header: { text: "" }, pageNumberStart: 1 });
  expect(cleared.pageLayout.header.blocks).toEqual([{ ...header.blocks[0], children: [{ ...header.blocks[0].children[0], text: "" }] }]);
  expect(cleared.pageLayout.pageNumberStart).toBeUndefined();
  expect(cleared.pageLayout.footer).toEqual(footer);
  expect(cleared.content).toEqual(original.content);
});

it("creates a paragraph for an empty header without reusing an existing ID", async () => {
  const original = await read();
  original.pageLayout.header.blocks = [];
  original.content[0].id = "page_header_running_body";
  await writeFile(file, JSON.stringify(original));
  const opened = await local("read", file, "--full");
  revision = (opened!.output as { data: { file: { revision: number } } }).data.file.revision;
  const first = await write("update_page_layout", { header: { enabled: true, text: "演習" } });
  const [{ id }] = first.pageLayout.header.blocks;
  expect(id).not.toBe(original.content[0].id);
  const second = await write("update_page_layout", { header: { text: "補習" } });
  expect(second.pageLayout.header.blocks).toEqual([{ type: "paragraph", id, children: [{ type: "text", text: "補習" }] }]);
});

it("refuses oversized running regions without hiding earlier settings", async () => {
  const initial = await readFile(file);
  for (const [patch, message] of [
    [{ footer: { enabled: true, offsetMm: 5, heightMm: 15 } }, "marginsMm.bottom"],
    [{ header: { enabled: true, heightMm: 14 } }, "marginsMm.top"],
  ] as const) {
    const args = ["call", file, "update_page_layout", "--input", JSON.stringify({ expectedRevision: revision, ...patch })];
    for (const flag of ["--dry-run", "--yes"]) {
      const result = await local(...args, flag);
      expect(result?.output).toMatchObject({ ok: false, error: { message: expect.stringContaining(message) } });
      expect(await readFile(file)).toEqual(initial);
    }
  }
  const saved = await write("update_page_layout", { marginsMm: { top: 19 }, header: { enabled: true, heightMm: 14 } });
  expect(saved.pageLayout.marginsMm.top).toBe(19);
});

it("edits text, problems and layouts", async () => {
  const blockId = (await read()).content[0].id;
  await write("edit_text", { edit: { action: "update", blockId, pagination: { break: true } } });
  await write("edit_problem", { edit: { action: "create", targetId: blockId, prompt: ["問"], solution: ["解"] } });
  await write("update_page_layout", { orientation: "landscape" });
  await write("update_column_layout", { scope: "document", columnCount: 2, columnGapMm: 6 });
});

it("edits a box inside a solution without moving its neighbors, anchors or teacher-only content", async () => {
  const { content: [, problem] } = await write("edit_problem", { edit: {
    action: "create", targetId: "END_OF_DOCUMENT", prompt: ["問"], solution: ["前", "後"], hints: ["方針"], answerText: "正答",
  } });
  const [first, last] = problem.solution;
  await write("insert_table", { targetId: first.id, kind: "plain", cells: [["a", "b"]] });
  const anchored = await write("insert_graph", { targetId: last.id, curves: [{ id: "c_1", expr: "x" }] });
  const overlay = anchored.pageLayout.overlay.overlaySnapshot;
  expect(overlay.shapes).toEqual(expect.arrayContaining([first.id, last.id].map(blockId =>
    expect.objectContaining({ anchor: expect.objectContaining({ blockId }) }))));
  const update = (box: object) => write("edit_problem", { edit: {
    action: "update", targetId: problem.id, solution: [first, box, last],
  } });
  const inserted = await update({ type: "boxBlock", styleId: "itembox", title: "要点", blocks: ["途中"] });
  const box = inserted.content[1].solution[1];
  expect(box).toMatchObject({ type: "boxBlock", styleId: "itembox", title: [{ text: "要点" }], blocks: [{ children: [{ text: "途中" }] }] });
  const updated = await update({ ...box, blocks: [{ id: box.blocks[0].id, type: "paragraph", text: "解説専用 $x+1$" }] });
  expect(updated.content).toEqual([anchored.content[0], { ...problem, solution: [first, {
    ...box, blocks: [{ ...box.blocks[0], children: [
      expect.objectContaining({ type: "text", text: "解説専用 " }),
      expect.objectContaining({ type: "mathInline", tex: "x+1" }),
    ] }],
  }, last] }, ...anchored.content.slice(2)]);
  expect(updated.pageLayout.overlay.overlaySnapshot).toEqual(overlay);
  const student = getPrintableDocument(updated, "student");
  expect(JSON.stringify(student.content)).not.toMatch(/要点|解説専用|正答/);
  expect(student.pageLayout?.overlay?.overlaySnapshot?.shapes ?? []).toHaveLength(0);
  for (const profile of ["teacher", "answerBook"] as const) {
    const printed = JSON.stringify(getPrintableDocument(updated, profile).content);
    expect(printed).toContain("要点");
    expect(printed).toContain("解説専用");
  }
});

it("allows solution boxes on creation but refuses them in the other problem areas", async () => {
  const box = { type: "boxBlock", styleId: "itembox", title: "結論", blocks: ["答"] };
  const edit = { action: "create", targetId: "END_OF_DOCUMENT", prompt: ["問"], solution: [box] };
  for (const area of ["lead", "prompt", "hints"]) {
    const args = { expectedRevision: revision, edit: { ...edit, [area]: [box] } };
    expect((await local("call", file, "edit_problem", "--input", JSON.stringify(args), "--dry-run"))?.output)
      .toMatchObject({ ok: false, error: { message: expect.stringContaining("boxBlock") } });
  }
  const { content } = await write("edit_problem", { edit });
  expect(content[1].solution).toMatchObject([{ type: "boxBlock", title: [{ text: "結論" }] }]);
});

it("says what formatting went with the text", async () => {
  const { content } = await write("insert_content", { targetId: "END_OF_DOCUMENT", content: { format: "blocks", blocks: [{ type: "paragraph", runs: ["この", { type: "text", text: "鉄則", marks: ["bold"] }, "を使う。"] }] } });
  const edit = { action: "update", blockId: content.at(-1).id, text: "使う。" };
  const result = await local("call", file, "edit_text", "--input", JSON.stringify({ expectedRevision: revision, edit }), "--yes");
  expect(result?.output).toMatchObject({ ok: true, message: expect.stringContaining("消えた書式:") });
  expect((result?.output as { message?: string })?.message).toContain("太字");
  expect((result?.output as { message?: string })?.message).toContain("「鉄則」");
  expect((await read()).content.at(-1).children).toEqual([expect.objectContaining({ type: "text", text: "使う。" })]);
});

it("patches a variation table in place without losing unsent intervals or the solution anchor", async () => {
  const doc = await write("edit_problem", { edit: { action: "create", targetId: "END_OF_DOCUMENT", prompt: "最大・最小を求めよ。", solution: ["増減は次のとおり。"] } });
  const targetId = doc.content.find((block: { type: string }) => block.type === "problem").solution[0].id;
  const inserted = await write("insert_table", {
    targetId, kind: "variation", leftEndpoint: "-2", rightEndpoint: "2", endpointValues: ["-2", "2"],
    criticalPoints: ["-1", "1"], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"], criticalValues: ["2", "-2"],
  });
  const shape = inserted.pageLayout.overlay.overlaySnapshot.shapes[0];
  const table = shape.props.table;
  expect(table.cells).toHaveLength(24);
  const label = { shapeId: shape.id, functionLabel: "x^3-3x" };
  const dry = await local("call", file, "update_table", "--input", JSON.stringify({ expectedRevision: revision, ...label }), "--dry-run");
  const editedCells = [...table.cells];
  editedCells[16] = { ...editedCells[16], content: [{ type: "paragraph", children: [{ type: "mathInline", tex: label.functionLabel }] }] };
  const expected = { ...table, cells: editedCells };
  expect(dry?.output).toMatchObject({ ok: true, data: { draft: { mutationOperations: [
    { operation: "updateOverlayShape", shapeId: shape.id, patch: { props: { table: expected } } },
  ] } } });
  const saved = await write("update_table", label);
  const updated = saved.pageLayout.overlay.overlaySnapshot.shapes[0];
  expect(updated).toMatchObject({ ...shape, props: { ...shape.props, table: expected } });
  const patch = {
    shapeId: shape.id, kind: "variation", leftEndpoint: "-3", endpointValues: [-18, 2], defaultCellStyle: { paddingX: 3 },
    criticalValues: [2, -2], intervalSigns: ["+", "-", "+"], trends: ["up", "down", "up"],
  };
  const next = (await write("update_table", patch)).pageLayout.overlay.overlaySnapshot.shapes[0];
  expect(next.anchor).toEqual(shape.anchor);
  const final = next.props.table;
  expect(final).toMatchObject({ kind: "variation", columns: table.columns, rows: table.rows, defaultCellStyle: { paddingX: 3 } });
  expect(final.cells.map((cell: { id: string }) => cell.id)).toEqual(table.cells.map((cell: { id: string }) => cell.id));
  expect(final.cells.map((cell: { content: { children: { tex: string }[] }[] }) => cell.content[0]!.children[0]?.tex ?? "")).toEqual([
    "x", "-3", "", "-1", "", "1", "", "2",
    "f'(x)", "", "+", "0", "-", "0", "+", "",
    "x^3-3x", "-18", "\\nearrow", "2", "\\searrow", "-2", "\\nearrow", "2",
  ]);
});

it("refuses ambiguous variation table patches without committing a changed revision", async () => {
  const targetId = (await read()).content[0].id;
  const inserted = await write("insert_table", { targetId, kind: "variation", criticalPoints: ["0"], intervalSigns: ["-", "+"], criticalValues: ["-1"] });
  const shapeId = inserted.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  const initial = await readFile(file);
  for (const patch of [
    { intervalSigns: ["+"] }, { trends: ["down"] }, { criticalValues: [0, 1] }, { endpointValues: [2] },
    { functionLabel: "g(x)", columns: [{}] }, { cells: [["a"]], leftEndpoint: 0 }, { kind: "plain", rightEndpoint: 2 },
  ]) {
    const input = JSON.stringify({ expectedRevision: revision, shapeId, ...patch });
    for (const flag of ["--dry-run", "--yes"]) {
      expect((await local("call", file, "update_table", "--input", input, flag))?.output, input).toMatchObject({ ok: false });
      expect(await readFile(file)).toEqual(initial);
    }
  }
  const replaced = await write("update_table", { shapeId, kind: "variation", criticalPoints: [], intervalSigns: ["+"], trends: ["up"] });
  expect(replaced.pageLayout.overlay.overlaySnapshot.shapes[0].props.table.cells).toHaveLength(12);
});

it("deletes a shape", async () => {
  const targetId = (await read()).content[0].id;
  const inserted = await write("insert_shape", { targetId, kind: "text", text: "注記", x: 100, y: 100 });
  const id = inserted.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  const doc = await write("delete_shapes", { shapeIds: [id] });
  expect(doc.pageLayout.overlay.overlaySnapshot.shapes).toHaveLength(0);
});

it.each(["prompt", "solution"] as const)("keeps a %s formula paragraph and its figure anchored after an unrelated edit", async area => {
  const caption = { type: "paragraph", runs: ["直線 ", { type: "math", tex: "y=2x+1" }, " は右上がりである。"], spaceAfterPx: 180 };
  const created = await write("edit_problem", { edit: {
    action: "create", targetId: "END_OF_DOCUMENT", prompt: ["傾きを求めよ。"], [area]: [caption],
  } });
  const problem = created.content[1];
  const original = problem[area][0];
  const targetId = original.id;
  const withFigure = area === "prompt"
    ? await write("insert_table", { targetId, cells: [["x", 0], ["y", 1]] })
    : await write("insert_graph", { targetId, curves: [{ id: "line", expr: "2*x+1" }] });
  const figure = withFigure.pageLayout.overlay.overlaySnapshot.shapes[0];
  expect(figure.anchor).toMatchObject({ type: "block", blockId: targetId });
  const update = { action: "update", targetId: problem.id };
  const saved = await write("edit_problem", { edit: { ...update, [area]: [caption, "別の段落。"] } });
  expect(saved.content[1][area][0]).toEqual(original);
  expect(saved.pageLayout.overlay.overlaySnapshot.shapes[0]).toEqual(figure);

  // Reordering the paragraph preserves the same anchor; deleting it cannot silently strand the figure.
  const moved = await write("edit_problem", { edit: { ...update, [area]: ["別の段落。", caption] } });
  expect(moved.content[1][area][1]).toEqual(original);
  const before = await readFile(file);
  const input = JSON.stringify({ expectedRevision: revision, edit: { ...update, [area]: ["別の段落。"] } });
  for (const flag of ["--dry-run", "--yes"]) {
    const failed = await local("call", file, "edit_problem", "--input", input, flag);
    expect(failed).toMatchObject({ exitCode: 1, output: { ok: false, error: { message: expect.stringContaining(figure.id) } } });
    expect(await readFile(file)).toEqual(before);
  }
  expect((await local("read", file, "--full"))?.output).toMatchObject({ data: { file: { revision } } });
}, 30000);

it("updates and aligns shapes", async () => {
  const targetId = (await read()).content[0].id;
  for (const x of [100, 200]) await write("insert_shape", { targetId, kind: "text", text: "注記", x, y: 100 });
  const [a, b] = (await read()).pageLayout.overlay.overlaySnapshot.shapes;
  await write("update_shape", { shapeId: a.id, color: "#ff0000" });
  await write("align_shapes", { shapeIds: [a.id, b.id], mode: "left" });
});

it("patches cell styles without erasing merged headings or math, and merges styles with explicit replacements", async () => {
  const inserted = await write("insert_table", {
    targetId: (await read()).content[0].id, kind: "plain",
    cells: [[{ text: "課題提出", colSpan: 2, style: { align: "left", paddingX: 3 } }, null], [{ tex: "12" }, "なし"]],
  });
  const shape = inserted.pageLayout.overlay.overlaySnapshot.shapes[0];
  const table = shape.props.table;
  const style = { backgroundColor: "#f3f3f3", fontWeight: "bold" };
  const patches = { shapeId: shape.id, cellPatches: [
    { row: 0, col: 0, content: { style } },
    { row: 1, col: 0, content: { style: { fontSize: 16 } } },
  ] };
  const dry = await local("call", file, "update_table", "--input", JSON.stringify({ expectedRevision: revision, ...patches }), "--dry-run");
  const expected = structuredClone(table);
  expected.cells[0].style = { ...expected.cells[0].style, ...style };
  expected.cells[2].style = { fontSize: 16 };
  expect(dry?.output).toMatchObject({ ok: true, data: { draft: { mutationOperations: [{ patch: { props: { table: expected } } }] } } });
  const saved = await write("update_table", patches);
  expect(saved.pageLayout.overlay.overlaySnapshot.shapes[0].props.table).toEqual(expected);

  const replaced = await write("update_table", { shapeId: shape.id, cellPatches: [
    { row: 0, col: 0, content: { text: "前期課題", style: { fontWeight: "normal" } } },
    { row: 1, col: 0, content: { tex: "13", style: { color: "#112233" } } },
  ] });
  const cells = replaced.pageLayout.overlay.overlaySnapshot.shapes[0].props.table.cells;
  expect(cells[0]).toMatchObject({
    id: table.cells[0].id, colSpan: 2, style: { ...expected.cells[0].style, fontWeight: "normal" },
    content: [{ children: [{ text: "前期課題" }] }],
  });
  expect(cells[2]).toMatchObject({ style: { fontSize: 16, color: "#112233" }, content: [{ children: [{ tex: "13" }] }] });
  const cleared = await write("update_table", { shapeId: shape.id, cellPatches: [
    { row: 0, col: 0, content: null }, { row: 1, col: 0, content: "" },
  ] });
  const after = cleared.pageLayout.overlay.overlaySnapshot.shapes[0].props.table.cells;
  expect(after[0].content[0].children).toEqual([]);
  expect(after[2].content[0].children).toEqual([{ type: "text", text: "" }]);
  expect(after[0].style).toEqual(cells[0].style);
});

it("does not treat an empty cell object as a request to clear the text", async () => {
  const inserted = await write("insert_table", { targetId: (await read()).content[0].id, cells: [["課題提出"]] });
  const shapeId = inserted.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  const before = await readFile(file);
  for (const content of [{}, { style: {} }, { colSpan: 1 }]) {
    const input = JSON.stringify({ expectedRevision: revision, shapeId, cellPatches: [{ row: 0, col: 0, content }] });
    expect((await local("call", file, "update_table", "--input", input, "--yes"))?.output)
      .toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await readFile(file)).toEqual(before);
  }
});

it("puts two independent problems between full-width blocks and keeps them editable by ID", async () => {
  const titleId = (await read()).content[0].id;
  const start = await write("edit_text", { edit: { action: "update", blockId: titleId, text: "演習" } });
  const add = (question: string) => write("edit_problem", { edit: {
    action: "create", targetId: "END_OF_DOCUMENT", prompt: [question], solution: ["元の解説"], hints: ["方針"], answerText: "答",
  } });
  await add("問甲");
  const pair = await add("問乙");
  const [left, right] = pair.content.filter((block: { type: string }) => block.type === "problem");
  const end = await write("edit_text", { edit: { action: "update", blockId: pair.content.at(-1).id, text: "振り返り" } });
  const columns = await write("update_column_layout", {
    scope: "blocks", blockIds: [left.id, right.id], columnCount: 2, columnGapMm: 8,
  });
  const [title, section, after] = columns.content;
  expect(title).toEqual(start.content[0]);
  expect(after).toEqual(end.content.at(-1));
  expect(section).toMatchObject({
    type: "layoutSection", layout: { columnCount: 2, columnGapMm: 8 },
    children: [{ blocks: expect.arrayContaining([left]) }, { blocks: expect.arrayContaining([right]) }],
  });
  expect(section.layout.columnStartIds).toEqual(section.children.map((child: { id: string }) => child.id));
  const changed = await write("edit_problem", { edit: {
    action: "update", targetId: right.id, solution: [{ id: right.solution[0].id, type: "paragraph", text: "別解" }],
  } });
  const [a, b] = changed.content[1].children;
  expect(a.blocks[0]).toEqual(left);
  expect(b.blocks[0]).toEqual({ ...right, solution: [{ ...right.solution[0], children: [{ type: "text", text: "別解" }] }] });
  const unwrapped = await write("update_column_layout", { scope: "section", sectionId: section.id, unwrap: true });
  expect(unwrapped.content).toEqual(end.content.map((block: { id: string }) => block.id === right.id ? b.blocks[0] : block));
});

it("updates a table and graph", async () => {
  const targetId = (await read()).content[0].id;
  const table = await write("insert_table", { targetId, kind: "plain", cells: [["a", "b"], ["1", "2"]] });
  await write("update_table", { shapeId: table.pageLayout.overlay.overlaySnapshot.shapes[0].id, cellPatches: [{ row: 1, col: 1, content: "3" }] });
  const graph = await write("insert_graph", { targetId, curves: [{ id: "c_1", expr: "x" }] });
  const shapeId = graph.pageLayout.overlay.overlaySnapshot.shapes.find((shape: { type: string }) => shape.type === "graph2dShape").id;
  await write("update_graph", { shapeId, curves: [{ id: "c_1", expr: "x^2" }] });
});

it("saves water electrolysis as a group with two editable electrodes", async () => {
  const targetId = (await read()).content[0].id;
  const inserted = await write("insert_apparatus", { targetId, name: "electrolysis" });
  const shapes: OverlayShape[] = inserted.pageLayout.overlay.overlaySnapshot.shapes;
  const [setup] = shapes;
  expect(setup).toMatchObject({ type: "group", props: { name: "水の電気分解" } });
  const electrodes = shapes.filter(s => s.parentId === setup.id && s.type === "group" && s.props.name === "電極");
  expect(electrodes).toHaveLength(2);
  expect(electrodes[0].id).not.toBe(electrodes[1].id);
});

it("inserts a charged Lewis diagram and updates the same figure", async () => {
  const targetId = (await read()).content[0].id;
  const inserted = await write("insert_chemical_structure", { targetId, templateId: "ammoniumDots" });
  const [shape] = inserted.pageLayout.overlay.overlaySnapshot.shapes;
  expect(shape).toMatchObject({ type: "chemicalStructureShape", props: { spec: { brackets: [{ charge: 1 }] } } });
  const updated = await write("update_chemical_structure", { shapeId: shape.id, templateId: "hydroxideDots" });
  expect(updated.pageLayout.overlay.overlaySnapshot.shapes).toMatchObject([
    { id: shape.id, type: "chemicalStructureShape", props: { spec: { brackets: [{ charge: -1 }] } } },
  ]);
});

it("keeps populated tables intact across width/height-only updates, including the dry-run", async () => {
  const targetId = (await read()).content[0].id;
  const doc = await write("insert_table", {
    targetId, kind: "plain", w: 444, h: 142,
    cells: [
      [{ text: "人数", style: { fontWeight: "bold" } }, "運動する", "運動しない", "計"],
      ["読書する", 24, 16, 40],
      ["読書しない", 12, 28, 40],
      ["計", 36, 44, { tex: "80" }],
    ],
  });
  const shape = doc.pageLayout.overlay.overlaySnapshot.shapes[0];
  const table = shape.props.table;
  const columns = [129, 119, 129, 67].map(value => ({ width: { mode: "fixed", value } }));
  const defaultCellStyle = { fontSize: 14, paddingX: 4 };
  const input = { shapeId: shape.id, columns, defaultCellStyle };
  const expected = {
    ...table,
    columns: columns.map((column, index) => ({ ...table.columns[index], ...column })),
    defaultCellStyle: { ...table.defaultCellStyle, ...defaultCellStyle },
  };
  const dry = await local("call", file, "update_table", "--input", JSON.stringify({ expectedRevision: revision, ...input }), "--dry-run");
  expect(dry?.output).toMatchObject({ ok: true, data: { draft: { mutationOperations: [
    { operation: "updateOverlayShape", shapeId: shape.id, patch: { props: { table: expected } } },
  ] } } });
  const saved = await write("update_table", input);
  expect(saved.pageLayout.overlay.overlaySnapshot.shapes[0]).toEqual({ ...shape, props: { ...shape.props, table: expected } });
  const height = { mode: "fixed", value: 42 };
  const resized = await write("update_table", { shapeId: shape.id, rows: [{ id: table.rows[0].id, height }, {}, {}, {}] });
  expect(resized.pageLayout.overlay.overlaySnapshot.shapes[0].props.table).toEqual({
    ...expected, rows: [{ ...table.rows[0], height }, ...table.rows.slice(1)],
  });
});

it("refuses structural track edits without content and keeps the original revision", async () => {
  const targetId = (await read()).content[0].id;
  const doc = await write("insert_table", { targetId, cells: [["a", "b"], ["1", "2"]] });
  const shape = doc.pageLayout.overlay.overlaySnapshot.shapes[0];
  const initial = await readFile(file);
  for (const patch of [
    { columns: [{ width: { mode: "fixed", value: 90 } }] },
    { rows: [{}, {}, {}] },
    { columns: [{ id: shape.props.table.columns[1].id }, {}] },
    { rows: [{ id: "replacement" }, {}] },
  ]) {
    const input = JSON.stringify({ expectedRevision: revision, shapeId: shape.id, ...patch });
    expect((await local("call", file, "update_table", "--input", input, "--yes"))?.output).toMatchObject({ ok: false });
    expect(await readFile(file)).toEqual(initial);
  }
  const replaced = await write("update_table", { shapeId: shape.id, columns: [{}], cells: [["new"]] });
  expect(replaced.pageLayout.overlay.overlaySnapshot.shapes[0].props.table.cells).toHaveLength(1);
});

it("updates and converts an SVG", async () => {
  const targetId = (await read()).content[0].id;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 80"><rect x="5" y="5" width="30" height="20" fill="#ff0000"/></svg>';
  const doc = await write("insert_svg_image", { targetId, svg, w: 200 });
  const shapeId = doc.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  await write("update_svg_image", { shapeId, svg: svg.replace("#ff0000", "#0000ff") });
  await write("convert_svg_image", { shapeId });
});

it("embeds the still only on actual graph3d saves", async () => {
  const targetId = (await read()).content[0].id;
  const input = { targetId, preset: "sphereTetrahedron" };
  const dry = await local("call", file, "insert_graph3d", "--input", JSON.stringify({ expectedRevision: revision, ...input }), "--dry-run");
  expect(dry?.output).toMatchObject({ ok: true });
  expect(JSON.stringify(dry)).not.toContain("data:image/png");
  const doc = await write("insert_graph3d", input);
  const shapeId = doc.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  expect.soft(JSON.stringify(doc).includes("data:image/png")).toBe(true);
  const updated = await write("update_graph3d", { shapeId, camera: { position: { x: 5, y: 5, z: 5 } } });
  expect(JSON.stringify(updated).includes("data:image/png")).toBe(true);
}, 60000);

it("saves a graph3d of which a part shows nothing, and leaves the picture to the page that reports it", async () => {
  const bounds = { min: "-1", max: "1" };
  const result = await local("call", file, "insert_graph3d", "--input", JSON.stringify({
    expectedRevision: revision,
    targetId: (await read()).content[0].id,
    objects: [{ id: "none", name: "空の式", kind: "boundedSolid", inequalities: ["x^2+y^2+z^2 <= -1"], bounds: { x: bounds, y: bounds, z: bounds } }],
  }));
  expect(result?.output).toMatchObject({ ok: true, data: { warnings: [expect.stringContaining("空の式")] } });
  const doc = await read();
  expect(doc.pageLayout.overlay.overlaySnapshot.shapes).toHaveLength(1);
  expect(JSON.stringify(doc)).not.toContain("data:image/png");
}, 60000);

it("saves a graph3d that has several things no still can show, and names each of them", async () => {
  const bounds = { min: "-1", max: "1" };
  const solid = (name: string, inequalities: string[]) => ({
    id: name, name, kind: "boundedSolid", inequalities, resolution: 128, bounds: { x: bounds, y: bounds, z: bounds },
  });
  const result = await local("call", file, "insert_graph3d", "--input", JSON.stringify({
    expectedRevision: revision,
    targetId: (await read()).content[0].id,
    objects: [solid("球殻", ["x^2+y^2+z^2 >= 0.96", "x^2+y^2+z^2 <= 1", "z <= 0.4"]), solid("空の式", ["x^2+y^2+z^2 <= -1"])],
  }));
  expect(result?.output).toMatchObject({
    ok: true, data: { warnings: [expect.stringContaining("球殻"), expect.stringContaining("空の式")] },
  });
  const doc = await read();
  expect(doc.pageLayout.overlay.overlaySnapshot.shapes).toHaveLength(1);
  expect(JSON.stringify(doc)).not.toContain("data:image/png");
}, 60000);

it("takes the old still out of the file when an update brings no new one", async () => {
  const inserted = await write("insert_graph3d", { targetId: (await read()).content[0].id, preset: "sphereTetrahedron" });
  const shapeId = inserted.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  expect(JSON.stringify(inserted)).toContain("data:image/png");
  const bounds = { min: "-1", max: "1" };
  const updated = await write("update_graph3d", {
    shapeId, regions: [], annotations: [],
    objects: [{ id: "none", name: "空の式", kind: "boundedSolid", inequalities: ["x^2+y^2+z^2 <= -1"], bounds: { x: bounds, y: bounds, z: bounds } }],
  });
  const { shapes, assets } = updated.pageLayout.overlay.overlaySnapshot;
  expect(shapes[0].props.spec.objects).toHaveLength(1);
  expect(shapes[0].props).not.toHaveProperty("previewAssetId");
  expect(shapes[0].props).not.toHaveProperty("previewSourceHash");
  expect(assets).toEqual({});
}, 60000);

it("honors SIGTERM during Chromium cleanup after a graph3d PNG was returned", async () => {
  const before = new Set(process.listeners("SIGTERM"));
  const initial = await readFile(file);
  const render = graphPreview.renderGraph3DPreviewPng;
  vi.spyOn(graphPreview, "renderGraph3DPreviewPng").mockImplementation((deps, spec, size, fallback) =>
    render({ ...deps, loadResvg: async () => null }, spec, size, fallback));
  vi.spyOn(chromium, "findChromium").mockReturnValue("fake-chromium");
  const close = vi.fn(async () => {
    // Deliver to the CLI listener only, as in interruption.test.ts.
    process.listeners("SIGTERM").find(listener => !before.has(listener))!("SIGTERM");
  });
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
  vi.spyOn(chromium.Chromium, "launch").mockResolvedValue({
    send: async () => ({ targetId: "target", sessionId: "session", result: { value: png } }),
    close,
  } as unknown as chromium.Chromium);
  const result = await local("call", file, "insert_graph3d", "--input", JSON.stringify({
    expectedRevision: revision, targetId: (await read()).content[0].id, preset: "sphereTetrahedron",
  }));
  expect(close).toHaveBeenCalledOnce();
  expect.soft(result).toMatchObject({ output: { ok: false, error: { code: "INTERRUPTED" } } });
  expect.soft(interruptedExitCode()).toBe(143);
  expect((await readFile(file)).equals(initial)).toBe(true);
});

it("exercises every public write tool", async () => {
  const tools = (await local("tools"))!.output as { tools: { name: string }[] };
  expect(used).toEqual(new Set(tools.tools.map(tool => tool.name).filter(isWriteCapableMcpToolName)));
});

it("does not accept --title on shared reads", async () => {
  expect(await runSigma(["list", "--title", "題"])).toMatchObject({ output: { error: { code: "INVALID_INPUT" } } });
});
