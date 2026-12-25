// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeOverlaySnapshot, type OverlayShape, type PageOverlay } from "@/features/document";
import { useConnectUnanchoredOnOpen } from "./use-connect-unanchored-on-open";

type Inputs = Parameters<typeof useConnectUnanchoredOnOpen>[0];
let root: Root;
let host: HTMLDivElement;
let inputs: Inputs;
const commit = vi.fn();
const shape = (id: string): OverlayShape => ({
  id, type: "geo", x: 400, y: 125, anchor: { type: "page" },
  props: { w: 80, h: 30, geo: "rectangle", fill: "none", color: "black", labelColor: "black", dash: "solid", size: "m" },
});
const overlay = (shapes: OverlayShape[]): PageOverlay => ({ overlaySnapshot: normalizeOverlaySnapshot({ version: 1, assets: {}, shapes }) });
const pending: { current: () => boolean } = { current: () => false };
const isPending = () => pending.current();
/** Shows how often the figures have been connected. */
function Probe() {
  const read = useConnectUnanchoredOnOpen(inputs), [times, setTimes] = useState(0);
  useEffect(() => { pending.current = read; commit.mockImplementation(() => setTimes(commit.mock.calls.length)); });
  return times;
}
const render = () => act(async () => root.render(<Probe />));
const settle = () => act(async () => { vi.advanceTimersByTime(300); });

beforeEach(() => {
  vi.useFakeTimers(); commit.mockClear();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  inputs = {
    docId: "first", enabled: true, paused: false,
    flowRef: { current: document.createElement("div") },
    blocks: [{ id: "body", top: 100, left: 40, width: 600, height: 100,
      lines: [{ index: 0, top: 100, left: 40, width: 600, height: 100 }] }],
    linesAreSettled: () => true, settleLines: () => inputs.blocks,
    band: { pageStridePx: 1159, contentTopPx: 76, contentHeightPx: 971 },
    overlayRef: { current: overlay([shape("original")]) },
    onReanchorOverlayRef: { current: commit }, untouchableShapeIdsRef: { current: new Set() },
  };
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.useRealTimers();
});

it("connects an original figure once after settling and keeps its coordinates", async () => {
  await render(); await settle();
  expect(commit).toHaveBeenCalledOnce();
  const result = inputs.overlayRef.current!.overlaySnapshot!.shapes[0];
  expect(result).toMatchObject({ x: 400, y: 125, anchor: { type: "block", blockId: "body" } });
  await render(); await settle(); expect(commit).toHaveBeenCalledOnce();
});

it("waits until the measured lines are the drawn ones, however long that takes, and connects to those", async () => {
  const [before] = inputs.blocks;
  inputs.linesAreSettled = () => false;
  await render();
  for (let wait = 0; wait < 40; wait += 1) await settle();
  expect(commit).not.toHaveBeenCalled();
  expect(isPending()).toBe(true);
  inputs.linesAreSettled = () => true;
  inputs.blocks = [{ ...before, top: 97, lines: [{ ...before.lines![0], top: 97 }] }];
  await render(); await settle();
  expect(commit).toHaveBeenCalledOnce();
  expect(inputs.overlayRef.current!.overlaySnapshot!.shapes[0]).toMatchObject({ y: 125, anchor: { blockId: "body", dy: 28 } });
});

// After the edit the text beside a figure is at another height: the figure would be left behind, or go with other words.
describe("an edit before the page has settled", () => {
  const at = (top: number) => inputs.blocks.map(block => ({ ...block, top, lines: [{ ...block.lines![0], top }] }));
  const edit = (type = "keydown") => act(async () => { inputs.flowRef.current!.firstElementChild!.dispatchEvent(new Event(type, { bubbles: true })); });
  beforeEach(() => { inputs.flowRef.current!.append(document.createElement("p")); });

  it.each(["keydown", "beforeinput", "paste", "cut", "drop"])("finds the figures connected to the lines from before it, and drawn (%s)", async (type) => {
    let drawn: string | null = null;
    inputs.flowRef.current!.firstElementChild!.addEventListener(type, () => { drawn = host.textContent; });
    inputs.settleLines = () => at(97);
    await render(); await edit(type);
    expect(drawn).toBe("1");
    expect(inputs.overlayRef.current!.overlaySnapshot!.shapes[0]).toMatchObject({ y: 125, anchor: { blockId: "body", dy: 28 } });
    expect(isPending()).toBe(false);
    inputs.blocks = at(160);
    await render(); await edit(type); await settle();
    expect(commit).toHaveBeenCalledOnce();
  });

  it("does not connect them while nobody knows where the lines are", async () => {
    inputs.settleLines = () => null;
    await render(); await edit();
    expect(commit).not.toHaveBeenCalled();
    expect(isPending()).toBe(true);
  });

  it("does not wait for a measurement without a figure to connect", async () => {
    inputs.settleLines = vi.fn(() => inputs.blocks);
    inputs.overlayRef.current = overlay([{ ...shape("connected"), anchor: { type: "block", blockId: "body", dy: 25 } }]);
    await render(); await edit();
    expect(inputs.settleLines).not.toHaveBeenCalled();
  });
});

it("does not reanchor a figure inserted during the opening settle delay", async () => {
  await render();
  const inserted = shape("inserted");
  inputs.overlayRef.current = overlay([shape("original"), inserted]);
  await settle();
  const result = inputs.overlayRef.current!.overlaySnapshot!.shapes;
  expect(result[0].anchor).toMatchObject({ type: "block", blockId: "body" });
  expect(result[1]).toEqual(inserted);
});

it("does not treat a figure inserted while layout is filtered as an opening figure", async () => {
  inputs.paused = true; inputs.overlayRef.current = overlay([]);
  await render();
  const inserted = shape("inserted"); inputs.overlayRef.current = overlay([inserted]);
  inputs.paused = false; await render(); await settle();
  expect(inputs.overlayRef.current!.overlaySnapshot!.shapes).toEqual([inserted]);
  expect(commit).not.toHaveBeenCalled();
});

it("does not reanchor an opening figure moved by the user before settling", async () => {
  await render();
  const moved = { ...shape("original"), x: 460, y: 135 };
  inputs.overlayRef.current = overlay([moved]);
  await settle();
  expect(inputs.overlayRef.current!.overlaySnapshot!.shapes).toEqual([moved]);
  expect(commit).not.toHaveBeenCalled();
});

it("does not overwrite an anchor changed by the user while the pass is paused", async () => {
  inputs.paused = true;
  inputs.overlayRef.current = overlay([{ ...shape("original"), anchor: undefined }]);
  await render();
  const fixed = shape("original"); inputs.overlayRef.current = overlay([fixed]);
  inputs.paused = false; await render(); await settle();
  expect(inputs.overlayRef.current!.overlaySnapshot!.shapes).toEqual([fixed]);
  expect(commit).not.toHaveBeenCalled();
});

for (const edit of ["move", "insert", "delete", "reparent"] as const) {
  it(`preserves the whole group after a member ${edit} during the delay`, async () => {
    const group = (id: string, parentId?: string): OverlayShape => ({
      id, type: "group", x: 400, y: 125, parentId, anchor: { type: "page" }, props: { w: 80, h: 50 },
    });
    const outer = group("outer"); const inner = group("inner", "outer");
    const member = { ...shape("member"), parentId: "inner" };
    const sibling = { ...shape("sibling"), parentId: "inner" };
    inputs.overlayRef.current = overlay([outer, inner, member, sibling]);
    await render();
    const edited = edit === "move"
      ? [outer, inner, { ...member, y: 135 }, sibling]
      : edit === "insert"
        ? [outer, inner, member, sibling, { ...shape("inserted"), parentId: "inner" }]
        : edit === "delete"
          ? [outer, inner, sibling]
          : [outer, inner, { ...member, parentId: "outer" }, sibling];
    const editedOverlay = overlay(edited);
    inputs.overlayRef.current = editedOverlay;
    await settle();
    expect(inputs.overlayRef.current!.overlaySnapshot!.shapes).toEqual(editedOverlay.overlaySnapshot!.shapes);
    expect(commit).not.toHaveBeenCalled();
  });
}

it("still connects an unchanged group and its members as one figure", async () => {
  inputs.overlayRef.current = overlay([
    { id: "group", type: "group", x: 400, y: 125, anchor: { type: "page" }, props: { w: 80, h: 50 } },
    { ...shape("member"), parentId: "group" },
    { ...shape("sibling"), y: 145, parentId: "group" },
  ]);
  await render(); await settle();
  expect(commit).toHaveBeenCalledOnce();
  for (const item of inputs.overlayRef.current!.overlaySnapshot!.shapes) {
    expect(item.anchor).toMatchObject({ type: "block", blockId: "body" });
  }
});

it("cancels a pending document pass on unmount", async () => {
  await render(); await act(async () => root.unmount());
  root = createRoot(host); await settle(); expect(commit).not.toHaveBeenCalled();
});

// Item 378: until the page settles, the repair on every measure waits, or it anchors at heights pagination then moves.
it("says the pass is pending until the page settles, and while layout is filtered", async () => {
  inputs.paused = true;
  await render(); await settle();
  expect(isPending()).toBe(true);
  inputs.paused = false;
  await render();
  expect(isPending()).toBe(true);
  await settle();
  expect(commit).toHaveBeenCalledOnce();
  expect(isPending()).toBe(false);
  inputs.docId = "second";
  await render();
  expect(isPending()).toBe(true);
});

it("leaves it to the repair when the pass is off or gave up waiting", async () => {
  inputs.enabled = false;
  await render();
  expect(isPending()).toBe(false);
  inputs.enabled = true; inputs.docId = "never-settles"; inputs.flowRef = { current: null };
  await render();
  for (let wait = 0; wait < 19; wait += 1) await settle();
  expect(isPending()).toBe(true);
  await settle();
  expect(isPending()).toBe(false);
  expect(commit).not.toHaveBeenCalled();
});
