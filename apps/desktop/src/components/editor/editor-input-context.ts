"use client";
import { createContext, useContext, useEffect } from "react";
import { FLUSH_OVERLAY_CHANGES_EVENT } from "./page-overlay-types";

/** Global keyboard/clipboard events belong to the focused document, even with several mounted editors. */
export const EditorInputContext = createContext<() => boolean>(() => true);
export function useOwnsEditorInput() { return useContext(EditorInputContext); }

/**
 * Where a document's owner tells its own editing surfaces what is not meant for the other documents on
 * screen, as a window event would be (`settleOwnSurfaces`). Null where no owner provides one.
 */
export const OwnSurfacesContext = createContext<EventTarget | null>(null);

/**
 * Runs `flush` whenever what is still held back has to be in the document (`FLUSH_OVERLAY_CHANGES_EVENT`):
 * before it is saved as the window closes, replaced, printed, given to AI, or taken back by a step with the keyboard.
 */
export function useFlushRequests(flush: (request: Event) => void) {
  const ownSurfaces = useContext(OwnSurfacesContext);
  useEffect(() => {
    const senders = [window, ownSurfaces];
    for (const sender of senders) sender?.addEventListener(FLUSH_OVERLAY_CHANGES_EVENT, flush);
    return () => { for (const sender of senders) sender?.removeEventListener(FLUSH_OVERLAY_CHANGES_EVENT, flush); };
  }, [flush, ownSurfaces]);
}
