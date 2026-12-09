import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkPublicTypeConsumer } from "../../test-support/public-type-consumer";

const consumer = `
import {
  SigmaDocViewer,
  parseSigmaDocument,
  type SigmaDocument,
  type SigmaDocViewerProps,
  type SigmaDocViewerPart,
  type OverlayShape,
  type Graph3DSpec,
  type Graph2DSpec,
  type GraphParameter,
  type Graph3DParameter,
} from "@sigma-studio/viewer";
import {
  SigmaDocParseError,
  parseSigmaDocument as parseOnServer,
  renderSigmaDocHtml,
  type RenderSigmaDocHtmlOptions,
  type RenderSigmaDocHtmlResult,
  type SigmaDocument as ServerSigmaDocument,
} from "@sigma-studio/viewer/server";

const parameter: GraphParameter = { id: "s", name: "s", value: 1, min: -2, max: 2,
  animation: { durationMs: 1000, loop: "pingPong", playOnPage: true } };
const legacy3dParameter: Graph3DParameter = parameter;
declare const graph2d: Graph2DSpec;
graph2d.parameters = [legacy3dParameter];
// @ts-expect-error parameter values must remain numeric through generated exports
const invalidParameter: GraphParameter = { ...parameter, value: "1" };

const document: SigmaDocument = parseSigmaDocument({});
const part: SigmaDocViewerPart = "solution";
const props: SigmaDocViewerProps = { document, visibleParts: [part] };
SigmaDocViewer(props);
const id: string = props.document.docId;

// These checks also reject declarations that silently resolve to any.
// @ts-expect-error document ids are strings
const invalidId: number = document.docId;
// @ts-expect-error viewer parts are constrained to the public union
const invalidPart: SigmaDocViewerPart = "not-a-part";
// @ts-expect-error canonical overlay shape fields are required
const invalidShape: OverlayShape = {};
// @ts-expect-error canonical graph fields are required
const invalidGraph: Graph3DSpec = {};

const serverDocument: ServerSigmaDocument = parseOnServer({});
const sameDocument: SigmaDocument = serverDocument;
const htmlOptions: RenderSigmaDocHtmlOptions = {
  visibleParts: ["problem", "solution"],
  areaLabels: { solution: "解答" },
  locale: "ja",
};
const rendered: RenderSigmaDocHtmlResult = renderSigmaDocHtml(sameDocument, htmlOptions);
const html: string = rendered.html;
const omitted: readonly string[] = rendered.omittedShapeIds;
const parseFailure: Error = new SigmaDocParseError(["issue"]);
// @ts-expect-error the HTML renderer returns a string, not a promise
const notPromise: Promise<string> = rendered.html;
// @ts-expect-error area labels are keyed by problem areas
const invalidLabels: RenderSigmaDocHtmlOptions = { areaLabels: { notAnArea: "x" } };
`;

describe("Viewer public type consumers", () => {
  // 宣言を出してから 2 つの入口 (`.` と `./server`) の利用者を型検査するので、既定の 5 秒を超えることがある。
  it.each(["Bundler", "NodeNext"] as const)("retains the complete public API with %s resolution", (resolution) => {
    expect(checkPublicTypeConsumer(
      path.resolve(import.meta.dirname, ".."),
      consumer,
      resolution,
      ["dist/index.d.ts", "dist/server.d.ts"],
    )).toEqual([]);
  }, 30_000);
});
