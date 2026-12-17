import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  getOverlayTextBlocksLabelText,
  type InlineNode, type OverlayShape, type SigmaDocument,
} from "@/features/document";
import { getGraph3DPreviewSourceHash } from "@/features/drawing";
import { isGraph3DPreviewOfFigure } from "@/lib/graph3d-figure";
import { AgentCliError } from "./agent-client";

const roleName = z.enum(["vertex", "axis", "variable"]);
type Role = z.infer<typeof roleName>;
const face = z.enum(["roman", "italic", "keep"]);
const target = z.object({
  shapeId: z.string().min(1), annotationId: z.string().min(1).optional(), role: roleName.optional(),
}).strict();
const options = z.object({
  styles: z.object({ vertex: face.optional(), axis: face.optional(), variable: face.optional() }).strict().optional(),
  targets: z.array(target).nonempty().optional(),
}).strict();
type Target = z.infer<typeof target>;
type Owner = { ownerId: string; kind: "point" | "origin" | "axis" | "annotation" | "curve"; partId?: string };
type Label = Target & {
  ownerId?: string; partId?: string; before: string;
  kind: Owner["kind"] | "figure" | "label3d" | "dimension3d";
};
type Entry = Label & {
  status: "review" | "kept" | "matching" | "changed" | "unselected";
  reason?: string; after?: string; convertedToMath?: boolean;
};

const invalid = (message: string) => new AgentCliError("INVALID_INPUT", message,
  'local math-labels <file.sigma> --dry-run で ID を調べてください。styles の vertex・axis・variable は roman / italic / keep。targets は shapeId と、立体では annotationId を指定します。');
const key = ({ shapeId, annotationId }: Target) => JSON.stringify([shapeId, annotationId]);

function settings(input?: string) {
  let parsed;
  try { parsed = options.parse(JSON.parse(input ?? "{}")); } catch {
    throw invalid("図中の数式書体または対象の指定が正しくありません。");
  }
  // Specifying only one role must not change the others.
  const styles = { vertex: parsed.styles ? "keep" : "roman", axis: "keep", variable: "keep", ...parsed.styles } as const;
  const targets = new Map(parsed.targets?.map(item => [key(item), item]));
  if (parsed.targets && targets.size !== parsed.targets.length) throw invalid("同じラベルが複数回指定されています。");
  return { styles, targets };
}

// A label can be owned without being grouped or anchored to the graph. Never infer
// ownership by proximity, nor let a detached label bypass a lock on its graph.
function indexShapes(shapes: OverlayShape[]) {
  const protectedIds = new Set<string>();
  const children = new Map<string, string[]>();
  const owners = new Map<string, Owner | null>();
  function depend(parent: string, child: string) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(child);
  }
  for (const shape of shapes) {
    const { id, anchor } = shape;
    if (shape.locked || shape.hidden) protectedIds.add(id);
    if (shape.parentId) depend(shape.parentId, id);
    if (anchor?.type === "shape") depend(anchor.shapeId, id);
    if (shape.type !== "graph2dShape") continue;
    const props = shape.props;
    function own(labelId: string, kind: Owner["kind"], partId?: string) {
      depend(id, labelId);
      owners.set(labelId, owners.has(labelId) ? null : { ownerId: id, kind, partId });
    }
    for (const [part, label] of Object.entries(props.axisLabelTextShapeIds ?? {})) own(label, part === "origin" ? "origin" : "axis", part);
    for (const [part, label] of Object.entries(props.pointLabelTextShapeIdsByPointId ?? {})) own(label, "point", part);
    for (const [part, label] of Object.entries(props.annotationTextShapeIdsByAnnotationId ?? {})) own(label, "annotation", part);
    const keyed = new Set(Object.values(props.labelTextShapeIdsByCurveId ?? {}));
    for (const [part, label] of Object.entries(props.labelTextShapeIdsByCurveId ?? {})) own(label, "curve", part);
    for (const label of props.labelTextShapeIds ?? []) if (!keyed.has(label)) own(label, "curve");
  }
  for (const id of protectedIds) for (const child of children.get(id) ?? []) protectedIds.add(child);
  return { protectedIds, owners };
}

// The suffix is copied verbatim, outside the font command. Do not parse a
// coordinate, formula, Japanese phrase or arbitrary TeX as a list of letters.
const singleLetter = /^(?:([A-Za-z])|\\(mathrm|mathit)\{([A-Za-z])\})('*(?:_(?:[A-Za-z0-9]|\{[A-Za-z0-9+-]+\}))?'*)$/;
function infer(label: Label, letter: string): Role | undefined {
  if (label.role) return label.role;
  if (label.kind === "axis") return "axis";
  if (["point", "origin"].includes(label.kind) && /[A-Z]/.test(letter)) return "vertex";
  if (label.kind === "dimension3d" && /[a-z]/.test(letter)) return "variable";
}

function unsupportedRun(run: InlineNode) {
  if (run.type === "mathInline") return false;
  // A math run cannot carry mentions, links or all the styles of a text run.
  return Object.keys(run).some(k => !["type", "text", "fontSize", "fontFamily", "color", "backgroundColor"].includes(k));
}

/** The plan mutates only the copy. Neither a projection into a temporary 2D spec
 * nor an update of the whole 3D scene is necessary for a change of lettering. */
export function planMathLabels(original: SigmaDocument, input?: string) {
  const { styles, targets } = settings(input);
  const document = structuredClone(original);
  const shapes = document.pageLayout?.overlay?.overlaySnapshot?.shapes ?? [];
  const { protectedIds, owners } = indexShapes(shapes);
  const seen = new Set<string>();
  const entries: Entry[] = [];
  const generatedAxes: string[] = [];

  function plan(label: Label, reason?: string, plain = false): string | undefined {
    const id = key(label);
    if (seen.has(id)) throw invalid("教材内のラベル ID が重複しています。");
    seen.add(id);
    const selected = targets.get(id);
    if (targets.size && !selected) {
      entries.push({ ...label, status: "unselected" });
      return;
    }
    const match = label.before.length <= 128 ? singleLetter.exec(label.before) : null;
    const letter = match?.[1] ?? match?.[3];
    const role = selected?.role ?? (letter ? infer(label, letter) : label.role);
    const protectedLabel = protectedIds.has(label.shapeId);
    if (reason || protectedLabel || !role || !match) {
      const unsupported = /\\[A-Za-z]+|[\u0370-\u03ff\u2200-\u22ff]/.test(label.before);
      entries.push({ ...label, role, status: "review", reason: protectedLabel ? "protected" :
        reason ?? (!match ? unsupported ? "unsupported-symbol" : "not-single-letter" : "ambiguous") });
      return;
    }
    const style = styles[role];
    if (style === "keep") {
      entries.push({ ...label, role, status: "kept" });
      return;
    }
    const after = (style === "roman" ? "\\mathrm{" + letter + "}" : match[2] === "mathit" ? "\\mathit{" + letter + "}" : letter) + match[4];
    const changed = plain || after !== label.before;
    entries.push({ ...label, role, after, status: changed ? "changed" : "matching", ...(plain ? { convertedToMath: true } : {}) });
    return changed ? after : undefined;
  }

  for (const shape of shapes) {
    const shapeId = shape.id;
    if (shape.type === "graph3dShape") {
      const props = shape.props;
      const { view, annotations } = props.spec;
      if (view.showAxes && view.showAxisLabels !== false) generatedAxes.push(shapeId);
      // v2 pictures contain the WebGL scene only. The TeX is a separate live
      // layer, but the cache key includes it. Never bless an old or undated picture.
      const current = props.previewAssetId && isGraph3DPreviewOfFigure(shape);
      let changed = false;
      for (const annotation of annotations) {
        const after = plan({ shapeId, annotationId: annotation.id, before: annotation.labelTex,
          kind: annotation.kind === "label" ? "label3d" : "dimension3d" });
        if (after !== undefined) {
          annotation.labelTex = after;
          changed = true;
        }
      }
      if (changed && current) props.previewSourceHash = getGraph3DPreviewSourceHash(props.spec);
      continue;
    }
    if (shape.type === "geo" || shape.type === "arrow" || shape.type === "line") {
      if (shape.props.label) plan({ shapeId, kind: "figure", before: shape.props.label }, "plain-only");
      continue;
    }
    if (shape.type !== "text" && shape.type !== "callout") continue;
    const blocks = shape.props.blocks;
    const block = blocks[0];
    const runs = blocks.length === 1 && (block.type === "paragraph" || block.type === "heading") ? block.children : [];
    const run = runs.length === 1 ? runs[0] : undefined;
    const owner = owners.get(shapeId);
    const reason = owner === null ? "multiple-owners" : !run ? "mixed-content" : unsupportedRun(run) ? "text-attributes" : undefined;
    const after = plan({
      shapeId, kind: "figure", ...owner,
      before: getOverlayTextBlocksLabelText(blocks),
      role: run?.type === "mathInline" && run.semanticRole === "variable" ? "variable" : undefined,
    }, reason, run?.type === "text");
    if (!run || after === undefined) continue;
    if (run.type === "mathInline") run.tex = after;
    else {
      const { color, fontSize, backgroundColor, fontFamily } = run;
      runs[0] = { type: "mathInline", display: "inline", id: "overlay_math_" + randomUUID(),
        tex: after, color, fontSize, backgroundColor, fontFamily };
    }
  }
  for (const [id, target] of targets) if (!seen.has(id)) throw invalid("対象のラベルが見つかりません: " + target.shapeId);
  const changed = entries.filter(entry => entry.status === "changed").length;
  const review = entries.filter(entry => entry.status === "review").length;
  return { document, mathLabels: { styles, changed, review, entries, generatedAxes } };
}
