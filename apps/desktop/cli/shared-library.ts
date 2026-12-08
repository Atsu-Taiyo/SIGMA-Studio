import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import path from "node:path";
import { validateApproval, validateCatalogDelta, validateSnapshot } from "@/features/collaboration/client/response-validation";
import { readResponseBytes } from "@/features/collaboration/client/transport";
import type { CatalogDelta, CatalogNode } from "@/features/collaboration/model/catalog";
import { fromBase64, MAX_ASSET_BYTES, MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { MemberRole } from "@/features/collaboration/model/protocol";
import type { SigmaDocument } from "@/features/document";
import { SHARED_ITEMS_WORKSPACE_ID } from "@/lib/runtime/shared-catalog";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { prepareSharedAssets } from "../electron/collaboration/shared-assets";
import type { SharedProposalSessions } from "../electron/collaboration/proposal-approval";
import { LocalSigmaDocStore, type LocalDocumentMetadata, type LocalWorkspaceOverview } from "../electron/local-sigma-doc-store";
import { AgentCliError, type AgentClient } from "./agent-client";

interface SharedSnapshot {
  document: SigmaDocument;
  epoch: number;
  revision: number;
  role: MemberRole;
}

interface ToolLibrary {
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

/** The image types the app stores (`SUPPORTED_OVERLAY_IMAGE_MIME_TYPES`), told apart by their bytes. */
function imageType(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 4096));
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (/<svg[\s>]/u.test(head.toString("utf8"))) return "image/svg+xml";
  return undefined;
}

function fileMetadata(library: ToolLibrary, node: CatalogNode, snapshot?: SharedSnapshot): LocalDocumentMetadata {
  const fileId = node.sharedDocumentId!;
  return {
    fileId,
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
  async run<T>(callback: () => Promise<T>): Promise<T> {
    return this.scope.run(await this.loadCatalog(), callback);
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
      pending = this.fetchSnapshot(fileId);
      library.snapshots.set(fileId, pending);
    }
    return pending;
  }

  async readSvgSource(fileId: string, source: string): Promise<string | undefined> {
    const bytes = await this.readAsset(fileId, source);
    return bytes && `data:image/svg+xml;base64,${Buffer.from(bytes).toString("base64")}`;
  }

  /** A stored image as a data URL of its own type, for drawing the material outside the app. */
  async readImageSource(fileId: string, source: string): Promise<string | undefined> {
    const bytes = await this.readAsset(fileId, source);
    const type = bytes && imageType(bytes);
    return type && `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
  }

  private async readAsset(fileId: string, source: string): Promise<Uint8Array | undefined> {
    const match = /^sigma-doc-storage:\/\/([0-9a-f]{64})$/u.exec(source);
    if (!match) return undefined;
    await this.node(fileId);
    const response = await this.client.request(`/documents/${encodeURIComponent(fileId)}/assets/${match[1]}`);
    const bytes = await readResponseBytes(response, MAX_ASSET_BYTES);
    if (createHash("sha256").update(bytes).digest("hex") !== match[1]) {
      throw new AgentCliError("INVALID_ASSET_RESPONSE", "共有画像の内容が保存時のハッシュと一致しません。");
    }
    return bytes;
  }

  sessions(fileId: string, epoch: number): SharedProposalSessions {
    let current: SharedSnapshot | undefined;
    const refresh = async () => {
      const snapshot = await this.fetchSnapshot(fileId);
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
        await this.client.whoami();
        const route = `/documents/${encodeURIComponent(fileId)}`;
        const prepared = await prepareSharedAssets(approval, async (assetId, image) => {
          const response = await this.client.request(`${route}/assets/${assetId}`, {
            method: "PUT",
            headers: { "Content-Type": image.type },
            body: image.bytes,
          });
          await response.body?.cancel();
        });
        const receipt = await this.client.json<{ update: string; operationId: string; seq: number }>(
          `${route}/approve`, MAX_DOCUMENT_BYTES * 2, { ...prepared, protocol: 1, epoch },
        );
        validateApproval(receipt, approval.operationId);
        await refresh();
        return { seq: receipt.seq };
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

  private async overview(workspaceId?: string | null): Promise<LocalWorkspaceOverview> {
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

  private async fetchSnapshot(fileId: string): Promise<SharedSnapshot> {
    await this.node(fileId);
    const payload = await this.client.json<{ state: string; epoch: number; role: MemberRole }>(
      `/documents/${encodeURIComponent(fileId)}/snapshot`, MAX_DOCUMENT_BYTES * 2,
    );
    validateSnapshot(payload, fileId);
    const state = fromBase64(payload.state, MAX_DOCUMENT_BYTES);
    const shared = new SharedDocument(state);
    try {
      const document = parseSigmaDocument(shared.project());
      // /snapshot has no sequence number. Expose a positive safe integer
      // derived from the exact Yjs state as the tool's optimistic revision.
      const revision = Number.parseInt(createHash("sha256").update(state).digest("hex").slice(0, 13), 16) || 1;
      return { document, revision, epoch: payload.epoch, role: payload.role };
    } finally {
      shared.destroy();
    }
  }
}
