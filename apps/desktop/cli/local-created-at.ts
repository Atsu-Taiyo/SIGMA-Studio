import { randomUUID } from "node:crypto";
import type { SigmaDocument } from "@/features/document";

// Portable SigmaDoc 2.0 has no creation field. Adding one would make older
// CLIs refuse edits (or strip it); replacing a file also resets its birthtime.
// Reserve this namespace for *new blank local documents* only. The ID, not
// the current file or the device that last saved it, identifies the original.
const localId = /^doc_local_([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function stampNewLocalDocument(document: SigmaDocument): SigmaDocument {
  const updatedAt = document.updatedAt ?? new Date().toISOString();
  // RFC 9562 §5.7: 48-bit Unix millisecond timestamp, version 7, then
  // the same 74 random bits and variant as the tail of a random UUIDv4.
  // Node 24.0 does not provide crypto.randomUUIDv7.
  const ms = Date.parse(updatedAt).toString(16).padStart(12, "0");
  const docId = `doc_local_${ms.slice(0, 8)}-${ms.slice(8)}-7${randomUUID().slice(15)}`;
  return { ...document, docId, updatedAt };
}

export function localCreationTime(docId: string) {
  const parts = localId.exec(docId);
  return {
    // As in shared-library, keep an ISO string for old clients, never use
    // updatedAt or the time another application imported this material.
    createdAt: new Date(parts ? parseInt(parts[1] + parts[2], 16) : 0).toISOString(),
    createdAtSource: parts ? "local-id" : "unknown",
  };
}
