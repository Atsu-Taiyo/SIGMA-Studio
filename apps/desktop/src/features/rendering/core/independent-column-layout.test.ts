import { describe, expect, it } from "vitest";
import { createFixedColumnTracks } from "./independent-column-layout";

describe("createFixedColumnTracks", () => {
  it("gives equal columns one shared expression, including the rounding remainder", () => {
    const tracks = createFixedColumnTracks([3333, 3333, 3334], "8mm").split(/ (?=calc)/);

    expect(tracks).toHaveLength(3);
    expect(new Set(tracks).size).toBe(1);
    expect(tracks[0]).toBe(`calc((100% - 2 * 8mm) * ${1 / 3})`);
  });

  it("keeps the authored share of unequal columns", () => {
    expect(createFixedColumnTracks([3000, 7000], "4mm")).toBe("calc((100% - 1 * 4mm) * 0.3) calc((100% - 1 * 4mm) * 0.7)");
  });
});
