// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import * as navigation from "@/lib/app-navigation";
import * as desktop from "@/lib/desktop-bridge";
import type { ExtensionBridge, ExtensionItemResult } from "@/lib/extension-contracts";
import { setAppLocale } from "@/lib/i18n/react";
import { takeImportNotes } from "@/lib/import-notes";
import * as storage from "@/lib/storage";
import type { DesktopAPI } from "@/types/desktop";

import { WorkspaceImport, type WorkspaceImportPlace } from "./WorkspaceImport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLACE: WorkspaceImportPlace = { workspaceId: "school", folderId: "math", name: "数学" };
const onAsk = vi.fn();
const onClose = vi.fn();
const onFail = vi.fn();
let root: Root;
let create: MockInstance<typeof storage.createDocumentFromSigmaDocument>;
let navigate: MockInstance<typeof navigation.navigateToAppRoute>;

beforeEach(() => {
  setAppLocale("ja");
  window.localStorage.clear();
  window.sessionStorage.clear();
  onClose.mockReset().mockImplementation(() => render(null));
  create = vi.spyOn(storage, "createDocumentFromSigmaDocument").mockResolvedValue({ metadata: { fileId: "made" } } as storage.DocumentFileRecord);
  navigate = vi.spyOn(navigation, "navigateToAppRoute").mockImplementation(() => undefined);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  delete window.sigmaExtensions;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const render = (place: WorkspaceImportPlace | null) => root.render(<WorkspaceImport place={place} onAsk={onAsk} onClose={onClose} onFail={onFail} />);
const open = (place: WorkspaceImportPlace | null = PLACE) => act(async () => render(place));
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) => [...dialog()!.querySelectorAll("button")].find((candidate) => candidate.textContent === name)!;
const click = (element: HTMLElement) => act(async () => element.click());
const drop = (file: File) => act(async () => {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: { types: ["Files"], files: [file] } });
  dialog()!.dispatchEvent(event);
});
const material = (...more: unknown[]) => ({
  version: "2.0", docId: "source", metadata: { title: "元の題名" },
  content: [{ type: "paragraph", id: "paragraph", children: [{ type: "text", text: "本文" }] }, ...more],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
});
const sigmaFile = (...more: unknown[]) => new File([JSON.stringify(material(...more))], "二次関数.sigma");

describe("import on the material list", () => {
  it("names the place, makes a new material there, opens it, and hands over what the reading left out", async () => {
    await open();
    expect(dialog()!.querySelector('[role="group"][aria-label="取り込み先"]')?.textContent).toContain("「数学」の新しい教材");
    await drop(sigmaFile({ type: "hologram", id: "unknown" }));
    expect(create).not.toHaveBeenCalled();
    await click(button("取り込む"));

    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ metadata: expect.objectContaining({ title: "二次関数" }) }), { workspaceId: "school", folderId: "math" });
    expect(create.mock.calls[0][0].docId).not.toBe("source");
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/", { fileId: "made" });
    expect(takeImportNotes("made")?.recoveryIssues).toHaveLength(1);
    expect(dialog()).toBeNull();
  });

  it("stays open with the reason when the place takes no new material any more", async () => {
    create.mockRejectedValueOnce(new Error("Error invoking remote method 'storage:create-file-from-document': Error: FORBIDDEN"));
    await open();
    await drop(sigmaFile());
    await click(button("取り込む"));
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe("この場所に教材を作成する権限がありません");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("makes nothing when the dialog is closed while the file is still being read", async () => {
    let read!: (source: string) => void;
    const file = sigmaFile();
    vi.spyOn(file, "text").mockReturnValue(new Promise((resolve) => { read = resolve; }));
    await open();
    await drop(file);
    await click(button("取り込む"));
    await open(null);
    await act(async () => read(JSON.stringify(material())));
    expect(create).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  describe("with an extension", () => {
    let finish!: (result: ExtensionItemResult) => void;
    const run = vi.fn<ExtensionBridge["run"]>();
    beforeEach(async () => {
      run.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      window.sigmaExtensions = {
        menu: async () => [{ extensionId: "sample-tool", name: "見本の道具", sections: [{ entries: [{ type: "button", id: "import-sample", label: "見本を取り込む" }] }] }],
        run,
        onMenuChange: () => () => undefined,
      };
      await open(null);
      await open();
      await click(dialog()!.querySelector<HTMLElement>('[data-value="sample-tool/import-sample"]')!);
      await click(button("取り込む"));
    });

    it("goes on after the dialog has closed, and puts the result where the dialog said", async () => {
      expect(run).toHaveBeenCalledExactlyOnceWith("sample-tool", "import-sample");
      expect(dialog()?.getAttribute("aria-label")).toBe("教材を読み込み中…");
      const issues = [{ code: "font-substitution", detail: "Example Mincho" }];
      await act(async () => finish({ ok: true, document: material(), issues, sourceName: "見本.smp" }));
      expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ metadata: expect.objectContaining({ title: "見本" }) }), { workspaceId: "school", folderId: "math" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/", { fileId: "made" });
      expect(takeImportNotes("made")?.importIssues).toEqual(issues);
      expect(dialog()).toBeNull();
    });

    it("tells the list why it was refused, and says nothing when the choice of a file was given up", async () => {
      await act(async () => finish({ ok: false, error: "canceled" }));
      expect(onFail).not.toHaveBeenCalled();
      await open();
      await click(button("取り込む"));
      await act(async () => finish({ ok: false, error: "unauthorized" }));
      expect(onFail).toHaveBeenCalledExactlyOnceWith("取り込むにはログインしてください");
      expect(create).not.toHaveBeenCalled();
    });
  });

  it("asks for the dialog from the menu bar and its shortcut, but not over another dialog", async () => {
    let choose!: (action: string) => void;
    vi.spyOn(desktop, "getDesktopBridge").mockReturnValue({
      file: {}, onMenuAction: (listener: typeof choose) => { choose = listener; return () => undefined; },
    } as unknown as DesktopAPI);
    await open(null);
    for (const action of ["import-document", "open-document", "print-document"]) choose(action);
    expect(onAsk.mock.calls).toEqual([[], ["sigma"]]);
    await open({ ...PLACE, kind: "sigma" });
    expect(dialog()!.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("data-value")).toBe("sigma");
    choose("import-document");
    expect(onAsk).toHaveBeenCalledTimes(2);
  });
});
