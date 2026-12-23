import type { SigmaDocument } from "@/features/document";

const RECEIVED = "sigma-studio:document-received";
interface Received { before: SigmaDocument; after: SigmaDocument }

/** What others changed in a shared note is taken in: `after` takes the place of `before`, with nothing changed here. */
export function announceReceived(before: SigmaDocument, after: SigmaDocument) {
  window.dispatchEvent(new CustomEvent<Received>(RECEIVED, { detail: { before, after } }));
}
export function onReceived(act: (received: Received) => void) {
  const hear = (event: Event) => act((event as CustomEvent<Received>).detail);
  window.addEventListener(RECEIVED, hear);
  return () => window.removeEventListener(RECEIVED, hear);
}
