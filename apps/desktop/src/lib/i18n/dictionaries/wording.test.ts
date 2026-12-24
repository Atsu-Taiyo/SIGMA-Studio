import { describe, expect, it } from "vitest";
import { ja } from "./ja";
import { en } from "./en";

/**
 * 画面の言い方を、DESIGN.md「言い方の表」のとおりに保つ検査。
 * AI へ渡す文 (`prompt` など) と、検索の別名 (`keywords`・`aliases`) は画面に出ないので対象にしない。
 * 別名には、利用者が検索に使う古い言葉をわざと残している。
 */
type Entry = readonly [key: string, text: string];

const AI_TEXT = /^prompt\.(?!validation\.run\.)|^ai\.prompt\.|\.prompt(\.|$)|^ai\.desktop\.resource\.defaultGlobal|^prompt\.validation\.run\.antigravity(AttachedImages|PdfPages)/u;
const SEARCH_ALIAS = /(^|\.)(keywords|aliases)(\.|$)/u;

function leaves(value: unknown, path = ""): Entry[] {
  if (typeof value === "string") return [[path, value]];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, path ? `${path}.${key}` : key));
}

const screenText = (dictionary: unknown) => leaves(dictionary).filter(([key]) => !AI_TEXT.test(key) && !SEARCH_ALIAS.test(key));
const japanese = screenText(ja);
const failures = (entries: readonly Entry[], test: (text: string, key: string) => boolean) =>
  entries.filter(([key, text]) => test(text, key)).map(([key, text]) => `${key}: ${text}`);

describe("画面の言い方 (DESIGN.md「言い方の表」)", () => {
  it.each([
    ["キャンセル", /取消(?!し)/u, []],
    ["囲み枠", /(?<!テキスト|チェック)ボックス|枠囲み|\bbox(?!ed)|(?<!ゴミ)箱(?!条書き)/iu, []],
    ["取り込む・出力する", /インポート|エクスポート|書き出/u, []],
    // ブラウザのページの再読み込みは、失敗のあとのやり直しではなく、ブラウザの決まった操作の名前。
    ["もう一度＋動作", /再試行|再読み込み|^再確認/u, ["chrome.rightDock.browser.reload", "error.electron.browser.menu.reload", "editor.reaction.label.recheck"]],
  ] as const)("「%s」に決めた言葉の、外れた言い方を使わない", (_word, banned, allowed) => {
    expect(failures(japanese, (text, key) => banned.test(text) && !(allowed as readonly string[]).includes(key))).toEqual([]);
  });

  it("直前の操作を戻すボタンには、何が戻るかを書く", () => {
    // ⌘Z と同じ1手戻しのアイコンとコマンドだけは、短いまま。
    const oneStep = new Set(["chrome.toolbar.undo", "command.label.edit.undo", "editor.notebook.undo"]);
    expect(failures([...japanese, ...screenText(en)], (text, key) => /^(元に戻す|取り消す|Undo|Revert|Put back)$/u.test(text) && !oneStep.has(key))).toEqual([]);
  });

  it("古い言葉を、検索の別名として残す", () => {
    const text = new Map(leaves(ja));
    expect(text.get("command.keywords.edit.undo")).toContain("取消");
    expect(text.get("command.keywords.view.printPreview")).toContain("エクスポート");
    expect(text.get("settings.catalog.keywords.logs")).toContain("エクスポート");
    expect(text.get("editor.box.aliases.fancybox")).toMatch(/box.*ボックス/u);
  });

  it("省略は「…」で書く", () => {
    // 設定ファイルの置き場所やマクロの書式の「...」は、省略ではなく書く内容の一部。
    const literal = /^settings\.(provider\.hint\..*Path|tex\.preambleHelpSuffix)/u;
    expect(failures([...japanese, ...screenText(en)], (text, key) => text.includes("...") && !literal.test(key))).toEqual([]);
  });
});

describe("文の終わりの「。」", () => {
  // 説明文は、キーの名前で見分ける。1文だけのお知らせとボタンには「。」を付けない。
  const EXPLANATION_KEY = /(?:description|hint|help|helpWindows|note|summary|intro|guide|visibility|explanation|example)s?(?:\.|$)/iu;
  const NOTICE_KEY = /^(shape\.drawingHint|editor\.status|settings\.authoringStyle\.pendingNote|settings\.ai\.skillNoDescription)/u;
  // 名前からは説明文と分からないもの。新しい説明文は、できるだけ `description` や `hint` の名前で足す。
  const EXPLANATIONS: ReadonlySet<string> = new Set([
    "ai.webPlaceholder.enableSteps",
    "ai.webPlaceholder.savedLocally",
    "chrome.chemistryEditor.electrons",
    "chrome.collaboration.accountDeletion.deleted.membership",
    "chrome.collaboration.accountDeletion.deleted.profile",
    "chrome.collaboration.backupsInHistory",
    "chrome.diagnostics.noticeLaunch",
    "chrome.diagnostics.noticeSettings",
    "chrome.format.font.local.prompt",
    "chrome.title.sharedRenameDeniedDetail",
    "editor.importNotice.editableElements",
    "editor.material.aiInfoContent",
    "editor.material.aiInfoExample",
    "editor.material.aiInfoRead",
    "error.rendererCrash.repeatedInLibrary",
    "print.export.texSavedBody",
    "settings.authoringStyle.aiSummaryShort",
    "settings.authoringStyle.autoApplyShort",
    "settings.authoringStyle.syncScope.device",
    "settings.authoringStyle.syncShort",
    "shape.graph3dStill.compare",
    "shape.graph3dStill.redraw",
    "shape.graph3dStill.redrawChanged",
    "shape.placement.fromPaper",
    "shape.placement.single",
    "workspace.confirm.deleteWarning",
  ]);
  const SENTENCE_END = /(?:ます|ました|です|でした|ません|ください)(?:（[^）]*）|\([^)]*\))?$/u;
  const isExplanation = (key: string) => EXPLANATIONS.has(key) || (EXPLANATION_KEY.test(key) && !NOTICE_KEY.test(key));
  const isOneSentence = (text: string) => !/[。？！](?![」』）)]|$)/u.test(text);
  const paragraphs = japanese.filter(([, text]) => !text.includes("\n"));

  it("1文だけのお知らせとボタンには付けない", () => {
    expect(failures(paragraphs, (text, key) => isOneSentence(text) && text.endsWith("。") && !isExplanation(key))).toEqual([]);
  });

  it("2文以上の文と説明文には付ける", () => {
    expect(failures(paragraphs, (text, key) => (!isOneSentence(text) || isExplanation(key)) && SENTENCE_END.test(text))).toEqual([]);
  });
});
