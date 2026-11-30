import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type { SigmaDocument } from "@/features/document";
import { SharedDocument } from "../model/shared-document";
import { fromBase64, toBase64 } from "../model/protocol";
import type { ObjectValue } from "../model/value";
import type { CollaborationBridge } from "../model/bridge";
import { DELETED_ENTITY_WRITE_COUNTERS, RendererDocumentSession } from "./session";

/**
 * MISS R26. The shared document drops whatever is written under an id it has recorded as deleted.
 * The editor derives the id of an empty problem area's paragraph from the problem, so an area that
 * was filled, emptied and written again was written under a deleted id: the text never reached the
 * document. The session now writes such an added entity under a fresh id.
 */
const PROBLEM = "problem_1";
const DERIVED = `${PROBLEM}_lead_empty`;
type Lead = { id: string; type: string; children: { type: string; text?: string }[] }[];

const sessions: RendererDocumentSession[] = [];
const peers: SharedDocument[] = [];
const counters = () => (globalThis as unknown as { window: { __SIGMA_STUDIO_PERFORMANCE__?: { counters: Record<string, number> } } })
  .window.__SIGMA_STUDIO_PERFORMANCE__?.counters ?? {};

beforeEach(() => {
  // `countPerformanceEvent` writes to the window's bucket; this suite runs without a DOM.
  vi.stubGlobal("window", {});
});
afterEach(() => {
  sessions.splice(0).forEach((session) => session.destroy());
  peers.splice(0).forEach((peer) => peer.destroy());
  vi.unstubAllGlobals();
});

function problemDocument(): SigmaDocument {
  return {
    ...createBlankDocument("共有教材"),
    content: [
      { type: "paragraph", id: "p_intro", children: [{ type: "text", text: "はじめに" }] },
      { type: "problem", id: PROBLEM, lead: [], prompt: [{ type: "paragraph", id: "p_prompt", children: [{ type: "text", text: "問題文" }] }], hints: [], solution: [], tags: [] },
    ],
  } as unknown as SigmaDocument;
}

/** A session and a peer that receives every update the session sends, as the sync server would. */
function open(document = problemDocument()) {
  const server = new SharedDocument();
  server.initialize(JSON.parse(JSON.stringify(document)) as ObjectValue, { sharedDocumentId: "shared", epoch: 1 });
  peers.push(server);
  const update = vi.fn(async (_fileId: string, encoded: string) => { server.applyUpdate(fromBase64(encoded)); });
  const session = new RendererDocumentSession(
    { binding: { protocol: 1, epoch: 1, sharedDocumentId: "shared", docId: document.docId, localFileId: "file" }, state: toBase64(server.snapshot()), role: "editor", status: "saved", actorId: "self", assets: {} },
    { update, presence: vi.fn(async () => {}) } as unknown as CollaborationBridge,
  );
  sessions.push(session);
  return { session, server, update };
}

const leadOf = (document: SigmaDocument | ObjectValue): Lead =>
  ((document.content as unknown as { id: string; lead?: Lead }[]).find((block) => block.id === PROBLEM)!.lead ?? []);
const textOf = (lead: Lead) => lead.map((block) => block.children.map((child) => child.text ?? "").join("")).join("\n");

/** What the editing surface does: replace the problem's lead with the blocks it holds. */
function writeLead(session: RendererDocumentSession, lead: Lead): SigmaDocument {
  const before = session.project();
  const after = { ...before, content: before.content.map((block) => block.id === PROBLEM ? { ...block, lead } : block) } as SigmaDocument;
  return session.change(before, after);
}
const derivedParagraph = (text: string): Lead => [{ type: "paragraph", id: DERIVED, children: text ? [{ type: "text", text }] : [] }];

it("writes an area that was filled and emptied again, under a fresh id instead of dropping it", async () => {
  const { session, server } = open();
  expect(textOf(leadOf(writeLead(session, derivedParagraph("導入"))))).toBe("導入");
  expect(leadOf(session.project())[0].id).toBe(DERIVED);
  expect(leadOf(writeLead(session, []))).toEqual([]);
  // Ordinary writing and deleting never touches the fallback.
  expect(counters()[DELETED_ENTITY_WRITE_COUNTERS.reassigned]).toBeUndefined();
  expect(counters()[DELETED_ENTITY_WRITE_COUNTERS.ignored]).toBeUndefined();

  // The surface shows the derived paragraph again and the user types into it.
  const rewritten = leadOf(writeLead(session, derivedParagraph("もう一度")));
  expect(textOf(rewritten)).toBe("もう一度");
  expect(rewritten[0].id).not.toBe(DERIVED);
  expect(counters()[DELETED_ENTITY_WRITE_COUNTERS.reassigned]).toBe(1);

  // Until its content is replaced, the surface keeps writing the derived id: same entity, no churn.
  const replacement = rewritten[0].id;
  const continued = leadOf(writeLead(session, derivedParagraph("もう一度書く")));
  expect(continued.map((block) => block.id)).toEqual([replacement]);
  expect(textOf(continued)).toBe("もう一度書く");

  // Everyone else receives the same text.
  await session.flush().catch(() => {});
  expect(textOf(leadOf(server.project()))).toBe("もう一度書く");
  expect(leadOf(server.project())[0].id).toBe(replacement);
});

it("gives a new id again once the replacement itself was deleted", () => {
  const { session } = open();
  writeLead(session, derivedParagraph("一"));
  writeLead(session, []);
  const first = leadOf(writeLead(session, derivedParagraph("二")))[0].id;
  writeLead(session, []);
  const second = leadOf(writeLead(session, derivedParagraph("三")));
  expect(textOf(second)).toBe("三");
  expect(second[0].id).not.toBe(first);
  expect(second[0].id).not.toBe(DERIVED);
});

it("moves the references and the caret that named the reused id", () => {
  const document = problemDocument();
  document.pageLayout!.overlay = { overlaySnapshot: { version: 1, shapes: [], assets: {} } } as never;
  const { session } = open(document);
  writeLead(session, derivedParagraph("導入"));
  writeLead(session, []);
  session.setSelection({ anchor: { blockId: DERIVED, offset: 2 }, head: { blockId: DERIVED, offset: 2 } });
  const before = session.project();
  const after = structuredClone(before) as SigmaDocument;
  (after.content.find((block) => block.id === PROBLEM) as unknown as { lead: Lead }).lead = derivedParagraph("図の説明");
  after.pageLayout!.overlay!.overlaySnapshot!.shapes.push({
    id: "shape_note", type: "geo", x: 10, y: 20, rotation: 0,
    props: { geo: "rectangle", fill: "none", color: "black", fillColor: "#ffffff", labelColor: "black", dash: "solid", size: "s", w: 40, h: 20 },
    anchor: { type: "block", blockId: DERIVED, dx: 0, dy: 0 },
  } as never);
  const projected = session.change(before, after);
  const replacement = leadOf(projected)[0].id;
  expect(replacement).not.toBe(DERIVED);
  expect(projected.pageLayout!.overlay!.overlaySnapshot!.shapes[0].anchor).toMatchObject({ type: "block", blockId: replacement });
  expect(session.getSelection()).toEqual({ anchor: { blockId: replacement, offset: 2 }, head: { blockId: replacement, offset: 2 } });
});

it("still lets a peer's deletion win over a late edit of the same entity, and counts it", () => {
  const { session, server } = open();
  const stale = session.project();
  // A peer deletes the introduction; this replica edits it from the projection it had before.
  const vector = server.vector();
  const before = server.project();
  server.change(before, { ...before, content: (before.content as ObjectValue[]).filter((block) => block.id !== "p_intro") });
  session.receive({ type: "update", fileId: "file", epoch: 1, update: toBase64(server.difference(vector)), identity: { actorId: "peer", operationId: "delete", kind: "manual" } });
  const edited = { ...stale, content: stale.content.map((block) => block.id === "p_intro" ? { ...block, children: [{ type: "text", text: "遅れた編集" }] } : block) } as SigmaDocument;
  const projected = session.change(stale, edited);
  expect(projected.content.some((block) => block.id === "p_intro")).toBe(false);
  expect(JSON.stringify(projected)).not.toContain("遅れた編集");
  expect(counters()[DELETED_ENTITY_WRITE_COUNTERS.ignored]).toBe(1);
  expect(counters()[DELETED_ENTITY_WRITE_COUNTERS.reassigned]).toBeUndefined();
});
