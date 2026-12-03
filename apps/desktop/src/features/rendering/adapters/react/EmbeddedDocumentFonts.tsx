import { useEffect, useMemo, useState } from "react";
import { documentFontReferences, type OverlaySnapshot } from "@/features/document";
import { embeddedDocumentFontCss } from "@/features/rendering/core";

/** Which referenced application fonts this PC actually has (`fonts:resolve` on desktop). */
export type ApplicationFontResolver = (resourceIds: string[]) => Promise<{ resources: Record<string, string> }>;

export function EmbeddedDocumentFonts({ snapshot, resolveFonts }: { snapshot?: OverlaySnapshot; resolveFonts?: ApplicationFontResolver }) {
  const resourceKey = useMemo(() => [...new Set(documentFontReferences(snapshot).map(reference => reference.resourceId))].join(","), [snapshot]);
  const [resolved, setResolved] = useState<{ key: string; resources: Record<string, string> } | null>(null);
  useEffect(() => {
    if (!resolveFonts || !resourceKey) return;
    let current = true;
    resolveFonts(resourceKey.split(",")).then(
      ({ resources }) => { if (current) setResolved({ key: resourceKey, resources }); },
      // Unknown availability keeps every reference face, as before.
      () => {},
    );
    return () => { current = false; };
  }, [resolveFonts, resourceKey]);
  const resources = resolved?.key === resourceKey ? resolved.resources : undefined;
  // Register reference faces synchronously. document.fonts.ready and PageCanvas's
  // loadingdone listener must include the application resource load too. Once this PC
  // is known not to have a face (a plugin's font on a PC without that plugin), drop it:
  // the text already shows in the fallback font, and a face that failed to load makes
  // every PDF export stop as if fonts were still loading.
  const css = useMemo(() => embeddedDocumentFontCss(snapshot, resources), [snapshot, resources]);
  return css ? <style data-sigma-embedded-fonts>{css}</style> : null;
}
