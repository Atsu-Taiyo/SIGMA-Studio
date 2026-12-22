import { describe, expect, it } from "vitest";

import type { OverlayAsset, OverlayShape } from "@/features/document";
import { createOverlayClipboardPayload } from "@/lib/editor-clipboard";

import { prepareOverlayShapesForPaste } from "./paste-shapes";

function geo(id: string, x: number, y: number, parentId?: string): OverlayShape {
  return {
    id,
    type: "geo",
    x,
    y,
    ...(parentId ? { parentId } : {}),
    props: {
      w: 80,
      h: 40,
      geo: "rectangle",
      fill: "none",
      color: "#111111",
      labelColor: "#111111",
      dash: "solid",
      size: "m",
    },
  };
}

function group(id: string): OverlayShape {
  return { id, type: "group", x: 0, y: 0, props: { w: 200, h: 120 } };
}

const CANVAS = { canvasWidth: 800, canvasHeight: 1000 };

describe("prepareOverlayShapesForPaste", () => {
  it("fits the turned height against the footer, without resizing or shifting a smaller drawing", () => {
    const target = {
      canvasWidth: 600, canvasHeight: 50,
      runningRegion: { kind: "footer" as const, page: { x: -40, y: -900, w: 680, h: 970 } },
    };
    const shape = geo("box", 60, -15);
    const paste = (source: OverlayShape) => prepareOverlayShapesForPaste({
      ...target, payload: createOverlayClipboardPayload([source], {}),
    }).shapes[0];
    expect(paste(shape)).toMatchObject({ x: 80, y: 5 });
    // Turned 90 degrees, the 80 x 40 box extends 20 px above and below its unturned box.
    expect(paste({ ...shape, rotation: Math.PI / 2 })).toMatchObject({ x: 80, y: -10 });
  });

  it("selects only the top-level shapes of a pasted group", () => {
    // 子まで選択に入れると、貼り付け直後のドラッグでグループが分解される。
    const payload = createOverlayClipboardPayload(
      [group("group_1"), geo("child_a", 10, 10, "group_1"), geo("child_b", 40, 10, "group_1")],
      {},
      "doc_source",
    );

    const prepared = prepareOverlayShapesForPaste({ payload, ...CANVAS });

    expect(prepared.shapes).toHaveLength(3);
    expect(prepared.selectedIds).toHaveLength(1);
    const [selected] = prepared.selectedIds;
    expect(prepared.shapes.find((shape) => shape.id === selected)?.type).toBe("group");
    expect(prepared.shapes.filter((shape) => shape.parentId === selected)).toHaveLength(2);
  });

  it("gives every pasted shape a fresh id", () => {
    const payload = createOverlayClipboardPayload([geo("shape_1", 10, 10)], {}, "doc_source");

    expect(prepareOverlayShapesForPaste({ payload, ...CANVAS }).shapes[0].id).not.toBe("shape_1");
  });

  it("unlocks and unhides what it pastes so the result is immediately editable", () => {
    const payload = createOverlayClipboardPayload(
      [{ ...geo("shape_1", 10, 10), locked: true, hidden: true }],
      {},
      "doc_source",
    );

    const [pasted] = prepareOverlayShapesForPaste({ payload, ...CANVAS }).shapes;
    expect(pasted).not.toHaveProperty("locked");
    expect(pasted).not.toHaveProperty("hidden");
  });

  it("pulls a shape pasted past the target page back onto it", () => {
    // 貼り付け先の用紙がコピー元より小さいことがある。
    const payload = createOverlayClipboardPayload([geo("shape_1", 700, 900)], {}, "doc_source");

    const [pasted] = prepareOverlayShapesForPaste({
      payload,
      canvasWidth: 400,
      canvasHeight: 500,
      offset: { x: 0, y: 0 },
    }).shapes;

    expect(pasted.x + 80).toBeLessThanOrEqual(400);
    expect(pasted.y + 40).toBeLessThanOrEqual(500);
  });

  it("keeps a block anchor when the copy came from the document being pasted into", () => {
    const anchored: OverlayShape = {
      ...geo("shape_1", 10, 10),
      anchor: { type: "block", blockId: "p_1", dy: 8 },
    };
    const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

    const [pasted] = prepareOverlayShapesForPaste({ payload, ...CANVAS, targetDocId: "doc_a" }).shapes;
    expect(pasted.anchor).toMatchObject({ type: "block", blockId: "p_1" });
  });

  it("drops a block anchor when the copy came from another document", () => {
    const anchored: OverlayShape = {
      ...geo("shape_1", 10, 10),
      anchor: { type: "block", blockId: "p_1", dy: 8 },
    };
    const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

    const [pasted] = prepareOverlayShapesForPaste({ payload, ...CANVAS, targetDocId: "doc_b" }).shapes;
    expect(pasted.anchor).toEqual({ type: "page" });
  });

  it("keeps a remapped block anchor across documents and does not offset it", () => {
    const anchored: OverlayShape = {
      ...geo("shape_1", 10, 10),
      anchor: { type: "block", blockId: "p_source", dy: 8 },
    };
    const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

    const [pasted] = prepareOverlayShapesForPaste({
      payload,
      ...CANVAS,
      targetDocId: "doc_b",
      anchorBlockIdMap: { p_source: "p_target" },
    }).shapes;
    expect(pasted).toMatchObject({
      x: 10,
      y: 10,
      anchor: { type: "block", blockId: "p_target", dy: 8 },
    });
  });

  it("uses the old cross-document behavior for block anchors absent from the map", () => {
    const anchored: OverlayShape = {
      ...geo("shape_1", 10, 10),
      anchor: { type: "block", blockId: "p_other", dy: 8 },
    };
    const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

    const [pasted] = prepareOverlayShapesForPaste({
      payload,
      ...CANVAS,
      targetDocId: "doc_b",
      anchorBlockIdMap: { p_source: "p_target" },
    }).shapes;
    expect(pasted).toMatchObject({ x: 30, y: 30, anchor: { type: "page" } });
  });

  it("treats a copy with no recorded source document as coming from elsewhere", () => {
    // 旧ビルドのペイロードは出所が分からない。存在しないブロックに繋げたままにするより、
    // ページアンカーへ落として保存済み座標を尊重するほうが安全側。
    const anchored: OverlayShape = {
      ...geo("shape_1", 10, 10),
      anchor: { type: "block", blockId: "p_1", dy: 8 },
    };
    const payload = createOverlayClipboardPayload([anchored], {});

    const [pasted] = prepareOverlayShapesForPaste({ payload, ...CANVAS, targetDocId: "doc_a" }).shapes;
    expect(pasted.anchor).toEqual({ type: "page" });
  });

  it("brings the image asset along under a fresh id", () => {
    const asset: OverlayAsset = {
      id: "asset_1",
      type: "image",
      props: {
        w: 60,
        h: 40,
        name: "f.png",
        isAnimated: false,
        mimeType: "image/png",
        src: "data:image/png;base64,AAAA",
        fileSize: 4,
      },
    };
    const image: OverlayShape = { id: "image_1", type: "image", x: 10, y: 10, props: { w: 60, h: 40, assetId: "asset_1" } };
    const payload = createOverlayClipboardPayload([image], { asset_1: asset }, "doc_a");

    const prepared = prepareOverlayShapesForPaste({ payload, ...CANVAS, targetDocId: "doc_b" });
    const [assetId] = Object.keys(prepared.assets);
    const pasted = prepared.shapes[0];

    expect(assetId).not.toBe("asset_1");
    expect(pasted.type === "image" ? pasted.props.assetId : null).toBe(assetId);
  });

  it("reports nothing to paste for an empty payload", () => {
    const payload = createOverlayClipboardPayload([], {}, "doc_a");

    expect(prepareOverlayShapesForPaste({ payload, ...CANVAS }).shapes).toEqual([]);
    expect(prepareOverlayShapesForPaste({ payload, ...CANVAS }).selectedIds).toEqual([]);
  });

  describe("centerAt (a drop, or an insert into the whiteboard)", () => {
    it("centres the whole selection on the point, keeping the shapes' relative positions", () => {
      // 2 つの図形の外接矩形: x 100..280, y 200..300 → 中心 (190, 250)。
      const payload = createOverlayClipboardPayload([geo("a", 100, 200), geo("b", 200, 260)], {}, "doc_a");

      const prepared = prepareOverlayShapesForPaste({ payload, ...CANVAS, centerAt: { x: 400, y: 500 } });

      const [a, b] = prepared.shapes;
      expect({ x: a.x, y: a.y, bx: b.x, by: b.y }).toEqual({ x: 310, y: 450, bx: 410, by: 510 });
      expect(b.x - a.x).toBe(100);
      expect(b.y - a.y).toBe(60);
    });

    it("puts the shapes on the point even where the page does not reach, when the canvas has no edge", () => {
      // ホワイトボードは、パンで原点より左上も見える。見えている点 (-1000, -500) へ置く。
      const payload = createOverlayClipboardPayload([geo("a", 100, 100)], {}, "doc_a");

      const bounded = prepareOverlayShapesForPaste({ payload, canvasWidth: 20000, canvasHeight: 20000, centerAt: { x: -1000, y: -500 } }).shapes[0];
      const free = prepareOverlayShapesForPaste({
        payload, canvasWidth: 20000, canvasHeight: 20000, centerAt: { x: -1000, y: -500 }, unbounded: true,
      }).shapes[0];

      // 既定 (紙の上) は、紙の中へ引き戻す。
      expect({ x: bounded.x, y: bounded.y }).toEqual({ x: 0, y: 0 });
      // 80x40 の図形の中心が (-1000, -500) になる。
      expect({ x: free.x, y: free.y }).toEqual({ x: -1040, y: -520 });
    });

    it("takes the place of the usual 20px nudge", () => {
      const payload = createOverlayClipboardPayload([geo("a", 100, 100)], {}, "doc_a");

      const nudged = prepareOverlayShapesForPaste({ payload, ...CANVAS }).shapes[0];
      const placed = prepareOverlayShapesForPaste({ payload, ...CANVAS, centerAt: { x: 140, y: 120 } }).shapes[0];

      expect({ x: nudged.x, y: nudged.y }).toEqual({ x: 120, y: 120 });
      // 80x40 の図形の中心が (140, 120) になる。
      expect({ x: placed.x, y: placed.y }).toEqual({ x: 100, y: 100 });
    });

    it("lets go of the block anchor, so the shape stays where it was dropped", () => {
      const anchored: OverlayShape = {
        ...geo("shape_1", 10, 10),
        anchor: { type: "block", blockId: "p_1", dy: 8 },
      };
      const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...CANVAS, targetDocId: "doc_a", centerAt: { x: 300, y: 300 },
      }).shapes;

      expect(pasted.anchor).toEqual({ type: "page" });
    });

    it("moves a group and its children together", () => {
      // 保存済みのグループは子にぴったり合っている (子 2 つの外接矩形: x 10..120, y 10..50)。
      const tight: OverlayShape = { id: "group_1", type: "group", x: 10, y: 10, props: { w: 110, h: 40 } };
      // 子が 1 つのグループは貼り付けで解消されるので、子は 2 つ。
      const payload = createOverlayClipboardPayload(
        [tight, geo("child_a", 10, 10, "group_1"), geo("child_b", 40, 10, "group_1")],
        {},
        "doc_a",
      );

      const prepared = prepareOverlayShapesForPaste({ payload, ...CANVAS, centerAt: { x: 300, y: 300 } });

      const grouped = prepared.shapes.find((shape) => shape.type === "group");
      const children = prepared.shapes.filter((shape) => shape.parentId === grouped?.id);
      expect(grouped).toBeDefined();
      expect(children.map((child) => ({ dx: child.x - grouped!.x, dy: child.y - grouped!.y }))).toEqual([
        { dx: 0, dy: 0 },
        { dx: 30, dy: 0 },
      ]);
      // グループの中心が置いた点に来る。
      expect({ x: grouped!.x + 55, y: grouped!.y + 20 }).toEqual({ x: 300, y: 300 });
    });
  });
  describe("pointerPlacement (⌘V at the mouse pointer)", () => {
    // 3 ページ: 高さ 1000、隙間 40 → ページ k は y = 1040k .. 1040k + 1000。
    const PAGED = {
      canvasWidth: 800,
      canvasHeight: 3 * 1000 + 2 * 40,
      pageHeightPx: 1000,
      pageGapPx: 40,
    };
    const pasteArgs = { canvasWidth: PAGED.canvasWidth, canvasHeight: PAGED.canvasHeight };

    it("centres the selection on the pointer instead of nudging it by 20px", () => {
      const payload = createOverlayClipboardPayload([geo("a", 100, 100)], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, pointerPlacement: { point: { x: 400, y: 300 }, layout: PAGED },
      }).shapes;

      // 80x40 の図形の中心が (400, 300) になる。
      expect({ x: pasted.x, y: pasted.y }).toEqual({ x: 360, y: 280 });
    });

    it("pulls the group back onto the page it landed on", () => {
      const payload = createOverlayClipboardPayload([geo("a", 100, 100)], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, pointerPlacement: { point: { x: 790, y: 5 }, layout: PAGED },
      }).shapes;

      // 右上の角に半分はみ出す位置 → 図形全体がページの中 (x 720..800, y 0..40)。
      expect({ x: pasted.x, y: pasted.y }).toEqual({ x: 720, y: 0 });
    });

    it("puts a paste aimed at the grey gap on the nearer page", () => {
      const payload = createOverlayClipboardPayload([geo("a", 100, 100)], {}, "doc_a");

      // 1 ページ目の下端 1000 と 2 ページ目の上端 1040 の間。1015 は 1 ページ目に近い。
      const upper = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, pointerPlacement: { point: { x: 400, y: 1015 }, layout: PAGED },
      }).shapes[0];
      // 1030 は 2 ページ目に近い。
      const lower = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, pointerPlacement: { point: { x: 400, y: 1030 }, layout: PAGED },
      }).shapes[0];

      expect(upper.y + 40).toBeLessThanOrEqual(1000);
      expect(lower.y).toBeGreaterThanOrEqual(1040);
    });

    it("does not pin the shape to the page: a block anchor is removed so it is re-picked by position", () => {
      const anchored: OverlayShape = {
        ...geo("shape_1", 10, 10),
        anchor: { type: "block", blockId: "p_1", dy: 8 },
      };
      const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, targetDocId: "doc_a",
        pointerPlacement: { point: { x: 400, y: 600 }, layout: PAGED },
      }).shapes;

      // `centerAt` (ドロップ) は { type: "page" } に固定するが、ポインタは新しい図形と同じ「アンカー無し」。
      expect(pasted).not.toHaveProperty("anchor");
    });

    it("keeps a shape that was pinned to the page pinned", () => {
      const pinned: OverlayShape = { ...geo("shape_1", 10, 10), anchor: { type: "page" } };
      const payload = createOverlayClipboardPayload([pinned], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, targetDocId: "doc_a",
        pointerPlacement: { point: { x: 400, y: 600 }, layout: PAGED },
      }).shapes;

      expect(pasted.anchor).toEqual({ type: "page" });
    });

    it("also frees a block anchor that came from another document", () => {
      const anchored: OverlayShape = {
        ...geo("shape_1", 10, 10),
        anchor: { type: "block", blockId: "p_1", dy: 8 },
      };
      const payload = createOverlayClipboardPayload([anchored], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, targetDocId: "doc_b",
        pointerPlacement: { point: { x: 400, y: 600 }, layout: PAGED },
      }).shapes;

      expect(pasted).not.toHaveProperty("anchor");
    });

    it("lets an explicit centerAt win over the pointer", () => {
      const payload = createOverlayClipboardPayload([geo("a", 100, 100)], {}, "doc_a");

      const [pasted] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, centerAt: { x: 140, y: 120 },
        pointerPlacement: { point: { x: 400, y: 600 }, layout: PAGED },
      }).shapes;

      expect({ x: pasted.x, y: pasted.y }).toEqual({ x: 100, y: 100 });
    });

    it("moves a multi-shape selection as one unit around the pointer", () => {
      // 外接矩形 x 100..280, y 200..300 → 中心 (190, 250)。
      const payload = createOverlayClipboardPayload([geo("a", 100, 200), geo("b", 200, 260)], {}, "doc_a");

      const [a, b] = prepareOverlayShapesForPaste({
        payload, ...pasteArgs, pointerPlacement: { point: { x: 400, y: 500 }, layout: PAGED },
      }).shapes;

      expect({ x: a.x, y: a.y, bx: b.x, by: b.y }).toEqual({ x: 310, y: 450, bx: 410, by: 510 });
    });
  });
});
