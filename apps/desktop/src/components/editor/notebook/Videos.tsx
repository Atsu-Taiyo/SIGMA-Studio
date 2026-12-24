import { useLayoutEffect, useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { TextField } from "@/components/ui/TextField";
import { Inline } from "@/components/ui/layout";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { parseVideoUrl, videosOf, type VideoSource } from "@/lib/notebook-video";
import { canvasSpace, resolveCanvasFigures } from "./ink-geometry";
import { figureArea, type Area } from "./figures";

/** A rectangle on the screen, in the coordinates of the page. */
export interface ScreenRect { x: number; y: number; width: number; height: number }
/** The video being played, or one which could not be. Only one plays at a time. */
export type VideoPlaying = { id: string; state: "playing" } | { id: string; state: "failed"; reason: "offline" | "blocked" | "error" };

type Placed = { id: string; source: VideoSource; area: Area };

function placeVideos(canvas: HTMLElement, doc: SigmaDocument): Placed[] {
  const videos = videosOf(doc);
  if (!videos.length) return [];
  const ids = new Set(videos.map(v => v.shape.id));
  const drawn = new Map(resolveCanvasFigures(canvas, videos.map(v => v.shape), ids).map(s => [s.id, s]));
  return videos.map(({ shape, source }) => ({ id: shape.id, source, area: figureArea(drawn.get(shape.id) ?? shape) }));
}

/** Where a frame is on the screen now. */
export function screenRect(canvas: HTMLElement, area: Area): ScreenRect {
  const space = canvasSpace(canvas), at = space.screen({ x: area.left, y: area.top });
  return { x: at.x, y: at.y, width: area.width * space.scale, height: area.height * space.scale };
}

export function siteName(source: VideoSource): string {
  if (source.provider === "youtube") return "YouTube";
  if (source.provider === "vimeo") return "Vimeo";
  try { return new URL(source.url).hostname.replace(/^www\./, ""); } catch { return source.url; }
}

/** What a paste puts on the paper as a frame: an address by itself, pasted on the paper and not into text. */
export function framePasted(target: EventTarget | null, data: DataTransfer | null): VideoSource | undefined {
  if (target instanceof Element && target.closest("input, textarea, [contenteditable=true], [contenteditable=''], .ProseMirror, [role=dialog]")) return;
  return parseVideoUrl(data?.getData("text/plain") ?? "");
}

/**
 * Over each frame of a video, the button that plays it, and over a link the one that opens it. Nothing is loaded
 * before it is pressed. While the pencil writes, the buttons are part of the paper and a finger presses them.
 */
export function VideoFrames({ canvas, doc, scale, writing, playing, play, stop, open, follow }: {
  canvas: HTMLElement; doc: SigmaDocument; scale: number; writing: boolean; playing?: VideoPlaying;
  play(id: string, source: VideoSource, rect: ScreenRect): void;
  stop(): void;
  open(source: VideoSource): void;
  /** The frame being played is somewhere else on the screen now, or gone. */
  follow(rect: ScreenRect | undefined): void;
}) {
  const [placed, setPlaced] = useState<Placed[]>([]);
  useLayoutEffect(() => {
    let frame = requestAnimationFrame(() => setPlaced(placeVideos(canvas, doc)));
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setPlaced(placeVideos(canvas, doc))); };
    const observer = new ResizeObserver(again);
    observer.observe(canvas);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [canvas, doc, scale]);
  const playingId = playing?.state === "playing" ? playing.id : undefined;
  const area = placed.find(p => p.id === playingId)?.area;
  const key = area && `${area.left},${area.top},${area.width},${area.height},${scale}`;
  /** The frame being played, and where it was when it was sent to the player last. */
  const sent = useRef<{ id?: string; key?: string }>({});
  useLayoutEffect(() => {
    const before = sent.current;
    sent.current = { id: playingId, key };
    if (!playingId || before.id !== playingId || before.key === key) return;
    follow(area ? screenRect(canvas, area) : undefined);
    // The rectangle in `key` is all that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingId, key]);
  return <>{placed.map(video => <VideoFrame key={video.id} video={video} scale={scale} writing={writing}
    state={playing?.id === video.id ? playing : undefined}
    play={() => play(video.id, video.source, screenRect(canvas, video.area))} stop={stop} open={() => open(video.source)}/>)}</>;
}

function VideoFrame({ video, scale, writing, state, play, stop, open }: {
  video: Placed; scale: number; writing: boolean; state?: VideoPlaying; play(): void; stop(): void; open(): void;
}) {
  const t = useT("editor");
  const { left, top, width, height } = video.area;
  const link = video.source.provider === "link";
  const press = (act: () => void) => ({
    "data-notebook-control": writing ? undefined : "",
    // While the pencil writes, the frame is part of the paper, whose clicks the gestures keep: a finger presses as it
    // lifts, and the pencil (or a mouse, which writes as it does) writes over it.
    onPointerUp: (event: React.PointerEvent) => { if (writing && event.pointerType === "touch") act(); },
    onClick: () => { if (!writing) act(); },
  });
  const counter = { transform: `scale(${1 / scale})` };
  return <div className="notebook-video" data-video={video.id} data-video-state={state?.state} data-link={link || undefined}
    style={{ left, top, width, height, paddingTop: link ? undefined : height * .14 }}>
    {state?.state === "playing"
      ? <IconButton tone="ghost" size="sm" className="notebook-video-stop" label={t("notebook.videoStop")} style={counter} {...press(stop)}>
          <Icon name="close"/>
        </IconButton>
      : state?.state === "failed"
        ? <div className="notebook-video-failed" style={counter}>
            <span role="status">{t(`notebook.video${state.reason === "offline" ? "Offline" : state.reason === "blocked" ? "Blocked" : "Error"}`)}</span>
            <Button tone="secondary" size="sm" {...press(open)}><Icon name="elsewhere" size={14}/>{t("notebook.videoOpen", { site: siteName(video.source) })}</Button>
          </div>
        : link
          ? <IconButton tone="secondary" className="notebook-video-play" label={t("notebook.videoOpen", { site: siteName(video.source) })} style={counter} {...press(open)}>
              <Icon name="elsewhere" size={18}/>
            </IconButton>
          : <IconButton tone="secondary" className="notebook-video-play" label={t("notebook.videoPlay")} style={counter} {...press(play)}>
              <Icon name="play" size={18}/>
            </IconButton>}
  </div>;
}

/** An address of a video or a page, typed or pasted, which becomes a frame. */
export function VideoDialog({ insert, close }: { insert(source: VideoSource): void; close(): void }) {
  const t = useT("editor");
  const [url, setUrl] = useState(""), [wrong, setWrong] = useState(false);
  const take = (value: string) => {
    const source = parseVideoUrl(value);
    if (source) { insert(source); return; }
    setUrl(value.trim()); setWrong(true);
  };
  const paste = async () => {
    const value = await navigator.clipboard?.readText?.().catch(() => "") ?? "";
    if (value.trim()) take(value);
  };
  return <ModalFrame open size="sm" onDismiss={close}>
    <ModalHeader title={t("notebook.video")} onClose={close}/>
    <ModalBody>
      <form onSubmit={event => { event.preventDefault(); take(url); }}>
        <Inline gap="sm" wrap={false}>
          <TextField aria-label={t("notebook.videoUrl")} placeholder="https://" inputMode="url" enterKeyHint="done" autoFocus value={url}
            aria-invalid={wrong || undefined} onChange={event => { setUrl(event.target.value); setWrong(false); }}/>
          <IconButton tone="ghost" label={t("notebook.videoPaste")} onClick={() => void paste()}><Icon name="paste"/></IconButton>
          <Button type="submit" tone="secondary" disabled={!url.trim()}>{t("notebook.videoInsert")}</Button>
        </Inline>
      </form>
    </ModalBody>
  </ModalFrame>;
}
