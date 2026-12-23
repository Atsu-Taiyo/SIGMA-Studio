import { useRef, useState } from "react";
import { ArrowDownToLine, ClipboardPaste, Copy, CopyPlus, Crop, Expand, ImageDown, Link2, LockOpen, MapPin, MapPinned, MessageSquarePlus, Minus, MoreHorizontal, Move, PackagePlus, PaintBucket, Palette, Pencil, PenLine, Pin, Plus, RotateCw, SlidersHorizontal, Sparkles, Trash2, X } from "lucide-react";
import { SigmaAiMark } from "@/components/branding/provider-logos";
import { MenuItem, MenuSeparator } from "@/components/ui/Menu";
import type { OverlayPoint, OverlayShape } from "@/features/document";
import { figureArea, joinAreas, type Area } from "./figures";
import { FRAME_ROOM, frameOf, gripRoom, laidGrips, type LaidGrips } from "./grips";
import { isInk } from "@/features/drawing";
import { useT } from "@/lib/i18n/react";
import { shapeMenuItemAction, type ShapeMenuItemId } from "../overlay-canvas/shape-action-menu";
import { isFigureRequest } from "./figure-actions";
import { figureFormat, tabletMenu } from "./figure-format";
import { FigureColors } from "./FigureColors";
import { FigureMenu, menuPlace } from "./FigureMenu";
import { FormatPanel, formatTabs, type FormatPage, type FormatTab } from "./FormatPanel";
import { useRecentColors } from "./recent-colors";
import { hasStyle, hasWidths, keyOf, paletteOf, sharedStyle, withColor, withWidth } from "./selection-style";
import { ChosenInks, type OwnInks } from "./ChosenInks";
import { BarButton, SelectionBar, SelectionStyle } from "./SelectionBar";
import type { TextFormat } from "./text-format";
import type { Selection } from "./use-selection";
import type { DrawingTool } from "./ink-preferences";
import { isPhoto, onePhoto } from "./photos";
import type { useFigureFiles } from "./use-figure-files";
import { StylePreview } from "./StylePreview";

/** What is done with photos among what is chosen. `whole` takes the crop back. A graph is cropped as well. */
export interface PhotoActions { crop(id: string): void; turn(): void; whole(id: string): void }
/** What the editor of the material does with a picture, and the files it makes (`use-figure-files.tsx`). */
type FigureFiles = Omit<ReturnType<typeof useFigureFiles>, "element">;

const SMALLER = .85;
/** The bar stays this far from the frame, which is seen, and from the rooms of the grips, which are not. */
const BESIDE_FRAME_PX = 8, BESIDE_GRIPS_PX = 2;
/** What the bar goes beside (`BESIDE_GRIPS_PX`): the frame of what is chosen and the rooms of its grips. */
const kept = ({ grips, frame, lies }: LaidGrips, area: Area, scale: number) =>
  joinAreas([area, gripRoom(grips, frameOf(frame, scale, FRAME_ROOM + (BESIDE_FRAME_PX - BESIDE_GRIPS_PX) / scale), scale, lies)])!;

/**
 * What can be done with what is chosen. The row has what is needed most, each a picture (with a word on the PC); the menu behind
 * the dots, which a long press opens as well, has everything, and all settings are in the panel. Without anything
 * chosen (the lasso went around the body of the note) only the question is left.
 */
export function SelectionActions({ selection, canvas, scale, tablet, inks, board, ask, insert, comment, copied, photos, files, references, edit, picture, keep, toolbar, menuAt, openMenu }: {
  selection: Selection; canvas: HTMLElement; scale: number; tablet: boolean; board: boolean;
  /** The inks of the iPad, whose colors and widths are offered. */
  inks?: OwnInks;
  ask(): void; insert(): void; copied(): void;
  photos?: PhotoActions;
  files: FigureFiles;
  /** Opens the settings of the one part chosen, as a double click does in the editor of the material. */
  edit?: () => void;
  /** Makes a picture of all that is seen in the lasso, chosen or not, to keep or send. */
  picture?: () => void;
  /** Puts what is chosen on the shelf of materials. */
  keep?: () => void;
  /** Left out where comments have no place. */
  comment?: () => void;
  /** Left out where nothing chosen can have references. `paste` is there while a place is copied. */
  references?: { open(): void; copyPlace(): void; paste?: () => void };
  /** What the toolbar of the editor knows of a text, for the letters of a box. */
  toolbar?: TextFormat;
  /** Where on the screen the menu was asked for. */
  menuAt?: OverlayPoint; openMenu(at?: OverlayPoint): void;
}) {
  const t = useT("editor"), shape = useT("shape");
  const [row, setRow] = useState<"color" | "fill" | "stroke">();
  const [tab, setTab] = useState<FormatTab>(), [page, setPage] = useState<FormatPage>("all");
  const [recent, colorUsed] = useRecentColors();
  const dots = useRef<HTMLButtonElement>(null);
  const { chosen, area, locked } = selection;
  if (!area) return null;
  const ink = chosen.filter(isInk), some = chosen.length > 0, free = some && !locked;
  const pictures = photos ? chosen.filter(isPhoto) : [];
  /** One photo, maybe with lines on it: its color is not offered, and it is turned from the row. */
  const photo = photos ? onePhoto(chosen) : undefined;
  const figures = tablet ? figureFormat(selection, colorUsed, { board, app: !!picture, shelf: !!keep }) : undefined;
  const has = (control: "fill" | "stroke" | "lineStyle") => free && !!figures?.controls.has(control);
  /** The letters of a text, and writing together with figures, take a color as before. A figure has one inside and one for its lines. */
  const letters = chosen.length === 1 && chosen[0].type === "text";
  const inside = has("fill") && !letters, lines = has("stroke") && !letters && !ink.length;
  const palette = free && !photo && !lines && hasStyle(chosen) ? paletteOf(chosen) : undefined;
  const pinned = ink.length > 0 && ink.every(s => s.props.ink.pin?.type === "sheet");
  const resize = (factor: number) => selection.reshape({ factor, origin: { x: area.left, y: area.top } });
  const flip = (name: typeof row) => setRow(row === name ? undefined : name);
  /** All settings, beginning with these. */
  const format = figures && ((name: FormatTab = formatTabs(figures)[0], start: FormatPage = "all") => { setRow(undefined); setTab(name); setPage(start); });
  const copy = () => { selection.copy(); copied(); };
  const style = (palette: DrawingTool) => ({ ...sharedStyle(chosen, palette), widths: hasWidths(chosen),
    setColor: (value: string) => selection.change(s => withColor(s, palette, value)), setWidth: (width: number) => selection.change(s => withWidth(s, palette, width)) });
  const askLabel = tablet ? t("notebook.askSigma") : t("notebook.ask");

  const before = <>
    <MenuItem icon={tablet ? <SigmaAiMark size={16}/> : <Sparkles size={16}/>} onSelect={ask}>{askLabel}</MenuItem>
    {edit && <MenuItem icon={<Pencil size={16}/>} onSelect={edit}>{t("notebook.edit")}</MenuItem>}
    {palette && <MenuItem icon={<Palette size={16}/>} onSelect={() => { setTab(undefined); setRow("color"); }}>{t("notebook.style")}</MenuItem>}
    {has("fill") && <MenuItem icon={<PaintBucket size={16}/>} onSelect={() => format!("fill")}>{t("notebook.fill")}</MenuItem>}
    {(has("stroke") || has("lineStyle")) && <MenuItem icon={<PenLine size={16}/>} onSelect={() => format!("stroke")}>{t("notebook.line")}</MenuItem>}
    {free && format && <MenuItem icon={<SlidersHorizontal size={16}/>} onSelect={() => format()}>{t("notebook.format")}</MenuItem>}
    {some && <MenuItem icon={<Copy size={16}/>} onSelect={copy}>{t("notebook.copy")}</MenuItem>}
  </>;
  const after = [
    free && <MenuItem key="smaller" icon={<Minus size={16}/>} onSelect={() => resize(SMALLER)}>{t("notebook.smaller")}</MenuItem>,
    free && <MenuItem key="larger" icon={<Plus size={16}/>} onSelect={() => resize(1 / SMALLER)}>{t("notebook.larger")}</MenuItem>,
    !board && ink.length > 0 && <MenuItem key="pin" icon={pinned ? <Move size={16}/> : <Pin size={16}/>}
      onSelect={() => { selection.change(s => s, { fixed: !pinned }); selection.clear(); }}>{pinned ? t("notebook.follow") : t("notebook.pin")}</MenuItem>,
    !board && ink.length > 0 && <MenuItem key="insert" icon={<ArrowDownToLine size={16}/>} onSelect={insert}>{t("notebook.insert")}</MenuItem>,
    picture && <MenuItem key="picture" icon={<ImageDown size={16}/>} onSelect={picture}>{t("notebook.picture")}</MenuItem>,
    references && <MenuItem key="references" icon={<Link2 size={16}/>} onSelect={references.open}>{t("notebook.references")}</MenuItem>,
    references && <MenuItem key="copy-place" icon={<MapPin size={16}/>} onSelect={references.copyPlace}>{t("notebook.copyPlace")}</MenuItem>,
    references?.paste && <MenuItem key="paste-place" icon={<MapPinned size={16}/>} onSelect={references.paste}>{t("notebook.pastePlace")}</MenuItem>,
    comment && <MenuItem key="comment" icon={<MessageSquarePlus size={16}/>} onSelect={comment}>{t("notebook.discussRegion")}</MenuItem>,
    // With figures these stand in the menu of the editor of the material.
    some && !figures && keep && <MenuItem key="keep" icon={<PackagePlus size={16}/>} onSelect={keep}>{shape("menu.saveAsMaterial")}</MenuItem>,
    some && !figures && <MenuItem key="duplicate" icon={<CopyPlus size={16}/>} onSelect={selection.duplicate}>{t("notebook.duplicate")}</MenuItem>,
    some && !figures && <MenuItem key="delete" icon={<Trash2 size={16}/>} danger onSelect={selection.remove}>{t("notebook.delete")}</MenuItem>,
  ].filter(Boolean);
  const select = (id: Exclude<ShapeMenuItemId, "changeShapeType">) => {
    const action = shapeMenuItemAction(id);
    if (action.type === "duplicate") selection.duplicate();
    else if (action.type === "delete") selection.remove();
    else if (id === "imageCrop") photos?.crop(pictures[0].id);
    else if (id === "imageResetCrop") photos?.whole(pictures[0].id);
    else if (id === "graphCrop") photos?.crop(figures!.units[0].id);
    else if (id === "imageReplace") files.replace(pictures[0].id);
    else if (id === "imageNaturalSize") files.natural(pictures[0].id);
    else if (id === "svgConvert") files.convert(pictures[0].id);
    else if (id === "exportSvg") files.svg();
    else if (id === "exportPdf") files.pdf();
    else if (id === "placement") format!("arrange", "numbers");
    else if (id === "chartFromTable") selection.chart();
    else if (id === "saveAsMaterial") keep!();
    else if (isFigureRequest(action)) selection.act(action);
  };
  const laid = laidGrips(chosen, area, scale, { all: tablet });
  if (locked) laid.grips = [];
  const paper = canvas.getBoundingClientRect(), edges = { left: paper.left + area.left * scale, right: paper.left + (area.left + area.width) * scale, top: Math.max(0, paper.top + area.top * scale) };
  return <>
    {figures && <StylePreview canvas={canvas} shapes={figures.shape.selection.selectedShapes} assets={selection.assets}/>}
    {figures && tab ? <FormatPanel format={figures} canvas={canvas} area={area} scale={scale} tab={tab} page={page} show={format!} sheetOf={selection.sheetOf} recent={recent} toolbar={toolbar} close={() => setTab(undefined)}/>
      : <SelectionBar canvas={canvas} area={kept(laid, area, scale)} gap={BESIDE_GRIPS_PX} scale={scale} label={t("notebook.selection")} bare={tablet} panel={
        row === "color" && palette ? (inks ? <ChosenInks {...inks} inkKey={keyOf(chosen, palette)} more={figures?.box && (() => format!("text", "color"))} {...style(palette)}/> : <SelectionStyle palette={palette} {...style(palette)}/>)
          : (row === "fill" && inside) || (row === "stroke" && lines) ? <FigureColors key={row} kind={row} shape={figures!.shape} recent={recent} more={() => format!(row, "color")}/> : undefined}>
        <BarButton round label={askLabel} icon={tablet ? <SigmaAiMark size={18}/> : <Sparkles size={18}/>} act={ask}/>
        {some && <i/>}
        {locked && <BarButton label={t("selectionToolbar.unlock")} icon={<LockOpen size={18}/>} act={() => selection.act({ type: "toggleLock" })}/>}
        {edit && <BarButton label={t("notebook.edit")} icon={<Pencil size={18}/>} act={edit}/>}
        {palette && <BarButton label={t("notebook.style")} icon={<Palette size={18}/>} pressed={row === "color"} act={() => flip("color")}/>}
        {free && pictures.length === 1 && <BarButton label={t("notebook.crop")} icon={<Crop size={18}/>} act={() => photos!.crop(pictures[0].id)}/>}
        {free && photos && figures?.entries.some(entry => entry.kind === "item" && entry.id === "graphCrop") && <BarButton label={t("notebook.crop")} icon={<Crop size={18}/>} act={() => photos.crop(figures.units[0].id)}/>}
        {photo && <BarButton label={t("notebook.turn")} icon={<RotateCw size={18}/>} act={photos!.turn}/>}
        {inside && <BarButton label={t("notebook.fill")} icon={<PaintBucket size={18}/>} pressed={row === "fill"} act={() => flip("fill")}/>}
        {lines && <BarButton label={t("notebook.line")} icon={<PenLine size={18}/>} pressed={row === "stroke"} act={() => flip("stroke")}/>}
        {free && format && <BarButton label={t("notebook.format")} icon={<SlidersHorizontal size={18}/>} act={() => format()}/>}
        {free && !figures && <BarButton label={t("notebook.copy")} icon={<Copy size={18}/>} act={copy}/>}
        {free && <BarButton label={t("notebook.duplicate")} icon={<CopyPlus size={18}/>} act={selection.duplicate}/>}
        {free && <BarButton label={t("notebook.delete")} icon={<Trash2 size={18}/>} act={selection.remove}/>}
        <BarButton ref={dots} label={t("notebook.more")} aria-label={t("notebook.moreActions")} icon={<MoreHorizontal size={18}/>} aria-haspopup="menu" aria-expanded={!!menuAt}
          act={() => { setRow(undefined); const { left, bottom } = dots.current!.getBoundingClientRect(); openMenu({ x: left, y: bottom }); }}/>
      </SelectionBar>}
    {menuAt && <FigureMenu at={menuPlace(edges, window.innerWidth, menuAt)} entries={figures ? tabletMenu(figures.entries) : []} before={before}
      after={after.length > 0 && <><MenuSeparator/>{after}</>} select={select} changeKind={command => selection.act({ type: "kind", command })} close={() => openMenu()}/>}
  </>;
}

/** While a photo is cropped: its frame is moved by the grips, and the whole picture is seen around it. */
export function CropActions({ canvas, scale, photo, done, whole, cropped }: {
  canvas: HTMLElement; scale: number; photo: OverlayShape; done(): void; whole(): void;
  /** Some of the picture is left out now. */
  cropped: boolean;
}) {
  const t = useT("editor"), common = useT("common"), area = figureArea(photo);
  return <SelectionBar bare canvas={canvas} area={kept(laidGrips([photo], area, scale, { free: true }), area, scale)} gap={BESIDE_GRIPS_PX}
    scale={scale} label={t("notebook.crop")}>
    <BarButton label={t("notebook.wholePhoto")} icon={<Expand size={18}/>} act={whole} disabled={!cropped}/>
    <BarButton label={common("actions.close")} icon={<X size={18}/>} act={done}/>
  </SelectionBar>;
}

/** Offered where the lasso has tapped on free paper. It stands alone there, so it keeps its word. */
export function PasteAction({ canvas, scale, at, paste }: { canvas: HTMLElement; scale: number; at: OverlayPoint; paste(): void }) {
  const t = useT("editor");
  return <SelectionBar canvas={canvas} area={{ left: at.x, top: at.y, width: 0, height: 0 }} scale={scale} label={t("notebook.paste")}>
    <BarButton label={t("notebook.paste")} icon={<ClipboardPaste size={18}/>} act={paste}/>
  </SelectionBar>;
}
