// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { placeTooltip } from "./Tooltip";

/** 幅 800、高さ 600 の画面で、幅 100、高さ 28 の説明が出る所。 */
describe("placeTooltip", () => {
  beforeEach(() => { vi.stubGlobal("innerWidth", 800); vi.stubGlobal("innerHeight", 600); });
  afterEach(() => vi.unstubAllGlobals());
  const place = (left: number, top: number, side?: Parameters<typeof placeTooltip>[2]) => placeTooltip(new DOMRect(left, top, 40, 40), new DOMRect(0, 0, 100, 28), side);

  it("対象の、選んだ側の中央に出す。何も選ばなければ下", () => {
    expect(place(380, 280)).toEqual({ side: "bottom", left: 350, top: 328 });
    expect(place(380, 280, "top")).toEqual({ side: "top", left: 350, top: 244 });
    expect(place(380, 280, "left")).toEqual({ side: "left", left: 272, top: 286 });
    expect(place(380, 280, "right")).toEqual({ side: "right", left: 428, top: 286 });
  });

  it("入らない側には出さず、反対の側に出す", () => {
    expect(place(380, 540)).toMatchObject({ side: "top", top: 504 });
    expect(place(380, 10, "top")).toMatchObject({ side: "bottom", top: 58 });
    expect(place(740, 280, "right")).toMatchObject({ side: "left", left: 632 });
    expect(place(20, 280, "left")).toMatchObject({ side: "right", left: 68 });
  });

  it("画面の端では、内側へ寄せる", () => {
    expect(place(4, 280)).toMatchObject({ side: "bottom", left: 8 });
    expect(place(380, 2, "right")).toMatchObject({ side: "right", top: 8 });
  });
});
