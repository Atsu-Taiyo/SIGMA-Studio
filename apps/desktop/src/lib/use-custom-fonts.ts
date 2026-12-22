"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { getExtensionBridge } from "@/lib/extension-contracts";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { DesktopCustomFont } from "@/types/desktop";
import { getLocalFontBridge, type LocalFontFace } from "@/lib/local-font-contracts";
import { getBrowserLocalFonts, type BrowserFontAccess } from "@/lib/browser-local-fonts";

export function useCustomFonts(): {
  customFonts: DesktopCustomFont[];
  systemFonts: LocalFontFace[] | null;
  reloadCustomFonts: () => void;
  browserFontAccess: BrowserFontAccess | null;
  requestSystemFonts: () => void;
} {
  const [customFonts, setCustomFonts] = useState<DesktopCustomFont[]>([]);
  const [systemFonts, setSystemFonts] = useState<LocalFontFace[] | null>(null);
  const [browserFontAccess, setBrowserFontAccess] = useState<BrowserFontAccess | null>(null);

  const loadRevision = useRef(0);
  const reloadCustomFonts = useCallback(() => {
    const revision = ++loadRevision.current;
    const local = getLocalFontBridge();
    if (local) {
      void local.list().then(result => {
        if (revision === loadRevision.current && result.ok) { applyCustomFontFaces(result.fonts); setCustomFonts(result.fonts); setSystemFonts(result.systemFonts); }
      }).catch(error => console.warn("Failed to load local fonts", error));
      return;
    }
    const bridge = getDesktopBridge();
    if (!bridge?.fonts) {
      if (!bridge) void getBrowserLocalFonts().refresh();
      return;
    }
    bridge.fonts.list()
      .then((result) => {
        if (revision === loadRevision.current && result.ok) {
          applyCustomFontFaces(result.fonts);
          setCustomFonts(result.fonts);
        }
      })
      .catch((error) => {
        console.warn("Failed to load custom fonts", error);
      });
  }, []);

  useEffect(() => {
    if (getLocalFontBridge() || getDesktopBridge()) return;
    const fonts = getBrowserLocalFonts();
    const update = () => {
      const catalog = fonts.getSnapshot();
      setSystemFonts(catalog.systemFonts);
      setBrowserFontAccess(catalog.status);
    };
    const unsubscribe = fonts.subscribe(update);
    update();
    return unsubscribe;
  }, []);

  const requestSystemFonts = useCallback(() => {
    if (!getLocalFontBridge() && !getDesktopBridge()) void getBrowserLocalFonts().request();
  }, []);

  useEffect(() => {
    reloadCustomFonts();
    const unsubscribeLocal = getLocalFontBridge()?.subscribe?.(reloadCustomFonts);
    const unsubscribe = getExtensionBridge()?.onMenuChange(() => reloadCustomFonts());
    window.addEventListener("focus", reloadCustomFonts);
    return () => {
      loadRevision.current += 1;
      unsubscribeLocal?.();
      unsubscribe?.();
      window.removeEventListener("focus", reloadCustomFonts);
    };
  }, [reloadCustomFonts]);

  return { customFonts, systemFonts, reloadCustomFonts, browserFontAccess, requestSystemFonts };
}

/**
 * The window's one set of added-font faces, shared by every caller of the hook.
 *
 * Replacing the text re-creates every face, and a face then loads again. The list is re-read each
 * time the window regains focus, which is also what closing the PDF save dialog does: an unchanged
 * list must leave the faces alone, or that reload sends the settled preview back to "preparing"
 * and the export that the dialog belongs to stops (#549). For the same reason a caller that has
 * not read the list yet writes nothing: it does not know the list is empty.
 */
function applyCustomFontFaces(fonts: readonly DesktopCustomFont[]): void {
  const styleId = "sigma-custom-font-faces";
  const css = fonts.map((font) => (
    `@font-face{font-family:${font.cssFamily};src:url("${font.url}") format("${fontFormatForUrl(font.url)}");font-display:swap;}`
  )).join("\n");
  let styleElement = window.document.getElementById(styleId) as HTMLStyleElement | null;
  if (!styleElement) {
    styleElement = window.document.createElement("style");
    styleElement.id = styleId;
    window.document.head.appendChild(styleElement);
  }
  if (styleElement.textContent !== css) styleElement.textContent = css;
}

function fontFormatForUrl(url: string): string {
  const pathname = url.split("?")[0]?.toLowerCase() ?? "";
  if (pathname.endsWith(".otf")) {
    return "opentype";
  }
  if (pathname.endsWith(".woff2")) {
    return "woff2";
  }
  if (pathname.endsWith(".woff")) {
    return "woff";
  }
  return "truetype";
}
