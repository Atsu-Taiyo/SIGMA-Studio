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
import { RendererDocumentSession } from "./session";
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
    await vi.waitFor(() => expect(textOf(server.project().content)).toEqual(["一", "二", "三"]));
    if (chemistry) expect(server.project().pageLayout).toMatchObject({ overlay: { overlaySnapshot: { shapes: [methanol] } } });
    expect(document.querySelector("[role=alert]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    server.destroy();
  }
});

// MISS R44: the only button there was opened the material as it is now, and what could not be sent was nowhere to be seen after it.
it.each([
  [0, ["復元後の教材を開く"], []],
  [2, ["この端末の版をコピーに残して、サーバーの版に戻す"], ["復元後の教材を開く"]],
] as const)("leads on from a material that went to its next epoch, with a copy when edits are not sent (%i)", async (pendingOperations, first, second) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  const seed = createBlankDocument("二次関数");
  const server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify(seed)), { sharedDocumentId: "shared", epoch: 1 });
  const keepCopyAndFollowServer = vi.fn(async (_file: string, title: string) => ({ fileId: "copy", title }));
  const reload = vi.fn(async () => {});
  desktop = { collaboration: {
    keepCopyAndFollowServer, reload, members: async () => [], cancelSignIn: async () => {}, presence: async () => {},
  } as unknown as CollaborationBridge };
  const session = new RendererDocumentSession({
    binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: seed.docId, localFileId: "file" },
    state: toBase64(server.snapshot()), role: "editor", status: "epoch-error", actorId: "self", assets: {},
    // Refused before that, too: why is of no use any more.
    detail: { pendingOperations, pendingAssets: 0, ...(pendingOperations ? { refusal: { code: "INVALID_REQUEST" } } : {}) },
  }, desktop.collaboration);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const buttons = (tone: string) => [...document.querySelectorAll<HTMLButtonElement>(`[role=dialog] button[data-tone=${tone}]`)];
  const press = (button: HTMLButtonElement) => act(async () => { button.click(); });
  try {
    await act(async () => root.render(<SharingControls
      context={{ fileId: "file", document: seed, getDocument: () => seed, flush: async () => ({ ok: true }) }}
      session={session} info={{ configured: true, user: { id: "self", email: "self@example.com" } } as never}
      refresh={async () => {}} />));
    await press([...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "共有教材が復元されました")!);
    expect(buttons("primary").map((button) => button.textContent)).toEqual(first);
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.textContent!.includes("未同期の編集 2件")).toBe(pendingOperations > 0);
    expect(dialog.textContent).not.toContain("サーバーの返答");
    if (pendingOperations) {
      expect(buttons("secondary").map((button) => button.textContent)).toEqual(expect.arrayContaining([...second]));
      await press(buttons("primary")[0]);
      expect(keepCopyAndFollowServer).toHaveBeenCalledWith("file", "二次関数 のコピー");
      expect(dialog.textContent).toContain("この端末の版を「二次関数 のコピー」に残し");
    }
    await press([...buttons("primary"), ...buttons("secondary")].find((button) => button.textContent === "復元後の教材を開く")!);
    expect(reload).toHaveBeenCalledWith("file");
  } finally {
    await act(async () => root.unmount());
    session.destroy();
    server.destroy();
    container.remove();
  }
});

it("requires confirmation before upgrading and explains an older server", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAppLocale("ja");
  const seed = { ...createBlankDocument(), version: "2.1" as const };
  const server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify(seed)), { sharedDocumentId: "shared", epoch: 1 });
  const upgradePaper = vi.fn(async () => { throw new Error("NEWER_FORMAT_NOT_SHAREABLE"); });
  desktop = { collaboration: {
    upgradePaper, members: async () => [], cancelSignIn: async () => {}, presence: async () => {},
  } as unknown as CollaborationBridge };
  const session = new RendererDocumentSession({
    binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: seed.docId, localFileId: "file" },
    state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {},
  }, desktop.collaboration);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const press = (label: string) => act(async () => {
    [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === label)!.click();
  });
  try {
    await act(async () => root.render(<SharingControls
      context={{ fileId: "file", document: seed, getDocument: () => seed, flush: async () => ({ ok: true }) }}
      session={session} info={{ configured: true, user: { id: "self", email: "self@example.com" } } as never}
      refresh={async () => {}} />));
    await press("共有");
    await press("用紙4種を使うために2.2に更新");
    expect(upgradePaper).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("古いアプリでは開けなくなります");
    await press("用紙4種を使うために2.2に更新");
    expect(upgradePaper).toHaveBeenCalledWith("file");
    expect(document.body.textContent).toContain("この教材の形式にまだ対応していません");
  } finally {
    await act(async () => root.unmount());
    session.destroy();
    server.destroy();
    container.remove();
  }
});
