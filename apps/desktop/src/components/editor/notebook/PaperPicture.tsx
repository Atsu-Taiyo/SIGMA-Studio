import { ChoiceGroup } from "@/components/ui/ChoiceGroup";
import { PAGE_BACKGROUNDS, type PageBackground } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { getWhiteboardBackgroundStyle } from "../page-canvas/whiteboard-background";
import { isPageTemplate } from "../page-canvas/paper-templates";

const A4 = { width: 794, height: 1123 };

/** The paper itself, small. Its lines are drawn wider apart and thicker, so that the papers can be told apart. */
export function paperPictureStyle(background: PageBackground | undefined, width: number, sheet = A4) {
  // A template drawn for a smaller sheet has fewer lines, and looks the same otherwise. The five lines of a staff are close together.
  const fewer = Math.max(1, Math.sqrt(sheet.width / width) / (background === "staff" ? .75 : 1.4)), small = { width: sheet.width / fewer, height: sheet.height / fewer };
  return getWhiteboardBackgroundStyle({ background, zoom: Math.max(62, 300 * width / sheet.width), panX: 0, panY: 0,
    sheet: { ...small, stroke: Math.max(1, small.width / width * .7), margin: .4 } }) ?? undefined;
}

/** The same picture for one paper and width keeps the choices from being drawn anew. */
const pictures = new Map<string, () => React.JSX.Element>();
function picture(background: PageBackground, width: number, ratio: number) {
  const key = `${background} ${width} ${ratio}`;
  let Picture = pictures.get(key);
  if (!Picture) {
    Picture = function PaperPicture() {
      return <i className="notebook-paper" style={{ width, height: width * ratio,
        ...paperPictureStyle(background, width, { width: A4.width, height: A4.width * ratio }) }}/>;
    };
    pictures.set(key, Picture);
  }
  return Picture;
}

/** A board has no edges, so it takes the patterns which go on without an end. */
export function PaperChoice({ value, change, board, label, columns, width = 58, ratio = 1.24 }: {
  value: PageBackground | "mixed"; change(paper: PageBackground): void; board?: boolean; label: string; columns?: 2 | 4; width?: number;
  /** Height by width. */ ratio?: number;
}) {
  const t = useT("editor");
  return <ChoiceGroup aria-label={label} columns={columns} value={value} onChange={paper => { if (paper !== "mixed") change(paper); }}
    options={PAGE_BACKGROUNDS.filter(paper => !board || !isPageTemplate(paper))
      .map(paper => ({ value: paper, label: t(`notebook.papers.${paper}`), icon: picture(paper, width, ratio) }))}/>;
}
