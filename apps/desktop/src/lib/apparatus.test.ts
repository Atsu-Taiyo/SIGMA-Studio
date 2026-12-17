import { expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { isOverlayShape } from "@/features/document";
import { getShapeBounds, resizeBoxShape } from "@/features/drawing";
import { apparatusFixture as shape } from "../../tests/helpers/apparatus";
import { createBlankDocument } from "./blank-document";
import { cloneOverlayShapesForPaste, createOverlayClipboardPayload } from "./editor-clipboard";
import { classifyFigureIssues, hasUnknownFigures } from "./figure-compatibility";
import { parseSigmaDocument, recoverSigmaDocument } from "./sigma-doc-schema";

const spec = shape.props.spec;
function material(shapes: unknown[]) {
  return { ...createBlankDocument(), pageLayout: { preset: "A4", overlay: { overlaySnapshot: { version: 1, assets: {}, shapes } } } };
}

it("preserves unrecognized v1 fields through resizing, clipboard, save and shared projection", () => {
  const extended = { ...spec, future: 1, parts: spec.parts.map(p => ({ ...p, custom: "new" })) };
  const resized = resizeBoxShape({ ...shape, props: { ...shape.props, spec: extended } }, { x: 8, y: 9, w: 400, h: 320 });
  expect(getShapeBounds(resized)).toEqual({ x: 8, y: 9, w: 400, h: 320 });
  const [copy] = cloneOverlayShapesForPaste(createOverlayClipboardPayload([resized], {})).shapes;
  expect(copy.id).not.toBe(resized.id);
  const saved = parseSigmaDocument(JSON.parse(JSON.stringify(material([resized, copy]))));
  const shared = new SharedDocument();
  try {
    shared.initialize(JSON.parse(JSON.stringify(saved)), { sharedDocumentId: "apparatus", epoch: 1 });
    const reloaded = parseSigmaDocument(shared.project());
    const shapes = reloaded.pageLayout!.overlay!.overlaySnapshot!.shapes;
    expect(shapes).toEqual([resized, copy]);
    for (const s of shapes) expect(s.props).toMatchObject({ spec: extended });
  } finally { shared.destroy(); }
});

it("uses a distinct figure type, so a reader missing its registration protects the original", () => {
  expect(hasUnknownFigures(material([shape]))).toBe(false);
  // Model the old reader by giving the complete shape a discriminator unknown to this reader.
  const raw = material([{ ...shape, type: "unregisteredApparatusShape" }]);
  expect(hasUnknownFigures(raw)).toBe(true);
  const recovered = recoverSigmaDocument(raw);
  if (!recovered.ok) throw new Error(recovered.error);
  expect(classifyFigureIssues(recovered.issues)).toEqual({ readOnlyReason: "unsupported-figures", recoveryIssues: [] });
  expect(raw.pageLayout.overlay.overlaySnapshot.shapes[0]).toMatchObject({ props: shape.props });
});

it.each([
  { version: 2 }, { width: 0 }, { height: Infinity }, { parts: [] }, { parts: [...spec.parts, spec.parts[0]] },
  ...[{ kind: "bogus" }, { x: NaN }, { ticks: 100000 }, { holes: -1 }, { color: "url(#evil)" },
    { angle: Infinity }, { level: 101 }, { bubbles: 1.5 }, { pattern: "other" }, { labelOffset: {} }]
    .map(fields => ({ parts: [{ ...spec.parts[0], ...fields }], connections: [] })),
  ...[{ key: "tank" }, { via: [{ x: 1, y: Infinity }] }, { from: { part: "absent", u: .5, v: 0 } },
    { to: { part: "left", u: 2, v: 1 } }].map(fields => ({ connections: [{ ...spec.connections[0], ...fields }] })),
])("refuses invalid geometry and dangling endpoints %#", fields => {
  const invalid = { ...shape, props: { ...shape.props, spec: { ...spec, ...fields } } };
  expect(isOverlayShape(invalid)).toBe(false);
  expect(() => parseSigmaDocument(material([invalid]))).toThrow();
});
