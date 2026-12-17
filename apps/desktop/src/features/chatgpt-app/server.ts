import { z } from "zod";
import { CollaborationHttpError, readResponseJson, responseError } from "@/features/collaboration/client/transport";
import { validateApproval, validateCatalogDelta, validateSnapshot } from "@/features/collaboration/client/response-validation";
import type { CatalogDelta, CatalogNode } from "@/features/collaboration/model/catalog";
import { fromBase64, MAX_DOCUMENT_BYTES, type MemberRole } from "@/features/collaboration/model/protocol";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import type { ObjectValue } from "@/features/collaboration/model/value";
import type { SigmaDocument } from "@/features/document";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import type { RefusalCode } from "./messages";

/**
 * How the tools reach the sharing server for the person who connected ChatGPT: a request to a path of
 * the collaboration Worker's agent API. The host (the Internal Worker) adds that person's authorization
 * itself, so this module never sees a secret, and the server applies its own scope, rate and creation
 * checks to every call, exactly as for an agent token (`AGENT_DOCUMENT_ROUTES`). A non-2xx answer is
 * returned, not thrown.
 * The routes are the ones `sigma.cjs` uses (`apps/desktop/cli/agent-client.ts`); nothing here adds to
 * the server contract.
 */
export type SigmaCollaboration = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * A refusal the tools explain to the person (`messages.ts` words it). `detail` is safe to show: it never
 * holds an internal ID or the server's raw answer.
 */
export class SigmaToolError extends Error {
  constructor(readonly code: RefusalCode, readonly detail?: string) {
    super(code);
  }
}

/**
 * Who is connected, as `/agent/whoami` tells. Only what the tools need is kept: the internal user and
 * grant IDs never leave this module (`z.object` drops them).
 */
const IdentitySchema = z.object({
  access: z.enum(["read", "write"]),
  canCreate: z.boolean().optional(),
  nodeIds: z.array(z.string()).nullable(),
  /** The name the person shows in Sigma Studio, when the host's server tells it. */
  displayName: z.string().trim().min(1).max(120).optional(),
});
export type SigmaIdentity = z.infer<typeof IdentitySchema>;

export interface SharedSnapshot {
  document: SigmaDocument;
  /** The server's projection as stored: preconditions hash this, never the parsed document. */
  raw: ObjectValue;
  epoch: number;
  role: MemberRole;
}

export interface Catalog {
  nodes: Map<string, CatalogNode>;
  /** Readable materials by their shared document ID. */
  materials: Map<string, CatalogNode>;
}

const DocumentReceiptSchema = z.object({
  nodeId: z.string().min(1),
  sharedDocumentId: z.string().min(1),
  state: z.enum(["initializing", "active"]),
});
export type DocumentReceipt = z.infer<typeof DocumentReceiptSchema>;

async function send(server: SigmaCollaboration, route: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await server(route, init);
  } catch {
    throw new SigmaToolError("SERVER_UNAVAILABLE");
  }
  if (!response.ok) throw await responseError(response, route);
  return response;
}

async function json<T>(server: SigmaCollaboration, route: string, limit: number, body?: unknown): Promise<T> {
  const init = body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  };
  return readResponseJson<T>(await send(server, route, init), limit);
}

export async function whoami(server: SigmaCollaboration): Promise<SigmaIdentity> {
  const parsed = IdentitySchema.safeParse(await json<unknown>(server, "/agent/whoami", 64 * 1024));
  if (!parsed.success) throw new SigmaToolError("INVALID_SERVER_RESPONSE");
  return parsed.data;
}

/** Every material and folder the person may read, as one view for the call. */
export async function loadCatalog(server: SigmaCollaboration): Promise<Catalog> {
  const delta = await json<CatalogDelta>(server, "/catalog/delta", 8 * 1024 * 1024, { since: 0, knownIds: [] });
  try {
    validateCatalogDelta(delta);
  } catch {
    throw new SigmaToolError("INVALID_SERVER_RESPONSE");
  }
  const readable = delta.nodes.filter((node) => node.state === "active" && node.capabilities.read);
  const nodes = new Map<string, CatalogNode>(readable.map((node) => [node.id, node]));
  const materials = new Map<string, CatalogNode>(readable.flatMap((node) =>
    node.kind === "document" && node.sharedDocumentId ? [[node.sharedDocumentId, node] as const] : []));
  return { nodes, materials };
}

export async function readSnapshot(server: SigmaCollaboration, materialId: string): Promise<SharedSnapshot> {
  const payload = await json<{ state: string; epoch: number; role: MemberRole }>(
    server, `/documents/${encodeURIComponent(materialId)}/snapshot`, MAX_DOCUMENT_BYTES * 2,
  );
  try {
    validateSnapshot(payload, materialId);
  } catch {
    throw new SigmaToolError("INVALID_SERVER_RESPONSE");
  }
  const shared = new SharedDocument(fromBase64(payload.state, MAX_DOCUMENT_BYTES));
  try {
    const raw = shared.project();
    let document: SigmaDocument;
    try {
      document = parseSigmaDocument(raw);
    } catch {
      throw new SigmaToolError("DOCUMENT_UNSUPPORTED");
    }
    return { document, raw, epoch: payload.epoch, role: payload.role };
  } finally {
    shared.destroy();
  }
}

/** Reserves a new material (`POST /documents`); the same `operationId` returns the same reservation. */
export async function reserveMaterial(
  server: SigmaCollaboration, input: { operationId: string; title: string; parentId: string | null },
): Promise<DocumentReceipt> {
  const parsed = DocumentReceiptSchema.safeParse(await json<unknown>(server, "/documents", 65536, input));
  if (!parsed.success) throw new SigmaToolError("INVALID_SERVER_RESPONSE");
  return parsed.data;
}

export async function initializeMaterial(
  server: SigmaCollaboration, materialId: string, input: { operationId: string; document: unknown },
): Promise<void> {
  const value = await json<{ seq?: unknown }>(server, `/documents/${encodeURIComponent(materialId)}/initialize`, 65536, input);
  if (value?.seq !== 0) throw new SigmaToolError("INVALID_SERVER_RESPONSE");
}

/**
 * Sends an AI edit for the server to check and apply (`POST /documents/:id/approve`), as a desktop
 * approval and `sigma.cjs` do. The server keeps a protected version before the first agent edit.
 */
export async function approveDrafts(
  server: SigmaCollaboration,
  materialId: string,
  approval: { operationId: string; epoch: number; preconditions: { id: string; hash: string }[]; drafts: unknown[] },
): Promise<void> {
  const receipt = await json<unknown>(server, `/documents/${encodeURIComponent(materialId)}/approve`, MAX_DOCUMENT_BYTES * 2, {
    operationId: approval.operationId,
    preconditions: approval.preconditions,
    drafts: approval.drafts,
    protocol: 1,
    epoch: approval.epoch,
  });
  try {
    validateApproval(receipt, approval.operationId);
  } catch {
    throw new SigmaToolError("INVALID_SERVER_RESPONSE");
  }
}

/** The refusal a failure stands for. Codes come from the server (`apps/collaboration/src/refusal-reason.ts` in Internal). */
export function describeServerFailure(error: unknown): SigmaToolError {
  if (error instanceof SigmaToolError) return error;
  if (error instanceof CollaborationHttpError) {
    const known: RefusalCode[] = [
      "NOT_FOUND", "FREE_DOCUMENT_LIMIT", "AGENT_CREATION_LIMIT", "AGENT_APPROVAL_LIMIT", "PROPOSAL_CONFLICT",
      "EPOCH_CHANGED", "DOCUMENT_LIMIT", "PAYLOAD_LIMIT", "EDITOR_REQUIRED", "CREATION_EXPIRED",
    ];
    const code = known.find((item) => item === error.message);
    if (code) return new SigmaToolError(code);
    if (error.status === 401) return new SigmaToolError("AUTH_REQUIRED");
    if (error.status === 403) return new SigmaToolError("FORBIDDEN");
    if (error.status === 404) return new SigmaToolError("NOT_FOUND");
    if (error.status === 429) return new SigmaToolError("RATE_LIMITED");
    if (error.status >= 500) return new SigmaToolError("SERVER_UNAVAILABLE");
    return new SigmaToolError("REFUSED");
  }
  return new SigmaToolError("UNEXPECTED");
}
