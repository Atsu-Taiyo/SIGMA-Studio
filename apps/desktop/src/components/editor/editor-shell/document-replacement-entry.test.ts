import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import ts from "typescript-compiler-api";

/**
 * **開いている教材の文書を差し替える処理は、すべて 1 つの入口 (`runDocumentReplacement`) を通す (MISS.md R36)。**
 *
 * 入口は、変換の確定を待ち、遅れた編集を流し込み、入力を断ってから未保存の編集を取り込み、新しい文書を
 * 入れる。入口を通らずに `resetEditorDocument` を呼ぶ差し替えが増えると、その待ちの間に打った文字が
 * また黙って消える。振る舞いは Electron の検査 (`tests/electron/replacement-keeps-typing.spec.ts`) が
 * 経路ごとに押さえ、ここでは新しい経路が入口を素通りしないよう配線を固定する。
 */
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const shellSource = read("../EditorShell.tsx");

/** `name(` で呼んでいる所ごとに、それを囲む `const x = ...` の名前を返す。 */
function enclosingDeclarationsOfCalls(source: string, fileName: string, name: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node, enclosing: string | null): void => {
    let next = enclosing;
    if (ts.isVariableDeclaration(node) && node.initializer) next = node.name.getText(file);
    if (ts.isCallExpression(node) && node.expression.getText(file) === name) found.push(enclosing ?? "(top level)");
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(file, null);
  return found;
}

/** コメントを除いたソース。 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

describe("document replacement entry", () => {
  it("replaces the open document only through the entry, except where no one can be typing into it", () => {
    // 起動時の表示 (編集面は workspaceReady まで出ない)、開けなかった教材の空の画面 (入口の中で呼ばれ、
    // 編集面は出ない)、埋め込み先が持つ文書の受け取り (同期の差し替えで、編集は変更ごとに埋め込み先へ渡る)。
    expect(enclosingDeclarationsOfCalls(shellSource, "EditorShell.tsx", "resetEditorDocument").sort())
      .toEqual(["acceptEmbeddedDocument", "activateFailedDocument", "activateWorkspaceDocument"]);
    // 入口の `replace` だけが、ほかの差し替えに渡る。
    expect(shellSource.match(/replace: resetEditorDocument,/g)).toHaveLength(1);
    expect(shellSource).toContain("documentReplacementGate.run(reason, {");
  });

  it("hands the save-and-replace steps to the workflows only through the entry", () => {
    for (const path of [
      "./use-workspace-document-navigation.ts",
      "./use-workspace-document-commands.ts",
      "./use-document-file-commands.ts",
      "./document-storage-sync.ts",
      "./document-tab-commands.ts",
    ]) {
      const code = codeOnly(read(path));
      expect(code, path).not.toMatch(/\bresetEditorDocument\b/);
      expect(code, path).not.toMatch(/\bsaveUnsavedEditBackup\b/);
      expect(code, path).toMatch(/\brunDocumentReplacement\b/);
    }
    // 外部の変更・削除された教材・出典へのジャンプ・タブの差し替えは、EditorShell でも入口を通る。
    expect(shellSource).toContain('runDocumentReplacement("deletedMaterial", async ({ setAside, replace }) =>');
    expect(shellSource).toContain('runDocumentReplacement("open", async ({ save, replace }) =>');
    expect(shellSource).toContain('preparePaneReplacementRef.current = async () => (await runDocumentReplacement("open", ({ save }) => save())) ?? false;');
  });

  it("checks for a conversion only inside the entry, and announces a replacement it gave up on from the entry, for every path", () => {
    // 「変換中でない」を確かめるのは入口だけ。呼び手は入口の外で変換を待たない (確かめてから差し替えるまでに
    // 次の変換が始まる隙間を作らない)。やめたときの案内も入口が出し、呼び手は出さない。
    for (const path of [
      "./use-workspace-document-navigation.ts",
      "./use-workspace-document-commands.ts",
      "./use-document-file-commands.ts",
      "./document-storage-sync.ts",
      "./document-tab-commands.ts",
      "../../../features/ai-edit/application/use-ai-proposal-actions.ts",
    ]) {
      const code = codeOnly(read(path));
      expect(code, path).not.toMatch(/\b(?:isComposing|isImeCompositionActive|settle)\b/u);
      expect(code, path).not.toMatch(/\bdocumentReplacementAbandonedText\b|Abandoned"\)/u);
    }
    expect(shellSource).toMatch(/announceAbandoned: \(reason\) => \{\s*setSaveState\("warning"\);\s*setStatusMessage\(reason === "aiEdit" \? aiDocumentWriteAbandonedMessage\(\) : documentReplacementAbandonedText\(reason\)\);/u);
    expect(shellSource).not.toMatch(/documentReplacementGate\.settle/u);
  });

  it("replaces the document for an AI revert only while the AI hold of the same entry refuses input", () => {
    const actions = read("../../../features/ai-edit/application/use-ai-proposal-actions.ts");
    const revert = actions.slice(actions.indexOf("const revertAppliedProposals = async ("));
    const hold = revert.indexOf("if (!(await beginDocumentWrite())) {");
    const saved = revert.indexOf("await runSerializedMcpEditPreview({");
    const replaced = revert.indexOf("resetEditorDocument(");
    const released = revert.indexOf("endDocumentWrite();", replaced);
    expect(hold).toBeGreaterThan(0);
    // 端末の教材は、戻す前に未保存の編集を保存する (取り込む)。
    expect(saved).toBeGreaterThan(hold);
    expect(replaced).toBeGreaterThan(saved);
    expect(released).toBeGreaterThan(replaced);
    expect(shellSource).toContain('await documentReplacementGate.enter("aiEdit")');
  });
});
