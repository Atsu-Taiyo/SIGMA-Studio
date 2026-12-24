// @vitest-environment jsdom
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ImportRequest } from "@/components/transfer/ImportDialog";
import { preparePhoto } from "@/components/editor/notebook/prepare-photo";
import type { SigmaDocument } from "@/features/document";
import { pastedDocumentFile } from "@/lib/document-text-transfer";
import type { PdfRoom } from "@/lib/goodnotes/pdf-room";
import { inkShapes } from "@/lib/notebook-ink";
import { importFresh, openArchive } from "../../import";
import { storeChoices, storedChoices } from "../../new-note";

vi.mock("@/components/editor/notebook/prepare-photo", () => ({ preparePhoto: vi.fn() }));

/** What the page asks of the app (`Import.swift`), and what the app answers: two pages for every PDF. */
interface Asked { begin?: string; pdf?: string; page?: number; path?: string[]; json?: string }
const PICTURE = "data:image/png;base64,iVBORw0KGgo=";
let asked: Asked[], sent: object[], opening: boolean[], answer: (message: Asked) => unknown;
const opens = (event: Event) => { opening.push((event as CustomEvent<boolean>).detail); };
beforeEach(() => {
  asked = []; sent = []; opening = [];
  answer = ({ pdf }) => pdf ? { src: PICTURE, width: 595.28, height: 841.89, count: 2 } : true;
  Object.assign(window, { webkit: { messageHandlers: {
    convert: { postMessage: async (message: Asked) => { asked.push(message); return answer(message); } },
    notebook: { postMessage: (message: object) => sent.push(message) },
  } } });
  window.addEventListener("sigma-loading", opens);
});
afterEach(() => {
  window.removeEventListener("sigma-loading", opens);
  Reflect.deleteProperty(window, "webkit");
  localStorage.removeItem("sigma-notebook-new");
});

const material: SigmaDocument = {
  version: "2.0", docId: "doc_pc", metadata: { title: "速さ 3/4" }, updatedAt: "2026-12-01T00:00:00.000Z",
  content: [{ type: "paragraph", id: "p_1", children: [{ type: "text", text: "平均の速さを求めよ。" }] }],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
};
const file = (name: string, ...content: BlobPart[]) => new File(content, name);
async function take(kind: string, files: File[], stop = new AbortController(), room?: PdfRoom) {
  const steps: string[] = [], request: ImportRequest = { kind, place: "fresh", files, room };
  const outcome = await importFresh(request, step => { steps.push(step); }, stop.signal);
  return { outcome, steps, notes: asked.filter(one => one.path).map(({ path, json }) => ({ path, doc: JSON.parse(json!) as SigmaDocument })) };
}
const paper = (doc: SigmaDocument) => Object.values(doc.pageLayout!.pageSize!).map(side => Math.round(side));

it("a material becomes a note of its own, whose name fits a file, and the app opens it", async () => {
  const { outcome, notes } = await take("text", [pastedDocumentFile({ kind: "sigmadoc", value: material, text: JSON.stringify(material) }, "貼り付けた教材")]);
  expect(outcome).toBe("imported");
  // The app takes the ending off (`Import.swift`).
  expect(notes.map(note => note.path)).toEqual([["速さ 3-4.sigma"]]);
  expect(notes[0].doc).toMatchObject({ version: "2.0", content: material.content });
  expect(notes[0].doc.docId).not.toBe(material.docId);
  expect(sent).toEqual([{ action: "imported", report: "" }]);
  expect(opening).toEqual([true]);
});

it("what had to be mended is told once the note is there", async () => {
  const broken = { ...material, pageLayout: { overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [{ id: "bad", type: "geo", x: "a" }] } } } };
  expect((await take("text", [file("貼り付けた教材.sigma", JSON.stringify(broken))])).outcome).toBe("imported");
  expect(sent).toEqual([{ action: "imported", report: expect.stringContaining("元") }]);
});

it("a PDF gets the room to write which is chosen in the dialog, and tells how far it is", async () => {
  const { outcome, steps, notes: [{ path, doc }] } = await take("pdf", [file("第3章.pdf", "%PDF-1.4")], undefined, "beside");
  expect(outcome).toBe("imported");
  expect(path).toEqual(["第3章.pdf"]);
  expect(paper(doc)).toEqual([336, 297]);
  expect(steps).toEqual(["1 / 2 ページ", "2 / 2 ページ"]);
  // The file goes to the app once, not with every page.
  expect(asked.filter(one => one.pdf).map(one => "bytes" in one)).toEqual([true, false]);
  // The next PDF is offered the same.
  expect(storedChoices().room).toBe("beside");
});

it("photos become the pages of one note, as wide as A4. One which cannot be read is named", async () => {
  vi.mocked(preparePhoto).mockImplementation(async ({ name }) => name === "壊れた.jpg" ? undefined
    : { src: PICTURE, mimeType: "image/jpeg", bytes: 9, ...(name === "横.jpg" ? { width: 2400, height: 1200 } : { width: 1200, height: 2400 }) });
  const { outcome, steps, notes } = await take("image", ["縦.jpg", "壊れた.jpg", "横.jpg"].map(name => file(name, "jpeg")));
  expect(outcome).toBe("imported");
  expect(notes.map(note => note.path)).toEqual([["縦.pdf"]]);
  expect(steps).toEqual(["1 / 3 ページ", "2 / 3 ページ", "3 / 3 ページ"]);
  const [{ doc }] = notes;
  expect(paper(doc)).toEqual([210, 420]);
  const pictures = inkShapes(doc);
  expect(pictures.map(picture => [picture.type, picture.stackLayer])).toEqual([["image", "background"], ["image", "background"]]);
  expect(sent).toEqual([{ action: "imported", report: "壊れた.jpg　この画像は読み込めませんでした" }]);
  // The app draws nothing here.
  expect(asked.some(one => one.pdf)).toBe(false);
});

it("an archive keeps its folders, and names what stayed out", async () => {
  const zip = new JSZip().file("数学/一.sigma", JSON.stringify(material)).file("二.sigma", JSON.stringify(material)).file("メモ.docx", "?");
  const { outcome, steps, notes } = await take("goodnotes", [file("バックアップ.zip", await zip.generateAsync({ type: "uint8array" }) as BlobPart)]);
  expect(outcome).toBe("imported");
  expect(asked[0]).toEqual({ begin: "バックアップ.zip" });
  expect(notes.map(note => note.path)).toEqual([["数学", "一.sigma"], ["二.sigma"]]);
  expect(steps).toEqual(["1冊目", "2冊目", "3冊目"]);
  expect(sent).toEqual([{ action: "imported", report: expect.stringMatching(/^メモ\.docx　/) }]);
});

it("the dialog says why nothing came of a file, and the app ends the import without a word", async () => {
  const { outcome, notes } = await take("powerPoint", [file("授業.pptx", "broken")]);
  expect(outcome).toEqual({ error: expect.stringContaining("PowerPointのファイルを開けませんでした。") });
  expect(notes).toEqual([]);
  expect(sent).toEqual([{ action: "imported", operation: "close" }]);
  expect(opening).toEqual([]);

  answer = ({ path }) => { if (path) throw new Error("DISK_FULL"); return true; };
  sent = [];
  expect((await take("sigma", [file("教材.sigma", JSON.stringify(material))])).outcome).toEqual({ error: "保存できませんでした" });
  expect(sent).toEqual([{ action: "imported", operation: "close" }]);
});

it("an import does not begin while another one goes on", async () => {
  const busy = "前の取り込みが終わるのを待って、もう一度お試しください。";
  answer = () => { throw new Error(busy); };
  expect((await take("pdf", [file("第3章.pdf", "%PDF-1.4")])).outcome).toEqual({ error: busy });
  expect(asked).toEqual([{ begin: "第3章.pdf" }]);
  expect(sent).toEqual([]);
});

it("who closes the dialog stops the import: nothing is made of what was read", async () => {
  const stop = new AbortController(), draws = answer;
  answer = message => { if (message.pdf) stop.abort(); return draws(message); };
  const { outcome, notes } = await take("pdf", [file("第3章.pdf", "%PDF-1.4")], stop);
  expect(outcome).toBe("cancelled");
  expect(asked.filter(one => one.pdf)).toHaveLength(1);
  expect(notes).toEqual([]);
  expect(sent).toEqual([{ action: "imported", operation: "close" }]);
});

it("a PDF from another app comes in as it is, whatever room was chosen last", async () => {
  storeChoices({ ...storedChoices(), room: "beside" });
  await openArchive(new CustomEvent("sigma-import", { detail: { name: "第3章.pdf", base64: btoa("%PDF-1.4") } }));
  const { path, json } = asked.find(one => one.path)!;
  expect(path).toEqual(["第3章.pdf"]);
  expect(paper(JSON.parse(json!))).toEqual([210, 297]);
  expect(sent).toEqual([{ action: "imported", report: "" }]);
});
