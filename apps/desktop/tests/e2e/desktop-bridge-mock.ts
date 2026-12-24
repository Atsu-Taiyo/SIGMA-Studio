import type { Page } from "@playwright/test";

import type { DesktopAPI } from "@/types/desktop";

/**
 * ブラウザの e2e が使うデスクトップの橋 (`window.desktopAPI`) の模擬のうち、どの画面にも共通する部分。
 *
 * 模擬は `desktop-runtime-mock.ts` (編集画面) と `workspace-runtime-mock.ts` (教材の一覧) の2つで、違いは
 * 素材・テンプレート・教材の置き場所だけ。アプリ・外部リンク・出力・AI の接続の答えは、ここの1つを使う。
 *
 * 契約 (`src/types/desktop.d.ts`) には省ける部分が多く、模擬に無くても `DesktopAPI` の型には合ってしまう。既定の
 * AI が SIGMA AI に替わったときは、模擬に SIGMA AI の答えが無いことに気づけず、AI の e2e がどれも動かなくなった。
 * そこで模擬の型は、契約の全部から `NotMocked` を引いたものにする。契約に何か増えると、模擬に足すか `NotMocked` に
 * 書くまで `pnpm run typecheck` が落ちる。
 */

type Section = keyof DesktopAPI;
type Member = { [Name in Section]-?: `${Name}.${keyof NonNullable<DesktopAPI[Name]> & string}` }[Section];
/** 契約に無い名前 (消えた・変わった部分) を並べると落ちる。 */
type InContract<Name extends Section | Member> = Name;

/** 模擬に入れていない部分。画面は、これを持たないデスクトップ版と同じ動きになる。 */
type NotMocked = InContract<
  | "aiRender"
  | "aiResources"
  | "aiSkillDraft"
  | "aiUsage"
  | "authoringStyle"
  | "browser"
  | "collaboration"
  | "diagnostics"
  | "fonts"
  | "inputSource"
  | "linkConfirmation"
  | "problems"
  | "settings"
  | "shareLinks"
  | "sharedCatalog"
  | "tikz"
  | "updater"
  | "workspacePreview"
  | "workspaceSearch"
  | "aiEdit.deleteChatRoomsForDocument"
  | "app.captureRegion"
  | "app.getEditorPreferences"
  | "app.saveEditorPreferences"
  | "claude.getVersion"
  | "claude.updateCli"
  | "codex.getVersion"
  | "codex.updateCli"
  | "file.acknowledgeOpenDocument"
  | "file.createLinkedMaterial"
  | "file.exportTex"
  | "file.getPendingOpenDocument"
  | "file.importPdf"
  | "file.onOpenDocumentAvailable"
  | "file.openImportDocument"
  | "file.openImportOtherDocument"
  | "file.pdfFirstPage"
  | "file.showInFolder"
  | "gemini.getVersion"
  | "gemini.updateCli"
  | "storage.beginMcpProposalRun"
  | "storage.completeMcpProposalRun"
  | "storage.rebaseMcpEditProposal"
  | "storage.rejectMcpEditProposals"
  | "storage.renameDocument"
  | "storage.restoreMcpEditProposal"
  | "storage.rollbackMcpProposalRun"
  | "templates.renderThumbnail"
>;

type MockedSection<Name extends Section, Value = NonNullable<DesktopAPI[Name]>> =
  Value extends (...args: never[]) => unknown ? Value
    : Value extends object
      ? { [Key in keyof Value as `${Name}.${Key & string}` extends NotMocked ? never : Key]-?: Value[Key] }
      : Value;

/** 模擬が持つ部分の全部。省ける部分も、`NotMocked` に無ければ要る。 */
export type MockedDesktopAPI = {
  [Name in Section as Name extends NotMocked ? never : Name]-?: MockedSection<Name>;
};

/** 模擬ごとに中身を持つ部分。残りはこのファイルが答える。 */
export type MockedLibrary = Pick<MockedDesktopAPI, "materials" | "storage" | "templates">;

export interface DesktopBridgeMockOptions {
  /** `desktopAPI.platform`。 */
  platform: NodeJS.Platform;
  /** 使える AI (SIGMA AI・Codex・Claude・Gemini) が全部つながっている。false ではどれも使えない。 */
  aiConnected: boolean;
  /** 書体が届くまで起動画面を残すか (既定は残す)。書体をわざと遅らせて、その間の画面を見るテストだけが false にする。 */
  waitForFonts?: boolean;
}

/**
 * 起動画面の動き (約1秒) を飛ばし、代わりに、書体が届いて行の位置が決まるまで起動画面を残す。
 * テストは起動画面が消えるのを待って紙面を押し始めるので、行が後から動くと、押す所がずれる。
 */
async function holdStartupScreenUntilSettled(page: Page, waitForFonts: boolean): Promise<void> {
  await page.addInitScript((waitForFonts) => {
    const still = new CSSStyleSheet();
    still.replaceSync(".startup-splash * { animation: none !important; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];

    let settled = false;
    window.addEventListener("sigma-studio:app-ready", (event) => {
      if (settled) return;
      event.stopImmediatePropagation();
      // 書体は、本文が描かれてから読み込まれる。
      requestAnimationFrame(() => requestAnimationFrame(async () => {
        if (waitForFonts) await document.fonts.ready;
        settled = true;
        window.dispatchEvent(new Event("sigma-studio:app-ready"));
      }));
    });
  }, waitForFonts);
}

/**
 * 共通の部分を置く。模擬はこのあとの init script で、自分の部分を `window.desktopAPI` に足す
 * (init script は足した順に、ページを開くたびに走る)。
 */
export async function installDesktopBridgeMock(page: Page, options: DesktopBridgeMockOptions): Promise<void> {
  await holdStartupScreenUntilSettled(page, options.waitForFonts ?? true);
  await page.addInitScript(({ platform, aiConnected }: DesktopBridgeMockOptions) => {
    const efforts = ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id }));
    const codexStatus = async () => ({
      available: aiConnected,
      running: false,
      loggedIn: aiConnected,
      codexHome: aiConnected ? "/tmp/e2e-codex-home" : "",
      codexBin: "codex",
      configuredCodexBin: null,
      account: aiConnected ? { type: "chatgpt", email: "e2e@example.com", planType: "plus" } : null,
      error: null,
    });
    const claudeStatus = async () => ({
      available: true, running: false, loggedIn: true, claudeBin: "claude", configuredClaudeBin: null, account: { apiKeySource: "subscription" }, error: null,
    });
    const geminiStatus = async () => ({
      available: true, loggedIn: true, geminiBin: "agy", configuredGeminiBin: null, account: { type: "google" }, error: null,
    });
    const { claude, gemini, sigmaAi, ...common } = {
      isDesktop: true,
      platform,
      app: {
        getInfo: async () => ({ version: "0.1.0", releaseUrl: "https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/latest" }),
        openLatestReleasePage: async () => ({ ok: true }),
        onCloseRequested: () => () => undefined,
        acknowledgeCloseRequest: async () => true,
        notifyCloseReady: async () => true,
        cancelCloseRequest: async () => true,
        keepDrawing: async () => undefined,
      },
      shell: {
        openExternal: async () => ({ ok: true }),
      },
      sigmaAi: {
        getStatus: async () => ({ available: true, loggedIn: true, model: "sigma-e2e", modelLabel: "SIGMA AI", unavailableReason: null, error: null }),
      },
      codex: {
        getStatus: codexStatus,
        listModels: async () => ({
          models: [
            {
              id: "gpt-5.5",
              label: "GPT 5.5",
              isDefault: true,
              defaultReasoningEffort: "xhigh",
              supportedReasoningEfforts: [{ id: "low" }, { id: "high" }, { id: "xhigh" }],
            },
            {
              id: "gpt-e2e-runtime",
              label: "GPT E2E Runtime",
              defaultReasoningEffort: "max",
              supportedReasoningEfforts: [{ id: "none" }, { id: "max" }],
            },
          ],
        }),
        setBin: codexStatus,
        selectBin: async () => ({ canceled: true }),
        login: async () => ({ ok: false, error: "disabled in e2e" }),
        openInstallPage: async () => ({ ok: true }),
        logout: async () => ({ ok: true }),
        onStatusChange: () => () => undefined,
      },
      claude: {
        getStatus: claudeStatus,
        listModels: async () => ({
          models: [
            { id: "sonnet", label: "Claude Sonnet 5", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: efforts },
            { id: "opus", label: "Claude Opus (latest)", defaultReasoningEffort: "low", supportedReasoningEfforts: efforts },
          ],
        }),
        setBin: claudeStatus,
        selectBin: async () => ({ canceled: true }),
        openInstallPage: async () => ({ ok: true }),
        onStatusChange: () => () => undefined,
      },
      gemini: {
        getStatus: geminiStatus,
        listModels: async () => ({ models: [{ id: "Gemini 3.5 Flash (High)", label: "Gemini 3.5 Flash (High)", isDefault: true }, { id: "Claude Sonnet 4.6 (Thinking)", label: "Claude Sonnet 4.6 (Thinking)" }] }),
        setBin: geminiStatus,
        selectBin: async () => ({ canceled: true }),
        openInstallPage: async () => ({ ok: true }),
        onStatusChange: () => () => undefined,
      },
      // つながった AI が要る e2e では、編集画面の模擬がまるごと差し替える。
      aiEdit: {
        run: async () => ({ ok: false }),
      },
      file: {
        openSigmaDoc: async () => null,
        saveSigmaDoc: async () => null,
        exportPdf: async (payload) => {
          window.localStorage.setItem("sigma-studio:e2e-export-pdf-payload", JSON.stringify(payload));
          return {
            filePath: `/Users/e2e/Downloads/${payload.suggestedName ?? "document.pdf"}`,
            pageCount: payload.pageCount,
          };
        },
        /** 実物は書かない。呼ばれたことと中身の大きさだけ残す。 */
        saveToDownloads: async (payload) => {
          window.localStorage.setItem("sigma-studio:e2e-saved-download", JSON.stringify({
            fileName: payload.fileName,
            byteLength: Math.floor(payload.dataBase64.length * 0.75),
          }));
          return { filePath: `/Users/e2e/Downloads/${payload.fileName}` };
        },
      },
      onMenuAction: () => () => undefined,
    } satisfies Omit<MockedDesktopAPI, keyof MockedLibrary | "aiEdit"> & Pick<DesktopAPI, "aiEdit">;

    // 残り (`MockedLibrary`) は、このあと模擬が足す。
    window.desktopAPI = {
      ...common,
      ...(aiConnected ? { claude, gemini, sigmaAi } : {}),
    } as unknown as DesktopAPI;
  }, options);
}
