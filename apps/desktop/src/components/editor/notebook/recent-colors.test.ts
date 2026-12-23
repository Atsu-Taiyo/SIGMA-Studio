import { describe, expect, it } from "vitest";
import { readRecentColors, withRecentColor } from "./recent-colors";

describe("the colors used last", () => {
  it("begin with the newest, each once, as many as one row has", () => {
    const used = ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777"].reduce<string[]>(withRecentColor, []);
    expect(used).toEqual(["#777777", "#666666", "#555555", "#444444", "#333333", "#222222"]);
    expect(withRecentColor(used, "#444444")).toEqual(["#444444", "#777777", "#666666", "#555555", "#333333", "#222222"]);
    expect(withRecentColor(["#ff0000", "#00ff00"], "#00FF00")).toEqual(["#00ff00", "#ff0000"]);
  });
  it("are colors which every figure takes", () => {
    expect(withRecentColor(["#ff0000"], "transparent")).toEqual(["#ff0000"]);
  });
  it("are read as they were kept, and a broken list is empty", () => {
    expect(readRecentColors(JSON.stringify(withRecentColor(["#112233"], "#445566")))).toEqual(["#445566", "#112233"]);
    expect(readRecentColors(JSON.stringify(["#112233", 4, "red"]))).toEqual(["#112233"]);
    for (const stored of [null, "{", "{}", "3"]) expect(readRecentColors(stored)).toEqual([]);
  });
});
