// @vitest-environment happy-dom
import { act, Fragment, StrictMode, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { DesktopDocumentMetadata, DesktopAiResourceManifestEntry } from "@/types/desktop";
import { imageAnnotationDefaultInstruction, imageToSigmaDocDefaultInstruction } from "@/lib/ai/ai-edit-runtime";
import type { AiEditAttachment } from "@/lib/ai/sigma-doc-agent-tools";
import { selectVisibleOverlayAnnotations, swapAnnotationDefaultInstruction, useAiChatComposer, type AiChatComposerOptions, type AiChatComposerController } from "./use-ai-chat-composer";

vi.mock("@/lib/desktop-bridge", () => ({ getDesktopBridge: vi.fn() }));
let root: Root | null;
let container: HTMLDivElement;
let composer: AiChatComposerController;
let renders: number;
const pendingReaders: Reader[] = [];
class Reader extends EventTarget {
  result = "";
  aborted = false;
  readAsDataURL() { pendingReaders.push(this); }
  abort() { this.aborted = true; this.dispatchEvent(new Event("abort")); }
  finish() { this.result = "data:application/pdf;base64,JVBERg=="; this.dispatchEvent(new Event("load")); }
}
function options(overrides: Partial<AiChatComposerOptions> = {}): AiChatComposerOptions {
  return {
    document: createBlankDocument(), documentIdentityKey: "file-current", documentWorkspaceId: "workspace",
    selectedId: null, reference: null, overlaySelection: { selectedCount: 0, selectedShapeIds: [], selectedShapes: [], selectedAssets: {}, locked: false, hidden: false, grouped: false, canAlign: false, canDistribute: false, canStyleStroke: false, canStyleFill: false, canStyleLine: false, canStyleLineEndpoints: false, arrowheadStart: null, arrowheadEnd: null, fill: { kind: "none" } },
    provider: "chatgpt", refreshRuntimeModels: vi.fn(async () => undefined), ...overrides,
  };
}
function file(fileId: string, title = fileId): DesktopDocumentMetadata {
  return { fileId, title, workspaceId: "workspace", folderId: null, docId: fileId, revision: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
}
function Probe(props: AiChatComposerOptions) {
  const current = useAiChatComposer(props);
  useLayoutEffect(() => { composer = current; renders++; });
  return null;
}
function mount(props = options(), Mode: typeof StrictMode | typeof Fragment = StrictMode) {
  root!.render(<Mode><Probe {...props} /></Mode>);
}
/** Closes the field, and opens the next one. */
async function openAnew(props = options(), Mode?: typeof StrictMode | typeof Fragment) {
  await act(async () => root!.unmount());
  root = createRoot(container);
  await act(async () => mount(props, Mode));
}
function selectFile() {
  composer.view.handleAttachmentFiles([new File(["%PDF"], "worksheet.pdf", { type: "application/pdf" })] as unknown as FileList);
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  vi.stubGlobal("FileReader", Reader);
  pendingReaders.length = 0;
  renders = 0;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.mocked(getDesktopBridge).mockReturnValue({ storage: { listFiles: vi.fn(async () => []), loadDocument: vi.fn(async () => createBlankDocument()) } } as unknown as ReturnType<typeof getDesktopBridge>);
});
afterEach(() => { act(() => root?.unmount()); root = null; container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("aborts a pending file on reset and keeps the next room's instruction", async () => {
  await act(async () => mount());
  await act(async () => selectFile());
  const reader = pendingReaders[0];
  await act(async () => { composer.actions.resetComposerState(); composer.actions.setInstruction("新しい会話"); });
  expect(reader.aborted).toBe(true);
  await act(async () => reader.finish());
  expect(composer.draft.attachments).toEqual([]);
  expect(composer.draft.instruction).toBe("新しい会話");
  expect(composer.composerError).toBeNull();
});

it("aborts the live reader created after reset when the panel unmounts", async () => {
  await act(async () => mount());
  await act(async () => composer.actions.resetComposerState());
  await act(async () => selectFile());
  const reader = pendingReaders[0];
  await act(async () => { root!.unmount(); root = null; });
  const committedRenders = renders;
  expect(reader.aborted).toBe(true);
  await act(async () => reader.finish());
  expect(renders).toBe(committedRenders);
  expect(composer.draft.attachments).toEqual([]);
});

it("accepts a current PDF attachment and clears the submitted draft", async () => {
  await act(async () => mount());
  await act(async () => selectFile());
  await act(async () => pendingReaders[0].finish());
  expect(composer.draft.attachments).toMatchObject([{ name: "worksheet.pdf", mimeType: "application/pdf" }]);
  expect(composer.draft.instruction.length).toBeGreaterThan(0);
  await act(async () => composer.actions.clearComposerAfterSubmit());
  expect(composer.draft.instruction).toBe("");
  expect(composer.draft.attachments).toEqual([]);
});

it("hands the unsent files and text over once, to the next field of the same document", async () => {
  await act(async () => mount());
  await act(async () => selectFile());
  await act(async () => pendingReaders[0].finish());
  const { attachments, instruction } = composer.draft;
  await act(async () => composer.actions.handOverDraft());
  await openAnew();
  expect(composer.draft).toMatchObject({ attachments, instruction });
  await openAnew();
  expect(composer.draft).toMatchObject({ attachments: [], instruction: "" });

  await act(async () => composer.actions.setInstruction("この教材への指示"));
  await act(async () => composer.actions.handOverDraft());
  await openAnew(options({ documentIdentityKey: "file-other" }));
  expect(composer.draft.instruction).toBe("");
});

it("brings the unsent files and text back when the chat which was closed is opened again", async () => {
  const chat = options({ chatKey: "file-current" });
  const inlineField = options();
  await act(async () => mount(chat));
  await act(async () => selectFile());
  await act(async () => pendingReaders[0].finish());
  await act(async () => composer.actions.setInstruction("書きかけ"));
  const { attachments } = composer.draft;
  expect(attachments).toHaveLength(1);

  await openAnew(inlineField);
  expect(composer.draft).toMatchObject({ attachments: [], instruction: "" });
  await openAnew(options({ chatKey: "file-other", documentIdentityKey: "file-other" }));
  expect(composer.draft).toMatchObject({ attachments: [], instruction: "" });
  await openAnew(chat);
  expect(composer.draft).toMatchObject({ attachments, instruction: "書きかけ" });

  await act(async () => composer.actions.clearComposerAfterSubmit());
  await openAnew(chat);
  expect(composer.draft).toMatchObject({ attachments: [], instruction: "" });
});

it("shows what comes from the inline field first, and the chat's own draft once that is sent", async () => {
  const chat = options({ chatKey: "file-current" });
  await act(async () => mount(chat));
  await act(async () => composer.actions.setInstruction("前の書きかけ"));
  await openAnew();
  await act(async () => composer.actions.setInstruction("その場で書いた分"));
  await act(async () => composer.actions.handOverDraft());
  // StrictMode closes a field once more right after it opens, which leaves the newer of the two.
  await openAnew(chat, Fragment);
  expect(composer.draft.instruction).toBe("その場で書いた分");
  await act(async () => composer.actions.clearComposerAfterSubmit());
  await openAnew(chat);
  expect(composer.draft.instruction).toBe("前の書きかけ");

  await act(async () => composer.actions.clearComposerAfterSubmit());
});

it("keeps the draft of each document while the open chat goes from one to the other", async () => {
  const chatOf = (fileId: string) => options({ chatKey: fileId, documentIdentityKey: fileId });
  const goTo = async (fileId: string) => {
    await act(async () => mount(chatOf(fileId)));
    // As the panel does (`AiEditPanel`).
    await act(async () => { composer.actions.resetComposerState(); composer.actions.resumeDraft(); });
  };
  await act(async () => mount(chatOf("a")));
  await act(async () => composer.actions.setInstruction("A の書きかけ"));
  await goTo("b");
  expect(composer.draft.instruction).toBe("");
  await act(async () => composer.actions.setInstruction("B の書きかけ"));
  await goTo("a");
  expect(composer.draft.instruction).toBe("A の書きかけ");
  await act(async () => composer.actions.clearComposerAfterSubmit());
  await goTo("b");
  expect(composer.draft.instruction).toBe("B の書きかけ");
  await goTo("a");
  expect(composer.draft.instruction).toBe("");
});

it("loads picker candidates once per opening and filters without more IPC", async () => {
  const listFiles = vi.fn(async () => [file("a", "数学"), file("b", "物理")]);
  vi.mocked(getDesktopBridge).mockReturnValue({ storage: { listFiles } } as unknown as ReturnType<typeof getDesktopBridge>);
  await act(async () => mount());
  await act(async () => composer.view.toggleContextMenu());
  expect(listFiles).toHaveBeenCalledTimes(1);
  await act(async () => composer.view.setContextPickerQuery("数学"));
  expect(composer.view.contextPickerDocCandidates.map(item => item.fileId)).toEqual(["a"]);
  await act(async () => composer.view.setContextPickerQuery("物理"));
  expect(composer.view.contextPickerDocCandidates.map(item => item.fileId)).toEqual(["b"]);
  expect(listFiles).toHaveBeenCalledTimes(1);
});

it("rejects the old picker request after close and reopen", async () => {
  const old = Promise.withResolvers<DesktopDocumentMetadata[]>();
  const next = Promise.withResolvers<DesktopDocumentMetadata[]>();
  const listFiles = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  vi.mocked(getDesktopBridge).mockReturnValue({ storage: { listFiles } } as unknown as ReturnType<typeof getDesktopBridge>);
  await act(async () => mount());
  await act(async () => composer.view.toggleContextMenu());
  await act(async () => composer.view.toggleContextMenu());
  await act(async () => composer.view.toggleContextMenu());
  await act(async () => next.resolve([file("current")]));
  await act(async () => old.resolve([file("stale")]));
  expect(composer.view.contextPickerDocCandidates.map(item => item.fileId)).toEqual(["current"]);
});

it("does not add a referenced document whose read finishes after a room reset", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof createBlankDocument>>();
  const loadDocument = vi.fn(() => pending.promise);
  vi.mocked(getDesktopBridge).mockReturnValue({ storage: { loadDocument, listFiles: vi.fn(async () => [file("other")]) } } as unknown as ReturnType<typeof getDesktopBridge>);
  await act(async () => mount());
  let selection: Promise<void> | void;
  await act(async () => { selection = composer.view.selectContextPickerItem({ kind: "doc", candidate: file("other") }); });
  expect(loadDocument).toHaveBeenCalledWith("other");
  await act(async () => { composer.actions.resetComposerState(); composer.actions.setInstruction("別の依頼"); });
  await act(async () => { pending.resolve(createBlankDocument()); await selection; });
  expect(composer.draft.mentionedDocuments).toEqual([]);
  expect(composer.draft.instruction).toBe("別の依頼");
});

it("keeps only the latest resource refresh and workspace/provider eligible skills", async () => {
  const old = Promise.withResolvers<{ resources: DesktopAiResourceManifestEntry[] }>();
  const latest = Promise.withResolvers<{ resources: DesktopAiResourceManifestEntry[] }>();
  const skill = (id: string, workspaceId: string | null = null): DesktopAiResourceManifestEntry => ({ id, title: id, description: "", kind: "skill", enabled: true, workspaceId, providers: ["codex"], sourcePath: `${id}/SKILL.md`, loadMode: "manual", tags: [], updatedAt: "2026-01-01" });
  // StrictMode performs setup/cleanup/setup; both old calls settle after refresh.
  const getTree = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  vi.mocked(getDesktopBridge).mockReturnValue({ aiResources: { getTree } } as unknown as ReturnType<typeof getDesktopBridge>);
  await act(async () => mount());
  await act(async () => window.dispatchEvent(new Event("sigma-ai-resources-changed")));
  await act(async () => latest.resolve({ resources: [skill("global"), skill("local", "workspace"), skill("foreign", "other-workspace")] }));
  await act(async () => old.resolve({ resources: [skill("stale")] }));
  expect(composer.draft.aiResources.map(item => item.id)).toEqual(["global", "local"]);
  expect(composer.view.contextPickerSkillCandidates.map(item => item.id)).toEqual(["global", "local"]);
});

const screenshot = (id: string) => ({ id, name: `${id}.png`, mimeType: "image/png", dataUrl: "data:image/png;base64,AA", width: 400, height: 200 });

it("shows attachments prepared outside the composer, and a draft reset does not drop them", async () => {
  await act(async () => mount(options({ pendingAttachments: [screenshot("shot-1")] })));
  expect(composer.draft.attachments.map((attachment) => attachment.id)).toEqual(["shot-1"]);
  expect(composer.view.attachments.map((attachment) => attachment.id)).toEqual(["shot-1"]);
  // 会話の切り替えや開き直しの下書き作り直し。範囲スクリーンショットはここを通っても残る。
  await act(async () => composer.actions.resetComposerState());
  expect(composer.draft.attachments.map((attachment) => attachment.id)).toEqual(["shot-1"]);
});

it("puts outside attachments first and counts them against the attachment limit", async () => {
  await act(async () => mount(options({ pendingAttachments: [screenshot("shot-1"), screenshot("shot-2"), screenshot("shot-3")] })));
  await act(async () => selectFile());
  await act(async () => pendingReaders[0].finish());
  expect(composer.draft.attachments.map((attachment) => attachment.id).slice(0, 3)).toEqual(["shot-1", "shot-2", "shot-3"]);
  expect(composer.draft.attachments).toHaveLength(4);
  // 4 枚目まで埋まったので、これ以上は足せない。
  await act(async () => selectFile());
  expect(pendingReaders).toHaveLength(1);
  expect(composer.composerError).not.toBeNull();
});

it("removes an outside attachment through its owner, not from the draft", async () => {
  const onRemovePendingAttachment = vi.fn();
  await act(async () => mount(options({ pendingAttachments: [screenshot("shot-1")], onRemovePendingAttachment })));
  await act(async () => composer.view.removeAttachment("shot-1"));
  expect(onRemovePendingAttachment).toHaveBeenCalledWith("shot-1");
});

it("tells the owner the outside attachments were used up when the draft is submitted", async () => {
  const onPendingAttachmentsSent = vi.fn();
  await act(async () => mount(options({ pendingAttachments: [screenshot("shot-1")], onPendingAttachmentsSent })));
  await act(async () => composer.actions.clearComposerAfterSubmit());
  expect(onPendingAttachmentsSent).toHaveBeenCalledTimes(1);
});

it("swaps only the untouched image default text when comments are added or all removed", () => {
  expect(swapAnnotationDefaultInstruction(imageToSigmaDocDefaultInstruction(), true)).toBe(imageAnnotationDefaultInstruction());
  expect(swapAnnotationDefaultInstruction(imageAnnotationDefaultInstruction(), false)).toBe(imageToSigmaDocDefaultInstruction());
  // 利用者が書いた指示は書き換えない。
  expect(swapAnnotationDefaultInstruction("この図の色を変えて", true)).toBe("この図の色を変えて");
  expect(swapAnnotationDefaultInstruction("", true)).toBe("");
});

it("sends comments on a region screenshot back to its owner outside the draft", async () => {
  const screenshot: AiEditAttachment = { id: "shot", name: "screenshot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA" };
  const onSetPendingAttachmentAnnotations = vi.fn();
  await act(async () => mount(options({ pendingAttachments: [screenshot], onSetPendingAttachmentAnnotations })));
  const note = { id: "n1", x: 0.5, y: 0.5, comment: "ここ" };
  await act(async () => composer.view.setAttachmentAnnotations("shot", [note]));
  expect(onSetPendingAttachmentAnnotations).toHaveBeenCalledWith("shot", [note]);
});

it("keeps comments on an attachment it owns in the draft until the draft is sent", async () => {
  await act(async () => mount());
  await act(async () => composer.view.handleAttachmentFiles([new File(["png"], "photo.png", { type: "image/png" })] as unknown as FileList));
  await act(async () => { pendingReaders[0]!.result = "data:image/png;base64,AA"; pendingReaders[0]!.dispatchEvent(new Event("load")); });
  await vi.waitFor(() => expect(composer.draft.attachments).toHaveLength(1));
  expect(composer.draft.instruction).toBe(imageToSigmaDocDefaultInstruction());
  const id = composer.draft.attachments[0]!.id;
  await act(async () => composer.view.setAttachmentAnnotations(id, [{ id: "n1", x: 0.2, y: 0.3, comment: "この部分" }]));
  expect(composer.draft.attachments[0]?.annotations).toEqual([{ id: "n1", x: 0.2, y: 0.3, comment: "この部分" }]);
  expect(composer.draft.instruction).toBe(imageAnnotationDefaultInstruction());
  await act(async () => composer.actions.clearComposerAfterSubmit());
  expect(composer.draft.attachments).toEqual([]);
});

it("drops shape-preview comments once the shape's preview changes, so they never point at the wrong place", () => {
  const note = { id: "n1", x: 0.4, y: 0.4, comment: "ここ" };
  const stored = { "shape:a": { previewSvg: "<svg>before</svg>", annotations: [note] } };
  const preview = (svg: string) => ({ referenceKey: "shape:a", shapeCount: 1, preview: { svg, width: 100, height: 50 } });
  expect(selectVisibleOverlayAnnotations(stored, [preview("<svg>before</svg>")])).toEqual({ "shape:a": [note] });
  // 図形を動かしてプレビューが変わった / 選択が外れた。
  expect(selectVisibleOverlayAnnotations(stored, [preview("<svg>moved</svg>")])).toEqual({});
  expect(selectVisibleOverlayAnnotations(stored, [])).toEqual({});
});

it("refuses an iPhone HEIC photo with a clear message and still attaches the other files", async () => {
  await act(async () => mount());
  await act(async () => composer.view.handleAttachmentFiles([
    new File(["heic"], "IMG_0001.HEIC", { type: "" }),
    new File(["%PDF"], "練習問題1.pdf", { type: "application/pdf" }),
  ] as unknown as FileList));
  // HEIC は読み込みもしない (FileReader は PDF の 1 つだけ)。
  expect(pendingReaders).toHaveLength(1);
  await act(async () => pendingReaders[0].finish());
  expect(composer.draft.attachments.map((attachment) => attachment.name)).toEqual(["練習問題1.pdf"]);
  expect(composer.composerError).toContain("IMG_0001.HEIC");
  expect(composer.composerError).toContain("HEIC");

  await act(async () => composer.view.handleAttachmentFiles([new File(["heif"], "photo.jpg.heif", { type: "image/heif" })] as unknown as FileList));
  expect(pendingReaders).toHaveLength(1);
  expect(composer.composerError).toContain("photo.jpg.heif");
});

it("refuses an oversized PDF before reading it, and says what to do", async () => {
  await act(async () => mount());
  const huge = new File(["%PDF"], "教科書.pdf", { type: "application/pdf" });
  Object.defineProperty(huge, "size", { value: 90 * 1024 * 1024 + 1 });
  await act(async () => composer.view.handleAttachmentFiles([huge] as unknown as FileList));
  expect(pendingReaders).toHaveLength(0);
  expect(composer.composerError).toContain("教科書.pdf");
  expect(composer.composerError).toContain("90MB");
});
