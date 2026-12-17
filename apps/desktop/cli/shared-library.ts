import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { validateApproval, validateCatalogDelta, validateSnapshot } from "@/features/collaboration/client/response-validation";
import { readResponseBytes } from "@/features/collaboration/client/transport";
import type { CatalogDelta, CatalogNode } from "@/features/collaboration/model/catalog";
import { fromBase64, MAX_ASSET_BYTES, MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { collectIds, SharedDocument } from "@/features/collaboration/model/shared-document";
import { sameValue, type ObjectValue } from "@/features/collaboration/model/value";
import type { MemberRole } from "@/features/collaboration/model/protocol";
import type { SigmaDocument } from "@/features/document";
import { SHARED_ITEMS_WORKSPACE_ID } from "@/lib/runtime/shared-catalog";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { formatValidationError } from "@/lib/validation-text";
import { isSharedAssetContent, prepareSharedAssets, sharedImageSource, STORAGE_SOURCE } from "../electron/collaboration/shared-assets";
import type { SharedProposalSessions } from "../electron/collaboration/proposal-approval";
import { LocalSigmaDocStore, type LocalDocumentMetadata, type LocalWorkspaceOverview } from "../electron/local-sigma-doc-store";
import { AgentCliError, tracked, type AgentClient } from "./agent-client";
import { probeStorageWrite, StorageWriteError, storageWriteFailure } from "./storage";

export const DOCUMENT_UNSUPPORTED = "DOCUMENT_UNSUPPORTED";

export interface SharedSnapshot {
  stateHash: string;
  pdfRevision?: unknown;
  document: SigmaDocument;
  epoch: number;
  revision: number;
  role: MemberRole;
  /** Only the ID, never the raw or unsupported content. */
  normalizedReplacementId?: string;
}

interface ToolLibrary {
  replacement?: { fileId: string; blockId: string };
  nodes: Map<string, CatalogNode>;
  files: Map<string, CatalogNode>;
  snapshots: Map<string, Promise<SharedSnapshot>>;
}

const unknownDate = new Date(0).toISOString();
const times = (node: CatalogNode) => ({
  createdAt: node.createdAt ?? unknownDate,
  updatedAt: node.updatedAt ?? node.createdAt ?? unknownDate,
});

function workspaceOf(nodes: Map<string, CatalogNode>, node: CatalogNode): string {
  const visited = new Set([node.id]);
  while (node.parentId && !visited.has(node.parentId)) {
    const parent = nodes.get(node.parentId);
    if (!parent) break;
    if (parent.kind === "workspace") return parent.id;
    visited.add(parent.id);
    node = parent;
  }
  return SHARED_ITEMS_WORKSPACE_ID;
}

function fileMetadata(library: ToolLibrary, node: CatalogNode, snapshot?: SharedSnapshot): LocalDocumentMetadata {
  const fileId = node.sharedDocumentId!;
  return {
    fileId,
    // What a reference to this material names (`catalog_<nodeId>`).
    nodeId: node.id,
    workspaceId: workspaceOf(library.nodes, node),
    folderId: node.parentId && library.nodes.get(node.parentId)?.kind === "folder" ? node.parentId : null,
    title: snapshot?.document.metadata.title ?? node.name,
    docId: snapshot?.document.docId ?? fileId,
    // The catalog has hierarchy revisions. A document revision is only
    // available after reading the document snapshot.
    revision: snapshot?.revision ?? 0,
    ...times(node),
  };
}

/** The server keeps only materials its own schema takes, so one this CLI cannot read is usually newer than the CLI. */
function readableDocument(value: unknown): SigmaDocument {
  try {
    return parseSigmaDocument(value);
  } catch (error) {
    const problems = error instanceof z.ZodError
      ? error.issues.slice(0, 10).map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      : [formatValidationError(error)];
    throw new AgentCliError(DOCUMENT_UNSUPPORTED,
      "この教材には、この CLI が読めない内容があります。CLI が古い可能性があります。", undefined, { problems });
  }
}

export class SharedLibrary {
  private readonly scope = new AsyncLocalStorage<ToolLibrary>();
  readonly store: LocalSigmaDocStore;

  constructor(readonly profile: string, private readonly client: AgentClient) {
    this.store = new LocalSigmaDocStore(profile);
    this.store.setLibraryAuthority({
      listFiles: async () => {
        const library = await this.catalog();
        return Array.from(library.files.values(), (node) => fileMetadata(library, node));
      },
      getWorkspaceOverview: async (workspaceId) => ({ state: "ready", overview: await this.overview(workspaceId) }),
    });
    this.store.setDocumentAuthority({
      read: async (fileId) => (await this.snapshot(fileId)).document,
      readWithMetadata: async (fileId) => {
        const library = await this.catalog();
        const node = await this.node(fileId);
        const snapshot = await this.snapshot(fileId);
        return { file: fileMetadata(library, node, snapshot), document: snapshot.document };
      },
      save: async () => ({ ok: false, error: "SHARED_PROPOSAL_REQUIRED" }),
    });
  }

  // Each tool gets one catalog view and one snapshot per accessed document.
  // Nothing survives into the next tool call or bypasses the server's scope checks.
  async run<T>(callback: () => Promise<T>, replacement?: ToolLibrary["replacement"]): Promise<T> {
    return this.scope.run({ ...await this.loadCatalog(), replacement }, callback);
  }

  async node(fileId: string): Promise<CatalogNode> {
    const node = (await this.catalog()).files.get(fileId);
    if (!node) throw new AgentCliError("NOT_FOUND", "共有教材が見つかりません。");
    return node;
  }

  async snapshot(fileId: string): Promise<SharedSnapshot> {
    const library = await this.catalog();
    let pending = library.snapshots.get(fileId);
    if (!pending) {
      pending = this.freshSnapshot(fileId);
      library.snapshots.set(fileId, pending);
    }
    return pending;
  }

  async readSvgSource(fileId: string, source: string): Promise<string | undefined> {
    const asset = await this.readAsset(fileId, source);
    return asset && `data:image/svg+xml;base64,${Buffer.from(asset.bytes).toString("base64")}`;
  }

  /**
   * A stored image as the app reads it (`sharedImageSource`): typed by the server's Content-Type. One
   * the app would refuse (no type, or one it does not take) is left unread, so a PDF stops at it.
   */
  async readImageSource(fileId: string, source: string): Promise<string | undefined> {
    const asset = await this.readAsset(fileId, source);
    if (!asset) return undefined;
    try {
      return sharedImageSource(asset.type, asset.bytes);
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_ASSET") return undefined;
      throw error;
    }
  }

  /**
   * A stored image by any id the app writes (`STORAGE_SOURCE`). One named by its content must match
   * its hash (`isSharedAssetContent`); a UUID from a shared session is taken as the server returns it.
   */
  private async readAsset(fileId: string, source: string): Promise<{ bytes: Uint8Array; type: string | null } | undefined> {
    const assetId = STORAGE_SOURCE.exec(source)?.[1];
    if (!assetId) return undefined;
    await this.node(fileId);
    const response = await this.client.request(`/documents/${encodeURIComponent(fileId)}/assets/${assetId}`);
    const bytes = await readResponseBytes(response, MAX_ASSET_BYTES);
    if (!isSharedAssetContent(assetId, bytes)) {
      throw new AgentCliError("INVALID_ASSET_RESPONSE", "共有画像の内容が保存時のハッシュと一致しません。");
    }
    return { bytes, type: response.headers.get("Content-Type") };
  }

  sessions(fileId: string, epoch: number, onSendStart?: () => void): SharedProposalSessions {
    let current: SharedSnapshot | undefined;
    const refresh = async () => {
      const snapshot = await this.freshSnapshot(fileId);
      if (snapshot.epoch !== epoch) throw new Error("PROPOSAL_CONFLICT: epoch changed");
      if (snapshot.role === "viewer") throw new Error("編集する権限がありません。");
      current = snapshot;
      (await this.catalog()).snapshots.set(fileId, Promise.resolve(snapshot));
    };
    return {
      directory: path.join(this.profile, "collaboration-v1"),
      has: (id) => id === fileId,
      flush: async () => refresh(),
      project: () => current?.document,
      approve: async (_id, approval) => {
        const probeDirectory = path.join(this.profile, "collaboration-v1");
        try {
          // A real same-volume durable write before any image upload or approval submit. Retries of
          // this operation rewrite the same probe file and keep the recorded intent untouched.
          await probeStorageWrite(probeDirectory, approval.operationId, {
            phase: "local-prepare",
            remoteOutcome: "not-attempted",
          });
          await this.client.whoami();
          const route = `/documents/${encodeURIComponent(fileId)}`;
          let sentImages = false;
          const prepared = await prepareSharedAssets(approval, async (assetId, image) => {
            await this.client.uploadAsset(fileId, assetId, image);
            sentImages = true;
          });
          // Sending images takes time, in which the server can be deployed again.
          if (sentImages) await this.client.whoami();
          await probeStorageWrite(probeDirectory, approval.operationId, {
            phase: "local-prepare",
            remoteOutcome: "not-attempted",
          });
          onSendStart?.();
          const receipt = await this.client.json<{ update: string; operationId: string; seq: number }>(
            `${route}/approve`, MAX_DOCUMENT_BYTES * 2, { ...prepared, protocol: 1, epoch },
          );
          validateApproval(receipt, approval.operationId);
          await refresh();
          return { seq: receipt.seq };
        } catch (error) {
          const storageFailure = storageWriteFailure(error, { phase: "remote-send", remoteOutcome: "unknown" });
          if (storageFailure) throw new StorageWriteError(storageFailure);
          throw error;
        }
      },
    };
  }

  private async catalog(): Promise<ToolLibrary> {
    const library = this.scope.getStore();
    if (!library) throw new Error("共有教材の呼び出し元がありません。");
    return library;
  }

  private async loadCatalog(): Promise<ToolLibrary> {
    const delta = await this.client.json<CatalogDelta>("/catalog/delta", 8 * 1024 * 1024, { since: 0, knownIds: [] });
    validateCatalogDelta(delta);
    const nodeList = delta.nodes.filter((node) => node.state === "active" && node.capabilities.read);
    const nodes = new Map(nodeList.map((node) => [node.id, node]));
    const files = new Map(nodeList.flatMap((node) => node.kind === "document" && node.sharedDocumentId ? [[node.sharedDocumentId, node]] : []));
    return { nodes, files, snapshots: new Map() };
  }

  async overview(workspaceId?: string | null): Promise<LocalWorkspaceOverview> {
    const library = await this.catalog();
    const nodes = [...library.nodes.values()];
    const files = [...library.files.values()].map((node) => fileMetadata(library, node));
    const workspaces: LocalWorkspaceOverview["workspaces"] = nodes
      .filter((node) => node.kind === "workspace").map((node) => ({ id: node.id, name: node.name, ...times(node) }));
    const folders = nodes.filter((node) => node.kind === "folder").map((node) => ({
      id: node.id,
      name: node.name,
      workspaceId: workspaceOf(library.nodes, node),
      parentFolderId: node.parentId && library.nodes.get(node.parentId)?.kind === "folder" ? node.parentId : null,
      fileCount: files.filter((file) => file.folderId === node.id).length,
      ...times(node),
    }));
    if (!workspaces.length || [...files, ...folders].some((item) => item.workspaceId === SHARED_ITEMS_WORKSPACE_ID)) {
      workspaces.push({ id: SHARED_ITEMS_WORKSPACE_ID, name: "共有された教材", createdAt: unknownDate, updatedAt: unknownDate });
    }
    if (workspaceId && !workspaces.some((item) => item.id === workspaceId)) {
      throw new AgentCliError("NOT_FOUND", "共有ワークスペースが見つかりません。");
    }
    return {
      activeWorkspaceId: workspaceId ?? workspaces[0].id,
      workspaces,
      folders: workspaceId ? folders.filter((item) => item.workspaceId === workspaceId) : folders,
      files: workspaceId ? files.filter((item) => item.workspaceId === workspaceId) : files,
    };
  }

  /** Revalidate the original material without changing this tool call's cached snapshot. */
  async freshSnapshot(fileId: string): Promise<SharedSnapshot> {
    await this.node(fileId);
    return tracked(() => this.readSnapshot(fileId));
  }

  private async readSnapshot(fileId: string): Promise<SharedSnapshot> {
    const payload = await this.client.json<{ state: string; epoch: number; role: MemberRole; pdfRevision?: unknown }>(
      `/documents/${encodeURIComponent(fileId)}/snapshot`, MAX_DOCUMENT_BYTES * 2,
    );
    validateSnapshot(payload, fileId);
    const state = fromBase64(payload.state, MAX_DOCUMENT_BYTES);
    const shared = new SharedDocument(state);
    try {
      const raw = shared.project();
      const document = readableDocument(raw);
      // Approval checks the target in the raw projection; our proposal uses
      // the parsed block. Detect the mismatch on this exact snapshot, not by
      // re-reading, weakening preconditions, or keeping a second document.
      const replacement = this.scope.getStore()?.replacement;
      let normalizedReplacementId: string | undefined;
      if (replacement?.fileId === fileId) {
        const id = replacement.blockId;
        const parsed = collectIds(document as unknown as ObjectValue).get(id);
        if (parsed && !sameValue(collectIds(raw).get(id), parsed)) normalizedReplacementId = id;
      }
      // /snapshot has no sequence number. Expose a positive safe integer
      // derived from the exact Yjs state as the tool's optimistic revision.
      const stateHash = createHash("sha256").update(state).digest("hex");
      const revision = Number.parseInt(stateHash.slice(0, 13), 16) || 1;
      return { document, revision, epoch: payload.epoch, role: payload.role, stateHash, pdfRevision: payload.pdfRevision, normalizedReplacementId };
    } finally {
      shared.destroy();
    }
  }
}
