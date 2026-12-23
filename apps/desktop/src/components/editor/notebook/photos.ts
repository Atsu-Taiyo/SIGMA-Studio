import type { OverlayAsset, OverlayImageCrop, OverlayPoint, OverlayShape } from "@/features/document";
import { getCroppedImageLayout, isInk, strokeBounds, type InkLine, type OverlayImageShape } from "@/features/drawing";
import { createId } from "@/lib/id";
import { figureArea, type Area } from "./figures";

/**
 * A photo goes into the note as the image figure of SigmaDoc: the picture once among the assets, and a figure which
 * shows it on the paper. The desktop app and the PDF draw it alike.
 *
 * The app makes every picture as large as this at most, a JPEG of this quality, upright and without what the camera
 * wrote into it (the place, the time). A photo of 12 MP is then about 0.6 MB, about 0.8 MB in the note: sharp at the
 * width of the page on the screen of an iPad, and thirty of them still open and save without making the pen wait.
 * A scanned page is kept at 2400, as its small print is read up close.
 */
export const PHOTO_LONG_SIDE = 1600;
export const PHOTO_QUALITY = 0.8;
/** CSS pixels on the paper for each pixel of the picture: a picture of the screen keeps its size. */
const PIXELS_PER_PX = 2;
const GAP_PX = 16;

/** A picture made ready for the note (`Photos.swift`, or `preparePhoto` for one dropped or pasted on the page). */
export interface Photo { src: string; width: number; height: number; mimeType: string; bytes: number; name?: string }

export const isPhoto = (shape: OverlayShape): shape is OverlayImageShape => shape.type === "image" && !shape.locked;

/**
 * The photo, when what is chosen is one photo and maybe lines written on it. It is then handled as the photo: the
 * frame lies on its edges and its own actions are offered.
 */
export function onePhoto(chosen: readonly OverlayShape[]): OverlayImageShape | undefined {
  const figures = chosen.filter(s => !isInk(s)), photo = figures.length === 1 && isPhoto(figures[0]) ? figures[0] : undefined;
  if (!photo) return;
  const ink = chosen.filter(isInk);
  if (!ink.length) return photo;
  const area = figureArea(photo), lines = strokeBounds(ink), SLACK = 1;
  return lines.left >= area.left - SLACK && lines.top >= area.top - SLACK && lines.left + lines.width <= area.left + area.width + SLACK
    && lines.top + lines.height <= area.top + area.height + SLACK ? photo : undefined;
}

/**
 * Where the photos go: around the middle of what is seen of the page, side by side in rows without covering each
 * other, each in its own size unless that is larger than the paper allows. `paper` is the part of the page to write on.
 */
export function placePhotos(photos: readonly Pick<Photo, "width" | "height">[], { seen, paper }: { seen: Area; paper: Area }): Area[] {
  if (!photos.length) return [];
  const columns = Math.ceil(Math.sqrt(photos.length)), rows = Math.ceil(photos.length / columns);
  const cell = { width: (paper.width - GAP_PX * (columns - 1)) / columns, height: (paper.height - GAP_PX * (rows - 1)) / rows };
  const sizes = photos.map(({ width, height }) => {
    const natural = { width: width / PIXELS_PER_PX, height: height / PIXELS_PER_PX };
    const factor = Math.min(1, cell.width / natural.width, cell.height / natural.height);
    return { width: natural.width * factor, height: natural.height * factor };
  });
  const lines = Array.from({ length: rows }, (_, r) => sizes.slice(r * columns, (r + 1) * columns));
  const lineHeights = lines.map(line => Math.max(...line.map(s => s.height)));
  const width = Math.max(...lines.map(line => line.reduce((sum, s) => sum + s.width, 0) + GAP_PX * (line.length - 1)));
  const height = lineHeights.reduce((sum, h) => sum + h, 0) + GAP_PX * (rows - 1);
  // Its middle where the middle of the page on the screen is, but all of it on the paper.
  const middle = { x: seen.left + seen.width / 2, y: seen.top + seen.height / 2 };
  const left = clamp(middle.x - width / 2, paper.left, paper.left + paper.width - width);
  const top = clamp(middle.y - height / 2, paper.top, paper.top + paper.height - height);
  const placed: Area[] = [];
  let y = top;
  lines.forEach((line, r) => {
    const lineWidth = line.reduce((sum, s) => sum + s.width, 0) + GAP_PX * (line.length - 1);
    let x = left + (width - lineWidth) / 2;
    for (const size of line) {
      placed.push({ left: x, top: y + (lineHeights[r] - size.height) / 2, ...size });
      x += size.width + GAP_PX;
    }
    y += lineHeights[r] + GAP_PX;
  });
  return placed;
}
const clamp = (value: number, low: number, high: number) => high < low ? (low + high) / 2 : Math.min(high, Math.max(low, value));

export const photoAsset = (photo: Photo): OverlayAsset => ({ id: createId("asset"), type: "image", props: { w: photo.width, h: photo.height,
  name: photo.name ?? "photo", isAnimated: false, mimeType: photo.mimeType, src: photo.src, fileSize: photo.bytes } });

/** The figures and the assets for the photos in their places. They lie under the ink, which is written on them. */
export function photoShapes(photos: readonly Photo[], places: readonly Area[]): { shapes: OverlayImageShape[]; assets: Record<string, OverlayAsset> } {
  const assets: Record<string, OverlayAsset> = {};
  const shapes = photos.map((photo, i): OverlayImageShape => {
    const asset = photoAsset(photo), id = asset.id;
    assets[id] = asset;
    const { left, top, width, height } = places[i];
    return { id: createId("overlay_shape"), type: "image", x: left, y: top, rotation: 0, stackLayer: "background",
      props: { assetId: id, w: width, h: height } };
  });
  return { shapes, assets };
}

/** A quarter turn, about its middle. */
export function turned(shape: OverlayImageShape): OverlayImageShape {
  const quarter = Math.PI / 2, rotation = ((shape.rotation ?? 0) + quarter) % (Math.PI * 2);
  return { ...shape, rotation: Math.abs(rotation - Math.PI * 2) < 1e-9 ? 0 : rotation };
}

/** Handwriting turned about `middle`, a quarter unless told, together with the figure it was written on. */
export function turnedInk(stroke: InkLine, middle: OverlayPoint, angle = Math.PI / 2): InkLine {
  // A quarter turn leaves no trace of rounding.
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)].map(v => Math.abs(v) < 1e-12 ? 0 : v);
  const by = <T extends OverlayPoint>(p: T): T => ({ ...p, x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos });
  const at = by({ x: stroke.x - middle.x, y: stroke.y - middle.y });
  return { ...stroke, x: middle.x + at.x, y: middle.y + at.y, props: { ...stroke.props, points: stroke.props.points.map(by) } };
}

/** The whole picture behind a photo, where it lies (before its turn): what can be cropped from. */
export function wholePicture(shape: OverlayImageShape, asset: OverlayAsset | undefined): Area {
  const layout = getCroppedImageLayout(shape, asset);
  return { left: shape.x + layout.x, top: shape.y + layout.y, width: layout.width, height: layout.height };
}

const turn = (p: OverlayPoint, angle: number): OverlayPoint =>
  ({ x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle) });

/**
 * The photo cropped to `frame`: the figure as its frame was made by the grips, turned as the photo is. Only the part
 * shown changes; the picture stays whole, so that the crop can be made larger again later.
 */
export function cropped(shape: OverlayImageShape, asset: OverlayAsset | undefined, frame: OverlayShape): OverlayImageShape {
  if (frame.type !== "image") return shape;
  const whole = wholePicture(shape, asset), angle = shape.rotation ?? 0;
  const middle = { x: shape.x + shape.props.w / 2, y: shape.y + shape.props.h / 2 };
  const next = { x: frame.x + frame.props.w / 2, y: frame.y + frame.props.h / 2 };
  // The middle of the frame, in the photo before its turn.
  const at = turn({ x: next.x - middle.x, y: next.y - middle.y }, -angle);
  const local = { x: middle.x + at.x, y: middle.y + at.y };
  let left = local.x - frame.props.w / 2, top = local.y - frame.props.h / 2;
  let right = left + frame.props.w, bottom = top + frame.props.h;
  left = Math.max(whole.left, left); top = Math.max(whole.top, top);
  right = Math.min(whole.left + whole.width, right); bottom = Math.min(whole.top + whole.height, bottom);
  if (right - left < 4 || bottom - top < 4) return shape;
  // Inside 0..1 also after rounding; the note does not keep a crop beyond the picture.
  const unit = (v: number) => Math.min(1, Math.max(0, v));
  const crop: OverlayImageCrop = {
    topLeft: { x: unit((left - whole.left) / whole.width), y: unit((top - whole.top) / whole.height) },
    bottomRight: { x: unit((right - whole.left) / whole.width), y: unit((bottom - whole.top) / whole.height) },
  };
  // Where the middle of what is left lies on the paper, turned about the middle of the photo as before.
  const kept = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const shown = turn({ x: kept.x - middle.x, y: kept.y - middle.y }, angle);
  const w = right - left, h = bottom - top;
  return { ...shape, x: middle.x + shown.x - w / 2, y: middle.y + shown.y - h / 2, props: { ...shape.props, w, h, crop } };
}

/** The whole picture again, in the size the photo shows it now. */
export function uncropped(shape: OverlayImageShape, asset: OverlayAsset | undefined): OverlayImageShape {
  const whole = wholePicture(shape, asset);
  const frame = { ...shape, x: whole.left, y: whole.top, props: { ...shape.props, w: whole.width, h: whole.height } };
  // As a crop to all of it, about the same middle.
  const middle = { x: shape.x + shape.props.w / 2, y: shape.y + shape.props.h / 2 }, angle = shape.rotation ?? 0;
  const off = turn({ x: whole.left + whole.width / 2 - middle.x, y: whole.top + whole.height / 2 - middle.y }, angle);
  const next = { ...frame, x: middle.x + off.x - whole.width / 2, y: middle.y + off.y - whole.height / 2 };
  const props = { ...next.props };
  delete props.crop;
  return { ...next, props };
}

/**
 * The first page of each sheet after sheets were added: those there before keep their length, each new one has one
 * page (as `carryFigures` counts them).
 */
export function sheetStarts(sections: readonly { id: string }[], places: { count: number; pages: ReadonlyMap<string, number> }): Map<string, number> {
  const old = Array.from(places.pages).sort((a, b) => a[1] - b[1]);
  const lengths = new Map(old.map(([id, page], i) => [id, (old[i + 1]?.[1] ?? places.count) - page]));
  const starts = new Map<string, number>();
  let page = 0;
  for (const { id } of sections) {
    starts.set(id, page);
    page += lengths.get(id) ?? 1;
  }
  return starts;
}
