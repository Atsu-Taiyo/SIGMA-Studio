import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { blankSetup, instruments, part, setups } from "@/features/apparatus/catalog";
import { apparatusInsertionEnabled } from "@/features/apparatus/preview";
import { apparatusKinds, isApparatusSpec } from "@/features/document/apparatus-validation";
import { apparatusRoute, ApparatusView } from "@/features/rendering/adapters/react";
import { createBlankDocument } from "@/lib/blank-document";
import { apparatusFixture } from "../../../../tests/helpers/apparatus";
import { changePart, editedApparatus, removeItem } from "./editor";

it("is hidden outside preview builds", () => {
  expect(apparatusInsertionEnabled()).toBe(process.env.NEXT_PUBLIC_SIGMA_APPARATUS_PREVIEW === "1");
});

it("ships every instrument with valid printable defaults", () => {
  expect(Object.keys(instruments)).toEqual([...apparatusKinds]);
  for (const kind of apparatusKinds) {
    const spec = { ...blankSetup(), parts: [part(kind, kind, 10, 10)] };
    expect(isApparatusSpec(spec)).toBe(true);
    const svg = renderToStaticMarkup(<ApparatusView spec={spec} width={480} height={440} />);
    expect(svg).toContain(`data-apparatus-part="${kind}"`);
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
  }
});

it.each(Object.entries(setups))("round trips %s, keeping all attached endpoints live", (_, spec) => {
  expect(isApparatusSpec(JSON.parse(JSON.stringify(spec)))).toBe(true);
  for (const link of spec.connections) {
    const parts = new Map(spec.parts.map(p => [p.key, p]));
    const route = apparatusRoute(parts, link);
    const origin = parts.get(link.from.part)!;
    const moved = changePart(spec, origin.key, { x: origin.x + 22 });
    const next = apparatusRoute(new Map(moved.parts.map(p => [p.key, p])), link);
    expect(next[0].x).toBeCloseTo(route[0].x + 22);
    expect(next.at(-1)).toEqual(route.at(-1));
    expect(isApparatusSpec(removeItem(spec, origin.key))).toBe(true);
  }
});

it("keeps the new stand height attached and never overwrites a changed or locked diagram", () => {
  const spec = changePart(setups.titration, "stand", { reverse: true, clamp: 65 });
  expect(spec.connections[0].from).toEqual({ part: "stand", u: 0, v: .65 });
  const doc = createBlankDocument();
  const current = { ...apparatusFixture, x: 450 };
  doc.pageLayout = { ...doc.pageLayout!, preset: "A4", overlay: { overlaySnapshot: { version: 1, assets: {}, shapes: [current] } } };
  const edited = editedApparatus(doc, apparatusFixture, spec);
  expect(edited.pageLayout?.overlay?.overlaySnapshot?.shapes[0]).toMatchObject({ x: 450, props: { spec } });
  expect(editedApparatus(edited, apparatusFixture, setups.daniell)).toBe(edited);
  current.locked = true;
  expect(editedApparatus(doc, apparatusFixture, spec)).toBe(doc);
});
