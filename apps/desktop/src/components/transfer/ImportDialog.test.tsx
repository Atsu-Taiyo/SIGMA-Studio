// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTranslator } from "@/lib/i18n";
import { setAppLocale } from "@/lib/i18n/react";
import { readLastTransfer } from "@/lib/transfer-preferences";

import { ImportDialog, type ImportOutcome, type ImportRequest } from "./ImportDialog";
import { listImportKinds, type ImportScope } from "./import-kinds";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = createTranslator("ja", "chrome");
const picture = vi.fn<(file: File) => Promise<Blob | null>>();
const onImport = vi.fn<(request: ImportRequest, report: (progress: string) => void, signal: AbortSignal) => Promise<ImportOutcome>>();
const pickFile = vi.fn<(kind: string) => Promise<File | null> | null>();
const onClose = vi.fn();
let root: Root;

beforeEach(() => {
  setAppLocale("ja");
  window.localStorage.clear();
  picture.mockReset().mockResolvedValue(new Blob(["page"], { type: "image/jpeg" }));
  onImport.mockReset().mockResolvedValue("imported");
  pickFile.mockReset().mockReturnValue(null);
  onClose.mockReset();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:page");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const INSIDE: ImportScope = { readsPdf: true, drawPdf: picture, here: { content: true, image: true } };
async function open(scope: ImportScope = INSIDE, props: Partial<Parameters<typeof ImportDialog>[0]> = {}) {
  await act(async () => root.render(
    <ImportDialog kinds={listImportKinds(scope, t)} pickFile={pickFile} onImport={onImport} onClose={onClose} {...props} />,
  ));
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (name: string) => [...dialog().querySelectorAll("button")].find((candidate) => candidate.textContent === name)!;
const row = (value: string) => dialog().querySelector<HTMLButtonElement>(`[data-value="${value}"]`)!;
const chosen = () => dialog().querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("data-value");
const main = () => button("取り込む");
const click = (element: HTMLElement) => act(async () => element.click());
const named = (name: string, type = "") => new File(["中身"], name, { type });
/** ダイアログのどこかに落とす。 */
const drop = (...files: File[]) => act(async () => {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { types: ["Files"], files } });
  dialog().dispatchEvent(event);
});
const type = (text: string) => act(async () => {
  const area = dialog().querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
  area.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("ImportDialog", () => {
  it("waits for a file, shows its name and first page, and imports only when 「取り込む」 is pressed", async () => {
    await open();
    expect(chosen()).toBe("pdf");
    expect(main().disabled).toBe(true);
    pickFile.mockResolvedValueOnce(named("数学 第1回.pdf"));
    await click(button("ファイルを選ぶ"));

    expect(pickFile).toHaveBeenCalledExactlyOnceWith("pdf");
    expect(onImport).not.toHaveBeenCalled();
    expect(dialog().querySelector("figcaption")?.textContent).toBe("数学 第1回.pdf");
    expect(dialog().querySelector("figure img")?.getAttribute("src")).toBe("blob:page");
    expect(button("別のファイルを選ぶ")).toBeTruthy();
    expect(main().disabled).toBe(false);
    expect(document.activeElement).toBe(main());

    await click(main());
    expect(onImport).toHaveBeenCalledExactlyOnceWith({ kind: "pdf", place: "fresh", files: [expect.objectContaining({ name: "数学 第1回.pdf" })] }, expect.any(Function), expect.any(AbortSignal));
    expect(onClose).toHaveBeenCalledOnce();
    expect(readLastTransfer("import")).toBe("pdf");
  });

  it("keeps what was chosen when the picker is closed again, and shows only the name when no page can be drawn", async () => {
    picture.mockResolvedValue(null);
    await open();
    await drop(named("教材.pdf"));
    expect(dialog().querySelector("figure img")).toBeNull();
    pickFile.mockResolvedValueOnce(null);
    await click(button("別のファイルを選ぶ"));
    expect(dialog().querySelector("figcaption")?.textContent).toBe("教材.pdf");
    expect(main().disabled).toBe(false);
  });

  it("moves to the row a dropped file belongs to, and refuses a file no row takes", async () => {
    await open();
    await drop(named("問題.tex"));
    expect(chosen()).toBe("tex");
    expect(dialog().textContent).toContain("問題.tex");
    await drop(named("図1.png", "image/png"), named("図2.png", "image/png"), named("メモ.txt"));
    expect(chosen()).toBe("image");
    expect([...dialog().querySelectorAll("figcaption")].map((name) => name.textContent)).toEqual(["図1.png", "図2.png"]);
    await drop(named("名簿.docx"));
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("「名簿.docx」は取り込めない形式です");
    expect(main().disabled).toBe(true);
    expect(onImport).not.toHaveBeenCalled();
  });

  it("forgets the file when another kind is chosen", async () => {
    await open();
    await drop(named("教材.pdf"));
    await click(row("tex"));
    expect(dialog().textContent).not.toContain("教材.pdf");
    expect(main().disabled).toBe(true);
  });

  it("says before the press where it goes, and offers both where both are possible", async () => {
    await open(INSIDE, { wanted: { kind: "sigma" } });
    const places = () => [...dialog().querySelectorAll('[role="group"] button')].map((place) => `${place.textContent}${place.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
    expect(places()).toEqual(["この教材*", "新しい教材"]);
    await click(button("新しい教材"));
    await drop(named("教材.sigma"));
    await click(main());
    expect(onImport.mock.calls[0][0]).toMatchObject({ kind: "sigma", place: "fresh" });

    // One possible place is told as words, with the name the screen gives it.
    await open({ readsPdf: true }, { placeLabels: { fresh: "「数学」の新しい教材" } });
    expect(places()).toEqual([]);
    expect(dialog().querySelector('[role="group"][aria-label="取り込み先"]')?.textContent).toContain("「数学」の新しい教材");
  });

  it("asks where a PDF leaves room to write, and shows the first page on the paper it will be on", async () => {
    await open({ ...INSIDE, notebook: { pdfRoom: "below" } });
    const rooms = () => dialog().querySelector('[role="group"][aria-label="書き込む余白"]');
    const paper = () => { const { style } = dialog().querySelector("figure img")!.parentElement as HTMLElement; return [style.getPropertyValue("--wide"), style.getPropertyValue("--tall")]; };
    expect(rooms()?.nextElementSibling?.getAttribute("aria-label")).toBe("取り込み先");
    await click(row("goodnotes"));
    expect(rooms()).toBeNull();
    await drop(named("教材.pdf"));
    expect(button("下").getAttribute("aria-pressed")).toBe("true");
    expect(paper()).toEqual(["1", "1.5"]);
    await click(button("右"));
    expect(paper()).toEqual(["1.6", "1"]);
    onImport.mockReturnValueOnce(new Promise(() => {}));
    await click(main());
    expect(onImport.mock.calls[0][0]).toMatchObject({ kind: "pdf", room: "beside" });
    expect(button("なし").disabled).toBe(true);
  });

  it("neither asks nor adds room where a PDF is taken apart into a material", async () => {
    await open();
    await drop(named("教材.pdf"));
    expect(dialog().querySelector('[role="group"][aria-label="書き込む余白"]')).toBeNull();
    const { style } = dialog().querySelector("figure img")!.parentElement as HTMLElement;
    expect([style.getPropertyValue("--wide"), style.getPropertyValue("--tall")]).toEqual(["1", "1"]);
    await click(main());
    expect(onImport.mock.calls[0][0].room).toBeUndefined();
  });

  it("starts from the asked kind and place, then from the one used last", async () => {
    window.localStorage.setItem("sigma-studio:last-import-kind", "tex");
    await open(INSIDE, { wanted: { kind: "sigma", place: "fresh" } });
    expect(chosen()).toBe("sigma");
    expect(button("新しい教材").getAttribute("aria-pressed")).toBe("true");
    await act(async () => root.render(null));
    await open();
    expect(chosen()).toBe("tex");
  });

  it("stays open with the reason when it fails, and turns to a new material when this one cannot take it", async () => {
    await open(INSIDE, { wanted: { kind: "sigma" } });
    await drop(named("教材.sigma"));
    onImport.mockResolvedValueOnce({ error: "この教材には入れられない内容です。", freshOnly: true }).mockResolvedValueOnce({ error: "読めません" }).mockResolvedValueOnce("cancelled");
    await click(main());
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("この教材には入れられない内容です。");
    expect(button("新しい教材").getAttribute("aria-pressed")).toBe("true");
    await click(main());
    expect(onImport.mock.calls[1][0].place).toBe("fresh");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("読めません");
    await click(main());
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(readLastTransfer("import")).toBeNull();
  });

  it("shows how far a slow conversion is and cannot be pressed twice", async () => {
    let finish!: (outcome: ImportOutcome) => void;
    onImport.mockImplementationOnce((_request, report) => {
      report("PDFを取り込んでいます… (1/3)");
      return new Promise((resolve) => { finish = resolve; });
    });
    await open();
    await drop(named("教材.pdf"));
    await click(main());
    expect(dialog().textContent).toContain("PDFを取り込んでいます… (1/3)");
    expect(button("取り込んでいます").disabled).toBe(true);
    await drop(named("別.pdf"));
    expect(dialog().textContent).toContain("教材.pdf");
    await act(async () => finish("imported"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("gives up an import whose dialog is closed before it ends", async () => {
    let finish!: (outcome: ImportOutcome) => void;
    onImport.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await open();
    await drop(named("教材.pdf"));
    await click(main());
    const [, , signal] = onImport.mock.calls[0];
    expect(signal.aborted).toBe(false);
    await act(async () => root.render(null));
    expect(signal.aborted).toBe(true);
    await act(async () => finish("imported"));
    expect(onClose).not.toHaveBeenCalled();
    expect(readLastTransfer("import")).toBeNull();
  });

  it("takes pasted text once it says something, and explains text it cannot read", async () => {
    await open(INSIDE, { wanted: { kind: "text" } });
    expect(main().disabled).toBe(true);
    await type("{ \"version\": ");
    await click(main());
    expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
    expect(onImport).not.toHaveBeenCalled();
    await type("\\section{二次関数}");
    expect(dialog().querySelector('[role="alert"]')).toBeNull();
    await click(main());
    expect(onImport.mock.calls[0][0]).toMatchObject({ kind: "text", place: "here", files: [expect.any(File)] });
  });

  it("opens the picker with Enter in the list until a file is chosen", async () => {
    await open();
    const enter = () => act(async () => {
      row("pdf").focus();
      row("pdf").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    pickFile.mockResolvedValueOnce(named("教材.pdf"));
    await enter();
    expect(pickFile).toHaveBeenCalledOnce();
    expect(onImport).not.toHaveBeenCalled();
    await enter();
    expect(pickFile).toHaveBeenCalledOnce();
    expect(onImport).toHaveBeenCalledOnce();
  });

  it("closes first and leaves the choice of the file to an extension", async () => {
    const runExtension = vi.fn();
    const extensions = [{ extensionId: "sample-tool", name: "見本の道具", sections: [{ entries: [{ type: "button" as const, id: "import-sample", label: "見本を取り込む" }] }] }];
    await open({ ...INSIDE, extensions, runExtension });
    await click(row("sample-tool/import-sample"));
    expect(button("ファイルを選ぶ")).toBeUndefined();
    expect(main().disabled).toBe(false);
    await click(main());
    expect(onClose).toHaveBeenCalledOnce();
    expect(runExtension).toHaveBeenCalledExactlyOnceWith("sample-tool", "import-sample");
    expect(onImport).not.toHaveBeenCalled();
    expect(readLastTransfer("import")).toBe("sample-tool/import-sample");
  });
});
