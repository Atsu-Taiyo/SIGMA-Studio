import { z } from "zod";
import {
  DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, PROBLEM_AREA_ORDER, TEX_BODY_FONT_FAMILY,
  getTableCellFormulaSource, resolveDocumentFontFamily, type InlineNode, type OverlayShape,
  type SigmaBlock, type SigmaDocument,
} from "@/features/document";
import { boxFrameAppliesFontFamily, resolveBoxFrame } from "@/lib/box-blocks";
import { shouldShowProblemNumber } from "@/lib/problem-numbering";
import { AgentCliError } from "./agent-client";

const roles = ["body", "heading", "number", "figure", "table"] as const;
type Role = typeof roles[number];
const presets = ["juku-print", "tex-print", "textbook"] as const;
/**
 * `textbook` is the design guide's page (`i18n/dictionaries/ja/material-design.ts`): one text face everywhere but the
 * headings, and the guide's sizes (pt) where the material names none. The other presets set faces only.
 */
export const TEXTBOOK_SIZES = { body: 10.5, title: 18, heading: 12, running: 9 } as const;
/** What `insert_table` stores for a table given no size. */
const UNSET_TABLE_SIZE = 15;
const options = z.object({
  roles: z.array(z.enum(roles)).nonempty().optional(),
  replace: z.enum(["keep", "bundled"]).default("keep"),
}).strict();

function settings(preset: string, input?: string) {
  try {
    const name = z.enum(presets).parse(preset);
    const parsed = options.parse(JSON.parse(input ?? "{}"));
    return { preset: name, roles: new Set<Role>(parsed.roles ?? roles), replace: parsed.replace };
  } catch {
    throw new AgentCliError("INVALID_INPUT", "書体プリセットまたは対象の指定が正しくありません。",
      'textbook / juku-print / tex-print を選んでください。--input は例として \'{\"roles\":[\"body\",\"heading\",\"number\",\"figure\",\"table\"],\"replace\":\"keep\"}\'、replace は keep / bundled です。');
  }
}

const bundled = new Set([DEFAULT_BODY_FONT_FAMILY, DEFAULT_SERIF_BODY_FONT_FAMILY, TEX_BODY_FONT_FAMILY]);

// A graph's own labels can be anchored to it without being children of its group.
function protectedShapes(shapes: OverlayShape[]) {
  const blocked = new Set<string>();
  const dependents = new Map<string, string[]>();
  for (const shape of shapes) {
    if (shape.hidden || shape.locked) blocked.add(shape.id);
    for (const owner of [shape.parentId, shape.anchor?.type === "shape" ? shape.anchor.shapeId : undefined]) {
      if (!owner) continue;
      const ids = dependents.get(owner) ?? [];
      ids.push(shape.id);
      dependents.set(owner, ids);
    }
  }
  // A Set visits additions, including nested groups, once even for a cyclic reference.
  for (const id of blocked) for (const child of dependents.get(id) ?? []) blocked.add(child);
  return blocked;
}

/**
 * Only write a family on an existing text run or a visible problem number. Changing
 * a whole container would also style formulas, code and future edits in that container.
 * An inherited choice is just as intentional as one made directly on a run.
 */
export function planTypography(original: SigmaDocument, name: string, input?: string) {
  const config = settings(name, input);
  const document = structuredClone(original);
  const role = (fontFamily = DEFAULT_BODY_FONT_FAMILY) => ({
    fontFamily, changed: 0, matching: 0, preserved: 0, firstPreserved: null as null | { id: string; fontFamily: string },
  });
  const targets = {
    body: role(config.preset === "juku-print" ? DEFAULT_SERIF_BODY_FONT_FAMILY : TEX_BODY_FONT_FAMILY),
    heading: role(), number: role(),
    figure: role(config.preset === "textbook" ? TEX_BODY_FONT_FAMILY : undefined),
    table: role(config.preset === "textbook" ? TEX_BODY_FONT_FAMILY : undefined),
  };
  const sized = config.preset === "textbook";
  let sizedRuns = 0;
  const changedIds = new Set<string>();
  let mathRuns = 0;
  let skippedShapes = 0;
  let formulaCells = 0;

  function choose(key: Role, id: string, family?: string) {
    if (!config.roles.has(key)) return;
    const stats = targets[key];
    const current = resolveDocumentFontFamily(family);
    if (current === stats.fontFamily) {
      stats.matching++;
    } else if (current && (config.replace === "keep" || !bundled.has(current))) {
      stats.preserved++;
      stats.firstPreserved ??= { id, fontFamily: current };
    } else {
      stats.changed++;
      changedIds.add(id);
      return stats.fontFamily;
    }
  }

  function runs(key: Role, id: string, children?: InlineNode[], inherited?: string, size?: number) {
    for (const run of children ?? []) {
      if (sized && size && config.roles.has(key) && run.fontSize === undefined && (run.type === "mathInline" || run.text)) {
        run.fontSize = size;
        sizedRuns++;
        changedIds.add(id);
      }
      if (run.type === "mathInline") {
        mathRuns++;
      } else if (run.text.trim()) {
        const family = choose(key, id, run.fontFamily ?? inherited);
        if (family) run.fontFamily = family;
      }
    }
  }

  // The running head and foot are the only small text of the page.
  let bodySize: number = TEXTBOOK_SIZES.body;
  function visit(blocks: SigmaBlock[], inherited?: string, figureId?: string) {
    for (const block of blocks) {
      const id = figureId ?? block.id;
      switch (block.type) {
        case "paragraph":
        case "heading":
          runs(figureId ? "figure" : block.type === "heading" ? "heading" : "body", id, block.children, inherited,
            figureId ? undefined : block.type === "paragraph" || block.level > 2 ? bodySize : TEXTBOOK_SIZES[block.level === 1 ? "title" : "heading"]);
          break;
        case "list":
          for (const item of block.items) {
            runs(figureId ? "figure" : "body", figureId ?? item.id, item.children, inherited, figureId ? undefined : bodySize);
            visit(item.continuations ?? [], inherited, figureId);
            visit(item.nested ?? [], inherited, figureId);
          }
          break;
        case "layoutSection":
          visit(block.children, inherited);
          break;
        case "quote":
          visit(block.blocks, inherited, figureId);
          break;
        case "boxBlock": {
          const frame = resolveBoxFrame(block);
          const styled = boxFrameAppliesFontFamily(block.styleId, frame);
          const titleFamily = styled ? frame.titleFontFamily ?? inherited : inherited;
          runs("heading", id, block.title, titleFamily, bodySize);
          runs("heading", id, block.subtitle, titleFamily, bodySize);
          visit(block.blocks, styled ? frame.bodyFontFamily ?? inherited : inherited);
          break;
        }
        case "problem": {
          const body = block.fontFamily ?? inherited;
          if (shouldShowProblemNumber(block)) {
            const family = choose("number", id, block.numbering?.fontFamily ?? body);
            if (family) block.numbering = { ...block.numbering, fontFamily: family };
          }
          for (const area of PROBLEM_AREA_ORDER) visit(block[area], body);
          break;
        }
      }
    }
  }

  visit(document.content);
  if (sized) {
    bodySize = TEXTBOOK_SIZES.running;
    for (const region of [document.pageLayout?.header, document.pageLayout?.footer]) visit(region?.blocks ?? []);
  }
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const blocked = protectedShapes(shapes);
  for (const shape of shapes) {
    if (shape.type !== "text" && shape.type !== "callout" && shape.type !== "tableShape") continue;
    if (blocked.has(shape.id)) {
      skippedShapes++;
    } else if (shape.type === "tableShape") {
      const table = shape.props.table;
      const cellSize = table.defaultCellStyle.fontSize;
      if (sized && config.roles.has("table") && (cellSize === undefined || cellSize === UNSET_TABLE_SIZE)) {
        table.defaultCellStyle.fontSize = TEXTBOOK_SIZES.body;
        sizedRuns++;
        changedIds.add(shape.id);
      }
      for (const cell of table.cells) {
        if (getTableCellFormulaSource(cell) !== null) {
          formulaCells++;
          continue;
        }
        const family = cell.style?.fontFamily ?? table.defaultCellStyle.fontFamily;
        for (const part of cell.content) {
          runs("table", shape.id, part.type === "paragraph" ? part.children : part.label, family);
        }
      }
    } else {
      visit(shape.props.blocks, undefined, shape.id);
    }
  }
  const typography = {
    preset: config.preset, replace: config.replace, roles: [...config.roles], targets,
    math: { mode: "preserve", runs: mathRuns }, ...(sized ? { sizedRuns } : {}), skippedShapes, formulaCells, changedIds: [...changedIds],
  };
  return { document, typography };
}
