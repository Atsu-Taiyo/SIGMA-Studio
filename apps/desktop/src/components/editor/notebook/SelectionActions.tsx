import { useRef, useState } from "react";
import { ArrowDownToLine, BringToFront, Check, ClipboardPaste, Copy, CopyPlus, Crop, Expand, ImageDown, Link2, MapPin, MapPinned, MessageSquarePlus, Minus, MoreHorizontal, Move, Palette, Pencil, Pin, Plus, RotateCw, SendToBack, Sparkles, Trash2 } from "lucide-react";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { Menu, MenuContent, MenuItem, MenuSeparator } from "@/components/ui/Menu";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { figureArea } from "./figures";
import { gripRoom, gripsOf, layGrips } from "./grips";
import { isInk } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { hasStyle, hasWidths, paletteOf, sharedStyle, withColor, withWidth } from "./selection-style";
import { BarButton, SelectionBar, SelectionStyle } from "./SelectionBar";
import type { Selection } from "./use-selection";
import { isPhoto, onePhoto } from "./photos";

/** What is done with photos among what is chosen. */
export interface PhotoActions { crop(id: string): void; turn(): void; arrange(to: "front" | "back"): void }

const SMALLER = .85;
/** The room of the grips already keeps the bar away from what is chosen. */
const BESIDE_GRIPS_PX = 2;

/**
 * What can be done with what is chosen. The row has what is needed most, each a picture with a word; the rest is
 * behind the dots. Without anything chosen (the lasso went around the body of the note) only the question is left.
 */
export function SelectionActions({ selection, canvas, scale, tablet, board, ask, insert, comment, copied, photos, references, edit, picture }: {
  selection: Selection; canvas: HTMLElement; scale: number; tablet: boolean; board: boolean;
  ask(): void; insert(): void; copied(): void;
  photos?: PhotoActions;
  /** Opens the settings of the one part chosen, as a double click does in the editor of the material. */
  edit?: () => void;
  /** Makes a picture of all that is seen in the lasso, chosen or not, to keep or send. */
  picture?: () => void;
  /** Left out where comments have no place. */
  comment?: () => void;
  /** Left out where nothing chosen can have references. `paste` is there while a place is copied. */
  references?: { open(): void; copyPlace(): void; paste?: () => void };
}) {
  const t = useT("editor");
  const [styling, setStyling] = useState(false), [more, setMore] = useState<"top" | "bottom">();
  const dots = useRef<HTMLButtonElement>(null);
  const { chosen, area } = selection;
  if (!area) return null;
  const ink = chosen.filter(isInk), some = chosen.length > 0;
  const pictures = photos ? chosen.filter(isPhoto) : [], figures = chosen.length > ink.length;
  /** One photo, maybe with lines on it: its color is not offered, and it is turned from the row. */
  const photo = photos ? onePhoto(chosen) : undefined;
  const palette = !photo && hasStyle(chosen) ? paletteOf(chosen) : undefined;
  const pinned = ink.length > 0 && ink.every(s => s.props.ink.pin?.type === "sheet");
  const resize = (factor: number) => selection.reshape({ factor, origin: { x: area.left, y: area.top } });
  /** The list opens away from what is chosen. */
  const openMore = () => {
    setStyling(false);
    const above = dots.current!.getBoundingClientRect().top < canvas.getBoundingClientRect().top + area.top * scale;
    setMore(more ? undefined : above ? "top" : "bottom");
  };
  const items = [
    some && <MenuItem key="smaller" icon={<Minus size={16}/>} onSelect={() => resize(SMALLER)}>{t("notebook.smaller")}</MenuItem>,
    some && <MenuItem key="larger" icon={<Plus size={16}/>} onSelect={() => resize(1 / SMALLER)}>{t("notebook.larger")}</MenuItem>,
    !photo && pictures.length > 0 && <MenuItem key="turn" icon={<RotateCw size={16}/>} onSelect={photos!.turn}>{t("notebook.turn")}</MenuItem>,
    photos && figures && <MenuItem key="front" icon={<BringToFront size={16}/>} onSelect={() => photos.arrange("front")}>{t("notebook.front")}</MenuItem>,
    photos && figures && <MenuItem key="back" icon={<SendToBack size={16}/>} onSelect={() => photos.arrange("back")}>{t("notebook.back")}</MenuItem>,
    !board && ink.length > 0 && <MenuItem key="pin" icon={pinned ? <Move size={16}/> : <Pin size={16}/>}
      onSelect={() => { selection.change(s => s, { fixed: !pinned }); selection.clear(); }}>{pinned ? t("notebook.follow") : t("notebook.pin")}</MenuItem>,
    !board && ink.length > 0 && <MenuItem key="insert" icon={<ArrowDownToLine size={16}/>} onSelect={insert}>{t("notebook.insert")}</MenuItem>,
    picture && <MenuItem key="picture" icon={<ImageDown size={16}/>} onSelect={picture}>{t("notebook.picture")}</MenuItem>,
    references && some && <MenuSeparator key="references-line"/>,
    references && <MenuItem key="references" icon={<Link2 size={16}/>} onSelect={references.open}>{t("notebook.references")}</MenuItem>,
    references && <MenuItem key="copy-place" icon={<MapPin size={16}/>} onSelect={references.copyPlace}>{t("notebook.copyPlace")}</MenuItem>,
    references?.paste && <MenuItem key="paste-place" icon={<MapPinned size={16}/>} onSelect={references.paste}>{t("notebook.pastePlace")}</MenuItem>,
    comment && (some || references) && <MenuSeparator key="line"/>,
    comment && <MenuItem key="comment" icon={<MessageSquarePlus size={16}/>} onSelect={comment}>{t("notebook.discussRegion")}</MenuItem>,
  ].filter(Boolean);
  return <SelectionBar canvas={canvas} area={gripRoom(layGrips(gripsOf(chosen, area, scale), area, scale), area, scale)} gap={BESIDE_GRIPS_PX}
    scale={scale} label={t("notebook.selection")} panel={styling && palette && <SelectionStyle palette={palette}
    {...sharedStyle(chosen, palette)} widths={hasWidths(chosen)}
    setColor={value => selection.change(s => withColor(s, palette, value))} setWidth={step => selection.change(s => withWidth(s, palette, step))}/>}>
    <BarButton label={tablet ? t("notebook.askSigma") : t("notebook.ask")} icon={tablet ? <SigmaAiMark size={18}/> : <Sparkles size={18}/>} act={ask}/>
    {some && <>
      <i/>
      {edit && <BarButton label={t("notebook.edit")} icon={<Pencil size={18}/>} act={edit}/>}
      {palette && <BarButton label={t("notebook.style")} icon={<Palette size={18}/>} pressed={styling} act={() => setStyling(!styling)}/>}
      {pictures.length === 1 && <BarButton label={t("notebook.crop")} icon={<Crop size={18}/>} act={() => photos!.crop(pictures[0].id)}/>}
      {photo && <BarButton label={t("notebook.turn")} icon={<RotateCw size={18}/>} act={photos!.turn}/>}
      <BarButton label={t("notebook.copy")} icon={<Copy size={18}/>} act={() => { selection.copy(); copied(); }}/>
      <BarButton label={t("notebook.duplicate")} icon={<CopyPlus size={18}/>} act={selection.duplicate}/>
      <BarButton label={t("notebook.delete")} icon={<Trash2 size={18}/>} act={selection.remove}/>
    </>}
    {items.length > 0 && <>
      <BarButton ref={dots} label={t("notebook.more")} aria-label={t("notebook.moreActions")} icon={<MoreHorizontal size={18}/>} pressed={!!more} aria-haspopup="menu" aria-expanded={!!more} act={openMore}/>
      <Menu open={!!more} onOpenChange={open => { if (!open) setMore(undefined); }} anchorRef={dots}>
        <MenuContent side={more} align="end" className="notebook-menu" aria-label={t("notebook.moreActions")}>{items}</MenuContent>
      </Menu>
    </>}
  </SelectionBar>;
}

/** While a photo is cropped: its frame is moved by the grips, and the whole picture is seen around it. */
export function CropActions({ canvas, scale, photo, done, whole, cropped }: {
  canvas: HTMLElement; scale: number; photo: OverlayShape; done(): void; whole(): void;
  /** Some of the picture is left out now. */
  cropped: boolean;
}) {
  const t = useT("editor"), area = figureArea(photo);
  return <SelectionBar canvas={canvas} area={gripRoom(layGrips(gripsOf([photo], area, scale, { free: true }), area, scale, { fixed: true }), area, scale)} gap={BESIDE_GRIPS_PX}
    scale={scale} label={t("notebook.crop")}>
    <BarButton label={t("notebook.wholePhoto")} icon={<Expand size={18}/>} act={whole} disabled={!cropped}/>
    <BarButton label={t("notebook.finish")} icon={<Check size={18}/>} act={done}/>
  </SelectionBar>;
}

/** Offered where the lasso has tapped on free paper. */
export function PasteAction({ canvas, scale, at, paste }: { canvas: HTMLElement; scale: number; at: OverlayPoint; paste(): void }) {
  const t = useT("editor");
  return <SelectionBar canvas={canvas} area={{ left: at.x, top: at.y, width: 0, height: 0 }} scale={scale} label={t("notebook.paste")}>
    <BarButton label={t("notebook.paste")} icon={<ClipboardPaste size={18}/>} act={paste}/>
  </SelectionBar>;
}
