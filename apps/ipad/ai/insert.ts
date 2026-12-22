import { z } from "zod";
import type { OverlayShape, SigmaBlock, SigmaDocument } from "@/features/document";
import { createSigmaWebMcpTools, type SigmaWebMcpProposal } from "@/lib/webmcp-tools";
import {
  GraphContentToolInputSchema, ShapeToolInputSchema, TableToolInputSchema, validateGraphToolArgs, validateTableToolArgs,
} from "../../desktop/mcp/sigma-doc-mcp-insert-schemas";

/**
 * Parts that SIGMA AI may add to the note: text and math, a shape, a table or a graph, each an editable part of the
 * note. The answer calls these tools; the page runs them here, on a copy of the note, with the desktop's own
 * input schemas and checks (`sigma-doc-mcp-insert-schemas.ts`) and its own builders (the draft tools, through the
 * browser's WebMCP tools). Nothing is added until the person has seen the part and pressed the button, and only
 * the new parts are added then: nothing on the paper is changed or taken away (`sigma-notebook-insert`).
 */
export const INSERT_TOOLS = ["insert_content", "insert_shape", "insert_table", "insert_graph"] as const;
export type InsertTool = typeof INSERT_TOOLS[number];

export interface ToolCall { id: string; name: string; arguments: string }
export interface ToolResult { id: string; text: string }
export interface ToolDefinition { type: "function"; function: { name: InsertTool; description: string; parameters: Record<string, unknown> } }

/** Where a part goes is decided on the paper, near the selection: the tools are not asked for it. */
const PLACE = ["area", "id", "x", "y", "placement", "stackLayer", "reserveSpace", "targetId"] as const;
const omit = (shape: Record<string, z.ZodType>) => Object.fromEntries(Object.entries(shape).filter(([key]) => !PLACE.includes(key as typeof PLACE[number])));

const ContentSchema = z.object({
  markdown: z.string().min(1).max(8000).describe("足す文章。数式はインラインを $...$、別行を $$...$$ で書きます。見出し・箇条書き・太字も使えます。"),
}).strict();
const SCHEMAS: Record<InsertTool, z.ZodObject> = {
  insert_content: ContentSchema,
  insert_shape: z.object(omit(ShapeToolInputSchema)),
  insert_table: z.object(omit(TableToolInputSchema)),
  insert_graph: z.object(omit(GraphContentToolInputSchema)),
};
const DESCRIPTIONS: Record<InsertTool, string> = {
  insert_content: "ノートの本文に、編集できる文章と数式を足します。手書きの式をきれいな数式にするときも使います。",
  insert_shape: "ノートに図形を1つ足します。三角形・円・四角形・線・矢印・折れ線・円弧・扇形・文字・吹き出し。三角形などの辺の長さや角度を合わせる図は、kind:\"polyline\" と closed:true で頂点を points に与えます (単位は px、1cm はおよそ 38px)。頂点名や長さは kind:\"text\" の図形を別に足します。",
  insert_table: "ノートに表を1つ足します。通常の表は kind:\"plain\" と cells、増減表は kind:\"variation\" と criticalPoints・intervalSigns・trends・criticalValues を使います。",
  insert_graph: "ノートに関数のグラフや座標平面を1つ足します。式は TeX ではなく評価用の式 (例 \"x^2-2*x\") で、curves[].expr に書きます。表示範囲は graphViewBox {xMin,xMax,yMin,yMax} (数を文字列で、例 \"-2\")。",
};

/** The tools as the model is told of them: OpenAI function definitions, from the same schemas the checks use. */
export function toolDefinitions(): ToolDefinition[] {
  return INSERT_TOOLS.map(name => ({ type: "function", function: { name, description: DESCRIPTIONS[name],
    parameters: z.toJSONSchema(SCHEMAS[name], { io: "input", unrepresentable: "any" }) as Record<string, unknown> } }));
}

/** What an answer made: the parts to add, and a picture of them as they will look on the paper. */
export interface Insertion {
  blocks: SigmaBlock[];
  shapes: OverlayShape[];
  assets: Record<string, unknown>;
  /** The text and math, in the words of the call, to show as the body shows them. */
  markdown: string[];
  /** What was read from the selection and used: the graph's formulas and ranges, the figure's lengths. */
  readings: string[];
}
export interface Built { insertion?: Insertion; results: ToolResult[] }

const IMPLEMENTATION: Record<InsertTool, string> = {
  insert_content: "insert_body_content", insert_shape: "insert_shape", insert_table: "insert_table", insert_graph: "insert_graph",
};
const SHOWN = "Shown to the person as a preview. It is added to the note only when they press the insert button.";

/** Runs the calls of an answer on a copy of `doc`, and keeps only what they add. */
export async function buildInsertion(doc: SigmaDocument, calls: readonly ToolCall[]): Promise<Built> {
  let proposal: SigmaWebMcpProposal | undefined;
  const tools = createSigmaWebMcpTools({
    getDocument: () => doc, getRevision: () => 0, getSelectedBlockId: () => null,
    proposeDocumentChange: next => { proposal = next; },
  }, { catalog: "implementation" });
  const first = doc.content[0]?.id, last = doc.content.at(-1)?.id;
  const results: ToolResult[] = [], readings: string[] = [], markdown: string[] = [];
  for (const call of calls) {
    const name = call.name as InsertTool;
    try {
      if (!INSERT_TOOLS.includes(name)) throw new Error(`Unknown tool: ${call.name}`);
      const parsed = SCHEMAS[name].safeParse(JSON.parse(call.arguments));
      if (!parsed.success) throw new Error(parsed.error.issues.slice(0, 4).map(issue => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
      const args = parsed.data as Record<string, unknown>;
      if (name === "insert_table") validateTableToolArgs(args, 0);
      if (name === "insert_graph") validateGraphToolArgs(args);
      const tool = tools.find(candidate => candidate.name === IMPLEMENTATION[name]);
      if (!tool) throw new Error(`Missing tool: ${IMPLEMENTATION[name]}`);
      const result = await tool.execute({ ...args, expectedRevision: 0, targetId: name === "insert_content" ? last : first }) as { ok?: boolean; message?: string; error?: string };
      if (result?.ok === false) throw new Error(result.error ?? result.message ?? "Not made.");
      readings.push(...readingsOf(name, args));
      if (name === "insert_content") markdown.push(String(args.markdown));
      results.push({ id: call.id, text: SHOWN });
    } catch (error) {
      results.push({ id: call.id, text: `Not made: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1000) });
    }
  }
  if (!proposal) return { results };
  const after = proposal.apply(doc).document;
  const blockIds = new Set(doc.content.map(block => block.id));
  const before = doc.pageLayout?.overlay?.overlaySnapshot;
  const shapeIds = new Set((before?.shapes ?? []).map(shape => shape.id));
  const snapshot = after.pageLayout?.overlay?.overlaySnapshot;
  const blocks = after.content.filter(block => !blockIds.has(block.id));
  const shapes = (snapshot?.shapes ?? []).filter(shape => !shapeIds.has(shape.id));
  const assets = Object.fromEntries(Object.entries(snapshot?.assets ?? {}).filter(([id]) => !(id in (before?.assets ?? {}))));
  if (!blocks.length && !shapes.length) return { results };
  return { results, insertion: { blocks, shapes, assets, markdown, readings } };
}

/** The numbers a part was made from, for the person to check against what they wrote. */
function readingsOf(name: InsertTool, args: Record<string, unknown>): string[] {
  if (name === "insert_graph") {
    const curves = Array.isArray(args.curves) ? args.curves as Record<string, unknown>[] : [];
    const box = args.graphViewBox as Record<string, unknown> | undefined;
    const formulas = curves.flatMap(curve => {
      if (typeof curve.expr !== "string") return [];
      const mode = curve.mode as string | undefined, domain = curve.domain as { min?: string; max?: string } | undefined;
      const formula = mode === "xOfY" ? `x = ${curve.expr}` : mode === "implicit" ? curve.expr
        : mode === "parametric" ? `(x, y) = (${curve.expr}, ${curve.yExpr})` : `y = ${curve.expr}`;
      const range = domain?.min !== undefined || domain?.max !== undefined ? ` (${domain.min ?? ""} ≦ ${mode === "parametric" ? "t" : "x"} ≦ ${domain.max ?? ""})` : "";
      return [formula + range];
    });
    const range = box && ["xMin", "xMax", "yMin", "yMax"].every(key => typeof box[key] === "string")
      ? [`${box.xMin} ≦ x ≦ ${box.xMax}, ${box.yMin} ≦ y ≦ ${box.yMax}`] : [];
    return [...formulas, ...range];
  }
  if (name === "insert_shape" && typeof args.label === "string") return [args.label];
  return [];
}
