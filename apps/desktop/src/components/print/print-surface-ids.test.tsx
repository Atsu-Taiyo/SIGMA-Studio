// @vitest-environment happy-dom

import { act, type ReactElement } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SigmaDocument } from "@/features/document";
import { SigmaDocPrintSurface } from "./PrintPreview";

/**
 * 同じページに置いた 2 つの紙面が、同じ図形の SVG の id を重ねないこと。SVG の `url(#…)` はページで最初の
 * 同じ id を指すので、重なると片方の矢印が、もう片方の矢じり (色も大きさも違う) で描かれる。
 *
 * React ごと束ねた script を 2 つ読み込む場合は、公開する viewer を実際に束ねて
 * `tests/public-browser/paper-surface-ids.spec.ts` で確かめる。
 */
const cleanups: Array<() => void> = [];
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  consoleError = vi.spyOn(console, "error");
});

afterEach(async () => {
  await act(async () => cleanups.splice(0).forEach((cleanup) => cleanup()));
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountSurface(element: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => root.unmount());
  await act(async () => root.render(element));
  return { container, root };
}

async function hydrateSurface(element: ReactElement, serverHtml: string) {
  const container = document.createElement("div");
  container.innerHTML = serverHtml;
  document.body.append(container);
  await act(async () => {
    const root = hydrateRoot(container, element);
    cleanups.push(() => root.unmount());
  });
  return container;
}

function readArrow(container: ParentNode) {
  const ids = Array.from(container.querySelectorAll("marker[id]"), (marker) => marker.id);
  const references = Array.from(
    container.querySelectorAll("[marker-end]"),
    (line) => line.getAttribute("marker-end")!.match(/^url\(#(.+)\)$/)![1],
  );
  expect(ids).toHaveLength(1);
  expect(references).toEqual(ids);
  return ids[0];
}

describe("ids of the figures in two print surfaces on one page", () => {
  it("are different when the surfaces are separate roots", async () => {
    const first = await mountSurface(surface());
    const second = await mountSurface(surface());

    expect(readArrow(first.container)).not.toBe(readArrow(second.container));
  });

  it("start from the server's HTML without a mismatch and become different after hydration", async () => {
    const serverHtml = renderToString(surface());
    // 同じ教材の HTML は、いつ作っても同じになる (乱数が混ざらない)。
    expect(renderToString(surface())).toBe(serverHtml);

    const first = await hydrateSurface(surface(), serverHtml);
    const second = await hydrateSurface(surface(), serverHtml);

    expect(consoleError).not.toHaveBeenCalled();
    expect(readArrow(first)).not.toBe(readArrow(second));
  });

  it("stay the same while a surface is redrawn", async () => {
    const { container, root } = await mountSurface(surface("最初"));
    const id = readArrow(container);
    await act(async () => root.render(surface("描き直し")));

    expect(readArrow(container)).toBe(id);
  });
});

function surface(title?: string) {
  const material = documentWithArrow(title);
  return <SigmaDocPrintSurface document={material} referenceDocument={material} />;
}

function documentWithArrow(title = "矢印"): SigmaDocument {
  return {
    version: "2.0",
    docId: "doc_arrow",
    metadata: { title },
    content: [{ type: "paragraph", id: "p_arrow", children: [{ type: "text", text: "矢印のある段落。" }] }],
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "A4",
      orientation: "portrait",
      pageSize: { widthMm: 210, heightMm: 297 },
      marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      overlay: {
        overlaySnapshot: {
          version: 1,
          assets: {},
          shapes: [{
            id: "shape_arrow",
            type: "line",
            x: 100,
            y: 100,
            rotation: 0,
            props: {
              kind: "polyline",
              points: [{ x: 0, y: 0 }, { x: 160, y: 0 }],
              closed: false,
              arrowheadEnd: "triangle",
              color: "#2563eb",
              dash: "solid",
              size: "m",
            },
          }],
        },
      },
    },
  } as unknown as SigmaDocument;
}
