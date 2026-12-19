import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OverlayTextShape, SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { computeUpdatedOverlayShapes } from "@/lib/ai/sigma-doc-edit-schema";
import { setValidationLocale } from "@/lib/ai/validation-locale";
import { planBatch } from "./batch-plan";
import { applyCliDraftToDocument, CliDraftFileSchema } from "./draft";
import type { SharedLibrary } from "./shared-library";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "sigma-exact-math-tests-")); });
afterEach(async () => { vi.useRealTimers(); await rm(root, { recursive: true, force: true }); });

const oldTex = "\\mathrm{R}";
const edit = { shapeId: "label", blockId: "line", mathInlineId: "radius", expectedTex: oldTex, tex: "R" };
const fileId = "fixture";
function fixture(tex = oldTex, locked = false) {
  const document = createBlankDocument("合成教材");
  const shape: OverlayTextShape = {
    id: "label", type: "text", x: 10, y: 20,
    anchor: { type: "shape", shapeId: "parent", dx: 2, dy: 7 },
    props: { w: 80, h: 35, size: "s", color: "black", blocks: [{
      id: "line", type: "paragraph", children: [
        { type: "text", text: "半径", marks: ["bold"] },
        { id: "radius", type: "mathInline", display: "inline", tex, color: "#113322", fontSize: 16 },
        { id: "siblingForm", type: "mathInline", display: "inline", tex: "r+1" },
        { type: "text", text: " 点", marks: ["bold"] },
        { id: "pointName", type: "mathInline", display: "inline", tex: oldTex },
      ],
    }] },
  };
  document.pageLayout!.overlay = { updatedAt: "2026-12-18T00:00:00Z", overlaySnapshot: {
    version: 1, assets: {}, shapes: [
      { id: "parent", type: "geo", x: 30, y: 20, locked, props: { w: 50, h: 30, geo: "rectangle", fill: "none", color: "#111111", labelColor: "#111111", dash: "solid", size: "m" } },
      shape,
    ],
  } };
  return parseSigmaDocument(document);
}
function library(document: SigmaDocument): SharedLibrary {
  return {
    run: async <T>(callback: () => Promise<T>): Promise<T> => callback(),
    node: async () => ({ capabilities: { editDocument: true } }),
    snapshot: async () => ({ document, revision: 8, epoch: 1, role: "editor" }),
  } as unknown as SharedLibrary;
}
function plan(doc: SigmaDocument, revision: number | undefined, args: Record<string, unknown>) {
  return planBatch(library(doc), { documents: [{ fileId, expectedRevision: revision,
    operations: [{ tool: "edit_overlay_math", input: args }],
  }] }, path.join(root, "plan"));
}

it("hashes the same exact result at different clocks and only changes the named TeX leaf", async () => {
  const before = fixture();
  const expected = structuredClone(before);
  const shape = expected.pageLayout!.overlay!.overlaySnapshot!.shapes[1];
  if (shape.type !== "text" || shape.props.blocks[0].type !== "paragraph" || shape.props.blocks[0].children[1].type !== "mathInline") {
    throw new Error("bad generated fixture");
  }
  shape.props.blocks[0].children[1].tex = "R";
  vi.setSystemTime(new Date("2026-12-18T01:00:00Z"));
  const result = await plan(before, 8, edit);
  expect(result.excluded).toEqual([]);
  const manifest = JSON.parse(await readFile(result.manifestFile, "utf8"));
  expect(manifest.documents).toHaveLength(1);
  const entry = manifest.documents[0];
  const wire = CliDraftFileSchema.parse(JSON.parse(await readFile(entry.draftFile, "utf8")));
  vi.setSystemTime(new Date("2026-12-18T02:00:00Z"));
  const after = applyCliDraftToDocument(before, wire.draft);
  expect({ ...after, updatedAt: expected.updatedAt }).toEqual(expected);
  expect(sigmaDocumentContentFingerprint(after)).toBe(entry.afterHash);
  expect(entry.changedIds).toEqual(["label"]);
});

it.each([
  [undefined, {}, "INVALID_INPUT"],
  [7, {}, "STALE_REVISION"],
  [8, { blockId: "wrong" }, "INVALID_OPERATION"],
  [8, { mathInlineId: "wrong" }, "INVALID_OPERATION"],
  [8, { expectedTex: "x" }, "STALE_OVERLAY_TEX"],
  [8, { tex: oldTex }, "NO_CHANGES"],
] as const)("rejects revision %s and inputs %j as %s without creating a write", async (rev, args, why) => {
  const answer = await plan(fixture(), rev, { ...edit, ...args });
  expect(answer.excluded).toEqual([expect.objectContaining({ reason: why })]);
  expect(JSON.parse(await readFile(answer.manifestFile, "utf8")).documents).toEqual([]);
});

it("rejects a locked ancestor or a different peer revision's TeX, but does not rewrite the desired value", async () => {
  const blocked = await plan(fixture(oldTex, true), 8, edit);
  expect(blocked.excluded).toEqual([expect.objectContaining({ reason: "INVALID_OPERATION" })]);
  const peer = await plan(fixture("x+1"), 8, edit);
  expect(peer.excluded).toEqual([expect.objectContaining({ reason: "STALE_OVERLAY_TEX" })]);
  const already = await plan(fixture("R"), 8, edit);
  expect(already.excluded).toEqual([expect.objectContaining({ reason: "NO_CHANGES" })]);
});

it("does not mix exact math with legacy overlay changes to the same document", async () => {
  const doc = fixture();
  const result = await planBatch(library(doc), {
    documents: [{
      fileId, expectedRevision: 8, operations: [
        { tool: "edit_overlay_math", input: edit },
        { tool: "draft_insert_shape", input: { kind: "text", tex: "R", targetId: doc.content[0].id, x: 10, y: 40 } },
      ],
    }],
  }, path.join(root, "mixed"));
  expect(result.excluded).toEqual([expect.objectContaining({ fileId, reason: "INVALID_INPUT" })]);
  expect(JSON.parse(await readFile(result.manifestFile, "utf8")).documents).toEqual([]);
});

it.each([
  ["ja", "保護された図形や親を特定できない図形の数式は更新できません。"],
  ["en", "Cannot update the equation in a protected shape or a shape whose parent could not be identified."],
] as const)("reports the protected-shape guard in %s without changing the draft", (locale, message) => {
  const document = fixture(oldTex, true);
  const original = structuredClone(document);
  const shapes = document.pageLayout!.overlay!.overlaySnapshot!.shapes;
  setValidationLocale(locale);
  try {
    const { shapeId, ...exactMath } = edit;
    expect(() => computeUpdatedOverlayShapes(shapes, {
      operation: "updateOverlayShape",
      summary: "Edit one label equation",
      shapeId,
      patch: {},
      exactMath,
    })).toThrow(message);
    expect(document).toEqual(original);
  } finally {
    setValidationLocale(null);
  }
});
