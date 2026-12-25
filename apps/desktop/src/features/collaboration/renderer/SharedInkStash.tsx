"use client";
import { useSyncExternalStore } from "react";
import { InkStashNotice } from "@/components/editor/notebook/InkStashNotice";
import type { RendererDocumentSession } from "./session";

/** Asks about the strokes of this person whose page is gone. */
export function SharedInkStash({ session }: { session?: RendererDocumentSession }) {
  const count = useSyncExternalStore(
    listener => session?.subscribeStatus(listener) ?? (() => {}),
    () => session?.stashCount ?? 0,
    () => 0,
  );
  return <InkStashNotice count={count}
    onPlace={() => void session?.resolveStash(true)}
    onDiscard={() => void session?.resolveStash(false)} />;
}
