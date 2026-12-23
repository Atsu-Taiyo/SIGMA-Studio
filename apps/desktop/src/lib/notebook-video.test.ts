import { describe, expect, it } from "vitest";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { ensurePageLayout, mergeOverlaySnapshot, normalizeOverlaySnapshot, recoverOverlaySnapshot, type SigmaDocument } from "@/features/document";
import { inkShapes } from "@/lib/notebook-ink";
import { serializeOverlaySvg, type OverlaySvgRenderers } from "@/features/rendering/adapters/svg";
import { createBlankDocument } from "./blank-document";
import { withInkShapes } from "./notebook-ink";
import {
  addVideo, copyVideos, embedUrl, parseStart, parseVideoUrl, readVideoRow, VIDEO_EXTENSION, videoFrame, videoLabel, videoOf, videosOf,
  videosToCopy, watchUrl, withoutLostVideos, type VideoSource,
} from "./notebook-video";
import { parseSigmaDocument } from "./sigma-doc-schema";

const renderers: OverlaySvgRenderers = {
  renderChemicalStructureSvg: () => "<svg/>", renderGraphHtml: () => "<svg/>", renderMathHtml: () => "", renderOverlayTextHtml: () => "",
  renderTableHtml: () => "", renderChartSvg: () => "",
};
const reopen = (doc: unknown) => parseSigmaDocument(JSON.parse(JSON.stringify(doc)));
const note = (): SigmaDocument => parseSigmaDocument({ ...createBlankDocument("教材"), pageLayout: { ...ensurePageLayout(createBlankDocument("教材")).pageLayout,
  overlay: { overlaySnapshot: { version: 1, shapes: [], assets: {} } } } });
const ID = "dQw4w9WgXcQ";
const youtube = (start?: number): VideoSource => ({ provider: "youtube", id: ID, ...(start && { start }) });
function withVideo(source: VideoSource = youtube(90), id = "video") {
  return addVideo(note(), videoFrame(source, { x: 40, y: 60 }, id, "YouTube"), source);
}

describe("videos on the paper", () => {
  it("reads the addresses of YouTube, with where they start", () => {
    for (const url of [
      `https://www.youtube.com/watch?v=${ID}`, `https://youtube.com/watch?feature=share&v=${ID}`, `https://m.youtube.com/watch?v=${ID}`,
      `https://youtu.be/${ID}`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/live/${ID}?si=abc`,
      `https://www.youtube-nocookie.com/embed/${ID}`, ` https://youtu.be/${ID}?si=x `,
    ]) expect(parseVideoUrl(url), url).toEqual(youtube());
    expect(parseVideoUrl(`https://youtu.be/${ID}?t=90`)).toEqual(youtube(90));
    expect(parseVideoUrl(`https://www.youtube.com/watch?v=${ID}&t=1m30s`)).toEqual(youtube(90));
    expect(parseVideoUrl(`https://www.youtube.com/embed/${ID}?start=75`)).toEqual(youtube(75));
    expect(parseVideoUrl(`https://www.youtube.com/watch?v=${ID}#t=1h0m5s`)).toEqual(youtube(3605));
    expect(parseStart("0")).toBeUndefined();
    expect(parseStart("abc")).toBeUndefined();
    expect(parseStart("")).toBeUndefined();
  });

  it("reads Vimeo, and makes any other page a link", () => {
    expect(parseVideoUrl("https://vimeo.com/76979871")).toEqual({ provider: "vimeo", id: "76979871" });
    expect(parseVideoUrl("https://vimeo.com/channels/staffpicks/76979871#t=30s")).toEqual({ provider: "vimeo", id: "76979871", start: 30 });
    expect(parseVideoUrl("https://vimeo.com/76979871/abcdef1234")).toEqual({ provider: "vimeo", id: "76979871", hash: "abcdef1234" });
    expect(parseVideoUrl("https://player.vimeo.com/video/76979871?h=abcdef1234")).toEqual({ provider: "vimeo", id: "76979871", hash: "abcdef1234" });
    // Not a video of a known site: a link, never played.
    for (const url of ["https://example.com/watch?v=" + ID, "https://www.youtube.com/watch?v=short", "https://www.youtube.com/@channel",
      "https://youtube.com.example.com/watch?v=" + ID, "https://vimeo.com/about"]) {
      const source = parseVideoUrl(url);
      expect(source?.provider, url).toBe("link");
      expect(source && embedUrl(source)).toBeUndefined();
    }
    for (const url of ["javascript:alert(1)", "data:text/html,x", "https://user:pw@youtube.com/watch?v=" + ID, "youtube", "", "file:///etc/hosts"]) {
      expect(parseVideoUrl(url), url).toBeUndefined();
    }
  });

  it("builds the player only from the id, on the sites allowed", () => {
    expect(embedUrl(youtube(90))).toBe(`https://www.youtube-nocookie.com/embed/${ID}?playsinline=1&autoplay=1&rel=0&start=90`);
    expect(watchUrl(youtube(90))).toBe(`https://www.youtube.com/watch?v=${ID}&t=90s`);
    expect(embedUrl({ provider: "vimeo", id: "76979871", hash: "abcdef1234", start: 30 }))
      .toBe("https://player.vimeo.com/video/76979871?dnt=1&autoplay=1&playsinline=1&h=abcdef1234#t=30s");
    // What was pasted after the id never reaches the player.
    const pasted = parseVideoUrl(`https://www.youtube.com/watch?v=${ID}&list=x"><script>&t=5`)!;
    expect(embedUrl(pasted)).toBe(`https://www.youtube-nocookie.com/embed/${ID}?playsinline=1&autoplay=1&rel=0&start=5`);
  });

  it("keeps only the address and the start, and the version of the note", () => {
    const doc = withVideo();
    // A frame is a figure as any other: the note is of the version a note with one added figure is.
    expect(doc.version).toBe(withInkShapes(note(), []).version);
    expect(doc.pageLayout?.overlay?.overlaySnapshot?.extensions?.[VIDEO_EXTENSION]).toEqual({ video: { url: `https://www.youtube.com/watch?v=${ID}`, start: 90 } });
    expect(videoOf(doc, "video")).toEqual(youtube(90));
    expect(videosOf(doc).map(v => v.shape.id)).toEqual(["video"]);
    const frame = inkShapes(doc)[0];
    expect(frame).toMatchObject({ type: "geo", props: { geo: "rectangle", w: 480, h: 270, label: `YouTube  https://www.youtube.com/watch?v=${ID}&t=90s` } });
    expect(readVideoRow({ url: "javascript:alert(1)" })).toBeUndefined();
    expect(readVideoRow({ url: `https://youtu.be/${ID}`, start: -3 })).toEqual(youtube());
  });

  it("is a frame with the name and the address for a reader that does not know videos", () => {
    const doc = withVideo();
    const svg = serializeOverlaySvg(inkShapes(doc), {}, { width: 800, height: 1100 }, renderers, { printed: true });
    expect(svg).toContain("<rect");
    expect(svg).toContain(`https://www.youtube.com/watch?v=${ID}&amp;t=90s`);
    expect(videoLabel({ provider: "link", url: "https://example.com/" + "a".repeat(80) }, "example.com")).toBe("https://example.com/" + "a".repeat(80));
    expect(videoLabel(youtube(), "とても長い題名".repeat(10)).length).toBeLessThanOrEqual(64);
  });

  it("survives the desktop's load, recovery, figure merge and save", () => {
    const doc = withVideo();
    const loaded = reopen(ensurePageLayout(doc));
    expect(loaded.version).toBe(doc.version);
    expect(videoOf(loaded, "video")).toEqual(youtube(90));
    const snapshot = loaded.pageLayout!.overlay!.overlaySnapshot!;
    expect(normalizeOverlaySnapshot(snapshot).extensions).toEqual(snapshot.extensions);
    expect(recoverOverlaySnapshot(snapshot).snapshot.extensions).toEqual(snapshot.extensions);
    // The desktop moves the frame while the iPad adds another video.
    const second = addVideo(loaded, videoFrame(youtube(), { x: 40, y: 400 }, "second", "YouTube"), youtube());
    const moved = { ...snapshot, shapes: snapshot.shapes.map(s => ({ ...s, x: 90 })) };
    const merged = mergeOverlaySnapshot(snapshot, moved, second.pageLayout!.overlay!.overlaySnapshot!);
    expect(merged.shapes.find(s => s.id === "video")?.x).toBe(90);
    expect(Object.keys(merged.extensions?.[VIDEO_EXTENSION] as object).sort()).toEqual(["second", "video"]);
  });

  it("keeps videos two devices add at once", () => {
    const start = withVideo();
    const a = new SharedDocument();
    a.initialize(JSON.parse(JSON.stringify(start)) as ObjectValue, { sharedDocumentId: "shared-1", epoch: 1 });
    const b = new SharedDocument(a.snapshot());
    const edit = (replica: SharedDocument, id: string) => {
      const before = replica.project();
      replica.change(before, JSON.parse(JSON.stringify(addVideo(reopen(before), videoFrame(youtube(), { x: 0, y: 0 }, id, "YouTube"), youtube()))) as ObjectValue);
    };
    edit(a, "from-a");
    edit(b, "from-b");
    const first = a.snapshot(), second = b.snapshot();
    a.applyUpdate(second);
    b.applyUpdate(first);
    expect(a.project()).toEqual(b.project());
    expect(videosOf(reopen(a.project())).map(v => v.shape.id).sort()).toEqual(["from-a", "from-b", "video"]);
  });

  it("goes along with copies, keeps the row of a deleted frame for undo, and drops it from a copy of the note", () => {
    const doc = withVideo();
    const copied = copyVideos(withInkShapes(doc, [...inkShapes(doc), { ...inkShapes(doc)[0], id: "copy" }]), videosToCopy(doc, ["video"]), new Map([["video", "copy"]]));
    expect(videoOf(copied, "copy")).toEqual(youtube(90));
    const gone = withInkShapes(doc, []);
    expect(videosOf(gone)).toEqual([]);
    expect(videoOf(gone, "video")).toEqual(youtube(90));
    expect(videosOf(withInkShapes(gone, inkShapes(doc)))).toHaveLength(1);
    expect(withoutLostVideos(gone).pageLayout?.overlay?.overlaySnapshot?.extensions).toBeUndefined();
    expect(withoutLostVideos(doc)).toBe(doc);
  });
});
