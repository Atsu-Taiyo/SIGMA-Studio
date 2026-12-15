// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ReferenceFailureDialog } from "@/components/editor/ReferenceFailureDialog";
import { DOCUMENT_REFERENCE_CANDIDATES_EVENT, type ReferenceCandidatesRequest } from "@/lib/document-reference";
import type { DocumentMetadata } from "@/lib/storage";
import { useDocumentReferences } from "./use-document-references";

const NODE = "3f2a7c10-1b2c-4d5e-8f90-a1b2c3d4e5f6";
const shared = { fileId: "file_shared", title: "鉄則1", sharing: { target: { kind: "document", catalogNodeId: NODE } } } as unknown as DocumentMetadata;
const local = { fileId: "file_local", title: "手元の教材" } as DocumentMetadata;
const own = { fileId: "file_open", title: "いまの教材" } as DocumentMetadata;
const material = { id: "material_1", name: "素材" };

const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).reverse().forEach((cleanup) => cleanup()); delete window.desktopAPI; });

async function render({ documents = [own, local, shared], openDocument = vi.fn(async () => true), openLink = vi.fn(), status = { state: "offline" } as { state: string; error?: string } } = {}) {
  window.desktopAPI = { sharedCatalog: { openLink, status: async () => status } } as never;
  const canvas = document.createElement("div"), host = document.createElement("div");
  document.body.append(canvas, host);
  const ports = { openDocument, openMaterial: vi.fn(), refreshDocuments: vi.fn(async () => {}) };
  function Probe() {
    const { referenceFailure, dismissReferenceFailure } = useDocumentReferences({ canvas, documents, activeFileId: own.fileId, materials: [material], ...ports });
    return <ReferenceFailureDialog failure={referenceFailure} onClose={dismissReferenceFailure} />;
  }
  const root = createRoot(host);
  await act(async () => root.render(<Probe />));
  cleanups.push(() => { act(() => root.unmount()); canvas.remove(); host.remove(); });
  const click = async (kind: string, id: string) => {
    canvas.innerHTML = `<span data-document-reference-kind="${kind}" data-document-reference-id="${id}">見せる文字</span>`;
    await act(async () => { canvas.querySelector("span")!.click(); await new Promise((resolve) => setTimeout(resolve)); });
    return document.querySelector("[data-reference-failure]")?.getAttribute("data-reference-failure") ?? null;
  };
  return { canvas, click, openLink, ...ports };
}

it("offers a shared document by its catalog number, and a document of this device by its file", async () => {
  const { canvas } = await render();
  const detail: ReferenceCandidatesRequest = { candidates: [] };
  canvas.dispatchEvent(new CustomEvent(DOCUMENT_REFERENCE_CANDIDATES_EVENT, { detail }));
  expect(detail.candidates).toEqual([
    { label: "手元の教材", reference: { kind: "document", id: "file_local" } },
    { label: "鉄則1", reference: { kind: "document", id: `catalog_${NODE}` } },
    { label: "素材", reference: { kind: "material", id: "material_1" } },
  ]);
});

it("opens what each kind of reference names, with or without a mark", async () => {
  const { click, openDocument, openMaterial, openLink } = await render();
  for (const id of ["file_local", "file_local#2"]) expect(await click("document", id)).toBeNull();
  // A shared document this device already lists opens without asking the server, so also offline.
  for (const id of [`catalog_${NODE}`, `catalog_${NODE}#r1`]) expect(await click("document", id)).toBeNull();
  expect(openDocument.mock.calls).toEqual([[{ fileId: "file_local" }], [{ fileId: "file_local" }], [{ fileId: "file_shared" }], [{ fileId: "file_shared" }]]);
  expect(openLink).not.toHaveBeenCalled();
  expect(await click("material", "material_1#2")).toBeNull();
  expect(openMaterial).toHaveBeenCalledExactlyOnceWith("素材");
});

it("asks the server for a shared document this device has not listed yet", async () => {
  const openLink = vi.fn(async () => ({ fileId: "file_new" }));
  const { click, openDocument, refreshDocuments } = await render({ documents: [own], openLink });
  expect(await click("document", `catalog_${NODE}#r1`)).toBeNull();
  expect(openLink).toHaveBeenCalledExactlyOnceWith({ kind: "document", catalogNodeId: NODE });
  expect(refreshDocuments).toHaveBeenCalledOnce();
  expect(openDocument).toHaveBeenCalledExactlyOnceWith({ fileId: "file_new" });
});

it.each([
  ["AUTH_REQUIRED", {}, "signInRequired", "サインインが必要です"],
  ["TARGET_UNAVAILABLE", {}, "noAccess", "このアカウントでは"],
  ["CATALOG_OFFLINE", {}, "offline", "共有サーバーに接続できない"],
  ["CATALOG_OFFLINE", { error: "AUTH_EXPIRED" }, "signInRequired", "サインインが必要です"],
  ["SOMETHING_ELSE", {}, "failed", "読み込めませんでした"],
])("says why a shared document did not open: %s %o", async (code, status, failure, words) => {
  const openLink = vi.fn(async () => { throw new Error(`Error invoking remote method 'shared-catalog:open-link': Error: ${code}`); });
  const { click, openDocument } = await render({ documents: [own], openLink, status: { state: "offline", ...status } });
  expect(await click("document", `catalog_${NODE}`)).toBe(failure);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("参照先を開けませんでした");
  expect(dialog.textContent).toContain(words);
  // Neither an internal code nor the number of something the reader may not see.
  expect(dialog.textContent).not.toMatch(/[A-Z]+_[A-Z]+|3f2a7c10/);
  expect(openDocument).not.toHaveBeenCalled();
  await act(async () => [...dialog.querySelectorAll("button")].find((button) => button.textContent === "閉じる")!.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("says when a document or a material is not on this device", async () => {
  const { click, openLink } = await render({ openDocument: vi.fn(async () => false) });
  expect(await click("document", "file_elsewhere")).toBe("documentMissing");
  expect(await click("material", "material_elsewhere")).toBe("materialMissing");
  expect(openLink).not.toHaveBeenCalled();
});
