"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { Editor } from "@tiptap/core";
import { applyPreferredFontToEmptyLine, releaseArmedFont } from "@/components/tiptap/preferred-font";
import { subscribeDefaultFontFamily } from "@/lib/default-font-preference";

/** The host's last chosen font, independent of the font under the caret. */
export const PreferredFontContext = createContext<{
  fontFamily: string;
  getFontFamily: () => string;
  rememberFontFamily: (fontFamily: string) => void;
} | null>(null);

/** `enabled` を false にすると、入れ物が書体を決めている面 (書体の付いた表のセル) では種付けしない。 */
export function usePreferredFontSeed(enabled = true) {
  const preferredFont = useContext(PreferredFontContext);
  const preferredFontRef = useRef(preferredFont);
  useLayoutEffect(() => { preferredFontRef.current = preferredFont; }, [preferredFont]);
  const enabledRef = useRef(enabled);
  useLayoutEffect(() => { enabledRef.current = enabled; }, [enabled]);
  const seedPreferredFont = useCallback((editor: Editor) => {
    if (enabledRef.current) applyPreferredFontToEmptyLine(editor, preferredFontRef.current?.getFontFamily());
  }, []);
  const rememberFontFamily = useCallback((fontFamily: string) => {
    preferredFontRef.current?.rememberFontFamily(fontFamily);
  }, []);
  return { preferredFont, seedPreferredFont, rememberFontFamily };
}

/** A caret already waiting on an empty line follows a default font changed in the settings. */
export function useDefaultFontChange(editor: Editor | null) {
  useEffect(() => editor ? subscribeDefaultFontFamily(() => releaseArmedFont(editor)) : undefined, [editor]);
}
