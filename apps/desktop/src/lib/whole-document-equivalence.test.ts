import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript-compiler-api";
import { describe, expect, it, vi } from "vitest";

import { ensurePageLayout, type SigmaDocument } from "@/features/document";
import { areSigmaDocumentsEquivalent, sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { mapInkStrokes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { eraseStrokes, noteWithStrokes, writeStrokes, writeText } from "../../tests/helpers/handwriting";
import { getModuleSpecifiers, parseTypeScriptSource } from "../../tests/helpers/source-dependencies";

import { areWholeDocumentsEquivalent, wholeDocumentFingerprint } from "./whole-document-equivalence";

const desktopRoot = fileURLToPath(new URL("../../", import.meta.url));
const same = (left: SigmaDocument, right: SigmaDocument) => {
  const answer = areWholeDocumentsEquivalent(left, right);
  // 指紋は、いつも同じ答えになる。
  expect(wholeDocumentFingerprint(left) === wholeDocumentFingerprint(right)).toBe(answer);
  return answer;
};
/** ファイルに保存して、読み直した教材。 */
const readAgain = (document: SigmaDocument) => ensurePageLayout(parseSigmaDocument(JSON.parse(JSON.stringify(document))));

/** 型にある項目を、全部持つ教材。 */
function fullDocument(): SigmaDocument {
  const note = ensurePageLayout(noteWithStrokes("a1", "a2")), blank = note.pageLayout!;
  const picture = (id: string) => ({ id, type: "image", props: { w: 64, h: 48, name: "figure.png", isAnimated: false, mimeType: "image/png", src: "data:image/png;base64,iVBORw0KGgo=", fileSize: 8 } });
  const region = (id: string) => ({ enabled: true, heightMm: 12, offsetMm: 8, showOnFirstPage: true, blocks: [{ type: "paragraph", id, children: [{ type: "text", text: id }] }] });
  const overlay = blank.overlay!, snapshot = overlay.overlaySnapshot!;
  return {
    ...note,
    metadata: { ...note.metadata, texPreamble: "\\newcommand{\\R}{\\mathbb{R}}" },
    outputProfiles: { student: { showHints: true }, teacher: { showSolutions: true }, answerBook: {} },
    comments: [{ id: "c1", anchor: { type: "block", blockId: "a" }, messages: [{ id: "m1", body: [{ type: "text", text: "直す" }], createdAt: "2026-12-24T00:00:00.000Z" }], createdAt: "2026-12-24T00:00:00.000Z" }],
    pageLayout: {
      ...blank, header: region("h"), footer: region("f"),
      overlay: { ...overlay, overlaySnapshot: {
        ...snapshot,
        shapes: [...snapshot.shapes, { id: "image", type: "image", x: 10, y: 20, props: { assetId: "used", w: 64, h: 48 } }],
        assets: { used: picture("used"), unused: picture("unused") },
      } },
    },
    updatedAt: "2026-12-24T00:00:00.000Z",
  } as SigmaDocument;
}

/** 教材の値を 1 つずつ、それだけ変えたもの。 */
function* oneChange(value: unknown, at: string, put: (next: unknown) => unknown): Generator<[string, SigmaDocument]> {
  if (value === null || typeof value !== "object") {
    yield [at, put(typeof value === "number" ? value + 1 : typeof value === "boolean" ? !value : `${String(value)}#`) as SigmaDocument];
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const where = Array.isArray(value) ? `${at}[${key}]` : at ? `${at}.${key}` : key;
    yield* oneChange(child, where, (next) => put(Array.isArray(value) ? value.with(Number(key), next) : { ...value, [key]: next }));
  }
}

describe("the same document (MISS.md R41)", () => {
  it("compares every item of the document but the time of its last save and pictures that nothing uses", () => {
    const document = fullDocument(), unseen: string[] = [];
    for (const [at, changed] of oneChange(document, "", (next) => next)) if (same(document, changed)) unseen.push(at);
    expect(unseen.filter((at) => !at.startsWith("pageLayout.overlay.overlaySnapshot.assets.unused."))).toEqual(["updatedAt"]);
  });

  it("has a sample with every item of the document's type, so an item added to the type is compared too", () => {
    const source = parseTypeScriptSource(readFileSync(path.join(desktopRoot, "src/features/document/model/document.ts"), "utf8"));
    const declared = source.statements.find((node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === "SigmaDocument")!;
    const items = declared.members.map((member) => (member.name as ts.Identifier).text);
    expect(items).toContain("ink");
    // ここで落ちたら、型に足した項目を `fullDocument` にも足す。上の試験が、その中まで比べているかを確かめる。
    expect(Object.keys(fullDocument()).sort()).toEqual(items.sort());
  });

  it("sees strokes, which the comparison with the shared server leaves out", () => {
    const note = noteWithStrokes("a1", "a2");
    const changes = {
      written: writeStrokes(note, "a3"), erased: eraseStrokes(note, "a1"),
      recolored: mapInkStrokes(note, (stroke) => ({ ...stroke, color: "#d00000" })),
    };
    for (const changed of Object.values(changes)) {
      expect(areSigmaDocumentsEquivalent(note, changed)).toBe(true);
      expect(sigmaDocumentContentFingerprint(note)).toBe(sigmaDocumentContentFingerprint(changed));
      expect(same(note, changed)).toBe(false);
    }
  });

  it("calls a note read back from its file the one that was saved, whatever the order of its keys", () => {
    const note = ensurePageLayout(writeText(noteWithStrokes("a1", "a2"), "a", "書いた文"));
    expect(same(note, readAgain({ ...note, updatedAt: "2026-12-24T00:00:00.000Z" }))).toBe(true);
    expect(same(note, Object.fromEntries(Object.entries(note).reverse()) as unknown as SigmaDocument)).toBe(true);
    expect(same(note, readAgain(writeStrokes(note, "a3")))).toBe(false);
  });

  it("looks only at the strokes that changed, however many there are", () => {
    const read = vi.fn();
    const note = mapInkStrokes(noteWithStrokes("a1", "a2", "a3"), (stroke) => Object.defineProperty({ ...stroke }, "data", {
      enumerable: true, get() { read(stroke.id); return stroke.data; },
    }));
    wholeDocumentFingerprint(note);
    const written = writeStrokes(note, "a4"), typed = writeText(note, "a", "打った文"), erased = eraseStrokes(note, "a2");
    read.mockClear();
    for (const changed of [written, typed, erased]) expect(same(note, changed)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the comparison that leaves the strokes out", () => {
  it("is used only for what is compared with the shared server", () => {
    const files = ["src", "electron", "mcp", "cli"].flatMap((directory) => readdirSync(path.join(desktopRoot, directory), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file)).map((file) => path.posix.join(directory, ...file.split(path.sep))));
    expect(files.length).toBeGreaterThan(1_000);
    const users = files.filter((file) => {
      const source = readFileSync(path.join(desktopRoot, file), "utf8");
      return source.includes("document-equivalence") && getModuleSpecifiers(source, {
        allowComputed: true, resolveFrom: { sourceFile: path.join(desktopRoot, file), sourceRoot: path.join(desktopRoot, "src") },
      }).includes("@/lib/document-equivalence");
    });
    // 共有サーバーの本文とハッシュは、手書きを含まない。ほかの所で「変わっていない」を決めるときは whole-document-equivalence.ts を使う。
    expect(users.sort()).toEqual([
      "cli/batch-apply.ts", "cli/batch-plan.ts", "cli/create-shared.ts", "cli/edit-recovery.ts", "cli/shared-tools.ts",
      "electron/collaboration/sessions.ts",
    ]);
  });
});
