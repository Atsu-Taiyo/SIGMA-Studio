import type { OverlayExtensions, OverlayShape, SigmaDocument } from "@/features/document";
import { inkShapes } from "@/features/drawing";
import { withInkShapes } from "@/lib/notebook-ink";

/**
 * A video on the paper: a grey frame (a rectangle of SigmaDoc, its label the name and the address), and one row of
 * the extension data of the figure layer for it, by the id of the frame:
 *
 * ```
 * "sigma.video": { "<shape id>": { url: "https://www.youtube.com/watch?v=…", start?: 90 } }
 * ```
 *
 * Only the address and where it starts are kept; the size and the place are the frame's. A reader which does not
 * know videos (the PDF, the desktop app) shows the frame with its name and address, and saves the row back as it
 * is. Rows have no `id`, which the shared model would take for a thing of its own, and each is one entry of one
 * map. A row whose frame is gone is passed over and kept: an undo or another device may bring the frame back.
 *
 * Nothing here connects anywhere. Only addresses built from the id of a video of a known site are ever played;
 * any other address is a link.
 */
export const VIDEO_EXTENSION = "sigma.video";

export type VideoSource =
  | { provider: "youtube"; id: string; start?: number }
  | { provider: "vimeo"; id: string; hash?: string; start?: number }
  | { provider: "link"; url: string };
export interface VideoRow { url: string; start?: number }

const MAX_URL = 2000;
/** Longer than any video: a start beyond it is a mistake. */
const MAX_START = 60 * 60 * 24;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{1,12}$/;
const VIMEO_HASH = /^[0-9a-f]{6,20}$/i;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const VIMEO_HOSTS = new Set(["vimeo.com", "www.vimeo.com", "player.vimeo.com"]);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Seconds from `90`, `90s`, `1m30s` or `1h2m3s`. */
export function parseStart(value: string | null | undefined): number | undefined {
  if (!value) return;
  const plain = /^(\d+)s?$/.exec(value);
  const parts = plain ? undefined : /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  const seconds = plain ? Number(plain[1]) : parts && parts[0] ? Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0) : undefined;
  return seconds && seconds > 0 && seconds <= MAX_START ? seconds : undefined;
}

/** An address on the web which runs nothing: http or https, without a name or a password in it. */
function webUrl(text: string): URL | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_URL || /\s/.test(trimmed)) return;
  try {
    const url = new URL(trimmed);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && url.hostname) return url;
  } catch { /* not an address */ }
}

/**
 * What an address shows: a video of YouTube (also a short one, a live one, one of youtu.be), a video of Vimeo, or
 * another page, which is only linked to. Not an address of the web: nothing.
 */
export function parseVideoUrl(text: string): VideoSource | undefined {
  const url = webUrl(text);
  if (!url) return;
  const host = url.hostname.toLowerCase(), path = url.pathname.split("/").filter(Boolean);
  const hashStart = new URLSearchParams(url.hash.slice(1)).get("t");
  if (host === "youtu.be" || YOUTUBE_HOSTS.has(host)) {
    const id = host === "youtu.be" ? path[0]
      : path[0] === "watch" ? url.searchParams.get("v")
      : ["shorts", "live", "embed", "v", "e"].includes(path[0]) ? path[1] : undefined;
    if (id && YOUTUBE_ID.test(id)) {
      const start = parseStart(url.searchParams.get("t") ?? url.searchParams.get("start") ?? hashStart);
      return { provider: "youtube", id, ...(start && { start }) };
    }
  }
  if (VIMEO_HOSTS.has(host)) {
    // vimeo.com/<id>, vimeo.com/<id>/<hash>, vimeo.com/channels/<name>/<id>, player.vimeo.com/video/<id>?h=<hash>
    const at = host === "player.vimeo.com" ? (path[0] === "video" ? 1 : -1) : path.findIndex(part => VIMEO_ID.test(part));
    const id = at >= 0 ? path[at] : undefined;
    if (id && VIMEO_ID.test(id)) {
      const hash = url.searchParams.get("h") ?? (host === "player.vimeo.com" ? undefined : path[at + 1]);
      const start = parseStart(hashStart ?? url.searchParams.get("t"));
      return { provider: "vimeo", id, ...(hash && VIMEO_HASH.test(hash) && { hash }), ...(start && { start }) };
    }
  }
  return { provider: "link", url: url.href };
}

const startOf = (source: VideoSource) => source.provider === "link" ? undefined : source.start;

/** The address of the video on its own site, from where it starts. */
export function watchUrl(source: VideoSource): string {
  const start = startOf(source);
  if (source.provider === "youtube") return `https://www.youtube.com/watch?v=${source.id}${start ? `&t=${start}s` : ""}`;
  if (source.provider === "vimeo") return `https://vimeo.com/${source.id}${source.hash ? "/" + source.hash : ""}${start ? `#t=${start}s` : ""}`;
  return source.url;
}

/**
 * The player of the site, which is all that is ever loaded to play a video: YouTube's without cookies and Vimeo's
 * without tracking. Built from the id alone. A link has none.
 */
export function embedUrl(source: VideoSource): string | undefined {
  const start = startOf(source);
  if (source.provider === "youtube") {
    return `https://www.youtube-nocookie.com/embed/${source.id}?playsinline=1&autoplay=1&rel=0${start ? `&start=${start}` : ""}`;
  }
  if (source.provider === "vimeo") {
    return `https://player.vimeo.com/video/${source.id}?dnt=1&autoplay=1&playsinline=1${source.hash ? `&h=${source.hash}` : ""}${start ? `#t=${start}s` : ""}`;
  }
}

/** What the row keeps: the address without where it starts, and where it starts. */
export function videoRow(source: VideoSource): VideoRow {
  const start = startOf(source);
  const url = source.provider === "link" ? source.url : watchUrl(source.provider === "youtube" ? { provider: "youtube", id: source.id } : { provider: "vimeo", id: source.id, hash: source.hash });
  return { url, ...(start && { start }) };
}

export function readVideoRow(value: unknown): VideoSource | undefined {
  if (!isRecord(value) || typeof value.url !== "string") return;
  const source = parseVideoUrl(value.url);
  if (!source) return;
  const start = typeof value.start === "number" && Number.isInteger(value.start) && value.start > 0 && value.start <= MAX_START ? value.start : undefined;
  return source.provider === "link" ? source : { ...source, start };
}

function rowsOf(doc: SigmaDocument): Record<string, unknown> {
  const value = doc.pageLayout?.overlay?.overlaySnapshot?.extensions?.[VIDEO_EXTENSION];
  return isRecord(value) ? value : {};
}
function withRows(doc: SigmaDocument, rows: Record<string, unknown>): SigmaDocument {
  const withShapes = withInkShapes(doc, inkShapes(doc));
  const layout = withShapes.pageLayout!, snapshot = layout.overlay!.overlaySnapshot!;
  const extensions: OverlayExtensions = { ...snapshot.extensions };
  if (Object.keys(rows).length) extensions[VIDEO_EXTENSION] = rows as OverlayExtensions[string];
  else delete extensions[VIDEO_EXTENSION];
  const next = { ...snapshot, extensions };
  if (!Object.keys(extensions).length) delete (next as { extensions?: OverlayExtensions }).extensions;
  // The version stays: a note of 2.0 does not become one of 2.1 by having a video.
  return { ...withShapes, version: doc.version, pageLayout: { ...layout, overlay: { ...layout.overlay, overlaySnapshot: next } } };
}

/** The video shown in the frame `shapeId`, when there is one. */
export function videoOf(doc: SigmaDocument, shapeId: string): VideoSource | undefined {
  return readVideoRow(rowsOf(doc)[shapeId]);
}

/** Every frame on the paper which shows a video or a link, with what it shows. */
export function videosOf(doc: SigmaDocument): { shape: OverlayShape; source: VideoSource }[] {
  const rows = rowsOf(doc);
  if (!Object.keys(rows).length) return [];
  return inkShapes(doc).flatMap(shape => {
    const source = shape.type === "geo" && Object.hasOwn(rows, shape.id) ? readVideoRow(rows[shape.id]) : undefined;
    return source ? [{ shape, source }] : [];
  });
}

/** The size of a new frame: the player of 16:9 at the width of a narrow column, and a line for a link. */
export const VIDEO_FRAME = { width: 480, height: 270 };
export const LINK_FRAME = { width: 360, height: 56 };
/** What the label holds at most: the frame shows it on one line, also in the PDF. */
const LABEL_CHARS = 64;

/** The label of a frame: the name of the site, and the address to type in from a printed page. */
export function videoLabel(source: VideoSource, name: string): string {
  const address = watchUrl(source);
  const room = LABEL_CHARS - address.length - 2;
  const shown = name.length <= room ? name : room > 1 ? name.slice(0, room - 1) + "…" : "";
  return shown ? `${shown}  ${address}` : address;
}

/** A frame for the video, its top left at `at`. `name` is what the site is called. */
export function videoFrame(source: VideoSource, at: { x: number; y: number }, id: string, name: string): OverlayShape {
  const { width, height } = source.provider === "link" ? LINK_FRAME : VIDEO_FRAME;
  return { id, type: "geo", x: at.x, y: at.y, rotation: 0, stackLayer: "background",
    props: { geo: "rectangle", w: width, h: height, radius: 8, fill: "solid", color: "#8a8a8a", fillColor: "#f1f1f1",
      labelColor: "#555555", dash: "solid", size: "xs", label: videoLabel(source, name) } };
}

/** The frame and its row, in one change. */
export function addVideo(doc: SigmaDocument, frame: OverlayShape, source: VideoSource): SigmaDocument {
  const placed = withInkShapes(doc, [...inkShapes(doc), frame]);
  return withRows(placed, { ...rowsOf(placed), [frame.id]: videoRow(source) });
}

/** The rows of the frames among `ids`, for a copy of them. */
export function videosToCopy(doc: SigmaDocument, ids: Iterable<string>): Record<string, VideoRow> {
  const rows = rowsOf(doc), copied: Record<string, VideoRow> = {};
  for (const id of ids) {
    const source = readVideoRow(rows[id]);
    if (source) copied[id] = videoRow(source);
  }
  return copied;
}

/** A copy of frames shows the same videos: their rows under the new ids. */
export function copyVideos(doc: SigmaDocument, copied: Readonly<Record<string, VideoRow>>, renamed: ReadonlyMap<string, string>): SigmaDocument {
  const added = Object.entries(copied).flatMap(([id, row]) => renamed.has(id) ? [[renamed.get(id)!, row] as const] : []);
  return added.length ? withRows(doc, { ...rowsOf(doc), ...Object.fromEntries(added) }) : doc;
}

/** The note without the rows whose frames are gone: for a copy of the note that leaves this one. */
export function withoutLostVideos(doc: SigmaDocument): SigmaDocument {
  const rows = rowsOf(doc);
  if (!Object.keys(rows).length) return doc;
  const ids = new Set(inkShapes(doc).map(s => s.id));
  const kept = Object.fromEntries(Object.entries(rows).filter(([id]) => ids.has(id)));
  return Object.keys(kept).length === Object.keys(rows).length ? doc : withRows(doc, kept);
}
