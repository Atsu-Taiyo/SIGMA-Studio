import { describe, expect, it } from "vitest";

import {
  GRAPH_CARD_DETAILS_GAP_PX,
  GRAPH_SETTINGS_PANEL_GAP_PX,
  GRAPH_SETTINGS_PANEL_MARGIN_PX,
  GRAPH_SETTINGS_PANEL_WIDTH_PX,
  getGraphCardDetailsPlacement,
  getGraphSettingsPanelAnchor,
  getGraphSettingsPanelPlacement,
} from "./graph-settings-panel-placement";

const PANEL = { width: GRAPH_SETTINGS_PANEL_WIDTH_PX, height: 520 };
const VIEWPORT = { width: 1440, height: 900 };

function graphRect(left: number, top: number, width = 444, height = 432) {
  return { left, top, width, height };
}

describe("getGraphSettingsPanelPlacement", () => {
  it("places the panel to the right of the graph when there is room", () => {
    const placement = getGraphSettingsPanelPlacement(graphRect(300, 200), PANEL, VIEWPORT, null);

    expect(placement.side).toBe("right");
    expect(placement.left).toBe(300 + 444 + GRAPH_SETTINGS_PANEL_GAP_PX);
    expect(placement.top).toBe(200);
  });

  it("falls back to the left of the graph when the right side is too narrow", () => {
    const placement = getGraphSettingsPanelPlacement(graphRect(700, 200), PANEL, VIEWPORT, null);

    expect(placement.side).toBe("left");
    expect(placement.left).toBe(700 - GRAPH_SETTINGS_PANEL_GAP_PX - GRAPH_SETTINGS_PANEL_WIDTH_PX);
  });

  it("falls back below the graph when neither side fits", () => {
    const narrow = { width: 700, height: 1200 };
    const placement = getGraphSettingsPanelPlacement(graphRect(160, 100, 380, 300), PANEL, narrow, null);

    expect(placement.side).toBe("below");
    expect(placement.top).toBe(100 + 300 + GRAPH_SETTINGS_PANEL_GAP_PX);
  });

  it("uses the available height below a graph before covering it with a wide grid panel", () => {
    const rect = graphRect(130, 250, 320, 190);
    const placement = getGraphSettingsPanelPlacement(rect, { width: 620, minWidth: 300, height: 480 }, { width: 760, height: 720 }, null);
    expect(placement.side).toBe("below");
    expect(placement.top).toBe(rect.top + rect.height + GRAPH_SETTINGS_PANEL_GAP_PX);
    expect(placement.maxHeight).toBe(260);
    expect(placement.top + placement.maxHeight).toBe(712);
  });

  it("clamps into the viewport when no side has room", () => {
    const tight = { width: 620, height: 520 };
    const placement = getGraphSettingsPanelPlacement(graphRect(120, 60, 380, 400), PANEL, tight, null);

    expect(placement.side).toBe("clamped");
    expect(placement.left).toBeGreaterThanOrEqual(GRAPH_SETTINGS_PANEL_MARGIN_PX);
    expect(placement.left + GRAPH_SETTINGS_PANEL_WIDTH_PX).toBeLessThanOrEqual(
      tight.width - GRAPH_SETTINGS_PANEL_MARGIN_PX,
    );
  });

  it("never lets the panel run past the bottom of the viewport", () => {
    const placement = getGraphSettingsPanelPlacement(graphRect(300, 700), PANEL, VIEWPORT, null);

    expect(placement.top + PANEL.height).toBeLessThanOrEqual(VIEWPORT.height - GRAPH_SETTINGS_PANEL_MARGIN_PX);
    expect(placement.top).toBeGreaterThanOrEqual(GRAPH_SETTINGS_PANEL_MARGIN_PX);
  });

  it("caps maxHeight to the viewport so the body scrolls instead of overflowing", () => {
    const short = { width: 1440, height: 400 };
    const placement = getGraphSettingsPanelPlacement(graphRect(300, 100), PANEL, short, null);

    expect(placement.maxHeight).toBe(short.height - GRAPH_SETTINGS_PANEL_MARGIN_PX * 2);
  });

  it("applies a manual drag offset on top of the automatic position", () => {
    const placement = getGraphSettingsPanelPlacement(graphRect(300, 200), PANEL, VIEWPORT, { dx: -40, dy: 60 });

    expect(placement.left).toBe(300 + 444 + GRAPH_SETTINGS_PANEL_GAP_PX - 40);
    expect(placement.top).toBe(260);
  });

  it("keeps a manually dragged panel inside the viewport", () => {
    const placement = getGraphSettingsPanelPlacement(
      graphRect(300, 200),
      PANEL,
      VIEWPORT,
      { dx: 9000, dy: 9000 },
    );

    expect(placement.left + GRAPH_SETTINGS_PANEL_WIDTH_PX).toBeLessThanOrEqual(
      VIEWPORT.width - GRAPH_SETTINGS_PANEL_MARGIN_PX,
    );
    expect(placement.top + PANEL.height).toBeLessThanOrEqual(VIEWPORT.height - GRAPH_SETTINGS_PANEL_MARGIN_PX);
  });

  it("does not overlap the graph when it is placed on either side", () => {
    for (const rect of [graphRect(300, 200), graphRect(700, 200)]) {
      const placement = getGraphSettingsPanelPlacement(rect, PANEL, VIEWPORT, null);
      const overlaps =
        placement.left < rect.left + rect.width &&
        rect.left < placement.left + GRAPH_SETTINGS_PANEL_WIDTH_PX;

      expect(overlaps).toBe(false);
    }
  });

  it("shrinks the panel width rather than overflowing a very narrow viewport", () => {
    const tiny = { width: 260, height: 600 };
    const placement = getGraphSettingsPanelPlacement(graphRect(20, 20, 200, 200), PANEL, tiny, null);

    expect(placement.width).toBe(tiny.width - GRAPH_SETTINGS_PANEL_MARGIN_PX * 2);
    expect(placement.left).toBe(GRAPH_SETTINGS_PANEL_MARGIN_PX);
  });
});

describe("縮められる幅を持つパネル", () => {
  const graph = { left: 520, top: 120, width: 420, height: 300 };
  const viewport = { width: 1440, height: 960 };

  it("希望幅が横に入らないときは、覆わずに済む幅まで縮める", () => {
    const placement = getGraphSettingsPanelPlacement(
      graph,
      { width: 620, minWidth: 300, height: 520 },
      viewport,
      null,
    );

    expect(placement.side).toBe("right");
    // 右に残るのは 1440 - 8 - (940 + 12) = 480px。
    expect(placement.width).toBe(480);
    expect(placement.left).toBe(952);
    expect(placement.left + placement.width).toBeLessThanOrEqual(viewport.width - 8);
  });

  it("下限にも満たないときだけ下・重ねへ落ちる", () => {
    const wide = { left: 200, top: 120, width: 1100, height: 200 };
    const placement = getGraphSettingsPanelPlacement(
      wide,
      { width: 620, minWidth: 300, height: 300 },
      viewport,
      null,
    );

    expect(placement.side).toBe("below");
    expect(placement.width).toBe(620);
  });

  it("minWidth を渡さないパネルは今までどおり縮まない", () => {
    const placement = getGraphSettingsPanelPlacement(
      graph,
      { width: 620, height: 520 },
      viewport,
      null,
    );

    expect(placement.side).not.toBe("right");
    expect(placement.width).toBe(620);
  });

  it("道具の帯があれば、その下に収める。帯の下が狭いときは重ねる", () => {
    const place = (height: number, panel: number) => getGraphSettingsPanelPlacement(
      { left: 80, top: 300, width: 160, height: 120 }, { width: 340, height: panel }, { width: 834, height, top: 108 }, null,
    );
    expect(place(1194, 2000)).toMatchObject({ top: 116, maxHeight: 1194 - 108 - 16 });
    expect(place(1194, 300).top).toBe(300);
    expect(place(480, 2000)).toMatchObject({ top: 8, maxHeight: 480 - 16 });
  });

  it("左右と下に置いた道具の内側に収める。間にパネルが入らないときは重ねる", () => {
    const place = (room: object, left: number, height = 300, width = 834) => getGraphSettingsPanelPlacement(
      { left, top: 300, width: 300, height: 120 }, { width: 340, minWidth: 280, height }, { width, height: 1194, top: 92, ...room }, null,
    );
    // 図の左に出るとき。道具が無ければ 340px のまま、あれば道具の端から 8px 空くまで縮む。
    expect(place({}, 420)).toMatchObject({ side: "left", left: 68, width: 340 });
    expect(place({ left: 80 }, 420)).toMatchObject({ side: "left", left: 88, width: 320 });
    // 右に出るとき。
    expect(place({}, 100)).toMatchObject({ side: "right", left: 412, width: 340 });
    expect(place({ right: 738 }, 100)).toMatchObject({ side: "right", left: 412, width: 318 });
    expect(place({ bottom: 1100 }, 100, 2000)).toMatchObject({ top: 100, maxHeight: 1100 - 92 - 16 });
    // 幅 320px の窓では、道具の横に下限の幅も残らない。
    expect(place({ left: 56 }, 10, 300, 320)).toMatchObject({ left: 8, width: 304 });
  });
});

describe("道具の帯", () => {
  const panel = { width: 340, minWidth: 280, height: 320 };
  const cell = { left: 180, top: 600, width: 490, height: 40 };

  it("重なる置き場所になるときは、帯の横に置く", () => {
    const viewport = { width: 1194, height: 834, top: 108 };
    const bar = { left: 160, top: 530, width: 540, height: 50 };
    expect(getGraphSettingsPanelPlacement(cell, panel, viewport, null).left).toBeLessThan(700);
    expect(getGraphSettingsPanelPlacement(getGraphSettingsPanelAnchor(cell, bar, panel, viewport), panel, viewport, null).left).toBeGreaterThanOrEqual(700);
  });

  it("重ならないとき、帯が無いとき、合わせるとどこにも置けないときは、グラフだけを避ける", () => {
    const viewport = { width: 1194, height: 834, top: 108 };
    expect(getGraphSettingsPanelAnchor(cell, { left: 160, top: 300, width: 540, height: 50 }, panel, viewport)).toBe(cell);
    expect(getGraphSettingsPanelAnchor(cell, null, panel, viewport)).toBe(cell);
    expect(getGraphSettingsPanelAnchor(cell, { left: 20, top: 700, width: 1160, height: 100 }, panel, viewport)).toBe(cell);
  });
});

describe("getGraphCardDetailsPlacement", () => {
  const margin = GRAPH_SETTINGS_PANEL_MARGIN_PX;
  const gap = GRAPH_CARD_DETAILS_GAP_PX;
  const DETAILS_HEIGHT = 543;

  it("opens beside a card in either column, clear of the card itself and of the graph", () => {
    // 図は 763 まで、パネルは 776〜1395 の画面 (1440×960) で、カードが2列に並んだときの実寸。
    const viewport = { width: 1440, height: 960 };
    const leftCard = { left: 788, top: 350, width: 293, height: 221 };
    const fromLeft = getGraphCardDetailsPlacement(leftCard, 776, DETAILS_HEIGHT, viewport);
    expect(fromLeft).toMatchObject({ left: 1081 + gap, top: 350 });
    expect(fromLeft.left + fromLeft.width).toBe(viewport.width - margin);

    const fromRight = getGraphCardDetailsPlacement({ ...leftCard, left: 1089 }, 776, DETAILS_HEIGHT, viewport);
    expect(fromRight).toMatchObject({ left: 776 + margin, top: 350 });
    expect(fromRight.left + fromRight.width).toBe(1089 - gap);
  });

  it("moves up rather than running past the bottom of the window", () => {
    const placement = getGraphCardDetailsPlacement(
      { left: 788, top: 350, width: 293, height: 221 }, 776, DETAILS_HEIGHT, { width: 1440, height: 800 },
    );
    expect(placement.top + DETAILS_HEIGHT).toBe(800 - margin);
  });

  it("opens below or above a card that fills a narrow panel, on the side with more room", () => {
    const viewport = { width: 1200, height: 960 };
    const high = getGraphCardDetailsPlacement({ left: 668, top: 250, width: 511, height: 221 }, 655, DETAILS_HEIGHT, viewport);
    expect(high).toMatchObject({ left: 668, top: 471 + gap });
    // 入りきらない分は中で送る。
    expect(high.top + high.maxHeight).toBe(viewport.height - margin);

    const low = getGraphCardDetailsPlacement({ left: 668, top: 638, width: 511, height: 221 }, 655, DETAILS_HEIGHT, viewport);
    expect(low.top + DETAILS_HEIGHT).toBe(638 - gap);
    expect(low.top).toBeGreaterThanOrEqual(margin);
  });
});
