import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { isObject, sameValue } from "@/features/collaboration/model/value";
import {
  isWhiteboardPageLayout,
  normalizeBlockSpaceAfterPx,
  normalizeBoxedRoundness,
  normalizeColumnRule,
  normalizeLineHeight,
  normalizeListIndentEm,
  normalizeOrderedListMarkerStyle,
  normalizePageLayout,
  prepareOverlaySnapshotForValidation,
  type OverlaySnapshot,
  type SigmaDocument,
} from "@/features/document";
import { normalizeOverlayAssetSource } from "@/features/document/asset-source";
import { FONT_SIZE_UNIT_PT, pxToPt } from "@/lib/font-size-units";
import { AgentCliError } from "./agent-client";

/**
 * Reading a material drops what the schema of this CLI does not know, without saying so. That is right for
 * showing it, and loses the field for good once the CLI writes what it read. So every write that starts
 * from a file or from JSON handed in compares the two first.
 *
 * Reading also drops, renames and merges what older versions of the app wrote. Each of those is named in
 * `REWRITES`, at the one place where reading does it, and what is decided by several fields together is put back
 * by the `...AsWritten` functions. The same name anywhere else is a field this CLI does not know.
 */

type Json = Readonly<Record<string, unknown>>;

/**
 * What each place holds. Text is built of the same parts on the page, in a header or footer and in a figure, and
 * each is read by rules of its own, so a part is named with the text it belongs to: `body block`, `running run`.
 */
const INSIDE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  document: { chapters: "chapter", content: "body", metadata: "metadata", pageLayout: "page" },
  chapter: { content: "body" },
  metadata: { styleUnits: "units" },
  page: { flow: "flow", footer: "region", header: "region", overlay: "overlay" },
  flow: { columnRule: "column rule", pageColumnRules: "page's column rule" },
  "page's column rule": { rule: "column rule" },
  region: { blocks: "running", overlay: "overlay", pageContents: "page's content" },
  "page's content": { blocks: "running" },
  overlay: { overlaySnapshot: "figures" },
  figures: { assets: "images", shapes: "shape" },
  images: { "*": "image" },
  image: { props: "image props" },
  shape: { props: "shape props" },
  "shape props": { blocks: "figure" },
  block: {
    blocks: "part", children: "part", hints: "part", items: "part", lead: "part", numbering: "numbering", pageBreak: "page break",
    pagination: "pagination", prompt: "part", solution: "part", subtitle: "part", title: "part",
  },
  item: { children: "part", continuations: "part", nested: "part" },
};
const TEXTS: readonly string[] = ["body", "running", "figure"];

function placeInside(place: string, key: string, value: unknown): string {
  const text = TEXTS.find((name) => place.startsWith(`${name} `));
  const inside = text ? INSIDE[place.slice(text.length + 1)]?.[key] : INSIDE[place]?.[key] ?? INSIDE[place]?.["*"];
  if (!inside) return "";
  if (inside !== "part" && !TEXTS.includes(inside)) return text ? `${text} ${inside}` : inside;
  const type = isObject(value) ? value.type : undefined;
  return `${inside === "part" ? text : inside} ${type === "text" || type === "mathInline" ? "run" : type === "listItem" ? "item" : "block"}`;
}

interface Rewrite {
  /** What holds the field, and its `type` when not every kind has it. */
  in: string | readonly string[];
  of?: readonly string[];
  key: string;
  /** Whether the material still says the same. `owner` held the field, and `after` is what reading made of it. */
  same(before: unknown, after: unknown, owner: Json): boolean;
}

const isEmpty = (value: unknown) => Array.isArray(value) ? !value.length : isObject(value) && !Object.keys(value).length;
const isText = (value: unknown) => typeof value === "string";
const isNumber = (value: unknown) => typeof value === "number";
const isOneOf = (...values: readonly unknown[]) => (value: unknown) => values.includes(value);
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
/** The same value in the form it is kept in now. */
const keptAs = (normalize: (value: unknown) => unknown) => (before: unknown, after: unknown) => after !== undefined && after === normalize(before);
/** Pages after the first are listed when they differ from the rest, so only one of the two lists is ever in use. */
const pagesInUse = (region: Json) => region.showOnLaterPages === false ? "shownPages" : "hiddenPages";
const pageList = (key: string): Rewrite => ({
  in: "region", key, same: (before, after, region) => pagesInUse(region) !== key
    || sameValue(list(after), [...new Set(list(before) as number[])].filter((page) => page > 1).sort((a, b) => a - b)),
});

/** Every field that reading leaves out or rewrites on purpose. */
export const REWRITES: readonly Rewrite[] = [
  // Sizes are kept in pt. The sizes themselves are converted wherever they are (`lostFields`).
  { in: "units", key: "fontSize", same: (before) => before === "px" },

  // Abolished in 2026-09: pages break without them.
  { in: ["body pagination", "running pagination"], key: "keepTogether", same: (before) => typeof before === "boolean" },
  { in: ["body pagination", "running pagination", "body page break"], key: "keepWithNext", same: (before) => typeof before === "boolean" },
  // Until 2026-08-01 `pagination` was `pageBreak`, and its fields had other names. No app has read it since, so its
  // breaks have had no effect since either. Inside `pagination` no app wrote these names.
  { in: "body page break", key: "avoidInside", same: (before) => typeof before === "boolean" },
  { in: "body page break", key: "breakBefore", same: isOneOf("auto", "always") },
  { in: "body page break", key: "breakAfter", same: isOneOf("auto", "always") },
  // Of the format before 2.0, in 2026-05.
  { in: "body block", of: ["problem"], key: "kind", same: isOneOf("practice", "example", "checkpoint") },
  { in: "body block", of: ["problem"], key: "difficulty", same: isOneOf(1, 2, 3, 4, 5) },
  { in: "body block", of: ["problem"], key: "points", same: isNumber },
  // One value became a format and a switch.
  { in: "body numbering", key: "format", same: (before, after) => before === "fullwidthSingleDigit" && after === "fullwidth" },
  { in: "body numbering", key: "fullwidthSingleDigit", same: (_, after, numbering) => numbering.format === "fullwidthSingleDigit" && after === true },
  // Whole px up to a limit, and none is not written down.
  {
    in: ["body block", "body item", "running block", "running item", "figure block", "figure item"], key: "spaceAfterPx",
    same: (before, after) => isNumber(before) && after === normalizeBlockSpaceAfterPx(before),
  },
  { in: ["body block", "running block"], of: ["section", "heading", "paragraph"], key: "lineHeight", same: keptAs(normalizeLineHeight) },
  { in: ["body block", "running block"], of: ["list"], key: "indentEm", same: keptAs(normalizeListIndentEm) },

  // The text of a header or footer is written out anew, without what says nothing there.
  { in: "running run", key: "marks", same: (before, after) => Array.isArray(before) && sameValue(list(after), [...new Set(before)]) },
  { in: "running run", key: "boxedRoundness", same: keptAs(normalizeBoxedRoundness) },
  { in: "running run", of: ["mathInline"], key: "boxedPaddingY", same: (before, _, run) => isNumber(before) && !list(run.marks).includes("boxed") },
  { in: "running item", key: "continuations", same: isEmpty },
  { in: "running item", key: "nested", same: isEmpty },
  {
    in: "running block", of: ["list"], key: "markerStyle",
    same: (before, _, block) => block.listType === "bullet" && normalizeOrderedListMarkerStyle(before) === before,
  },

  // The defaults of a page, a header and a footer are not written down.
  { in: "page", key: "pageNumberStart", same: (before) => before === 1 },
  { in: "region", key: "showOnLaterPages", same: (before) => before === true },
  pageList("hiddenPages"),
  pageList("shownPages"),
  // Page 1 in the list in use stands for this.
  { in: "region", key: "showOnFirstPage", same: (_, after, region) => list(region[pagesInUse(region)]).includes(1) && after === (region.showOnLaterPages === false) },
  // Both lines of a double rule have to show.
  { in: "column rule", key: "widthPx", same: (_, after, rule) => after !== undefined && after === normalizeColumnRule(rule)?.widthPx },

  // Abolished in 2026-08: a drawing of the figures, kept beside them or instead of them, and then its date.
  { in: "overlay", key: "previewSvg", same: isText },
  { in: "overlay", key: "updatedAt", same: (before, _, overlay) => isText(before) && overlay.overlaySnapshot === undefined },
  { in: "figures", key: "extensions", same: isEmpty },
  // Notes of a figure or an image have moved (`figuresAsWritten`), unless there were none.
  { in: ["shape", "image"], key: "meta", same: isEmpty },
  { in: "image props", key: "src", same: keptAs(normalizeOverlayAssetSource) },
];

/** Left out when they hold nothing, so what they held decides. */
const LEFT_OUT_WHEN_EMPTY: readonly string[] = ["body pagination", "running pagination", "body page break", "overlay"];

/**
 * Reading figures takes two steps: each is read by itself, and then groups and the frames of old graphs are put in
 * the form they have now. The second step knows every field it touches, so the first is what to compare with.
 */
function figuresAsWritten(overlay: unknown, read: unknown): unknown {
  if (!isObject(overlay) || overlay.overlaySnapshot === undefined || !isObject(read)) return read;
  const { assets, shapes, ...figures } = prepareOverlaySnapshotForValidation(overlay.overlaySnapshot) as OverlaySnapshot;
  const notes = figures.extensions?.["sigma.legacy.metadata"] as Record<"assets" | "shapes", Json | undefined> | undefined;
  const remaining = list((read.overlaySnapshot as unknown as OverlaySnapshot).shapes).map((shape) => (shape as Json).id);
  return {
    ...read,
    overlaySnapshot: {
      ...figures,
      // A group of one figure or none is taken apart. Any other figure that is gone is lost.
      shapes: shapes.map((shape) => {
        const index = remaining.indexOf(shape.id);
        if (index < 0 && shape.type !== "group") return undefined;
        if (index >= 0) remaining.splice(index, 1);
        return { ...shape, meta: notes?.shapes?.[shape.id] };
      }),
      assets: Object.fromEntries(Object.entries(assets).map(([id, image]) => [id, { ...image, meta: notes?.assets?.[id] }])),
    },
  };
}

/**
 * Reading sorts what is set for single pages, and keeps the last when a page is there twice. The ones that lost have
 * no effect, but are a part of the material, so each is compared with what it is read as by itself.
 */
function pagesAsWritten(settings: unknown, read: readonly { page: number }[] | undefined, readAlone: (setting: unknown) => unknown): unknown {
  if (!Array.isArray(settings)) return read;
  const pages = settings.map((setting: unknown) => isObject(setting) ? setting.page : undefined);
  return settings.map((setting, index) => pages.includes(pages[index], index + 1) ? readAlone(setting) : read?.find(({ page }) => page === pages[index]));
}

/**
 * A paper sets the size, an enabled header makes room for itself, and a whiteboard has neither header nor columns.
 * These settings lose to others, so compare with what they are read as on a page of any size.
 */
function pageAsWritten(page: unknown, read: SigmaDocument["pageLayout"]): unknown {
  if (!isObject(page) || !read) return read;
  const readPage = (settings: Json) => normalizePageLayout({ ...settings, preset: "custom" } as Parameters<typeof normalizePageLayout>[0]);
  const written = readPage({ ...page, overlay: undefined });
  const kept = isWhiteboardPageLayout(read) ? { ...written, ...read, flow: written.flow } : read;
  const region = (key: "footer" | "header") => {
    const source = isObject(page[key]) ? page[key] : {};
    return {
      ...kept[key], overlay: figuresAsWritten(source.overlay, kept[key]?.overlay),
      pageContents: pagesAsWritten(source.pageContents, kept[key]?.pageContents, (setting) => readPage({ header: { pageContents: [setting] } }).header?.pageContents?.[0]),
    };
  };
  const pageColumnRules = pagesAsWritten(isObject(page.flow) ? page.flow.pageColumnRules : undefined, kept.flow.pageColumnRules,
    (setting) => readPage({ flow: { pageColumnRules: [setting] } }).flow.pageColumnRules?.[0]);
  return {
    ...kept, pageSize: written.pageSize, marginsMm: written.marginsMm, flow: { ...kept.flow, pageColumnRules },
    overlay: figuresAsWritten(page.overlay, read.overlay), header: region("header"), footer: region("footer"),
  };
}

/** Short-lived in 2026-06, chapters are read as one body: its blocks, back where they came from. */
function chaptersAsWritten(source: Json, document: SigmaDocument): unknown {
  if (Array.isArray(source.content) || !Array.isArray(source.chapters)) return undefined;
  let next = 0;
  return source.chapters.map((chapter: unknown) => isObject(chapter) && Array.isArray(chapter.content)
    ? { id: chapter.id, content: chapter.content.map(() => document.content[next++]) } : undefined);
}

/** The fields of `source` that `document`, read from it, no longer holds: `content[0].children[2].color`. */
export function lostFields(source: unknown, document: SigmaDocument): string[] {
  if (!isObject(source)) return [];
  const lost: string[] = [];
  const units = isObject(source.metadata) && isObject(source.metadata.styleUnits) ? source.metadata.styleUnits.fontSize : undefined;
  const isConverted = (key: string, before: unknown, after: unknown) =>
    key === "fontSize" && units !== FONT_SIZE_UNIT_PT && typeof before === "number" && after === pxToPt(before);

  const visit = (before: unknown, after: unknown, placeOf: (value: unknown) => string, path: string): void => {
    if (before === after || before === undefined) return;
    const place = placeOf(before);
    if (Array.isArray(before) && Array.isArray(after)) {
      before.forEach((item, index) => visit(item, after[index], placeOf, `${path}[${index}]`));
    } else if (isObject(before) && (isObject(after) || (after === undefined && LEFT_OUT_WHEN_EMPTY.includes(place)))) {
      for (const [key, value] of Object.entries(before)) {
        const read = isObject(after) && Object.hasOwn(after, key) ? after[key] : undefined;
        const isRewritten = REWRITES.some((field) => field.key === key && [field.in].flat().includes(place)
          && (!field.of || field.of.includes(String(before.type))) && field.same(value, read, before));
        if (!isRewritten && !isConverted(key, value, read)) {
          visit(value, read, (inside) => placeInside(place, key, inside), path ? `${path}.${key}` : key);
        }
      }
    } else {
      lost.push(path);
    }
  };
  visit(source, {
    ...document,
    // iPad 1.0 (12) までの用紙を含むノートは、版だけが読み込みで上がる。他の差は通常どおり検査する。
    version: (source.version === "2.0" || source.version === "2.1") && document.version === "2.2"
      && requiredSigmaDocVersion({ ...document, version: source.version }) === "2.2" ? source.version : document.version,
    chapters: chaptersAsWritten(source, document), pageLayout: pageAsWritten(source.pageLayout, document.pageLayout),
  }, () => "document", "");
  return lost;
}

/** What to try first, whatever else the caller offers. */
const USE_NEWER_CLI = "新しい版の sigma.cjs に替えると、その項目を残して書き込めることがあります。替えて、同じ引数で実行し直してください。";
const CHECK_FIELDS = "すでに最新か、自分で書いた JSON なら、error.details.problems の項目の名前と値を確かめてください。";

/**
 * Stops before writing `document` when reading it from `source` left something out, and names all of it: the user
 * decides by this list what may go. There is no way around this for what others share. A caller that has one, for a
 * file of the user's own, says so in `otherwise`.
 */
export function assertNothingLost(source: unknown, document: SigmaDocument, otherwise = CHECK_FIELDS): void {
  const problems = lostFields(source, document);
  if (!problems.length) return;
  throw new AgentCliError("DOCUMENT_UNSUPPORTED",
    `教材に、この CLI が扱えない項目が${problems.length}件あります（${problems.slice(0, 3).join("、")}${problems.length > 3 ? " ほか" : ""}）。このまま書き込むとその項目が失われるので、書き込みの前に止めました。CLI が古い可能性があります。`,
    USE_NEWER_CLI + otherwise, { problems, problemCount: problems.length });
}
