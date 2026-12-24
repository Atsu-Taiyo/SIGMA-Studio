// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { CommentDock, CommentDockPanel, type CommentDockProps } from "./CommentDock";
import type { SigmaDocument } from "@/types/sigma-doc";

const document: SigmaDocument = {
  version: "2.0",
  docId: "comment_dock_test",
  metadata: { title: "コメントDock" },
  content: [{ id: "p_1", type: "paragraph", children: [{ type: "text", text: "本文" }] }],
  comments: [{
    id: "thread_1",
    anchor: { type: "block", blockId: "p_1" },
    messages: [{
      id: "message_1",
      authorName: "ゲスト",
      body: [{ type: "text", text: "確認してください" }],
      createdAt: "2026-07-20T00:00:00.000Z",
    }],
    createdAt: "2026-07-20T00:00:00.000Z",
  }],
  outputProfiles: { student: {}, teacher: {}, answerBook: {} },
};
const emptyDocument: SigmaDocument = {
  ...document,
  comments: [],
};

const noop = () => {};
const panel: CommentDockProps["panel"] = {
  activeThreadId: null,
  author: { name: "ゲスト" },
  candidateAnchor: null,
  pendingAnchor: null,
  pendingDraft: [],
  replyDrafts: {},
  view: "open",
  threads: document.comments ?? [],
  onAddThread: noop,
  onCancelPending: noop,
  onDeleteMessage: noop,
  onDeleteThread: noop,
  onEditMessage: noop,
  onEditThread: noop,
  onPendingDraftChange: noop,
  onReply: noop,
  onReplyDraftChange: noop,
  onResolveThread: noop,
  onReopenThread: noop,
  onSelectThread: noop,
  onViewChange: noop,
  onStartThread: noop,
  onToggleReaction: noop,
};

describe("CommentDock", () => {
  it("初期状態では右上アイコンだけを表示する", () => {
    const html = renderToStaticMarkup(createElement(CommentDock, {
      document,
      open: false,
      panel,
      onOpenChange: noop,
    }));

    expect(html).toContain("comment-dock-toggle");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("コメント (1件)");
    expect(html).not.toContain("コメントパネル");
  });

  it("明示的に開いたときだけコメントパネルを表示する", () => {
    const html = renderToStaticMarkup(createElement(CommentDock, {
      document,
      open: true,
      panel,
      onOpenChange: noop,
    }));

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-label="コメントパネル"');
    expect(html).toContain("確認してください");
    expect(html).toContain("コメントを追加");
    expect(html).toContain("選ばない場合は文書全体へのコメントになります。");
    expect(html).toContain('aria-label="コメントを閉じる"');
  });

  it("空状態で追加ボタンと対象の選び方を表示する", () => {
    const html = renderToStaticMarkup(createElement(CommentDock, {
      document: emptyDocument,
      open: true,
      panel: { ...panel, threads: [] },
      onOpenChange: noop,
    }));

    expect(html).toContain("「コメントを追加」を押すと書き始められます。");
    expect(html.match(/>コメントを追加</g)).toHaveLength(2);
  });
});

describe("CommentDockPanel", () => {
  const region = { type: "canvasRegion" as const, bounds: { x: 10, y: 20, w: 30, h: 40 } };
  const show = (own: Partial<CommentDockProps["panel"]>, note?: string) => renderToStaticMarkup(createElement(CommentDockPanel, { document, panel: { ...panel, ...own }, note, onClose: noop }));

  it("Dock が開くものと同じ", () => {
    const dock = renderToStaticMarkup(createElement(CommentDock, { document, open: true, panel, onOpenChange: noop }));
    expect(dock).toContain(show({}).replace("<section ", '<section aria-label="コメントパネル" '));
  });

  it("付け先の案内は、何も選んでいないときだけ。その画面のひとことは、同じ行に続ける", () => {
    const hint = "選ばない場合は文書全体へのコメントになります。";
    expect(show({}, "通知は送られません。")).toContain(`${hint} 通知は送られません。</p>`);
    expect(show({ candidateAnchor: region }, "通知は送られません。")).toContain('role="status">通知は送られません。</p>');
    expect(show({ candidateAnchor: region })).not.toContain("comment-dock-target-hint");
  });

  it("新しいコメントの欄は、カードで囲むか、欄だけで出すかを選べる", () => {
    const card = (own: Partial<CommentDockProps["panel"]>) => /<section class="(comment-compose-card[^"]*)"/.exec(show({ pendingAnchor: region, ...own }))?.[1].split(" ");
    expect(card({})).not.toContain("bare");
    expect(card({ bareComposer: true })).toContain("bare");
  });

  it("書きかけのまま追加を押すと、付け先だけが替わり、書いた文は残る", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const calls: unknown[][] = [];
    const start = async (own: Partial<CommentDockProps["panel"]>) => {
      calls.length = 0;
      const container = window.document.createElement("div"), root = createRoot(container);
      await act(async () => root.render(createElement(CommentDockPanel, { document, onClose: noop, panel: {
        ...panel, ...own, candidateAnchor: region,
        onStartThread: (anchor) => calls.push(["start", anchor]), onPendingDraftChange: (draft) => calls.push(["draft", draft]),
      } })));
      calls.length = 0;
      await act(async () => container.querySelector<HTMLButtonElement>(".comment-dock-add")!.click());
      await act(async () => root.unmount());
      return calls;
    };
    const written = [{ type: "text" as const, text: "書きかけ" }];
    expect(await start({})).toEqual([["start", region]]);
    expect(await start({ pendingAnchor: { type: "document" }, pendingDraft: [] })).toEqual([["start", region]]);
    expect(await start({ pendingAnchor: { type: "document" }, pendingDraft: written })).toEqual([["start", region], ["draft", written]]);
  });
});
