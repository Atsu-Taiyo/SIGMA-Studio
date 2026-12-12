import type { Graph3DStillProblem } from "@/features/rendering/adapters/svg/graph3d-still-drawing";
import type { Translate } from "@/lib/i18n";

/** Parts named in one sentence; the rest are counted. */
const MAX_NAMED_PARTS = 3;

/**
 * What is wrong with a printed 3D figure, one sentence for each thing the reader can act on. With
 * `oldPicture` the page shows an earlier picture instead of the drawing these problems are about.
 */
export function describeGraph3DStillProblems(
  problems: readonly Graph3DStillProblem[],
  { oldPicture }: { oldPicture: boolean },
  t: Translate<"shape">,
): string[] {
  const parts = (names: string[]) => {
    const named = names.slice(0, MAX_NAMED_PARTS).map((name) => t("graph3dStill.part", { name })).join(t("graph3dStill.separator"));
    const rest = names.length - MAX_NAMED_PARTS;
    return rest > 0 ? t("graph3dStill.andMore", { parts: named, count: rest }) : named;
  };

  const outcome = t(oldPicture ? "graph3dStill.oldPicture" : "graph3dStill.blank");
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
      sentences.push(t(problem.kind === "tooDense" ? "graph3dStill.tooDense" : "graph3dStill.failed", { outcome }));
    }
  }
  if (rough.length > 0) sentences.push(t("graph3dStill.rough", { parts: parts(rough) }));
  if (unseen.length > 0) sentences.push(t(oldPicture ? "graph3dStill.unseenKept" : "graph3dStill.unseen", { parts: parts(unseen), outcome }));
  for (const [reason, names] of missing) {
    sentences.push(t(oldPicture ? "graph3dStill.missingKept" : "graph3dStill.missing", { parts: parts(names), reason, outcome }));
  }
  return sentences;
}

function describeReason({ code, params }: Extract<Graph3DStillProblem, { kind: "missing" }>, t: Translate<"shape">): string {
  if (!code) return t("graph3dError.sceneBuildFailed");
  const named = code === "commonPartObjectHasNoSurfaceOrInterior" && !params?.name
    ? { ...params, name: t("graph3dError.commonPartObjectFallbackName") }
    : params;
  return t(`graph3dError.${code}` as never, named ?? {});
}
