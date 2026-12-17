import { expect, it } from "vitest";
import { futureFigureDocument } from "../../tests/helpers/future-figure";
import { classifyFigureIssues, hasUnknownFigures } from "./figure-compatibility";
import { recoverSigmaDocument } from "./sigma-doc-schema";

it.each(["header", "footer"] as const)("protects unknown %s figures as well as body figures", region => {
  const { pageLayout: { overlay }, ...doc } = futureFigureDocument();
  const value = { ...doc, pageLayout: { preset: "A4", [region]: { enabled: true, blocks: [], overlay } } };
  expect(hasUnknownFigures(value)).toBe(true);
  const recovered = recoverSigmaDocument(value);
  if (!recovered.ok) throw new Error(recovered.error);
  expect(classifyFigureIssues(recovered.issues)).toEqual({ recoveryIssues: [], readOnlyReason: "unsupported-figures" });
});

it.each(["", " ", undefined, null, 7, "callout", "apparatusShape", "chemicalStructureShape"])("still treats a broken %j figure as corruption", type => {
  const value = futureFigureDocument();
  Object.assign(value.pageLayout.overlay.overlaySnapshot.shapes[0], { type });
  expect(hasUnknownFigures(value)).toBe(false);
  const recovered = recoverSigmaDocument(value);
  if (!recovered.ok) throw new Error(recovered.error);
  expect(classifyFigureIssues(recovered.issues)).toEqual({ recoveryIssues: [expect.objectContaining({ kind: "overlayShape" })] });
});
