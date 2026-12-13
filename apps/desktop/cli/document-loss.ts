import { isObject } from "@/features/collaboration/model/value";
import type { SigmaDocument } from "@/features/document";
import { AgentCliError } from "./agent-client";

/**
 * Reading a material drops what the schema of this CLI does not know, without saying so. That is right for
 * showing it, and loses the field for good once the CLI writes what it read. So every write that starts
 * from a file or from JSON handed in compares the two first.
 */

type Path = readonly (string | number)[];

/** What tells an item of a list from its neighbours: reading may reorder figures and pages, and drop repeated ones. */
function identity(item: unknown): unknown {
  if (isObject(item)) return item.id ?? item.page;
  return Array.isArray(item) ? undefined : item;
}

function counterpart(items: readonly unknown[], item: unknown, index: number): unknown {
  const id = identity(item);
  return id === undefined || identity(items[index]) === id ? items[index] : items.find((other) => identity(other) === id);
}

/** What reading rewrites or leaves out although the CLI knows it, and the material says the same without it. */
function isSameWithout(before: unknown, after: unknown, path: Path): boolean {
  const [parent, key] = path.slice(-2);
  // A group of one figure or none is taken apart.
  if (parent === "shapes" && after === undefined) return isObject(before) && before.type === "group";
  switch (key) {
    // Abolished in 2026-09: pages break without them.
    case "keepTogether": case "keepWithNext": return parent === "pagination";
    // The values that stand for "not set".
    case "spaceAfterPx": return typeof before === "number" && before < 0.5;
    case "pageNumberStart": return before === 1;
    case "showOnLaterPages": return before === true;
    case "marks": case "continuations": case "nested": case "pageContents": return Array.isArray(before) && before.length === 0;
    // The lists are sorted, only the one in use is kept, and page 1 in it becomes `showOnFirstPage`.
    case "hiddenPages": case "shownPages": return true;
    case "showOnFirstPage": return typeof after === "boolean";
    // The same value written another way.
    case "lineHeight": return typeof after === "string" && Number(before) === Number(after);
    case "src": return typeof before === "string" && before.trim() === after;
    case "format": return before === "fullwidthSingleDigit" && after === "fullwidth";
    case "fontSize": return parent === "styleUnits" && before === "px";
    // Moved: notes of a figure or an image to `extensions`, the old group marks to a group's `parentId`.
    case "meta": return path.at(-4) === "overlaySnapshot";
    case "groupId": case "parentId": return path.at(-3) === "shapes";
    default: return false;
  }
}

/** The fields of `source` that `document`, read from it, no longer holds: `content[0].children[2].color`. */
export function lostFields(source: Readonly<Record<string, unknown>>, document: SigmaDocument): string[] {
  const lost: string[] = [];
  const visit = (before: unknown, after: unknown, path: Path): void => {
    if (before === after || isSameWithout(before, after, path)) return;
    // Another number is the same one converted or rounded: px to pt, margins that make room for a header.
    if (typeof before === "number" && typeof after === "number") return;
    if (Array.isArray(before) && Array.isArray(after)) {
      before.forEach((item, index) => visit(item, counterpart(after, item, index), [...path, index]));
    } else if (isObject(before) && (isObject(after) || ["pagination", "overlay"].includes(String(path.at(-1))))) {
      // These two are left out when they hold nothing, so what they held decides.
      for (const [key, value] of Object.entries(before)) {
        visit(value, isObject(after) && Object.hasOwn(after, key) ? after[key] : undefined, [...path, key]);
      }
    } else {
      lost.push(path.reduce<string>((text, part) => typeof part === "number" ? `${text}[${part}]` : text ? `${text}.${part}` : part, ""));
    }
  };
  if (Array.isArray(source.chapters) && !Array.isArray(source.content)) {
    // The short-lived chapters are read as one body. Put its blocks back where they came from.
    let next = 0;
    const chapters = source.chapters.map((chapter: unknown) => isObject(chapter) && Array.isArray(chapter.content)
      ? { id: chapter.id, content: chapter.content.map(() => document.content[next++]) } : undefined);
    visit(source, { ...document, chapters }, []);
  } else {
    visit(source, document, []);
  }
  return lost;
}

/** Stops before writing `document` when reading it from `source` left something out. */
export function assertNothingLost(source: unknown, document: SigmaDocument): void {
  const problems = isObject(source) ? lostFields(source, document) : [];
  if (!problems.length) return;
  throw new AgentCliError("DOCUMENT_UNSUPPORTED",
    "教材に、この CLI が扱えない項目があります。このまま書き込むとその項目が失われるので、書き込みの前に止めました。CLI が古い可能性があります。",
    "新しい sigma.cjs に替えて、同じ引数で実行し直してください。すでに最新か、自分で書いた JSON なら、error.details.problems の項目の名前と値を確かめてください。",
    { problems: problems.slice(0, 10), problemCount: problems.length });
}
