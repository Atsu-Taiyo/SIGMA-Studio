import { randomUUID } from "node:crypto";
import { assertReadPreconditions, type ReadPrecondition } from "@/features/collaboration/model/approval";
import type { CatalogNode } from "@/features/collaboration/model/catalog";
import { toBase64 } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { ParagraphNode, SigmaBlock, SigmaDocument } from "@/features/document";
import { createAiEditSessionDocumentDraft, type AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { createBlankDocument } from "@/lib/blank-document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";

/**
 * A sharing server in memory. Materials are real Yjs documents, and an approval is checked and replayed
 * the way the Internal Worker does (`room.ts`): read preconditions, then `createAiEditSessionDocumentDraft`.
 */
export class FakeChatGptAppServer {
  identity: Record<string, unknown> = {
    userId: "user-internal-1", tokenId: "grant-internal-1", label: "ChatGPT", access: "write", canCreate: true,
    nodeIds: null, expiresAt: "2030-01-01T00:00:00Z", serverRevision: "fixture",
  };
  nodes: CatalogNode[] = [];
  documents = new Map<string, SharedDocument>();
  roles = new Map<string, "owner" | "viewer">();
  requests: { route: string; body?: Record<string, unknown> }[] = [];
  refuse = new Map<string, { status: number; error: string }>();
  reservations = new Map<string, { nodeId: string; sharedDocumentId: string; initialized: boolean }>();

  addNode(node: Partial<CatalogNode> & Pick<CatalogNode, "kind" | "name">): CatalogNode {
    const full = {
      id: randomUUID(), parentId: null, isShareRoot: false, ownerId: "owner-internal", createdBy: "owner-internal",
      sharedDocumentId: null, state: "active", role: "owner", titleVersion: 1, revision: 1,
      createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
      capabilities: {
        read: true, editDocument: true, createChildren: true, rename: true, move: true, deleteDescendants: true, invite: true,
        manageEditorViewer: true, appointAdmin: true, stopRootShare: true, deleteRootShare: true, restoreDocument: true, startHierarchyShare: true,
      },
      ...node,
    } as CatalogNode;
    this.nodes.push(full);
    return full;
  }

  addMaterial(name: string, content: SigmaBlock[], extra: Partial<CatalogNode> = {}): { node: CatalogNode; id: string } {
    const id = randomUUID();
    const document = { ...createBlankDocument(name), content };
    const shared = new SharedDocument();
    shared.initialize(JSON.parse(JSON.stringify(parseSigmaDocument(document))) as ObjectValue, { sharedDocumentId: id, epoch: 1 });
    this.documents.set(id, shared);
    return { node: this.addNode({ kind: "document", name, sharedDocumentId: id as CatalogNode["sharedDocumentId"], ...extra }), id };
  }

  project(id: string): SigmaDocument {
    return parseSigmaDocument(this.documents.get(id)!.project());
  }

  async request(route: string, init: RequestInit = {}): Promise<Response> {
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    this.requests.push({ route, body });
    for (const [prefix, refusal] of this.refuse) {
      if (route.startsWith(prefix)) return Response.json({ error: refusal.error }, { status: refusal.status });
    }
    if (route === "/agent/whoami") return Response.json(this.identity);
    if (route === "/catalog/delta") return Response.json({ revision: 1, nodes: this.nodes, tombstones: [] });
    if (route === "/documents") {
      const operationId = String(body!.operationId);
      let reservation = this.reservations.get(operationId);
      if (!reservation) {
        const sharedDocumentId = randomUUID();
        const node = this.addNode({ kind: "document", name: String(body!.title), parentId: (body!.parentId as CatalogNode["parentId"]) ?? null,
          sharedDocumentId: sharedDocumentId as CatalogNode["sharedDocumentId"] });
        reservation = { nodeId: node.id, sharedDocumentId, initialized: false };
        this.reservations.set(operationId, reservation);
      }
      return Response.json({ nodeId: reservation.nodeId, sharedDocumentId: reservation.sharedDocumentId,
        state: reservation.initialized ? "active" : "initializing" });
    }
    const match = /^\/documents\/([^/]+)\/(snapshot|initialize|approve)$/u.exec(route);
    if (!match) return Response.json({ error: "NOT_FOUND" }, { status: 404 });
    const [, id, action] = match;
    if (action === "initialize") {
      const reservation = [...this.reservations.values()].find((item) => item.sharedDocumentId === id)!;
      const shared = new SharedDocument();
      shared.initialize(body!.document as ObjectValue, { sharedDocumentId: id, epoch: 1 });
      this.documents.set(id, shared);
      reservation.initialized = true;
      return Response.json({ seq: 0 });
    }
    const shared = this.documents.get(id);
    if (!shared) return Response.json({ error: "NOT_FOUND" }, { status: 404 });
    if (action === "snapshot") {
      return Response.json({ state: toBase64(shared.snapshot()), epoch: 1, role: this.roles.get(id) ?? "owner" });
    }
    const before = shared.project();
    try {
      const checked = await assertReadPreconditions(before, body!.preconditions as ReadPrecondition[]);
      let next = parseSigmaDocument(before);
      for (const draft of body!.drafts as AiEditSessionDraft[]) {
        for (const operation of draft.operations) {
          const existing = next.content.some((block) => block.id === operation.targetId);
          if (existing && !checked.has(operation.targetId) && !draft.operations.some((other) => "insertedBlock" in other && other.insertedBlock.id === operation.targetId)) {
            return Response.json({ error: "MISSING_PRECONDITION" }, { status: 400 });
          }
        }
        next = createAiEditSessionDocumentDraft(next, null, draft).nextDocument;
      }
      shared.change(before, JSON.parse(JSON.stringify(next)) as ObjectValue);
    } catch (error) {
      if (error instanceof Error && error.message === "PROPOSAL_CONFLICT") return Response.json({ error: "PROPOSAL_CONFLICT" }, { status: 409 });
      throw error;
    }
    return Response.json({ update: "", operationId: body!.operationId, seq: 1 });
  }
}

export const paragraph = (id: string, text: string, tex?: string): ParagraphNode => ({
  type: "paragraph", id,
  children: [{ type: "text", text }, ...(tex ? [{ type: "mathInline" as const, id: `${id}_m`, tex, display: "inline" as const }] : [])],
});
