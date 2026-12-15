import type { Graph3DStillProblem } from "@/features/rendering/adapters/svg/graph3d-still-drawing";
import type { Translate } from "@/lib/i18n";

/** Parts named in one sentence; the rest are counted. */
const MAX_NAMED_PARTS = 3;

/** The names in quotes, as one part of a sentence. */
export function quoteNames(names: readonly string[], t: Translate<"shape">): string {
  const named = names.slice(0, MAX_NAMED_PARTS).map((name) => t("graph3dStill.part", { name })).join(t("graph3dStill.separator"));
  const rest = names.length - MAX_NAMED_PARTS;
  return rest > 0 ? t("graph3dStill.andMore", { parts: named, count: rest }) : named;
}

/**
 * What is wrong with a printed 3D figure, one sentence for each thing the reader can act on.
 *
 * `keptPicture` is the stored picture the page shows instead of the drawing these problems are about:
 * `older` than the figure, or `undated`, when it may be the right one. `redrawnBy` is what its author can
 * do in the editor to give the figure a new picture: no sentence may suggest what would change nothing.
 */
export function describeGraph3DStillProblems(
  problems: readonly Graph3DStillProblem[],
  { keptPicture, redrawnBy }: { keptPicture: "older" | "undated" | null; redrawnBy: "selecting" | "changing" | null },
  t: Translate<"shape">,
): string[] {
  const outcome = t(keptPicture ? "graph3dStill.oldPicture" : "graph3dStill.blank");
  const remedy = keptPicture === "undated" ? t("graph3dStill.compare")
    : redrawnBy === "selecting" ? t("graph3dStill.redraw")
    : redrawnBy === "changing" ? t("graph3dStill.redrawChanged")
    : "";
  const rough: string[] = [];
  const unseen: string[] = [];
  const missing = new Map<string, string[]>();
  const sentences: string[] = [];
  for (const problem of problems) {
    if (problem.kind === "rough") {
      rough.push(problem.part);
    } else if (problem.kind === "unseen") {
      unseen.push(problem.part);
    } else if (problem.kind === "missing") {
      const reason = describeReason(problem, t);
      missing.set(reason, [...missing.get(reason) ?? [], problem.part]);
    } else {
      sentences.push(t(problem.kind === "tooDense" ? "graph3dStill.tooDense" : "graph3dStill.failed", { outcome, remedy }));
    }
  }
  if (rough.length > 0) sentences.push(t("graph3dStill.rough", { parts: quoteNames(rough, t), remedy }));
  if (unseen.length > 0) sentences.push(t(keptPicture ? "graph3dStill.unseenKept" : "graph3dStill.unseen", { parts: quoteNames(unseen, t), outcome }));
  for (const [reason, names] of missing) {
    sentences.push(t(keptPicture ? "graph3dStill.missingKept" : "graph3dStill.missing", { parts: quoteNames(names, t), reason, outcome }));
  }
  return sentences.map((sentence) => sentence.trimEnd());
}

function describeReason({ code, params }: Extract<Graph3DStillProblem, { kind: "missing" }>, t: Translate<"shape">): string {
  if (!code) return t("graph3dError.sceneBuildFailed");
  const named = code === "commonPartObjectHasNoSurfaceOrInterior" && !params?.name
    ? { ...params, name: t("graph3dError.commonPartObjectFallbackName") }
    : params;
  return t(`graph3dError.${code}` as never, named ?? {});
}
