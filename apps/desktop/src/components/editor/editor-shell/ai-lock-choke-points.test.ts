import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import ts from "typescript-compiler-api";

/**
 * **文書を書き換える choke point は 2 つあり、AI ロックの読み方は同じでなければならない。**
 *
 * `commitDocumentChange` (通常の編集) と `restoreDocumentHistory` (履歴の巻き戻し) の
 * どちらも「AI が握っている対象を書き換えない」で守られている。ところが後者だけが
 * state のミラー (`mcpPreviewBusy`、今の `documentReplacementLock` / render クロージャの `aiLockedTargets`) を読んでいた。
 * state はレンダー 1 回ぶん遅れて届くので、**書き込みが始まった直後の 1 手 —— いちばん
 * 危ない瞬間の ⌘Z —— だけがすり抜ける**。
 *
 * 振る舞いで押さえるには「AI 実行中に ⌘Z」を実機で作る必要があり (AI 編集ロックが
 * 打鍵を禁じるので e2e からは組めない)、配線を構造で固定する。
 */
const shellSource = readFileSync(
  fileURLToPath(new URL("../EditorShell.tsx", import.meta.url)),
  "utf8",
);

function bodyOf(from: string, to: string): string {
  const start = shellSource.indexOf(from);
  expect(start, `${from} が見つからない`).toBeGreaterThan(0);
  const end = shellSource.indexOf(to, start);
  expect(end, `${to} が見つからない`).toBeGreaterThan(start);
  return shellSource.slice(start, end);
}

const RESTORE_READ = 'const aiLockedTargets = aiLockedTargetsForOrigin(aiLockedTargetsRef.current, "human-edit");';

const restoreBody = () => bodyOf(
  '  const restoreDocumentHistory = useCallback((direction: "undo" | "redo") => {',
  "  const undoDocumentChange = useCallback(() => {",
);

describe("AI lock reads at both document choke points", () => {
  it("reads the replacement lock from the gate synchronously", () => {
    const body = restoreBody();
    expect(body).toContain("const documentReplacementInProgress = documentReplacementGate.lockReason();");
    // state ミラー (`documentReplacementLock`) を直に読んでいないこと。
    expect(body).not.toContain("= documentReplacementLock;");
    expect(body).not.toContain("if (documentReplacementLock)");
  });

  it("reads the locked set from the synchronous ref", () => {
    const body = restoreBody();
    expect(body).toContain(RESTORE_READ);
  });

  it("keeps the AI state out of the dependency array", () => {
    // deps に入れると、保存のたびに動く提案プレビュー由来で識別子が変わり、ぶら下がる
    // 全コールバック → memo 済み本文ユニット全部が描き直される。
    const source = ts.createSourceFile("EditorShell.tsx", shellSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let dependencyNames: string[] | undefined;
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "restoreDocumentHistory"
        && node.initializer && ts.isCallExpression(node.initializer)) {
        const array = node.initializer.arguments[1];
        expect(array && ts.isArrayLiteralExpression(array)).toBe(true);
        if (array && ts.isArrayLiteralExpression(array)) dependencyNames = array.elements.map((element) => element.getText(source));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(dependencyNames).toBeDefined();
    // Stable host functions are dependencies; mutable AI state still comes only from refs.
    expect(dependencyNames).not.toContain("aiDocumentWriteInProgress");
    expect(dependencyNames).not.toContain("aiLockedTargets");
    expect(dependencyNames).not.toContain("mcpPreviewBusy");
    expect(dependencyNames).not.toContain("aiDocumentWriteLocked");
    expect(dependencyNames).not.toContain("documentReplacementLock");
    expect(dependencyNames).toContain("documentReplacementGate");
    expect(dependencyNames).toContain("replacementInProgressMessage");
    expect(dependencyNames).toContain("findAiLockedTargetsTouched");
  });

  it("guards on both the flag and the locked set before touching the stacks", () => {
    const body = restoreBody();
    const flag = body.indexOf("if (documentReplacementInProgress) {");
    const peek = body.indexOf("documentHistory.peek(direction)");
    const touched = body.indexOf("findAiLockedTargetsTouched(");
    const swap = body.indexOf("documentRef.current = entry.document;");
    expect(flag).toBeGreaterThan(0);
    // 書き込み中の判定はスタックを覗くより前。覗いてから断ると、覗く行為自体は無害でも
    // 「なぜ止まったか」の順序が読み手に伝わらない。
    expect(flag).toBeLessThan(peek);
    // ロック判定は文書を差し替えるより前。**呼ぶだけでなく、触れていたら降りること。**
    // 呼び出しの存在だけを見ると、`if` ごと消す変異が素通りする (実測)。
    expect(touched).toBeGreaterThan(0);
    expect(touched).toBeLessThan(swap);
    const refusal = body.slice(touched, swap);
    expect(refusal).toContain("if (hasAiLockedTargetsTouched(touchedAiTargets)) {");
    expect(refusal).toContain("setStatusMessage(describeAiLockedTargets(aiLockedTargets, touchedAiTargets));");
    expect(refusal).toContain("return;");
  });

  it("puts what a page card hides (result only) into the locked set both choke points read", () => {
    // 畳んだブロックと隠した図形は、検索の置換・面をまたぐ結合・巻き戻し・遅れて流れる図形の反映でも
    // 人が書き換えない。紙面の拡張が決めた 1 つの集合を、ロックの集合と検索の両方に渡す。
    expect(shellSource).toMatch(/withAiResultOnlyTargets\([^\n]*aiResultOnlyTargets\)/);
    expect(shellSource).toContain("onAiResultOnlyTargetsChange={setAiResultOnlyTargets}");
    expect(shellSource).toContain("hiddenBlockIds: aiResultOnlyTargets.blockIds");
  });

  it("refuses a shared session's undo/redo that may change what is hidden, before the session restores", () => {
    const body = restoreBody();
    const sessionRestore = body.indexOf("session.restore(direction)");
    const check = body.indexOf("findAiLockedTargetsTouched(documentRef.current, undefined, aiLockedTargets)");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(sessionRestore);
    const refusal = body.slice(check, sessionRestore);
    expect(refusal).toContain("setStatusMessage(describeAiLockedTargets(aiLockedTargets, touchedHidden));");
    expect(refusal).toContain("return;");
  });

  it("does not let a display toggle stop an AI approval or a version restore", () => {
    // 版の履歴からの復元は人の編集ではない。
    expect(shellSource).toContain('applyVersion: () => commitDocumentChange(structuredClone(version.document), { origin: "history-restore" }),');
    // WebMCP の承認の適用。
    const bridge = readFileSync(fileURLToPath(new URL("../../../features/webmcp/view/WebMcpBridge.tsx", import.meta.url)), "utf8");
    expect(bridge).toContain('{ origin: "ai-approval" }');
    // デスクトップの承認の適用は変更口 (とそのゲート) を通らない。
    const approval = bodyOf("  const applyAiApprovedDocument = useCallback((", "  const refreshDocumentMetadatas");
    expect(approval).not.toContain("commitDocumentChange(");
    expect(approval).not.toContain("findAiLockedTargetsTouched(");
  });

  it("asks the same two questions the edit choke point asks", () => {
    const commit = bodyOf(
      "  const commitDocumentChange = useCallback((change: DocumentChange",
      "  const restoreDocumentHistory = useCallback(",
    );
    const busy = "const documentReplacementInProgress = documentReplacementGate.lockReason();";
    expect(commit).toContain(busy);
    expect(restoreBody()).toContain(busy);
    // 同じロックの集合を、変更の由来で選ぶ (人の編集だけが「適用後だけ」で隠したものに止められる)。
    expect(commit).toContain('const aiLockedTargets = aiLockedTargetsForOrigin(aiLockedTargetsRef.current, options?.origin ?? "human-edit");');
    expect(restoreBody()).toContain(RESTORE_READ);
  });

  it("locks input only while a proposal action writes the document, not for the whole action", () => {
    // 承認・取り消しの busy (二重実行の防止) は、提案一覧の読み直しなどの後片付けが終わるまで続く。
    // それを入力のロックに使うと、承認した文書が画面に出た後の打鍵まで断って消していた。
    expect(shellSource).toContain('aiDocumentWriteInProgress={documentReplacementLock === "aiEdit"}');
    expect(shellSource).not.toContain("aiDocumentWriteInProgress={mcpPreviewBusy}");
    expect(shellSource).toContain("const documentWriteBlocked = documentReplacementLock !== null || !sessionWritable;");
    expect(shellSource).toContain("beginDocumentWrite: beginAiDocumentWrite,");
    expect(shellSource).toContain("endDocumentWrite: endAiDocumentWrite,");
    // 共有教材の記録の切り替えも同じ入口で断る。変更口は、閲覧だけかどうかより先に入口を見る (先に閲覧だけと
    // 見ると、手書きの線を預からず、断ったことも知らせない)。その間、編集面とペンの画面は閉じない (MISS.md R44)。
    const commit = bodyOf("  const commitDocumentChange = useCallback((change: DocumentChange", "    const current = documentRef.current;");
    expect(commit).toContain("if (!sessionWritableRef.current && !documentReplacementInProgress) {");
    expect(shellSource).toContain("const sessionEditable = useSessionReplacementHold(documentReplacementGate, sessionReplacing) || sessionWritable;");
    expect(shellSource).toContain("<DocumentWritableContext.Provider value={sessionEditable}>");
    expect(shellSource).toMatch(/const notebookActive = writing && [^;]*\bsessionEditable\b/);
    // 共有教材では、承認した変更がセッションに当たった時点で放す (承認の IPC の返答を待たない)。
    expect(shellSource).toContain("subscribeSessionApprovals: (listener) => documentSessionRef.current?.subscribeApprovals?.(listener),");
  });
});
