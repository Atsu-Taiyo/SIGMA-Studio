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
  ["opened", {}, ["新しい版を開く"], []],
  ["opened, while it is not known yet that it is there", { pendingOperations: 2 }, ["この端末の版をコピーに残して、新しい版を開く"], ["新しい版を開く"]],
  ["opened, while an image was not sent", { pendingAssets: 1 }, ["この端末の版をコピーに残して、新しい版を開く"], ["新しい版を開く"]],
  // Refused before that, too: why is of no use any more.
  ["kept back, with edits that were not sent", { held: true, pendingOperations: 2, refusal: { code: "INVALID_REQUEST" } }, ["この端末の版をコピーに残して、新しい版を開く"], ["新しい版を開く"]],
  ["kept back, as it is not known whether there are such", { held: true }, ["この端末の版をコピーに残して、新しい版を開く"], ["新しい版を開く"]],
])("leads on to a new version of the material (%s)", async (_, detail, first, second) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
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
    state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {},
  }, desktop.collaboration);
  const status = (status: "epoch-error" | "saved", detail = {}) => act(async () => session.receive({
    type: "status", fileId: "file", status, role: "editor", detail: { pendingOperations: 0, pendingAssets: 0, ...detail },
  }));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const notice = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "共有教材が新しい版に変わりました");
  const buttons = (tone: string) => [...document.querySelectorAll<HTMLButtonElement>(`[role=dialog] button[data-tone=${tone}]`)];
  const press = (button: HTMLButtonElement) => act(async () => { button.click(); });
  try {
    await act(async () => root.render(<SharingControls
      context={{ fileId: "file", document: seed, getDocument: () => seed, flush: async () => ({ ok: true }) }}
      session={session} info={{ configured: true, user: { id: "self", email: "self@example.com" } } as never}
      refresh={async () => {}} />));
    // The app opens it by itself in a moment: no words come up for that, and none for the next time that lasts as short.
    for (let times = 0; times < 2; times++) {
      await status("epoch-error");
      await act(async () => { vi.advanceTimersByTime(900); });
      expect([notice(), container.querySelector("[role=status]")!.getAttribute("aria-label")]).toEqual([undefined, "同期中"]);
      await status("saved");
      expect(container.querySelector("[role=status]")!.getAttribute("aria-label")).toBe("クラウド保存済み");
    }
    await status("epoch-error", detail);
    if (!("held" in detail)) await act(async () => { vi.advanceTimersByTime(1000); });
    await press(notice()!);
    expect(buttons("primary").map((button) => button.textContent)).toEqual(first);
    const dialog = document.querySelector("[role=dialog]")!;
    expect(dialog.textContent!.includes("未同期の編集 2件")).toBe("pendingOperations" in detail);
    expect(dialog.textContent!.includes("この端末から送れていない編集は、新しい版には入りません。")).toBe(second.length > 0);
    expect(dialog.textContent).not.toContain("サーバーの返答");
    if (second.length) {
      expect(buttons("secondary").map((button) => button.textContent)).toEqual(expect.arrayContaining(second));
      await press(buttons("primary")[0]);
      expect(keepCopyAndFollowServer).toHaveBeenCalledWith("file", "二次関数 のコピー");
      expect(dialog.textContent).toContain("この端末の版を「二次関数 のコピー」に残し、新しい版を開きました");
    }
    const opens = () => press([...buttons("primary"), ...buttons("secondary")].find((button) => button.textContent === "新しい版を開く")!);
    await opens();
    expect(reload).toHaveBeenCalledWith("file");
    reload.mockRejectedValue(new Error("Error invoking remote method 'collaboration:reload': Error: NEWER_FORMAT_REQUIRES_UPDATE"));
    await opens();
    expect(dialog.querySelector("[role=alert]")!.textContent).toContain("開くには Sigma Studio を最新の版に更新してください。");
  } finally {
    await act(async () => root.unmount());
    session.destroy();
    server.destroy();
    container.remove();
    vi.useRealTimers();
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
