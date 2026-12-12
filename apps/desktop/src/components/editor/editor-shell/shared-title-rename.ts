"use client";

import { useSyncExternalStore } from "react";

import { getDesktopBridge } from "@/lib/desktop-bridge";
import { listSavedDocuments } from "@/lib/storage";

/**
 * The shared catalog owns the names shown in the library and inactive tabs. It is written by its own request,
 * so a rename can be slower than the next one, or fail while the material itself is saved.
 *
 * This state is per window, not per editor: the tab or pane that confirmed a name may be gone when the
 * response arrives.
 */
export interface SharedTitleFailure {
  readonly fileId: string;
  readonly title: string;
  readonly retrying: boolean;
}

/** The name last confirmed for each material, until the catalog has it. */
const confirmed = new Map<string, { title: string }>();
/** The last rename queued for each material. */
const queued = new Map<string, Promise<void>>();
/** The last name sent for each material, whether or not its response arrived. */
const sent = new Map<string, string>();

let failures: readonly SharedTitleFailure[] = [];
const listeners = new Set<() => void>();

function setFailures(next: readonly SharedTitleFailure[]): void {
  failures = next;
  listeners.forEach((listener) => listener());
}

function clearFailure(fileId: string): void {
  if (failures.some((failure) => failure.fileId === fileId)) {
    setFailures(failures.filter((failure) => failure.fileId !== fileId));
  }
}

/** Call when the user confirms a name, before anything is awaited: an earlier rename then no longer counts. */
export function confirmSharedTitle(fileId: string, title: string): void {
  confirmed.set(fileId, { title });
  clearFailure(fileId);
}

/** Sends the last confirmed name after the renames already on their way. Failures are reported, not thrown. */
export function sendSharedTitle(fileId: string): Promise<void> {
  const next = (queued.get(fileId) ?? Promise.resolve()).then(() => sendLatest(fileId)).finally(() => {
    if (queued.get(fileId) === next) queued.delete(fileId);
  });
  queued.set(fileId, next);
  return next;
}

export function retrySharedTitle(fileId: string): Promise<void> {
  setFailures(failures.map((failure) => failure.fileId === fileId ? { ...failure, retrying: true } : failure));
  return sendSharedTitle(fileId);
}

async function sendLatest(fileId: string): Promise<void> {
  const latest = confirmed.get(fileId);
  if (!latest) return;
  const { title } = latest;
  let failed = false;
  try {
    const storage = getDesktopBridge()?.storage;
    const file = (await listSavedDocuments()).find((item) => item.fileId === fileId);
    // The list misses a rename whose response or following refresh was lost, so it only counts
    // when it agrees with the last name sent.
    const upToDate = file?.title === title && (sent.get(fileId) ?? title) === title;
    // Nothing is left to rename once the material is gone, private again or no longer mine to rename.
    if (storage?.renameDocument && file?.sharing?.capabilities.rename && !upToDate) {
      sent.set(fileId, title);
      failed = (await storage.renameDocument(file.workspaceId, fileId, title)).state !== "ready";
    }
  } catch {
    failed = true;
  }
  // A name confirmed in the meantime has its own turn, and its own result.
  if (confirmed.get(fileId) !== latest) return;
  if (failed) {
    setFailures([...failures.filter((failure) => failure.fileId !== fileId), { fileId, title, retrying: false }]);
  } else {
    confirmed.delete(fileId);
    clearFailure(fileId);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The most recent rename the catalog did not take. */
export function getSharedTitleFailure(): SharedTitleFailure | null {
  return failures.at(-1) ?? null;
}

export function useSharedTitleFailure(): SharedTitleFailure | null {
  return useSyncExternalStore(subscribe, getSharedTitleFailure, () => null);
}
