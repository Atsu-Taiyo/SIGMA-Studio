import { describe, expect, it } from "vitest";

import { createTranslator } from "@/lib/i18n";

import { chooseOutputFormat, listOutputFormats, type OutputPlace } from "./output-formats";

const t = createTranslator("ja", "chrome");
const place = (over: Partial<OutputPlace> = {}): OutputPlace => ({ isDesktopApp: false, isEmbedded: false, isNotebook: false, ...over });
const list = (over?: Partial<OutputPlace>) => listOutputFormats(place(over), t).map(({ value, disabled }) => disabled ? `(${value})` : value);

describe("listOutputFormats", () => {
  it("lists what this place can write, and greys out what only the desktop app can", () => {
    expect(list({ isDesktopApp: true })).toEqual(["pdf", "tex", "sigma", "text"]);
    expect(list()).toEqual(["print", "sigma", "text", "(pdf)", "(tex)"]);
    expect(list({ isNotebook: true, isEmbedded: true })).toEqual(["pdf", "tex", "sigma", "text"]);
  });

  it("does not talk about the desktop app inside another app", () => {
    expect(list({ isEmbedded: true })).toEqual(["print", "sigma", "text"]);
    expect(list({ isEmbedded: true, isDesktopApp: true })).toEqual(["print", "sigma", "text"]);
  });

  it("says where a sigma file opens: on the iPad in its own app as well", () => {
    const about = (over: Partial<OutputPlace>) => listOutputFormats(place(over), t).find(({ value }) => value === "sigma")?.about;
    expect(about({ isNotebook: true, isEmbedded: true })).toBe("Sigma Note と、PC の Sigma Studio で開いて、そのまま編集できます。");
    expect([about({ isDesktopApp: true }), about({})]).toEqual(Array(2).fill("Sigma Studio で開いて、そのまま編集できます。"));
  });

  it("says why a format cannot be taken", () => {
    const [, , , pdf] = listOutputFormats(place(), t);
    expect(pdf).toMatchObject({ label: "PDF", note: "デスクトップ版で使えます" });
  });
});

describe("chooseOutputFormat", () => {
  const desktop = listOutputFormats(place({ isDesktopApp: true }), t);
  const browser = listOutputFormats(place(), t);

  it("takes the asked format, then the one used last, then the first one", () => {
    expect(chooseOutputFormat(desktop, "tex", "sigma")).toBe("tex");
    expect(chooseOutputFormat(desktop, undefined, "sigma")).toBe("sigma");
    expect(chooseOutputFormat(desktop, undefined, null)).toBe("pdf");
    expect(chooseOutputFormat(desktop, undefined, "gone")).toBe("pdf");
  });

  it("answers a wish for a PDF with printing where only the browser can make one", () => {
    expect(chooseOutputFormat(browser, "pdf", "sigma")).toBe("print");
    expect(chooseOutputFormat(browser, undefined, "tex")).toBe("print");
  });
});
