"use client";
import { createContext, useContext } from "react";

/** Global keyboard/clipboard events belong to the focused document, even with several mounted editors. */
export const EditorInputContext = createContext<() => boolean>(() => true);
export function useOwnsEditorInput() { return useContext(EditorInputContext); }

/**
 * Where a document's owner tells its own editing surfaces what is not meant for the other documents on
 * screen, as a window event would be (`LEAVE_OVERLAY_EVENT`). Null where no owner provides one.
 */
export const OwnSurfacesContext = createContext<EventTarget | null>(null);
