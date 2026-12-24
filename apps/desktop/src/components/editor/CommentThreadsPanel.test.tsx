import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SigmaCommentThread } from "@/features/document";
import type { CommentView } from "@/lib/comments";

import { CommentMessageBody, CommentThreadsPanel } from "./CommentThreadsPanel";

const noop = () => {};

describe("CommentMessageBody", () => {
  it("renders inline math with the same body math layout wrapper", () => {
    const html = renderToStaticMarkup(
      <CommentMessageBody
        body={[
          { type: "text", text: "面積は " },
          { type: "mathInline", id: "m_comment_1", tex: "x^2", display: "inline" },
          { type: "text", text: " です。" },
        ]}
      />,
    );

    expect(html).toContain("inline-math-node");
    expect(html).toContain("math-preview-inline");
    expect(html).toContain('data-sigma-doc-math-inline=""');
    expect(html).toContain('data-id="m_comment_1"');
  });
});

describe("CommentMessageBody mention chips", () => {
  it("宛先の人をアイコン+名前のチップにし、名前とメールをツールチップに出す", () => {
    const html = renderToStaticMarkup(
      <CommentMessageBody
        currentUserId="me"
        mentionDirectory={new Map([["taro", { userId: "taro", name: "太郎", email: "taro@example.com" }]])}
        body={[{ type: "text", text: "@太郎", mentionUserId: "taro" }, { type: "text", text: " 確認して" }]}
      />,
    );

    expect(html).toContain('data-comment-mention="taro"');
    expect(html).toContain('title="太郎 &lt;taro@example.com&gt;"');
    expect(html).toContain("comment-author-avatar");
    expect(html).toContain("@太郎");
  });

  it("一覧に居ない宛先でも本文の名前でチップを出し、自分宛は自分宛と分かる", () => {
    const html = renderToStaticMarkup(
      <CommentMessageBody
        currentUserId="me"
        body={[{ type: "text", text: "@花子", mentionUserId: "hanako" }, { type: "text", text: "@自分", mentionUserId: "me" }]}
      />,
    );

    expect(html).toContain('title="花子"');
    expect(html).toContain("is-self");
    expect(html).toContain("あなたへのメンション");
  });

  it("@claude などのAIメンションをAIのアイコン付きチップにする", () => {
    const html = renderToStaticMarkup(
      <CommentMessageBody body={[{ type: "text", text: "この式を @claude 直して" }]} />,
    );

    expect(html).toContain("is-agent");
    expect(html).toContain("comment-author-avatar agent");
    expect(html).toContain('title="Claude（AI Agent）');
    expect(html).toContain("この式を ");
    expect(html).toContain(" 直して");
  });
});

describe("CommentThreadsPanel", () => {
  it("コメントがないときは追加の案内を表示する", () => {
    const html = renderToStaticMarkup(
      <CommentThreadsPanel
        activeThreadId={null}
        author={{ name: "ゲスト" }}
        candidateAnchor={null}
        document={{
          version: "2.0",
          docId: "empty_comment_panel_test",
          metadata: { title: "コメント空状態" },
          content: [],
          outputProfiles: { student: {}, teacher: {}, answerBook: {} },
        }}
        pendingAnchor={null}
        pendingDraft={[]}
        replyDrafts={{}}
        view="open"
        threads={[]}
        onAddThread={noop}
        onCancelPending={noop}
        onDeleteMessage={noop}
        onDeleteThread={noop}
        onEditMessage={noop}
        onEditThread={noop}
        onPendingDraftChange={noop}
        onReply={noop}
        onReplyDraftChange={noop}
        onResolveThread={noop}
        onReopenThread={noop}
        onSelectThread={noop}
        onViewChange={noop}
        onStartThread={noop}
        onToggleReaction={noop}
      />,
    );

    expect(html).toContain("「コメントを追加」を押すと書き始められます。");
  });

  it("付け先の種別 (ブロック・図形・領域) は出さず、対象なしと解決済みだけを出す", () => {
    const at = "2026-10-18T00:00:00.000Z";
    const message = (id: string, text: string) => ({ id, authorName: "木村", createdAt: at, body: [{ type: "text" as const, text }] });
    const threads = [
      { id: "block", anchor: { type: "block" as const, blockId: "p1", quote: "本文の一節" }, createdAt: at, messages: [message("m1", "ブロックへ")] },
      { id: "shape", anchor: { type: "overlayShape" as const, shapeIds: ["s1"], quote: "選択した図形" }, createdAt: at, messages: [message("m2", "図形へ")] },
      { id: "region", anchor: { type: "canvasRegion" as const, bounds: { x: 0, y: 0, w: 10, h: 10 }, quote: "選択した領域" }, createdAt: at, messages: [message("m3", "領域へ")] },
      { id: "gone", anchor: { type: "block" as const, blockId: "deleted" }, createdAt: at, resolved: true, messages: [message("m4", "消えた所へ")] },
    ];
    const html = renderToStaticMarkup(
      <CommentThreadsPanel
        activeThreadId={null}
        author={{ name: "木村" }}
        candidateAnchor={null}
        document={{
          version: "2.0",
          docId: "comment_anchor_label_test",
          metadata: { title: "付け先" },
          content: [{ id: "p1", type: "paragraph", children: [{ type: "text", text: "本文の一節" }] }],
          pageLayout: { overlay: { overlaySnapshot: { shapes: [{ id: "s1", type: "rect", x: 0, y: 0, width: 10, height: 10 }] } } } as never,
          outputProfiles: { student: {}, teacher: {}, answerBook: {} },
        }}
        pendingAnchor={null}
        pendingDraft={[]}
        replyDrafts={{}}
        view="all"
        threads={threads}
        onAddThread={noop}
        onCancelPending={noop}
        onDeleteMessage={noop}
        onDeleteThread={noop}
        onEditMessage={noop}
        onEditThread={noop}
        onPendingDraftChange={noop}
        onReply={noop}
        onReplyDraftChange={noop}
        onResolveThread={noop}
        onReopenThread={noop}
        onSelectThread={noop}
        onViewChange={noop}
        onStartThread={noop}
        onToggleReaction={noop}
      />,
    );

    expect(html).not.toContain(">ブロック<");
    expect(html).not.toContain("選択した図形");
    expect(html).not.toContain("選択した領域");
    // 本文の引用は中身なので残す。
    expect(html).toContain("本文の一節");
    expect(html.match(/>対象なし</g)).toHaveLength(1);
    expect(html).toContain(">解決済み<");
  });

  it("見せ方の切り替えは、選べるものが2つ以上あるときだけ出し、件数を添える", () => {
    const at = "2026-12-20T00:00:00.000Z";
    const thread = (id: string, own: object = {}, body: object[] = [{ type: "text", text: id }]) => ({
      id, anchor: { type: "document" }, createdAt: at, messages: [{ id: id + "_1", authorName: "A", createdAt: at, body }], ...own,
    }) as SigmaCommentThread;
    const plain = thread("plain"), called = thread("called", {}, [{ type: "text", text: "@B", mentionUserId: "b" }]), done = thread("done", { resolved: true });
    const foot = (comments: SigmaCommentThread[], view: CommentView = "open", currentUserId?: string) => {
      const html = renderToStaticMarkup(
        <CommentThreadsPanel
          activeThreadId={null}
          author={{ name: "A" }}
          candidateAnchor={null}
          currentUserId={currentUserId}
          document={{ version: "2.0", docId: "comment_views_test", metadata: { title: "見せ方" }, content: [], comments, outputProfiles: { student: {}, teacher: {}, answerBook: {} } }}
          pendingAnchor={null}
          pendingDraft={[]}
          replyDrafts={{}}
          view={view}
          threads={comments}
          onAddThread={noop}
          onCancelPending={noop}
          onDeleteMessage={noop}
          onDeleteThread={noop}
          onEditMessage={noop}
          onEditThread={noop}
          onPendingDraftChange={noop}
          onReply={noop}
          onReplyDraftChange={noop}
          onResolveThread={noop}
          onReopenThread={noop}
          onSelectThread={noop}
          onViewChange={noop}
          onStartThread={noop}
          onToggleReaction={noop}
        />,
      );
      return [...html.split("comment-filter-switch")[1]?.matchAll(/aria-pressed="(true|false)"><span>([^<]+)<\/span><em>(\d+)<\/em>/g) ?? []].map(([, pressed, name, count]) => `${name} ${count}${pressed === "true" ? " *" : ""}`);
    };
    expect(foot([])).toEqual([]);
    expect(foot([plain])).toEqual([]);
    expect(foot([plain, done])).toEqual(["未解決 1 *", "すべて 2"]);
    expect(foot([plain, called])).toEqual(["未解決 2 *", "メンション 1"]);
    expect(foot([plain, called, done], "mentions")).toEqual(["未解決 2", "メンション 1 *", "すべて 3"]);
    // 自分が誰か分かれば、ほかの人宛てのものは数えない。見せ方も未解決に戻る。
    expect(foot([plain, called, done], "mentions", "c")).toEqual(["未解決 2 *", "すべて 3"]);
    expect(foot([plain, called, done], "all", "b")).toEqual(["未解決 2", "メンション 1", "すべて 3 *"]);
  });
});
