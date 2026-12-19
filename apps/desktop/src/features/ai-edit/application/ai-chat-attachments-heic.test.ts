import { describe, expect, it } from "vitest";

import { isHeicFile, splitHeicFiles } from "./ai-chat-attachments";

describe("HEIC attachments", () => {
  it("recognizes HEIC / HEIF by type or by extension (pickers often omit the type)", () => {
    expect(isHeicFile({ name: "IMG_0001.HEIC", type: "" })).toBe(true);
    expect(isHeicFile({ name: "photo", type: "image/heic" })).toBe(true);
    expect(isHeicFile({ name: "burst", type: "image/heif-sequence" })).toBe(true);
    expect(isHeicFile({ name: "scan.heif ", type: "application/octet-stream" })).toBe(true);
    expect(isHeicFile({ name: "IMG_0001.JPG", type: "image/jpeg" })).toBe(false);
    expect(isHeicFile({ name: "heic-notes.pdf", type: "application/pdf" })).toBe(false);
  });

  it("keeps the order of the files it accepts", () => {
    const files = [
      { name: "a.png", type: "image/png" },
      { name: "b.heic", type: "" },
      { name: "c.pdf", type: "application/pdf" },
    ];
    expect(splitHeicFiles(files)).toEqual({ accepted: [files[0], files[2]], heic: [files[1]] });
  });
});
