import { closeJournal, journalFor, receiveKept } from "@/components/editor/notebook/ink-journal";
import { BrowserSharedClient } from "@/features/collaboration/browser/client";
import type { SigmaDocument } from "@/features/document";
import type { InkLine } from "@/features/drawing";
import { createBlankDocument } from "@/lib/blank-document";
import { createInkLine, inkShapes, withInkShapes } from "@/lib/notebook-ink";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { InkRoom } from "../../../desktop/tests/helpers/ink-room";
import { ownNote } from "../../shared/draft";
import { SharedMaterial, type Notice } from "../../shared/material";
import { nativeLinks, nativeRequest, nativeStore } from "../../shared/native";
import { NativeSide } from "../native-side";

export const id = "00000000-0000-4000-8000-000000000021";
export const ipadActor = "00000000-0000-4000-8000-0000000000a1", pcActor = "00000000-0000-4000-8000-0000000000b2";
export const S = (section: string, background?: string) => ({ type: "pageSection", id: section, ...(background ? { background } : {}) });
export const p = (block: string, text = block) => ({ type: "paragraph", id: block, children: [{ type: "text", text }] });
export const material = (version: "2.0" | "2.1", content: object[] = version === "2.1" ? [S("s0"), p("a"), S("s1"), p("b")] : [p("a"), p("b")]) =>
  parseSigmaDocument({ ...createBlankDocument("講義"), docId: "doc_shared_ink", version, content });

export const stroke = (name: string, section?: string): InkLine => {
  const line = createInkLine(Array.from({ length: 8 }, (_, k) => ({ x: 40 + k * 4, y: 60 + k * 2, pressure: 0.5, time: k * 8 })), "pen", "#222222", 2);
  return { ...line, id: name, props: { ...line.props, ink: { ...line.props.ink, ...(section ? { pin: { type: "sheet", sectionId: section, leaf: 0, dx: 0, dy: 40 } } : {}) } } };
};

/** The app of one iPad, for pages in this window. */
export function nativeSide(room: InkRoom, actor = ipadActor, index = 0) {
  const side = new NativeSide(room, (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail })), actor, index);
  const handlers = ((window as unknown as { webkit?: { messageHandlers: Record<string, unknown> } }).webkit ??= { messageHandlers: {} }).messageHandlers;
  handlers.notebook = { postMessage: (message: Parameters<NativeSide["hear"]>[0]) => side.hear(message) };
  return side;
}

/** One launch of the page: the account's client and one open material, with a pencil in place of the tools. */
export async function page(side: NativeSide) {
  const notices: Notice[] = [], { actor } = side;
  let alive = true;
  const channel = { postMessage: async (message: Record<string, unknown>): Promise<unknown> => {
    // Nothing comes back in the turn it was asked in, and what a page asks which is gone is not heard.
    await Promise.resolve();
    return alive ? side.answer(message.method as string, message) : new Promise(() => {});
  } };
  const client = new BrowserSharedClient({ actorId: actor }, { ...nativeStore(channel),
    keepCopy: async document => { await channel.postMessage({ method: "noteKeep", actorId: actor, name: document.metadata.title, json: JSON.stringify(ownNote(document, document.metadata.title)) }); },
  }, nativeRequest(actor, channel), nativeLinks(actor, channel));
  const open = await SharedMaterial.open(client, id, "講義", {
    native: async <T>(method: string, params: Record<string, unknown>) => await channel.postMessage({ method, ...params }) as T, notice: notice => { notices.push(notice); },
  });
  const journal = journalFor(open.strokes);
  const change = (edit: (document: SigmaDocument) => SigmaDocument) => {
    const { session } = open.view;
    if (!session.writable) return false;
    const before = session.project();
    try { session.change(before, edit(before)); return true; } catch { return false; }
  };
  /** What the tools do with strokes which the hand has written (`NotebookTools.takeIn`). */
  const take = (strokes: InkLine[]) => {
    const taken: string[] = [];
    for (const line of strokes) {
      if (inkShapes(open.view.session.project()).some(shape => shape.id === line.id)) { taken.push(line.id); continue; }
      if (change(document => withInkShapes(document, [...inkShapes(document), line]))) taken.push(line.id); else journal.refused(line);
    }
    taken.forEach(name => journal.held.add(name));
    journal.taken(taken);
  };
  /** They let those go which the document that they draw does not have any more. */
  const draw = () => {
    const there = new Set(inkShapes(open.view.session.project()).map(shape => shape.id)), gone = [...journal.held].filter(name => !there.has(name));
    gone.forEach(name => journal.held.delete(name));
    journal.dropped(gone);
  };
  open.subscribe(draw);
  let tools = receiveKept(open.strokes, take, () => {});
  let leave = open.front();
  return {
    client, open, notices, change, take,
    get view() { return open.view; },
    get document() { return open.view.session.project(); },
    write: (...lines: InkLine[]) => { lines.forEach(line => journal.stroke(line)); take(lines); },
    erase: (...names: string[]) => change(document => withInkShapes(document, inkShapes(document).filter(shape => !names.includes(shape.id)))),
    behind: () => { tools(); leave(); }, inFront: () => { tools = receiveKept(open.strokes, take, () => {}); leave = open.front(); },
    /** The app is ended at once. */
    dies() {
      alive = false;
      (client as unknown as { closed: boolean }).closed = true;
      open.view.renderer.destroy();
      tools(); closeJournal(open.strokes);
      side.restart();
    },
    async close() { tools(); leave(); await open.close(true); await client.close(); },
  };
}
