// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { setAppLocale } from "@/lib/i18n/react";
import { methanol } from "../../../../tests/helpers/chemistry";
import { SharedDocument } from "../model/shared-document";
import { repairIdsForSharing } from "../model/shareable-ids";
import { fromBase64, toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import type { CollaborationBridge, SessionInfo } from "../model/bridge";
import { SharingControls } from "./SharingControls";

let desktop: { collaboration: CollaborationBridge; sharedCatalog?: { start: () => Promise<void> } };
vi.mock("@/lib/desktop-bridge", () => ({ getDesktopBridge: () => desktop }));
// The dialog of a shared catalog: what matters here is that it starts the sharing.
vi.mock("@/components/workspace/WorkspaceSharingDialog", () => ({
  WorkspaceSharingDialog: ({ startTarget }: { startTarget: () => Promise<void> }) => <button type="button" onClick={() => void startTarget()}>共有を開始</button>,
}));

const blank = createBlankDocument();
/** As one that came from the problem library: a row of its data has the ID of the block that it is about. */
const write = (...texts: string[]) => ({
  ...blank,
  content: texts.map((text) => ({ type: "paragraph", id: `p_${text}`, children: [{ type: "text", text }] })),
  extensions: { "jp.sigma.library": { version: 1, data: { rows: [{ id: "p_一" }] } } },
}) as unknown as SigmaDocument;
const textOf = (document: unknown) => [...JSON.stringify(document).matchAll(/"text":"([^"]*)"/g)].map(([, text]) => text);

// MISS R39: one of the two ways to start wrote these edits with the IDs that the sharing had just made unique. The
// shared material refused them all, and the session stayed open.
it.each([
  ["a shared catalog", true, false],
  ["no catalog", false, false],
  ["a chemical figure added during upload", false, true],
] as const)("handles edits made while sharing started in a material with repeated IDs (%s)", async (_, hasCatalog, chemistry) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  const seed = write("一", "二");
  const server = new SharedDocument();
  let current = seed;
  let sessions: SessionInfo[] = [];
  const start = async () => {
    server.initialize(repairIdsForSharing(JSON.parse(JSON.stringify(seed)) as ObjectValue).document, { sharedDocumentId: "shared", epoch: 1 });
    current = write("一", "二", "三");
    if (chemistry) current.pageLayout = { ...current.pageLayout!, overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [methanol] } } };
    sessions = [{ binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: seed.docId, localFileId: "file" }, state: toBase64(server.snapshot()), role: "owner", status: "saved", actorId: "self", assets: {} }];
  };
  const info = { configured: true, user: { id: "self", email: "self@example.com" }, sessions: [], restrictedFileIds: [] } as never;
  desktop = {
    collaboration: {
      info: async () => ({ configured: true, user: null, sessions, restrictedFileIds: [] }), start, cancelSignIn: async () => {}, presence: async () => {}, flush: async () => {},
      update: async (_file: string, update: string) => { server.applyUpdate(fromBase64(update)); },
    } as unknown as CollaborationBridge,
    ...(hasCatalog ? { sharedCatalog: { start } } : {}),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const press = (label: string) => act(async () => {
    [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  try {
    await act(async () => root.render(<SharingControls context={{ fileId: "file", document: seed, getDocument: () => current, flush: async () => ({ ok: true }) }} info={info} refresh={async () => {}} />));
    await press("共有");
    await press("共有を開始");
    if (chemistry) {
      await vi.waitFor(() => expect(document.querySelector("[role=alert]")?.textContent).toContain("共有サーバーがまだ化学構造式に対応していない"));
      expect(textOf(server.project().content)).toEqual(["一", "二"]);
      return;
    }
    await vi.waitFor(() => expect(textOf(server.project().content)).toEqual(["一", "二", "三"]));
    expect(document.querySelector("[role=alert]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    server.destroy();
  }
});
