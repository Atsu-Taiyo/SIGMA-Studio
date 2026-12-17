import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { type OverlayShape, type SigmaDocument } from "@/features/document";
import { getShapeBounds } from "@/features/drawing/shape-bounds";
import { createBlankDocument } from "@/lib/blank-document";
import { fitDocument } from "./local-layout";
import * as preview from "./pdf-export";
import { runSigma } from "./sigma";

const shapesOf = (doc: SigmaDocument) => doc.pageLayout!.overlay!.overlaySnapshot!.shapes;
const caption = { id: "caption", page: 1, left: 60, width: 320, textBottom: 90 };
const measured = (parts: OverlayShape[]) => ({
  pageCount: 1, pageWidthMm: 210, pageHeightMm: 297,
  inspection: { issues: [], blocks: [caption], shapes: parts.map(shape => {
    const { x, y, w } = getShapeBounds(shape);
    return { id: shape.id, page: 1, x: x + 18, y: y + 26, left: x + 18, right: x + w + 18, top: y + 26 };
  }) },
});

it("fits a converted SVG from its rendered members; saves the group and labels without changing their offsets", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "sigma-fit-group-"));
  const file = path.join(dir, "点.sigma");
  const read = async () => JSON.parse(await readFile(file, "utf8")) as SigmaDocument;
  const run = (...args: string[]) => runSigma(["local", args[0], file, ...args.slice(1)]);
  const revision = async () => ((
    await run("read", "--full"))!.output as { data: { file: { revision: number } } }
  ).data.file.revision;
  const edit = async (name: string, args: object) => {
    const input = { expectedRevision: await revision(), ...args };
    expect((await run("call", name, "--input", JSON.stringify(input)))?.output).toMatchObject({ ok: true });
  };
  try {
    const doc = createBlankDocument("三角形");
    doc.content = [{ type: "paragraph", id: "caption", children: [{ type: "text", text: "図の点を答えよ。" }], spaceAfterPx: 150 }];
    await writeFile(file, JSON.stringify(doc));
    await edit("insert_svg_image", { targetId: "caption", w: 160, svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><polygon points="20,80 140,80 80,25" fill="none" stroke="#111111" stroke-width="2"/><text x="75" y="18" font-size="14">A</text></svg>' });
    const id = shapesOf(await read())[0].id;
    await edit("convert_svg_image", { shapeId: id });
    const converted = await read();
    const [group, a, b] = shapesOf(converted);
    expect(group).toMatchObject({ type: "group", id, anchor: { type: "block", blockId: caption.id } });
    expect([a.parentId, b.parentId]).toEqual([id, id]);
    // A note on the group must follow its newly measured origin, not the stale document cache.
    const note: OverlayShape = { id: "note", type: "text", x: group.x + 8, y: group.y + 10,
      anchor: { type: "shape", shapeId: id, dx: 8, dy: 10 },
      props: { w: 20, h: 18, size: "s", color: "black",
        blocks: [{ type: "paragraph", id: "np", children: [{ type: "text", text: "左" }] }] } };
    shapesOf(converted).push(note);
    await writeFile(file, JSON.stringify(converted));
    const mock = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue(measured([a, b, note]));
    const rev = await revision();
    expect((await run("fit", "--revision", String(rev)))?.output).toMatchObject({ ok: true, data: { changed: true } });
    const saved = await read();
    const after = shapesOf(saved);
    for (const [i, original] of [group, a, b, note].entries()) {
      expect(after[i].x).toBeCloseTo(original.x + 18);
      expect(after[i].y).toBeCloseTo(original.y + 26);
      expect(after[i]).toEqual({ ...original, x: after[i].x, y: after[i].y });
    }
    const current = await revision();
    expect(current).not.toBe(rev);
    const bytes = await readFile(file);
    expect((await run("fit", "--revision", String(current)))?.output).toMatchObject({ ok: true, data: { changed: false } });
    expect(await readFile(file)).toEqual(bytes);

    // Neither the group nor a real member may paper over missing measurements.
    for (const inspection of [measured([]), measured([a]), measured([b]), { ...measured([a, b]), inspection: { ...measured([a, b]).inspection, blocks: [] } }]) {
      mock.mockResolvedValueOnce(inspection);
      await expect(run("fit", "--revision", String(current))).rejects.toMatchObject({ code: "TARGET_REQUIRED" });
      expect(await readFile(file)).toEqual(bytes);
    }
  } finally {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

it("derives nested groups from leaves and continues fitting other reserved figures", async () => {
  const doc = createBlankDocument("図の組");
  doc.content = [{ type: "paragraph", id: "caption", children: [{ type: "text", text: "図" }], spaceAfterPx: 200 }];
  const anchor = { type: "block" as const, blockId: "caption", dx: 0, dy: 24 };
  const item = (id: string, x: number, parentId: string): OverlayShape => ({
    id, type: "geo", parentId, x, y: 50, anchor: { ...anchor, dx: x },
    props: { geo: "rectangle", w: 12, h: 12, size: "s", color: "black", fill: "none", labelColor: "black", dash: "solid" },
  });
  const a = item("a", 50, "nested"), b = item("b", 70, "nested"), c = item("c", 110, "outer");
  const image: OverlayShape = { id: "separate", type: "image", x: 80, y: 50, anchor, props: { w: 120, h: 30, assetId: "ref" } };
  doc.pageLayout!.overlay = { overlaySnapshot: { version: 1, assets: {}, shapes: [
    { id: "outer", type: "group", x: 50, y: 50, anchor, props: { w: 72, h: 12 } },
    { id: "nested", type: "group", parentId: "outer", x: 50, y: 50, anchor, props: { w: 32, h: 12 } },
    a, b, c, image,
  ] } };
  const mock = vi.spyOn(preview, "renderDocumentPreview").mockResolvedValue(measured([a, b, c, image]));
  try {
    const result = shapesOf(await fitDocument(doc));
    expect(result[0]).toMatchObject({ id: "outer", x: 68, y: 76, props: { w: 72, h: 12 } });
    expect(result[1]).toMatchObject({ id: "nested", x: 68, y: 76, props: { w: 32, h: 12 } });
    expect(result.at(-1)).toMatchObject({ id: "separate", x: 98, y: 98, anchor: { dy: 46 } });
  } finally {
    mock.mockRestore();
  }
});
