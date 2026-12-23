import { Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { notebookSections } from "@/lib/notebook";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";

/**
 * The paper after the last page. It is not part of the document until something is written on it,
 * so scrolling down never leaves blank pages in the note or in its PDF.
 */
export function NextSheet({ doc, page, width, height, stride, add }: {
  doc: SigmaDocument; page: number; width: number; height: number; stride: number; add(): void;
}) {
  const t = useT("editor");
  const background = notebookSections(doc).at(-1)?.background ?? doc.pageLayout?.background;
  return <div className="notebook-next-sheet" style={{ top: page * stride, height,
    ...getWhiteboardBackgroundStyle({ background, sheet: { width, height }, zoom: 100, panX: 0, panY: 0 }) }}>
    <Button tone="ghost" data-notebook-control="" onClick={add}><Plus size={18}/>{t("notebook.nextSheet")}</Button>
  </div>;
}
