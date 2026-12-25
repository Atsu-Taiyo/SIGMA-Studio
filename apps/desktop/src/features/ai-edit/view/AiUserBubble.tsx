"use client";

import type { ReactNode } from "react";

import { AiStreamRenderer } from "./AiStreamRenderer";

/**
 * AI へ自分が送った文の吹き出し。PC のAIチャットと、iPad の「SIGMA AI に質問」で使う。
 * 文の上に置くもの (待ち行列の印・参照・添付) は、持っている画面が `children` で渡す。
 */
export function AiUserBubble({ text, turnRef, children }: {
  text: string;
  turnRef?: (element: HTMLDivElement | null) => void;
  children?: ReactNode;
}) {
  return (
    <div className="ai-chat-turn user" ref={turnRef}>
      <div className="ai-chat-user-bubble">
        {children}
        <AiStreamRenderer className="ai-chat-user-text" text={text} />
      </div>
    </div>
  );
}
