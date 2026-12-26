import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createBlankDocument } from "@/lib/blank-document";
import type * as Schema from "@/lib/sigma-doc-schema";
import { lostFields } from "./document-loss";

/**
 * The tests of the schema hold what former versions of the app wrote. They run here once more, and whatever they
 * have read goes through the comparison too: a migration added with its test, but without its place in
 * `document-loss.ts`, fails below instead of stopping writes to the materials it was made for.
 */
const read = vi.hoisted(() => {
  const inputs = { document: new Set<string>(), figures: new Set<string>(), page: new Set<string>() };
  const recording = <T>(kind: keyof typeof inputs, reader: (input: never) => T) => (input: unknown): T => {
    const text = JSON.stringify(input) as string | undefined;
    if (text) inputs[kind].add(text);
    return reader(input as never);
  };
  return { inputs, recording };
});
vi.mock("@/lib/sigma-doc-schema", async (original) => {
  const real = await original<typeof Schema>();
  return {
    ...real,
    parseSigmaDocument: read.recording("document", real.parseSigmaDocument),
    recoverSigmaDocument: read.recording("document", real.recoverSigmaDocument),
  };
});
vi.mock("@/features/document/overlay-snapshot", async (original) => {
  const real = await original<typeof import("@/features/document/overlay-snapshot")>();
  return {
    ...real,
    normalizeOverlaySnapshot: read.recording("figures", real.normalizeOverlaySnapshot),
    recoverOverlaySnapshot: read.recording("figures", real.recoverOverlaySnapshot),
  };
});
vi.mock("@/features/document/application/page-layout", async (original) => {
  const real = await original<typeof import("@/features/document/application/page-layout")>();
  return { ...real, normalizePageLayout: read.recording("page", real.normalizePageLayout) };
});

const source = fileURLToPath(new URL("../src", import.meta.url));
const tests = [
  ...readdirSync(path.join(source, "lib")).filter((name) => /^(sigma-doc-schema|page-layout|column-rule).*\.test\.ts$/.test(name)).map((name) => path.join("lib", name)),
  ...readdirSync(path.join(source, "features/document"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".test.ts"))
    .map((name) => path.join("features/document", name)),
  "components/editor/overlay-canvas/store.test.ts",
].filter((name) => /(parseSigmaDocument|recoverSigmaDocument|normalizeOverlaySnapshot|recoverOverlaySnapshot|normalizePageLayout)\(/.test(readFileSync(path.join(source, name), "utf8")));

for (const name of tests) describe(name, async () => { await import(pathToFileURL(path.join(source, name)).href); });

/** What these tests read that no version of the app has written, so that dropping it is a loss. */
const NEVER_WRITTEN: readonly [place: RegExp, value: RegExp][] = [
  // Fields made up for the test.
  [/\.(unknown|ignored\w+|hiddenEdges)$/, /^(true|"remove"|\[1\])$/],
  [/\.shapes\.color$/, /^"ignored metadata"$/],
  // Values made up for the test. A newer app may come to write such a field with them.
  [/^content\.theme$/, /^"sepia"$/],
  [/^(content|pageLayout\.header\.blocks)\.markerStyle$/, /^"roman"$/],
  [/^content\.spaceAfterPx$/, /^("24"|null)$/],
  [/^pageLayout\.pageNumberStart$/, /^(-1|1\.5|10000|"0"|"abc"|false|null)$/],
  [/^content\.items\.nestedAfter$/, /^("0"|\[-1\]|\[0\.5\]|\{"0":0\}|null)$/],
  // What would break out of the page or reach for a file.
  [/\.(\w*[cC]olor|fontFamily|seriesColors\.\w+)$/, /red;position:fixed|url\(|html\{display:none/],
  [/\.assets\.asset_1$/, /"src":"(file|https|javascript):/],
];

it("finds nothing lost in what former versions of the app wrote", async () => {
  const { parseSigmaDocument } = await vi.importActual<typeof Schema>("@/lib/sigma-doc-schema");
  const blank = JSON.parse(JSON.stringify(createBlankDocument("原本")));
  const inputs = [...read.inputs.document, ...read.inputs.page, ...read.inputs.figures].join("\n");
  expect(["chapters", "keepTogether", "previewSvg", "kind", "hiddenPages", "groupId", "meta"].filter((former) => !inputs.includes(`"${former}":`))).toEqual([]);

  const materials = [
    ...[...read.inputs.document].map((text) => JSON.parse(text)),
    ...[...read.inputs.page].map((text) => ({ ...blank, pageLayout: JSON.parse(text) })),
    ...[...read.inputs.figures].map((text) => ({ ...blank, pageLayout: { ...blank.pageLayout, overlay: { overlaySnapshot: JSON.parse(text) } } })),
  ];
  const lost = new Set<string>();
  const madeUp = new Set<RegExp>();
  for (const material of materials) {
    let document;
    try { document = parseSigmaDocument(material); } catch { continue; }
    for (const field of lostFields(material, document)) {
      const place = field.replace(/\[\d+\]/g, "");
      const value = JSON.stringify(field.split(/[.[\]]+/).filter(Boolean).reduce((inside, key) => inside[key], material));
      const known = NEVER_WRITTEN.find(([where, what]) => where.test(place) && what.test(value));
      if (known) madeUp.add(known[0]);
      else lost.add(`${place} = ${value.slice(0, 200)}`);
    }
  }
  expect([...lost], "名前を変えた・捨てた項目なら document-loss.ts の REWRITES に場所を足す。どの版も書かない値なら NEVER_WRITTEN に足す。").toEqual([]);
  expect(NEVER_WRITTEN.map(([place]) => place).filter((place) => !madeUp.has(place))).toEqual([]);
});
