"use client";

import { useSyncExternalStore } from "react";

import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { SharedTitleResult } from "@/lib/runtime/shared-catalog";

/**
 * Names of shared materials the server did not take. Main decides what is sent and when
 * (`electron/collaboration/shared-titles.ts`); this only keeps its answers for the window.
 *
 * It is per window, not per editor: the tab or pane that confirmed a name may be gone when the answer arrives.
 */
export interface SharedTitleFailure {
  readonly fileId: string;
  readonly title: string;
  readonly retrying: boolean;
}

let failures: readonly SharedTitleFailure[] = [];
const listeners = new Set<() => void>();

function setFailure(fileId: string, failure: SharedTitleFailure | null): void {
  const others = failures.filter((item) => item.fileId !== fileId);
  if (!failure && others.length === failures.length) return;
  failures = failure ? [...others, failure] : others;
  listeners.forEach((listener) => listener());
}

/**
 * Shares the name the user confirmed. A failure reported before stays until the server has a name: the new one may
 * never reach the material, and then the old one is still what the server lacks.
 */
export async function shareTitle(fileId: string, title: string): Promise<void> {
  const answer = getDesktopBridge()?.sharedCatalog?.shareTitle?.(fileId, title);
  if (answer) take(fileId, await answer.catch(() => ({ state: "failed" as const, title })));
}

/** Sends the name the material has now, which is not always the one that failed. */
export async function retrySharedTitle(fileId: string): Promise<void> {
  const failure = failures.find((item) => item.fileId === fileId);
  const answer = getDesktopBridge()?.sharedCatalog?.retryTitle?.(fileId);
  if (!failure || !answer) return;
  setFailure(fileId, { ...failure, retrying: true });
  take(fileId, await answer.catch(() => ({ state: "failed" as const, title: failure.title })));
}

function take(fileId: string, result: SharedTitleResult): void {
  if (result.state === "failed") setFailure(fileId, { fileId, title: result.title, retrying: false });
  if (result.state === "shared") setFailure(fileId, null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The most recent name the server did not take. */
export function getSharedTitleFailure(): SharedTitleFailure | null {
  return failures.at(-1) ?? null;
}

export function useSharedTitleFailure(): SharedTitleFailure | null {
  return useSyncExternalStore(subscribe, getSharedTitleFailure, () => null);
}
