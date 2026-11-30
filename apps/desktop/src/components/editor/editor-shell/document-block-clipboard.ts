import { insertTopLevelDocumentBlocks, insertTopLevelDocumentBlocksBefore, type OverlaySnapshot, type SigmaBlock, type SigmaDocument } from "@/features/document";
import { normalizeOverlayAssetSource } from "@/features/document/asset-source";
import type { DocumentSession } from "@/features/document-session/contracts";
import {
  cloneDocumentBlocksForPaste,
  cloneOverlayShapesForPaste,
  createDocumentBlocksClipboardPayload,
  createOverlayClipboardPayload,
  getEditorClipboardPlainText,
  writeDeferredEditorPayloadToSystemClipboard,
  writeEditorClipboardData,
  writeEditorPayloadToSystemClipboard,
  type EditorClipboardPayload,
} from "@/lib/editor-clipboard";
import { collectMaterialBlockIds, mergeMaterialOverlayIntoDocument } from "@/lib/materials";
import { DOCUMENT_BLOCK_OPERATION_PORTS } from "./document-operation-ports";
import { collectMaterialShapesForBlockIds } from "./material-capture";

type DocumentBlocksClipboard = Extract<EditorClipboardPayload, { kind: "documentBlocks" }>;

export interface DocumentBlocksPaste {
  kind: "documentBlocks";
  blocks: SigmaBlock[];
  overlaySnapshot?: OverlaySnapshot;
}

export function copyDocumentBlockToClipboard(
  document: SigmaDocument,
  block: SigmaBlock,
  dataTransfer?: DataTransfer,
  session?: Pick<DocumentSession, "readAssetSource">,
): boolean | Promise<boolean> {
  const snapshot = document.pageLayout?.overlay?.overlaySnapshot;
  const blockIds = new Set(collectMaterialBlockIds([block]));
  const shapes = snapshot ? collectMaterialShapesForBlockIds(snapshot.shapes, blockIds) : [];
  const figures = snapshot && shapes.length > 0
    ? createOverlayClipboardPayload(shapes, snapshot.assets, document.docId)
    : undefined;
  const payload = createDocumentBlocksClipboardPayload([block], figures);
  const readAssetSource = session?.readAssetSource?.bind(session);
  if (figures && readAssetSource && Object.values(figures.assets).some(asset => asset.props.src.startsWith("sigma-doc-storage://"))) {
    return writeDeferredEditorPayloadToSystemClipboard(async () => {
      const assets = await Promise.all(Object.entries(figures.assets).map(async ([id, asset]) => {
        if (!asset.props.src.startsWith("sigma-doc-storage://")) return [id, asset] as const;
        const source = normalizeOverlayAssetSource(await readAssetSource(asset.props.src));
        if (!source?.startsWith("data:")) throw new Error("Could not read the copied image");
        // This copy carries the image bytes, so it does not need the source document's blob.
        const props = { ...asset.props, src: source };
        delete props.storage;
        return [id, { ...asset, props }] as const;
      }));
      return { ...payload, figures: { ...figures, assets: Object.fromEntries(assets) } };
    }, getEditorClipboardPlainText(payload));
  }
  if (!dataTransfer) return writeEditorPayloadToSystemClipboard(payload);
  writeEditorClipboardData(dataTransfer, payload);
  return true;
}

export function prepareDocumentBlocksPaste(payload: DocumentBlocksClipboard, targetDocId: string): DocumentBlocksPaste {
  const blocks = cloneDocumentBlocksForPaste(payload.blocks);
  if (!payload.figures || blocks.length === 0) return { kind: "documentBlocks", blocks };
  const newIds = collectMaterialBlockIds(blocks);
  const anchorBlockIdMap: Record<string, string> = Object.create(null);
  collectMaterialBlockIds(payload.blocks).forEach((id, index) => {
    const newId = newIds[index];
    if (newId) anchorBlockIdMap[id] = newId;
  });
  const overlay = cloneOverlayShapesForPaste(payload.figures, { x: 0, y: 0 }, {
    anchorBlockIdMap,
    dropBlockAnchors: payload.figures.sourceDocId !== targetDocId,
  });
  return { kind: "documentBlocks", blocks, overlaySnapshot: { version: 1, ...overlay } };
}

export function insertDocumentBlocksPaste(
  document: SigmaDocument,
  anchorId: string | null,
  paste: DocumentBlocksPaste,
  position: "before" | "after" = "after",
): SigmaDocument {
  const insert = position === "before" ? insertTopLevelDocumentBlocksBefore : insertTopLevelDocumentBlocks;
  const next = insert(document, anchorId, paste.blocks, DOCUMENT_BLOCK_OPERATION_PORTS);
  return paste.overlaySnapshot ? mergeMaterialOverlayIntoDocument(next, paste.overlaySnapshot) : next;
}
