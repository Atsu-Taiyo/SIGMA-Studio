// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "@/components/editor/page-overlay-types";
import { registerInlineMathDraftCommit } from "@/components/tiptap/inline-math-draft-commit";
import type { SigmaDocument } from "@/features/document";
import type { DocumentSessionHost } from "@/features/document-session/contracts";
import { createBlankDocument } from "@/lib/blank-document";
import { createTranslator } from "@/lib/i18n/translator";
import { convertToSections } from "@/lib/notebook";
import type { BrowserStoreBackend } from "@/lib/runtime/browser/store-backend";
import { fromBase64, toBase64 } from "../model/protocol";
import { SharedDocument } from "../model/shared-document";
import type { ObjectValue } from "../model/value";
import type { RendererDocumentSession } from "../renderer/session";
import type { BrowserSharedRecord } from "./journal";
import { KeptCopies } from "./kept-copies";
import { SharedWebApp } from "./SharedWebApp";

const id = "00000000-0000-4000-8000-000000000001", actor = "alice";
/** This browser: what it keeps outlives the page. The functions are asked before each use of its storage, and can fail or take their time. */
const browser = vi.hoisted(() => ({
  records: new Map<string, unknown>(), copies: undefined as unknown, editors: 0, host: undefined as unknown,
  beforeRecord: undefined as (() => Promise<void>) | undefined, beforeCopies: undefined as ((mode: "read" | "write") => void) | undefined,
}));
vi.mock("./journal", () => ({ createSharedBrowserStore: () => ({
  get: async (actor: string, id: string) => structuredClone(browser.records.get(`${actor}/${id}`)),
  put: async (record: BrowserSharedRecord) => { await browser.beforeRecord?.(); browser.records.set(`${record.actorId}/${record.sharedDocumentId}`, structuredClone(record)); },
}) }));
vi.mock("@/lib/runtime/browser/idb-backend", async () => {
  const { createMemoryStoreBackend } = await vi.importActual<typeof import("@/lib/runtime/browser/memory-backend")>("@/lib/runtime/browser/memory-backend");
  return { createIndexedDbStoreBackend: ({ stores }: { stores: string[] }): BrowserStoreBackend<string> => {
    const kept = (browser.copies ??= createMemoryStoreBackend(stores)) as BrowserStoreBackend<string>;
    return {
      read: async (stores, run) => { browser.beforeCopies?.("read"); return kept.read(stores, run); },
      write: async (stores, run) => { browser.beforeCopies?.("write"); return kept.write(stores, run); },
    };
  } };
});
vi.mock("@/components/editor/EditorShell", () => ({ EditorShell: ({ sessionHost, embeddedHost }: { sessionHost: DocumentSessionHost; embeddedHost: { document: SigmaDocument } }) => {
  const [editor] = useState(() => ++browser.editors);
  browser.host = sessionHost;
  return <article className="page-canvas" data-editor={editor}>{words(embeddedHost.document)}</article>;
} }));

const t = createTranslator("ja", "workspace"), tc = createTranslator("ja", "chrome");
const words = (document: unknown) => (document as SigmaDocument).content.map(block => "children" in block ? (block.children as { text?: string }[]).map(child => child.text).join("") : "").join("|");
const noRoom = () => new DOMException("No room", "QuotaExceededError");
const material = (text: string): SigmaDocument => ({ ...createBlankDocument("二次関数"), docId: "doc_shared", content: [{ id: "p", type: "paragraph", children: [{ type: "text", text }] }] });
const record = () => browser.records.get(`${actor}/${id}`) as BrowserSharedRecord;
const session = () => (browser.host as DocumentSessionHost).get("doc_shared") as RendererDocumentSession;
const type = (text: string) => { const before = session().project(); session().change(before, { ...before, content: material(text).content }); };

let root: Root, container: HTMLDivElement, server: SharedDocument, offline: boolean, sockets: { onclose?: (event: { code: number }) => void }[];
let files: { name: string; text: () => Promise<string> }[];
const start = (text: string, epoch: number) => {
  server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify(material(text))) as ObjectValue, { sharedDocumentId: id, epoch });
};
/** Someone puts an earlier version back. */
const restore = (text: string) => start(text, server.identity().epoch + 1);
const capabilities = Object.fromEntries(["read", "editDocument", "createChildren", "rename", "move", "deleteDescendants", "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare"].map(key => [key, true]));
/** The Web's own server, in front of a sharing service which refuses every request of a former version. */
async function answer(address: string, init?: RequestInit): Promise<Response> {
  if (offline) throw new TypeError("Failed to fetch");
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "x-sigma-actor": actor } });
  const input = init?.body ? JSON.parse(init.body as string) as { epoch: number; vector: string; operations: { operationId: string; update: string }[] } : undefined;
  const { epoch } = server.identity();
  if (address === "/api/auth/session") return json({ user: { actorId: actor, displayName: "Alice" } });
  if (address.endsWith("/catalog/delta")) return json({ revision: 1, tombstones: [], nodes: [{ id: "node", ownerId: actor, createdBy: actor, parentId: null, sharedDocumentId: id, kind: "document", state: "active", role: "editor",
    revision: 1, titleVersion: 1, isShareRoot: true, name: "二次関数", capabilities }] });
  if (address.endsWith("/snapshot")) return json({ state: toBase64(server.snapshot()), epoch, role: "editor" });
  if (input?.epoch !== epoch) return json({ error: "EPOCH_CHANGED" }, 409);
  if (address.endsWith("/sync")) return json({ update: toBase64(server.difference(fromBase64(input.vector))), epoch, role: "editor" });
  return json({ acks: input.operations.map(({ operationId, update }, index) => { server.applyUpdate(fromBase64(update)); return { operationId, seq: index + 1 }; }) });
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  browser.records.clear(); browser.copies = browser.beforeRecord = browser.beforeCopies = undefined; offline = false; sockets = []; files = [];
  start("はじめ", 1);
  vi.stubGlobal("fetch", answer);
  vi.stubGlobal("WebSocket", class { onclose?: (event: { code: number }) => void; close() {} constructor() { sockets.push(this); } });
  let blob: Blob;
  vi.spyOn(URL, "createObjectURL").mockImplementation(value => { blob = value as Blob; return "blob:file"; });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { const file = blob; files.push({ name: this.download, text: () => file.text() }); });
  await visit();
});
afterEach(async () => { await leavePage(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function visit() {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<SharedWebApp />));
  await expect.poll(() => screen()).toContain("二次関数");
}
async function leavePage() { await act(async () => root.unmount()); container.remove(); }
const screen = () => document.body.textContent!;
const editor = () => container.querySelector<HTMLElement>("[data-editor]");
const alerts = () => [...container.querySelectorAll('[role="alert"]')].map(element => element.textContent);
const saveButtons = () => [...container.querySelectorAll("button")].filter(button => button.textContent === t("webShared.kept.save"));
/** The copies that the list shows. */
const rows = () => [...container.querySelectorAll('section[aria-labelledby="kept-copies-title"] li')].map(row => row.firstElementChild!.firstElementChild!.textContent);
async function press(name: string, within: ParentNode = document.body) {
  const button = [...within.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name);
  expect(button, name).toBeTruthy();
  await act(async () => { button!.click(); });
  // What the press began is over once no button waits for it.
  await expect.poll(async () => { await act(async () => {}); return container.querySelector("button:disabled"); }).toBeNull();
}
const open = async () => { await press("二次関数"); await expect.poll(() => editor()).not.toBeNull(); };
/** The connection is ended by the service, as it does with every one of the former version. */
const tell = () => act(async () => sockets.at(-1)!.onclose!({ code: 4409 }));
const stopped = () => act(() => expect.poll(() => session().writable).toBe(false));
const told = async () => { await tell(); await stopped(); };
const leaveUnsent = async (text: string) => {
  await open(); offline = true;
  await act(async () => { type(text); await session().flush(); });
  await leavePage();
  offline = false;
  expect(record()).toMatchObject({ epoch: 1, outbox: [{}] });
};

it("opens a material whose earlier version has edits which were not sent, and lets them be saved to a file and deleted", async () => {
  await leaveUnsent("送れていない字");
  restore("戻した版");
  await visit();
  expect(screen()).not.toContain(t("webShared.kept.title"));
  await open();
  expect(editor()!.textContent).toBe("戻した版");
  expect(container.querySelector('[role="status"]')!.textContent).toBe(t("webShared.kept.made", { title: "二次関数 のコピー" }));
  await press(t("webShared.kept.save"));
  await press(t("webShared.back"));
  expect(rows()).toEqual(["二次関数 のコピー"]);
  await press(t("webShared.kept.save"));
  await open();
  expect(container.querySelector('[role="status"]')).toBeNull();
  // The page is closed and opened again: the copy is in the browser.
  await leavePage(); await visit();
  await expect.poll(() => screen()).toContain(t("webShared.kept.title"));
  await press(t("webShared.kept.save"));
  expect(files.map(file => file.name)).toEqual(Array(3).fill("二次関数 のコピー.sigma"));
  for (const file of files) {
    const saved = JSON.parse(await file.text()) as SigmaDocument;
    expect([words(saved), saved.metadata.title]).toEqual(["送れていない字", "二次関数 のコピー"]);
    expect(saved.docId).not.toBe("doc_shared");
  }
  await press(t("webShared.kept.remove", { title: "二次関数 のコピー" }));
  await press(t("action.delete"), document.querySelector('[role="dialog"]')!);
  await expect.poll(() => screen()).not.toContain(t("webShared.kept.title"));
  await leavePage(); await visit();
  expect(screen()).not.toContain(t("webShared.kept.title"));
});

it("says why the editor stopped, and opens the new version with a button: what was not sent is in a copy, down to what the editor still held", async () => {
  await open();
  const first = editor()!.dataset.editor;
  offline = true;
  await act(async () => { type("送れていない字"); await session().flush(); });
  offline = false; restore("戻した版");
  // A formula in an open field, and a shape which was just moved, are written when the editor stops.
  const release = registerInlineMathDraftCommit({} as never, () => type("送れていない字と式"));
  const moved = () => type(`${words(session().project())}と図形`);
  window.addEventListener(FLUSH_OVERLAY_CHANGES_EVENT, moved, { once: true });
  expect(alerts()).toEqual([]);
  await told();
  release();
  expect(session().replacing).toBe(false);
  await expect.poll(alerts).toEqual([`${tc("collaboration.status.epoch-error")} ${t("webShared.kept.unsentNote")}`]);
  await press(tc("collaboration.reload"));
  await expect.poll(() => editor()!.textContent).toBe("戻した版");
  expect(editor()!.dataset.editor).not.toBe(first);
  expect(alerts()).toEqual([]);
  await press(t("webShared.kept.save"));
  expect(words(JSON.parse(await files[0]!.text()))).toBe("送れていない字と式と図形");
  expect(record()).toMatchObject({ epoch: 2, outbox: [] });
  await act(async () => { type("続き"); await session().flush(); });
  await expect.poll(() => words(server.project())).toBe("続き");
});

it.each([["pointerup", "動かし終えた所"], ["pointercancel", null]])("stops only once a drag is over, so that where it ended is in the copy: %s", async (end, written) => {
  await open();
  const pointer = (type: string) => editor()!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1 }));
  pointer("pointerdown");
  restore("戻した版");
  await tell();
  await act(() => new Promise(resolve => setTimeout(resolve, 200)));
  expect([session().writable, alerts()]).toEqual([true, []]);
  // A figure that was grabbed in the text moves only then, and not at once.
  pointer(end);
  if (written) setTimeout(() => setTimeout(() => type(written)), 20);
  await stopped();
  await expect.poll(alerts).toEqual([tc("collaboration.status.epoch-error") + (written ? ` ${t("webShared.kept.unsentNote")}` : "")]);
  await press(tc("collaboration.reload"));
  await expect.poll(() => editor()!.textContent).toBe("戻した版");
  if (!written) return expect(saveButtons()).toEqual([]);
  await press(t("webShared.kept.save"));
  expect(words(JSON.parse(await files[0]!.text()))).toBe(written);
});

it("puts all that was written into the copy, however long the browser takes to store it", async () => {
  await open();
  const disk = Promise.withResolvers<void>();
  browser.beforeRecord = () => disk.promise;
  await act(async () => { type("一つ目"); type("一つ目と二つ目"); });
  restore("戻した版");
  await told();
  setTimeout(disk.resolve, 20);
  await press(tc("collaboration.reload"));
  await expect.poll(() => editor()!.textContent).toBe("戻した版");
  await press(t("webShared.kept.save"));
  expect(words(JSON.parse(await files[0]!.text()))).toBe("一つ目と二つ目");
});

it("opens the new version with nothing more to say when everything was sent", async () => {
  await open();
  await act(async () => { type("送れた字"); await session().flush(); });
  await expect.poll(() => words(server.project())).toBe("送れた字");
  await expect.poll(() => session().status).toBe("saved");
  restore("戻した版");
  await told();
  expect(alerts()).toEqual([tc("collaboration.status.epoch-error")]);
  await press(tc("collaboration.reload"));
  await expect.poll(() => editor()!.textContent).toBe("戻した版");
  expect(alerts()).toEqual([]);
  expect(container.querySelector('[role="status"]')).toBeNull();
  await press(t("webShared.back"));
  expect(screen()).not.toContain(t("webShared.kept.title"));
});

it.each([["the list", "webShared.kept.noRoom", noRoom()], ["the editor", "webShared.kept.noRoom", noRoom()], ["the list", "webShared.kept.failed", new Error("broken")]] as const)(
  "tells why the edits are not kept, leaves them where they are, and lets them be saved to a file: in %s, %s", async (where, why, failure) => {
    if (where === "the list") { await leaveUnsent("送れていない字"); restore("戻した版"); await visit(); }
    else {
      await open(); offline = true;
      await act(async () => { type("送れていない字"); await session().flush(); });
      offline = false; restore("戻した版");
      await told();
    }
    const before = structuredClone(record());
    browser.beforeCopies = mode => { if (mode === "write") throw failure; };
    const again = () => press(where === "the list" ? "二次関数" : tc("collaboration.reload"));
    await again();
    expect(alerts()).toEqual([...(where === "the editor" ? [tc("collaboration.status.epoch-error")] : []), t(why)]);
    expect(record()).toEqual(before);
    await press(t("webShared.kept.save"));
    expect(words(JSON.parse(await files[0]!.text()))).toBe("送れていない字");
    browser.beforeCopies = undefined;
    await again();
    await expect.poll(() => editor()?.textContent).toBe("戻した版");
    expect(alerts()).toEqual([]);
    // Only the one of the copy which was made now.
    expect(saveButtons()).toHaveLength(1);
    expect(record()).toMatchObject({ epoch: 2, outbox: [] });
  });

it("has one copy when the new version could not be stored after it, and tells why", async () => {
  await leaveUnsent("送れていない字"); restore("戻した版"); await visit();
  const before = structuredClone(record());
  browser.beforeRecord = async () => { throw new Error("BROWSER_JOURNAL_UNAVAILABLE", { cause: noRoom() }); };
  await press("二次関数");
  expect([alerts(), rows(), record()]).toEqual([[t("webShared.noRoom")], ["二次関数 のコピー"], before]);
  browser.beforeRecord = async () => { throw new Error("BROWSER_JOURNAL_UNAVAILABLE"); };
  await press("二次関数");
  expect(alerts()).toEqual([t("webShared.actionFailed")]);
  browser.beforeRecord = undefined;
  await open();
  expect(editor()!.textContent).toBe("戻した版");
  await press(t("webShared.back"));
  expect(rows()).toEqual(["二次関数 のコピー"]);
});

it("tells when it cannot look for copies or delete one, and which of them had handwriting", async () => {
  await leavePage();
  for (const document of [convertToSections(material("ノートの字")), material("教材の字")]) await new KeptCopies(actor).keep(document);
  browser.beforeCopies = () => { throw new Error("broken"); };
  await visit();
  await expect.poll(alerts).toEqual([t("webShared.kept.loadFailed")]);
  await leavePage(); browser.beforeCopies = undefined; await visit();
  await expect.poll(rows).toHaveLength(2);
  expect(screen().split(t("webShared.kept.withoutInk"))).toHaveLength(2);
  browser.beforeCopies = () => { throw new Error("broken"); };
  const name = t("webShared.kept.remove", { title: "二次関数 のコピー" });
  await press(name);
  await press(t("action.delete"), document.querySelector('[role="dialog"]')!);
  await expect.poll(alerts).toEqual([t("webShared.kept.removeFailed")]);
  expect(rows()).toHaveLength(2);
});
