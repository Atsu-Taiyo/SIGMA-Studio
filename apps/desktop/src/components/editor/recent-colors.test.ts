import { describe, expect, it } from "vitest";
import { parseRecentColors, withRecentColor } from "./recent-colors";

describe("the colors used last", () => {
  it("begin with the newest, each once, as many as one row has", () => {
    const used = Array.from({ length: 11 }, (_, i) => "#00000" + i.toString(16)).reduce<string[]>(withRecentColor, []);
    expect(used).toEqual(["#00000a", "#000009", "#000008", "#000007", "#000006", "#000005", "#000004", "#000003", "#000002", "#000001"]);
    expect(withRecentColor(used, "#000004").slice(0, 3)).toEqual(["#000004", "#00000a", "#000009"]);
    expect(withRecentColor(["#ff0000", "#00ff00"], "#00FF00")).toEqual(["#00ff00", "#ff0000"]);
  });
  it("are colors which every figure takes", () => {
    expect(withRecentColor(["#ff0000"], "transparent")).toEqual(["#ff0000"]);
  });
  it("are read as they were kept, and a broken list is empty", () => {
    expect(parseRecentColors(JSON.stringify(withRecentColor(["#112233"], "#445566")))).toEqual(["#445566", "#112233"]);
    expect(parseRecentColors(JSON.stringify(["#112233", 4, "red"]))).toEqual(["#112233"]);
    for (const stored of [null, "{", "{}", "3"]) expect(parseRecentColors(stored)).toEqual([]);
  });
});
