import { createHash } from "node:crypto";
import { z } from "zod";
import type { OverlayGraphShape, OverlayShape, OverlaySnapshot, SigmaDocument } from "@/features/document";
import { resolveShapeAnchorPositions } from "@/features/drawing/anchor-position";
import { createSigmaDocAgentSession, executeSigmaDocAgentDraftTool } from "@/lib/ai/sigma-doc-agent-tools";
import { findBlock } from "@/lib/document-tree";
import { areStructurallyEqual, canonicalizeStructuralValue } from "@/lib/structural-equality";
import { AgentCliError } from "./agent-client";

const sourceKey = "sigma.histograms";
const help = 'local histogram <file.sigma> --revision <revision> --input \'{"targetId":"段落ID","mode":"density","bins":[{"lower":0,"upper":10,"frequency":4},{"lower":10,"upper":30,"frequency":8}]}\'。再編集は targetId の代わりに shapeId を指定します。';
const invalid = (message: string) => new AgentCliError("INVALID_INPUT", message, help);
const mode = z.enum(["frequency", "density"]);
const endpoint = z.number().min(-1e6).max(1e6);
const bin = z.object({ lower: endpoint, upper: endpoint, frequency: z.number().int().min(0).max(1e9) }).strict();
// A baseline, n upper edges and n+1 vertical edges stay within insert_graph's 16 curves.
const bins = z.array(bin).min(1).max(7);
const source = z.object({
  version: z.literal(1), shapeId: z.string().min(1), mode, bins, fingerprint: z.string().length(64),
}).strict();
const input = z.object({
  targetId: z.string().min(1).optional(), shapeId: z.string().min(1).optional(),
  mode, bins, w: z.number().min(200).max(1200).optional(), h: z.number().min(140).max(800).optional(),
}).strict();
type Histogram = Pick<z.infer<typeof source>, "bins" | "mode">;
type Source = z.infer<typeof source>;

export function histogramBars({ bins, mode }: Histogram) {
  return bins.map(({ lower, upper, frequency }, i) => {
    const width = upper - lower;
    if (width < 1e-6) throw invalid("階級の幅は 0.000001 以上にしてください。");
    if (i && lower !== bins[i - 1].upper) throw invalid("階級は昇順で重なりなく連続させます。空の区間は度数 0 で指定します。");
    if (mode === "frequency" && Math.abs(width - (bins[0].upper - bins[0].lower)) > 1e-10 * width) {
      throw invalid("階級幅が異なるときは度数密度（density）を指定してください。");
    }
    const height = mode === "density" ? frequency / width : frequency;
    return { lower, upper, frequency, width, height, area: width * height };
  });
}

function sources(snapshot: OverlaySnapshot | undefined): Source[] {
  const value = snapshot?.extensions?.[sourceKey];
  if (value === undefined) return [];
  const read = z.array(source).safeParse(value);
  if (!read.success || new Set(read.data.map(s => s.shapeId)).size !== read.data.length) {
    throw new AgentCliError("DOCUMENT_INVALID", "ヒストグラムの元データが不正です。", "local read --full で sigma.histograms を確認してください。");
  }
  return read.data;
}

// Bind the source to the native geometry and the actual label content, not to
// absolute coordinates. Moving the whole graph with local fit remains safe.
function fingerprint(data: Histogram, graph: OverlayGraphShape, shapes: OverlayShape[]): string {
  const byId = new Map(shapes.map(s => [s.id, s]));
  const labels = Object.fromEntries(Object.entries(graph.props.annotationTextShapeIdsByAnnotationId ?? {}).map(([key, id]) => {
    const shape = byId.get(id);
    return [key, shape?.type === "text" ? [shape.anchor, shape.props.blocks] : null];
  }));
  return createHash("sha256").update(JSON.stringify(canonicalizeStructuralValue({
    bins: data.bins, mode: data.mode, spec: graph.props.spec, labels,
  }))).digest("hex");
}

const stale = (id: string) => new AgentCliError("HISTOGRAM_OUT_OF_SYNC",
  "ヒストグラム " + id + " の図と元データが一致しません。",
  "local read <file.sigma> --full で図と sigma.histograms を確認し、図と元データが一致する版からやり直してください。階級の変更は update_graph ではなく local histogram を使います。");

export function hasHistograms(document: SigmaDocument): boolean {
  return document.pageLayout?.overlay?.overlaySnapshot?.extensions?.[sourceKey] !== undefined;
}

export function checkHistograms(document: SigmaDocument): void {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot) return;
  for (const item of sources(snapshot)) {
    const graph = snapshot.shapes.find(s => s.id === item.shapeId);
    if (graph?.type !== "graph2dShape" || fingerprint(item, graph, snapshot.shapes) !== item.fingerprint) throw stale(item.shapeId);
  }
}

/** Generic edits may move or remove a histogram, not leave a stale source on disk. */
export function reconcileHistograms(before: SigmaDocument, after: SigmaDocument): void {
  const original = sources(before.pageLayout?.overlay?.overlaySnapshot);
  if (!original.length) return;
  const snapshot = after.pageLayout?.overlay?.overlaySnapshot;
  if (!snapshot) return;
  const remaining = original.filter(item => snapshot.shapes.some(shape => shape.id === item.shapeId));
  if (remaining.length) snapshot.extensions = { ...snapshot.extensions, [sourceKey]: remaining };
  else if (snapshot.extensions) delete snapshot.extensions[sourceKey];
  checkHistograms(after);
}

function graphInput(data: Histogram, targetId: string, w: number, h: number) {
  const bars = histogramBars(data);
  const min = bars[0].lower;
  const max = bars[bars.length - 1].upper;
  const span = max - min;
  const peak = Math.max(...bars.map(bar => bar.height)) || 1;
  const ink = { color: "#111111", dash: "solid", strokeWidth: 1.4 };
  const boundaries = [min, ...bars.map(bar => bar.upper)];
  const edges = boundaries.map((edge, i) => ({ id: "edge_" + i, mode: "xOfY", expr: String(edge), ...ink,
    domain: { min: "0", max: String(i === 0 ? 1.2 * peak : Math.max(bars[i - 1].height, bars[i]?.height ?? 0)) } }));
  const filled = bars.filter(bar => bar.frequency > 0);
  const axisLabel = data.mode === "density" ? "度数密度" : "度数";
  return {
    targetId, w, h, kind: "cartesian", title: axisLabel,
    viewBox: { xMin: String(min - span * .08), xMax: String(max + span * .08), yMin: String(-.22 * peak), yMax: String(1.45 * peak) },
    axes: { showTicks: false, grid: false, showX: false, showY: false, xLabel: "", yLabel: "", originLabel: "" },
    curves: [
      { id: "baseline", mode: "yOfX", expr: "0", domain: { min: String(min), max: String(max + span * .04) }, ...ink },
      ...edges.filter(edge => edge.domain.max !== "0"),
      ...filled.map((bar, i) => ({ id: "top_" + i, mode: "yOfX", expr: String(bar.height), ...ink,
        domain: { min: String(bar.lower), max: String(bar.upper) } })),
    ],
    fills: filled.map((bar, i) => ({ id: "bin_" + i, x: String((bar.lower + bar.upper) / 2),
      y: String(bar.height / 2), color: "#999999", opacity: .4 })),
    annotations: [
      { id: "mode", x: String(min), y: String(peak * 1.32), text: "\\text{" + axisLabel + "}" },
      ...boundaries.map((x, i) => ({ id: "limit_" + i, x: String(x), y: String(-.12 * peak), text: String(x) })),
      ...bars.map((bar, i) => {
        const rounded = Number(bar.height.toPrecision(6));
        return { id: "height_" + i, x: String((bar.lower + bar.upper) / 2), y: String(bar.height + .1 * peak),
          text: (rounded === bar.height ? "" : "\\approx ") + rounded };
      }),
    ],
  };
}

export function editHistogram(document: SigmaDocument, raw: string) {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid("ヒストグラムの JSON が正しくありません。"); }
  const parsed = input.safeParse(value);
  if (!parsed.success) throw invalid("階級は1〜7個、上下限は有限の数、度数は0以上の整数で指定してください。");
  const args = parsed.data;
  if (!!args.targetId === !!args.shapeId) throw invalid("新規は targetId、再編集は shapeId のどちらか一つだけを指定してください。");
  const original = document.pageLayout?.overlay?.overlaySnapshot;
  const links = sources(original);
  const old = original?.shapes.find(s => s.id === args.shapeId);
  const link = links.find(item => item.shapeId === args.shapeId);
  if (args.shapeId && (!link || old?.type !== "graph2dShape" || old.locked)) {
    throw invalid("指定された ID は編集できるヒストグラムではありません。");
  }
  const previous = old?.type === "graph2dShape" ? old : undefined;
  const targetId = args.targetId ?? (previous?.anchor?.type === "block" ? previous.anchor.blockId : undefined);
  if (!targetId || findBlock(document, targetId)?.type !== "paragraph") throw invalid("固定先の段落が見つかりません。");
  const w = args.w ?? previous?.props.w ?? 400;
  const h = args.h ?? previous?.props.h ?? 212;
  if (previous && link?.mode === args.mode && areStructurallyEqual(link.bins, args.bins)
      && previous.props.w === w && previous.props.h === h) {
    return { document, histogram: { shapeId: previous.id, mode: args.mode, bars: histogramBars(args) } };
  }
  const spec = graphInput(args, targetId, w, h);
  const session = createSigmaDocAgentSession({ document, selectedId: null });
  const result = executeSigmaDocAgentDraftTool(session, "draft_insert_graph", spec);
  if (!result.ok) throw invalid(result.message);
  const next = session.draftDocument;
  const snapshot = next.pageLayout!.overlay!.overlaySnapshot!;
  const knownIds = new Set(original?.shapes.map(s => s.id));
  const generated = snapshot.shapes.find(s => s.type === "graph2dShape" && !knownIds.has(s.id));
  if (generated?.type !== "graph2dShape") throw invalid("グラフを作成できませんでした。");
  // Preserve the original graph, position and all surviving annotation IDs on edit.
  const previousLabels = previous?.props.annotationTextShapeIdsByAnnotationId ?? {};
  const oldIds = new Set(Object.values(previousLabels));
  const labels = generated.props.annotationTextShapeIdsByAnnotationId ?? {};
  if (Object.keys(labels).length !== spec.annotations.length) throw invalid("すべての軸ラベルを配置できませんでした。");
  const remap = new Map(Object.entries(labels).map(([key, id]) => [id, previousLabels[key] ?? id]));
  const graph = previous ? { ...previous, props: {
    ...generated.props,
    annotationTextShapeIdsByAnnotationId: Object.fromEntries(Object.entries(labels).map(([key, id]) => [key, remap.get(id)!])),
  } } : generated;
  const kept = snapshot.shapes.filter(s => !oldIds.has(s.id) && (!previous || s.id !== generated.id));
  snapshot.shapes = resolveShapeAnchorPositions(kept.map(shape => {
    if (shape.id === previous?.id) return graph;
    const id = remap.get(shape.id);
    if (!id || shape.type !== "text" || shape.anchor?.type !== "shape") return shape;
    const dx = shape.id === labels.mode ? 0 : -shape.props.w / 2;
    return { ...shape, id, anchor: { ...shape.anchor, shapeId: graph.id, dx } };
  }));
  // A correct density is still misleading if two class boundaries print as one.
  const ids = new Set(remap.values());
  const boxes = snapshot.shapes.flatMap(shape => shape.type === "text" && ids.has(shape.id)
    ? [{ x: shape.x, y: shape.y, right: shape.x + shape.props.w, bottom: shape.y + shape.props.h }] : []);
  if (boxes.some((a, i) => boxes.slice(i + 1).some(b => a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom))) {
    throw invalid("階級の表示が重なります。図の幅 w や高さ h を大きくするか、数値の単位を変えてください。");
  }
  const item = { version: 1, shapeId: graph.id, mode: args.mode, bins: args.bins, fingerprint: fingerprint(args, graph, snapshot.shapes) };
  snapshot.extensions = { ...snapshot.extensions, [sourceKey]: [...links.filter(link => link.shapeId !== graph.id), item] };
  return { document: next, histogram: { shapeId: graph.id, mode: args.mode, bars: histogramBars(args) } };
}
