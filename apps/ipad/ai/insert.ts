import { z } from "zod";
import { overlayTextSizeToPx, type OverlayShape, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { graphExpressionToTex } from "@/features/rendering/core";
import { measureTexBoxEm } from "@/features/rendering/adapters";
import { evaluateExpression } from "@/lib/graph2d";
import { DEFAULT_MATH_RENDER_ENVIRONMENT } from "@/lib/math-environment";
import { createSigmaWebMcpTools, type SigmaWebMcpProposal } from "@/lib/webmcp-tools";
import { FIGURE_NOTE_KEYS, FigureNotesSchema, placeLabel, planNotes, type Box, type FigureNotes, type NotePart, type Pt } from "./figure-notes";
import { keyPoints } from "./graph-points";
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
  insert_shape: z.object({ ...omit(ShapeToolInputSchema), ...FigureNotesSchema }),
  insert_table: z.object(omit(TableToolInputSchema)),
  insert_graph: z.object(omit(GraphContentToolInputSchema)),
};
const DESCRIPTIONS: Record<InsertTool, string> = {
  insert_content: "ノートに、編集できる文章と数式をテキストボックスで足します (本文は変えません)。手書きの式をきれいな数式にするときも使います。",
  insert_shape: "ノートに図形を1つ足します。三角形・円・四角形・線・矢印・折れ線・円弧・扇形・文字・吹き出し。三角形などの辺の長さや角度を合わせる図は、kind:\"polyline\" と closed:true で頂点を points に与えます (単位は px、1cm はおよそ 38px)。問題に書かれた頂点の名前・辺の長さ・角は vertexLabels・sideLabels・angleLabels で、円・扇形の中心の名前・半径・中心角は centerLabel・radiusLabel・angleLabel で同じ呼び出しに渡します。線に重ならない位置に、それぞれ編集できる文字・直角の印・角の弧として足されます。",
  insert_table: "ノートに表を1つ足します。通常の表は kind:\"plain\" と cells、増減表は kind:\"variation\" と criticalPoints・intervalSigns・trends・criticalValues を使います。",
  insert_graph: "ノートに関数のグラフや座標平面を1つ足します。式は TeX ではなく評価用の式 (例 \"x^2-2*x\") で、curves[].expr に書きます。表示範囲は graphViewBox {xMin,xMax,yMin,yMax} (数を文字列で、例 \"-2\")。原点 O と、値がちょうど決まる切片・頂点は、points を渡さなければ自動で足されます。",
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
  /** What was read from the selection and used, as TeX: the graph's formula and range, the figure's lengths. */
  readings: string[];
  /** The values written on the figures (names, lengths, angles, the graph's O and points), as TeX. */
  shown: string[];
}
export interface Built { insertion?: Insertion; results: ToolResult[] }

const IMPLEMENTATION: Record<InsertTool, string> = {
  insert_content: "insert_body_content", insert_shape: "insert_shape", insert_table: "insert_table", insert_graph: "insert_graph",
};
const SHOWN = "Shown to the person as a preview. It is added to the note only when they press the insert button.";
const LABEL_SIZE = "m" as const;

/** Runs the calls of an answer on a copy of `doc`, and keeps only what they add. */
export async function buildInsertion(doc: SigmaDocument, calls: readonly ToolCall[]): Promise<Built> {
  let proposal: SigmaWebMcpProposal | undefined;
  const tools = createSigmaWebMcpTools({
    getDocument: () => doc, getRevision: () => 0, getSelectedBlockId: () => null,
    proposeDocumentChange: next => { proposal = next; },
  }, { catalog: "implementation" });
  const first = doc.content[0]?.id, last = doc.content.at(-1)?.id;
  const results: ToolResult[] = [], readings: string[] = [], markdown: string[] = [], shown: string[] = [];
  const shapesNow = () => (proposal ? proposal.apply(doc).document : doc).pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const run = async (name: InsertTool, args: Record<string, unknown>) => {
    const tool = tools.find(candidate => candidate.name === IMPLEMENTATION[name]);
    if (!tool) throw new Error(`Missing tool: ${IMPLEMENTATION[name]}`);
    const before = new Set(shapesNow().map(shape => shape.id));
    const result = await tool.execute({ ...args, expectedRevision: 0, targetId: name === "insert_content" ? last : first }) as { ok?: boolean; message?: string; error?: string };
    if (result?.ok === false) throw new Error(result.error ?? result.message ?? "Not made.");
    return shapesNow().filter(shape => !before.has(shape.id));
  };
  /** Labels to put once their size is known, the lines they must not cross, and arcs to put by their centre. */
  const labels: { id: string; candidates: (size: { w: number; h: number }) => Pt[] }[] = [];
  const arcs = new Map<string, Pt>();
  const lines: [Pt, Pt][] = [];
  for (const call of calls) {
    const name = call.name as InsertTool;
    try {
      if (!INSERT_TOOLS.includes(name)) throw new Error(`Unknown tool: ${call.name}`);
      const parsed = SCHEMAS[name].safeParse(JSON.parse(call.arguments));
      if (!parsed.success) throw new Error(parsed.error.issues.slice(0, 4).map(issue => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "));
      let args = parsed.data as Record<string, unknown>;
      if (name === "insert_table") validateTableToolArgs(args, 0);
      if (name === "insert_graph") { validateGraphToolArgs(args); args = withKeyPoints(args, shown); }
      const notes: FigureNotes = {};
      if (name === "insert_shape") for (const key of FIGURE_NOTE_KEYS) if (key in args) {
        (notes as Record<string, unknown>)[key] = args[key];
        args = Object.fromEntries(Object.entries(args).filter(([k]) => k !== key));
      }
      const made = await run(name, args);
      readings.push(...readingsOf(name, args));
      if (name === "insert_content") markdown.push(String(args.markdown));
      if (name === "insert_shape" && Object.keys(notes).length && made[0]) {
        const plan = planNotes(made[0], notes);
        readings.push(...plan.readings);
        shown.push(...plan.shown);
        lines.push(...plan.segments);
        for (const part of plan.parts) await makeNote(part);
      }
      results.push({ id: call.id, text: SHOWN });
    } catch (error) {
      results.push({ id: call.id, text: `Not made: ${error instanceof Error ? error.message : String(error)}`.slice(0, 1000) });
    }
  }
  async function makeNote(part: NotePart) {
    if (part.kind === "lines") {
      await run("insert_shape", { kind: "polyline", points: part.points, ...(part.closed && { closed: true }), ...(part.fill && { fill: "solid", fillColor: "black" }), size: "s" });
    } else if (part.kind === "arc") {
      const [arc] = await run("insert_shape", { kind: "arc", r: part.r, startAngleDeg: part.start * 180 / Math.PI, endAngleDeg: part.end * 180 / Math.PI, size: "s" });
      if (arc) arcs.set(arc.id, { x: part.c.x - part.r, y: part.c.y - part.r });
    } else {
      const width = Math.ceil(measureTexBoxEm(part.tex, DEFAULT_MATH_RENDER_ENVIRONMENT).widthEm * overlayTextSizeToPx(LABEL_SIZE)) + 6;
      const [label] = await run("insert_shape", { kind: "text", tex: part.tex, w: width, size: LABEL_SIZE });
      if (label) labels.push({ id: label.id, candidates: part.candidates });
    }
  }
  if (!proposal) return { results };
  const after = proposal.apply(doc).document;
  const blockIds = new Set(doc.content.map(block => block.id));
  const before = doc.pageLayout?.overlay?.overlaySnapshot;
  const shapeIds = new Set((before?.shapes ?? []).map(shape => shape.id));
  const snapshot = after.pageLayout?.overlay?.overlaySnapshot;
  const blocks = after.content.filter(block => !blockIds.has(block.id));
  const placed: Box[] = [];
  const at = new Map<string, Pt>(arcs);
  for (const label of labels) {
    const shape = snapshot?.shapes.find(candidate => candidate.id === label.id);
    const props = shape?.props as { w?: number; h?: number } | undefined;
    if (!props?.w || !props.h) continue;
    const size = { w: props.w, h: props.h };
    const box = placeLabel(size, label.candidates(size), lines, placed);
    placed.push(box);
    at.set(label.id, { x: box.x, y: box.y });
  }
  const shapes = (snapshot?.shapes ?? []).filter(shape => !shapeIds.has(shape.id))
    .map(shape => at.has(shape.id) ? { ...shape, ...at.get(shape.id)! } : shape);
  const assets = Object.fromEntries(Object.entries(snapshot?.assets ?? {}).filter(([id]) => !(id in (before?.assets ?? {}))));
  if (!blocks.length && !shapes.length) return { results };
  return { results, insertion: { blocks, shapes, assets, markdown, readings, shown } };
}

const number = (value: unknown) => {
  if (typeof value !== "string") return Number.NaN;
  try { return evaluateExpression(value, 0); } catch { return Number.NaN; }
};

/**
 * A graph as a high-school graph is drawn: the origin named O, and the exact points where the curve meets the axes
 * or turns, written beside them (a top or bottom with dashed lines to the axes). Only when the answer gave no points
 * of its own, and for one curve y = f(x).
 */
function withKeyPoints(args: Record<string, unknown>, shown: string[]): Record<string, unknown> {
  const box = (args.graphViewBox ?? args.viewBox) as Record<string, unknown> | undefined;
  const view = { xMin: number(box?.xMin), xMax: number(box?.xMax), yMin: number(box?.yMin), yMax: number(box?.yMax) };
  if (!Object.values(view).every(Number.isFinite)) return args;
  const axes = { ...(args.axes as Record<string, unknown> | undefined) };
  const next: Record<string, unknown> = { ...args };
  // The axes run over the range that is shown: given only the range to show, the graph would keep its axes on
  // -5 ≦ x, y ≦ 5 and cut the curve there (x = 6 of -2 ≦ x ≦ 8, y = 8 of 2^x would not be seen).
  if (args.graphViewBox && !args.viewBox) next.viewBox = args.graphViewBox;
  if (view.xMin <= 0 && view.xMax >= 0 && view.yMin <= 0 && view.yMax >= 0 && axes.originLabel === undefined && args.kind !== "numberLine") {
    axes.originLabel = "O";
    next.axes = axes;
  }
  if (typeof axes.originLabel === "string" && axes.originLabel) shown.push(axes.originLabel);
  const curves = Array.isArray(args.curves) ? args.curves as Record<string, unknown>[] : [];
  if (Array.isArray(args.points) && args.points.length) {
    for (const point of args.points as { label?: string }[]) if (point.label) shown.push(point.label);
    return next;
  }
  if (curves.length !== 1 || curves[0].mode !== undefined || typeof curves[0].expr !== "string" || curves[0].domain) return next;
  const points = keyPoints(curves[0].expr, view);
  if (!points.length) return next;
  shown.push(...points.map(point => point.label));
  next.points = points.map((point, index) => ({
    id: `key_${index + 1}`, x: String(point.x), y: String(point.y), label: point.label, labelPlacement: point.placement,
    radius: 2.5, ...(point.extremum && { showXProjection: true, showYProjection: true }),
  }));
  return next;
}

/** A value of the graph's range as TeX: "2*pi" → 2\pi. */
const valueTex = (value: unknown) => typeof value === "string" ? graphExpressionToTex(value) : "";

/** The numbers a part was made from, as TeX, for the person to check against what they wrote. */
function readingsOf(name: InsertTool, args: Record<string, unknown>): string[] {
  if (name === "insert_graph") {
    const curves = Array.isArray(args.curves) ? args.curves as Record<string, unknown>[] : [];
    const box = args.graphViewBox as Record<string, unknown> | undefined;
    const formulas = curves.flatMap(curve => {
      if (typeof curve.expr !== "string") return [];
      const mode = curve.mode as string | undefined, domain = curve.domain as { min?: string; max?: string } | undefined;
      const expr = graphExpressionToTex(curve.expr);
      const formula = mode === "xOfY" ? `x=${expr}` : mode === "implicit" ? expr
        : mode === "parametric" ? `(x,\\,y)=\\left(${expr},\\,${graphExpressionToTex(String(curve.yExpr))}\\right)` : `y=${expr}`;
      const variable = mode === "parametric" ? "t" : mode === "xOfY" ? "y" : "x";
      const range = domain?.min !== undefined || domain?.max !== undefined
        ? `\\ \\left(${domain.min !== undefined ? `${valueTex(domain.min)}\\le ` : ""}${variable}${domain.max !== undefined ? `\\le ${valueTex(domain.max)}` : ""}\\right)` : "";
      return [formula + range];
    });
    const range = box && ["xMin", "xMax", "yMin", "yMax"].every(key => typeof box[key] === "string")
      ? [`${valueTex(box.xMin)}\\le x\\le ${valueTex(box.xMax)},\\ ${valueTex(box.yMin)}\\le y\\le ${valueTex(box.yMax)}`] : [];
    return [...formulas, ...range];
  }
  if (name === "insert_shape" && typeof args.label === "string") return [args.label];
  return [];
}
