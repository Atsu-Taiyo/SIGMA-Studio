import { describe, expect, it, vi } from "vitest";

import type { ExtensionMenuGroup } from "@/lib/extension-contracts";
import { createTranslator } from "@/lib/i18n";

import { listImportKinds, type ImportScope } from "./import-kinds";

const t = createTranslator("ja", "chrome");
const list = (scope: ImportScope) => listImportKinds(scope, t);
const summary = (scope: ImportScope) => list(scope).map(({ value, places, disabled }) => disabled ? `(${value})` : `${value}: ${places.join(" ")}`);
const file = (name: string, type = "") => new File(["x"], name, { type });

const EXTENSION: ExtensionMenuGroup = {
  extensionId: "sample-tool",
  name: "見本の道具",
  sections: [
    { entries: [
      { type: "text", text: "見本ファイルを読めます。" },
      { type: "button", id: "import-sample", label: "見本を取り込む", description: "見本ファイルを新しい教材にします" },
      { type: "button", id: "import-other", label: "別の見本を取り込む" },
    ] },
    { title: "まとめて", entries: [{ type: "button", id: "import-folder", label: "フォルダーを取り込む" }] },
  ],
};

describe("listImportKinds", () => {
  it("offers this material first for what can go into it, and only a new one on the home screen", () => {
    expect(summary({ readsPdf: true, here: { content: true, image: true } })).toEqual([
      "pdf: fresh", "powerPoint: fresh", "tex: here fresh", "image: here", "sigma: here fresh", "text: here fresh",
    ]);
    expect(summary({ readsPdf: true })).toEqual(["pdf: fresh", "powerPoint: fresh", "tex: fresh", "sigma: fresh", "text: fresh"]);
    // A whiteboard has no body, but takes pictures.
    expect(summary({ readsPdf: true, here: { content: false, image: true } })).toEqual([
      "pdf: fresh", "powerPoint: fresh", "tex: fresh", "image: here", "sigma: fresh", "text: fresh",
    ]);
  });

  it("greys out PDF in a browser with the reason, and leaves it out inside another app", () => {
    const [last] = list({ readsPdf: false }).slice(-1);
    expect(last).toMatchObject({ value: "pdf", disabled: true, note: "デスクトップ版で使えます" });
    expect(list({ readsPdf: false, isEmbedded: true }).map((kind) => kind.value)).not.toContain("pdf");
  });

  it("gives the app of notes its own rows, and a new note for pictures as well", () => {
    const notebook = { pdfRoom: "below" } as const;
    const inNote: ImportScope = { readsPdf: true, notebook, here: { content: true, image: true } };
    expect(summary(inNote)).toEqual([
      "pdf: fresh", "goodnotes: fresh", "powerPoint: fresh", "tex: here fresh", "image: here fresh", "sigma: here fresh", "text: here fresh",
    ]);
    expect(summary({ readsPdf: true, notebook })).toContain("image: fresh");
    expect(list(inNote).filter((kind) => kind.room).map((kind) => kind.value)).toEqual(["pdf"]);
    // It draws a photo anew as a JPEG, so it takes every kind the iPad can read.
    const photo = file("IMG_0001.HEIC", "image/heic");
    const takenBy = (scope: ImportScope) => list(scope).filter((kind) => kind.file?.takes(photo)).map((kind) => kind.value);
    expect([takenBy(inNote), takenBy({ readsPdf: true, here: { content: true, image: true } })]).toEqual([["image"], []]);
  });

  it("knows a dropped file by its name, and pictures by what the editor can show", () => {
    const kinds = list({ readsPdf: true, here: { content: true, image: true } });
    const takenBy = (dropped: File) => kinds.filter((kind) => kind.file?.takes(dropped)).map((kind) => kind.value);
    expect(takenBy(file("教材.PDF"))).toEqual(["pdf"]);
    expect(takenBy(file("授業.pptx"))).toEqual(["powerPoint"]);
    expect(takenBy(file("問題.tex"))).toEqual(["tex"]);
    expect(takenBy(file("図.png", "image/png"))).toEqual(["image"]);
    expect(takenBy(file("教材.sigma"))).toEqual(["sigma"]);
    expect(takenBy(file("教材.sigmadoc.json"))).toEqual(["sigma"]);
    expect(takenBy(file("メモ.docx"))).toEqual([]);
  });

  it("lists the rows of an extension after the app's own, under the name of the extension", () => {
    const runExtension = vi.fn();
    const added = list({ readsPdf: true, extensions: [EXTENSION], runExtension }).slice(5);
    expect(added.map(({ value, label, heading, about }) => ({ value, label, heading, about }))).toEqual([
      { value: "sample-tool/import-sample", label: "見本を取り込む", heading: "見本の道具", about: ["見本ファイルを新しい教材にします", "見本ファイルを読めます。"] },
      { value: "sample-tool/import-other", label: "別の見本を取り込む", heading: undefined, about: ["別の見本を取り込む", "見本ファイルを読めます。"] },
      { value: "sample-tool/import-folder", label: "フォルダーを取り込む", heading: "まとめて", about: ["フォルダーを取り込む"] },
    ]);
    expect(added.every((kind) => !kind.file && kind.places.join() === "fresh")).toBe(true);
    added[2].run!();
    expect(runExtension).toHaveBeenCalledExactlyOnceWith("sample-tool", "import-folder");
  });
});
