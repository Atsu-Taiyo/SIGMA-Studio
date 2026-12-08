import { describe, expect, it } from "vitest";
import { mergeOverlaySnapshot } from "./overlay-merge";
import type { OverlayAsset, OverlayGeoShape, OverlayShape, OverlaySnapshot } from "../overlay-model";

function rectangle(id: string, x = 0, color = "black"): OverlayGeoShape {
  return {
    id, type: "geo", x, y: 20,
    props: { w: 100, h: 60, geo: "rectangle", fill: "none", color, labelColor: "black", dash: "solid", size: "m" },
  };
}
const snapshot = (shapes: OverlayShape[], assets: Record<string, OverlayAsset> = {}): OverlaySnapshot => ({ version: 1, shapes, assets });
const ids = (value: OverlaySnapshot) => value.shapes.map((shape) => shape.id);
const image = (id: string): OverlayAsset => ({ id, type: "image", props: { w: 10, h: 10, name: `${id}.png`, isAnimated: false, mimeType: "image/png", src: "sigma-doc-storage://x", fileSize: 1 } } as OverlayAsset);

describe("mergeOverlaySnapshot", () => {
  const base = snapshot([rectangle("a", 0), rectangle("b", 200)]);

  it("writes the layer's own copy as it is when nothing else changed the document", () => {
    const local = snapshot([rectangle("a", 10), rectangle("b", 200)]);
    expect(mergeOverlaySnapshot(base, local, base)).toBe(local);
    expect(mergeOverlaySnapshot(base, local, structuredClone(base))).toBe(local);
    expect(mergeOverlaySnapshot(base, local, undefined)).toBe(local);
  });

  it("keeps what another writer added or moved while the layer held an older copy", () => {
    // This layer moves `a`; meanwhile someone else moved `b` and added `c`.
    const local = snapshot([rectangle("a", 10), rectangle("b", 200)]);
    const current = snapshot([rectangle("a", 0), rectangle("b", 300), rectangle("c", 500)]);
    const merged = mergeOverlaySnapshot(base, local, current);
    expect(ids(merged)).toEqual(["a", "b", "c"]);
    expect(merged.shapes.map((shape) => shape.x)).toEqual([10, 300, 500]);
  });

  it("applies what the layer added, changed and deleted", () => {
    const local = snapshot([rectangle("a", 10), rectangle("d", 50)]);
    const current = snapshot([rectangle("a", 0), rectangle("b", 200), rectangle("c", 500)]);
    const merged = mergeOverlaySnapshot(base, local, current);
    expect(ids(merged)).toEqual(["a", "d", "c"]);
    expect(merged.shapes[0].x).toBe(10);
  });

  it("merges a shape both changed by field, and the layer's value wins a field both changed", () => {
    const local = snapshot([rectangle("a", 10, "black"), rectangle("b", 200)]);
    const current = snapshot([rectangle("a", 0, "red"), rectangle("b", 200)]);
    const [merged] = mergeOverlaySnapshot(base, local, current).shapes as OverlayGeoShape[];
    expect(merged.x).toBe(10);
    expect(merged.props.color).toBe("red");
    const contested = mergeOverlaySnapshot(base, local, snapshot([rectangle("a", 99, "red"), rectangle("b", 200)]));
    expect(contested.shapes[0].x).toBe(10);
  });

  it("keeps text both typed into the same text box", () => {
    const text = (value: string): OverlayShape => ({
      id: "t", type: "text", x: 0, y: 0,
      props: { w: 200, h: 30, size: "m", color: "black", blocks: [{ id: "p", type: "paragraph", children: [{ type: "text", text: value }] }] },
    } as OverlayShape);
    const merged = mergeOverlaySnapshot(snapshot([text("高さ")]), snapshot([text("高さを測る")]), snapshot([text("山の高さ")]));
    expect(JSON.stringify(merged.shapes[0])).toContain("山の高さを測る");
  });

  it("lets a deletion win over a change, whichever side deleted", () => {
    // Another writer deleted `a`; this layer had only changed it.
    expect(ids(mergeOverlaySnapshot(base, snapshot([rectangle("a", 10), rectangle("b", 200)]), snapshot([rectangle("b", 200)])))).toEqual(["b"]);
    // This layer deleted `b`; another writer had moved it.
    expect(ids(mergeOverlaySnapshot(base, snapshot([rectangle("a")]), snapshot([rectangle("a"), rectangle("b", 300)])))).toEqual(["a"]);
  });

  it("puts another writer's shape after the one it followed, and keeps the layer's reorder", () => {
    // Someone else put `c` between `a` and `b` (in front of `a`, behind `b`).
    const current = snapshot([rectangle("a"), rectangle("c"), rectangle("b", 200)]);
    const added = mergeOverlaySnapshot(base, snapshot([rectangle("a"), rectangle("b", 200), rectangle("d")]), current);
    expect(ids(added)).toEqual(["a", "c", "b", "d"]);
    // This layer brought `a` to the front.
    const reordered = mergeOverlaySnapshot(base, snapshot([rectangle("b", 200), rectangle("a")]), current);
    expect(ids(reordered)).toEqual(["b", "a", "c"]);
  });

  it("keeps another writer's assets, and drops the layer's removed asset only when nothing uses it", () => {
    const withImage = snapshot([rectangle("a"), rectangle("b", 200)], { kept: image("kept"), dropped: image("dropped") });
    const local = snapshot([rectangle("a", 10), rectangle("b", 200)], { kept: image("kept") });
    const current = snapshot([rectangle("a"), rectangle("b", 200), { ...rectangle("c"), props: { ...rectangle("c").props, label: "dropped" } } as OverlayShape], {
      kept: image("kept"), dropped: image("dropped"), theirs: image("theirs"),
    });
    expect(Object.keys(mergeOverlaySnapshot(withImage, local, current).assets).sort()).toEqual(["dropped", "kept", "theirs"]);
    const unused = snapshot([rectangle("a"), rectangle("b", 200)], { kept: image("kept"), dropped: image("dropped"), theirs: image("theirs") });
    expect(Object.keys(mergeOverlaySnapshot(withImage, local, unused).assets).sort()).toEqual(["kept", "theirs"]);
  });

  it("gives the same document when the same edit is written again", () => {
    const local = snapshot([rectangle("a", 10), rectangle("b", 200)]);
    const current = snapshot([rectangle("a", 0), rectangle("b", 300), rectangle("c", 500)]);
    const merged = mergeOverlaySnapshot(base, local, current);
    expect(mergeOverlaySnapshot(local, local, merged)).toEqual(merged);
    expect(mergeOverlaySnapshot(base, local, merged)).toEqual(merged);
  });
});
