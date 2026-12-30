import { isWhiteboardPageLayout, type SigmaDocument } from "@/features/document";
import { hasMeasuredBlockLayout, rememberMeasuredBlockLayout } from "@/lib/ai/measured-block-layout";

import { BlockMeasurementsSchema, loadAiRenderBridgeInfo, MEASURE_BLOCK_RECTS_PATH } from "../electron/ai-render-bridge";
import type { RenderVisualPreviewDeps } from "./sigma-doc-mcp-preview";

/**
 * Where the body blocks a figure is placed by came from: `app-bridge` = measured on the app's own page
 * canvas; `estimate` = worked out in this process, which has no DOM (`estimateBlockRects`).
 */
export interface BlockRectMeasurement {
  source: "app-bridge" | "estimate";
  warnings: string[];
}

const MEASURE_TIMEOUT_MS = 60_000;
const ESTIMATE_NOTE = "本文の位置を推定して図形を置きました。多段組や長い教材では紙面の位置がずれることがあるので、アプリで位置を確かめてください。";

/** One request per document that is being measured: parallel tool calls on the same body share it. */
const inFlight = new WeakMap<SigmaDocument, Promise<BlockRectMeasurement>>();

/**
 * Has the running app measure the body of `document`, so that `getAiBlockRects` answers with real
 * positions for it (and for any later draft with the same body). A failure never stops the tool: the
 * estimate is used, and `warnings` says why. `null` when the document has no body to measure.
 */
export async function measureBlockRectsViaAppBridge(
  deps: Pick<RenderVisualPreviewDeps, "env" | "fetchImpl">,
  document: SigmaDocument,
): Promise<BlockRectMeasurement | null> {
  if (document.content.length === 0 || isWhiteboardPageLayout(document.pageLayout)) return null;
  if (hasMeasuredBlockLayout(document)) return { source: "app-bridge", warnings: [] };
  const pending = inFlight.get(document) ?? measure(deps, document).finally(() => inFlight.delete(document));
  inFlight.set(document, pending);
  return pending;
}

async function measure(
  deps: Pick<RenderVisualPreviewDeps, "env" | "fetchImpl">,
  document: SigmaDocument,
): Promise<BlockRectMeasurement> {
  const estimate = (reason: string): BlockRectMeasurement => ({ source: "estimate", warnings: [`${ESTIMATE_NOTE}(${reason})`] });
  const bridge = loadAiRenderBridgeInfo(deps.env);
  if (bridge.state === "none") return estimate("アプリの描画環境(render bridge)がありません");
  if (bridge.state === "invalid") return estimate(`render bridge情報が不正です: ${bridge.error}`);
  try {
    const response = await deps.fetchImpl(`${bridge.info.url}${MEASURE_BLOCK_RECTS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bridge.info.token}` },
      body: JSON.stringify({ document }),
      signal: AbortSignal.timeout(MEASURE_TIMEOUT_MS),
    });
    const payload = await response.json() as { ok?: unknown; error?: unknown; blocks?: unknown } | null;
    if (payload?.ok !== true) {
      return estimate(typeof payload?.error === "string" ? payload.error : `HTTP ${response.status}`);
    }
    const blocks = BlockMeasurementsSchema.safeParse(payload.blocks);
    if (!blocks.success || blocks.data.length === 0) return estimate("アプリの計測結果を読めません");
    rememberMeasuredBlockLayout(document, blocks.data);
    return { source: "app-bridge", warnings: [] };
  } catch (error) {
    return estimate(error instanceof Error ? error.message : String(error));
  }
}
