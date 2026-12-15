import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { futureFigureDocument } from "../tests/helpers/future-figure";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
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
  expect((await local(...args, "--dry-run"))?.output, name).toMatchObject({ ok: true, data: { draft: { plan: expect.arrayContaining([expect.any(String)]) } } });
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
  expect(cleared.pageLayout.header.blocks).toEqual([{ ...header.blocks[0], children: [{ type: "text", text: "" }] }]);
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

it("says what formatting went with the text", async () => {
  const { content } = await write("insert_content", { targetId: "END_OF_DOCUMENT", content: { format: "blocks", blocks: [{ type: "paragraph", runs: ["この", { type: "text", text: "鉄則", marks: ["bold"] }, "を使う。"] }] } });
  const edit = { action: "update", blockId: content.at(-1).id, text: "使う。" };
  const result = await local("call", file, "edit_text", "--input", JSON.stringify({ expectedRevision: revision, edit }), "--yes");
  expect(result?.output).toMatchObject({ ok: true, message: "教材を保存しました。 消えた書式: 太字の「鉄則」。" });
  expect((await read()).content.at(-1).children).toEqual([{ type: "text", text: "使う。" }]);
});

it("deletes a shape", async () => {
  const targetId = (await read()).content[0].id;
  const inserted = await write("insert_shape", { targetId, kind: "text", text: "注記", x: 100, y: 100 });
  const id = inserted.pageLayout.overlay.overlaySnapshot.shapes[0].id;
  const doc = await write("delete_shapes", { shapeIds: [id] });
  expect(doc.pageLayout.overlay.overlaySnapshot.shapes).toHaveLength(0);
});

it("updates and aligns shapes", async () => {
  const targetId = (await read()).content[0].id;
  for (const x of [100, 200]) await write("insert_shape", { targetId, kind: "text", text: "注記", x, y: 100 });
  const [a, b] = (await read()).pageLayout.overlay.overlaySnapshot.shapes;
  await write("update_shape", { shapeId: a.id, color: "#ff0000" });
  await write("align_shapes", { shapeIds: [a.id, b.id], mode: "left" });
});

it("updates a table and graph", async () => {
  const targetId = (await read()).content[0].id;
  const table = await write("insert_table", { targetId, kind: "plain", cells: [["a", "b"], ["1", "2"]] });
  await write("update_table", { shapeId: table.pageLayout.overlay.overlaySnapshot.shapes[0].id, cellPatches: [{ row: 1, col: 1, content: "3" }] });
  const graph = await write("insert_graph", { targetId, curves: [{ id: "c_1", expr: "x" }] });
  const shapeId = graph.pageLayout.overlay.overlaySnapshot.shapes.find((shape: { type: string }) => shape.type === "graph2dShape").id;
  await write("update_graph", { shapeId, curves: [{ id: "c_1", expr: "x^2" }] });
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
