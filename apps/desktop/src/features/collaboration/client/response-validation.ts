import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { isObject } from "@/features/collaboration/model/value";
import { AGENT_TOKEN_LABEL_MAX_LENGTH, type AgentToken, type AgentTokenList } from "@/features/collaboration/model/agent-tokens";
import type { SharedBackup } from "@/features/collaboration/model/bridge";
import { z } from "zod";

const integer = (value: unknown, minimum = 0): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
export const isRemoteId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
const role = (value: unknown) => typeof value === "string" && ["owner", "admin", "editor", "viewer"].includes(value);
const capabilityKeys = ["read", "editDocument", "createChildren", "rename", "move", "deleteDescendants", "invite", "manageEditorViewer", "appointAdmin", "stopRootShare", "deleteRootShare", "restoreDocument", "startHierarchyShare"];
const validCapabilities = (value: unknown) => isObject(value) && capabilityKeys.every(key => typeof value[key] === "boolean");

export function validateDocumentIdentity(value: unknown): void {
  if (!isObject(value) || !isRemoteId(value.id) || !integer(value.epoch, 1)) throw new Error("INVALID_DOCUMENT_RESPONSE");
}
export function validateSnapshot(value: unknown, documentId: string, requireRole = true): void {
  if (!isObject(value) || typeof value.state !== "string" || !integer(value.epoch, 1)
    || ((requireRole || value.role !== undefined) && !role(value.role))
    || (value.protocol !== undefined && value.protocol !== 1)) throw new Error("INVALID_SNAPSHOT_RESPONSE");
  try {
    const document = new SharedDocument(fromBase64(value.state, MAX_DOCUMENT_BYTES));
    try {
      const identity = document.identity();
      if (identity.sharedDocumentId !== documentId || identity.epoch !== value.epoch || identity.protocol !== 1)
        throw new Error("INVALID_SNAPSHOT_RESPONSE");
    } finally { document.destroy(); }
  } catch { throw new Error("INVALID_SNAPSHOT_RESPONSE"); }
}
export function validateSync(value: unknown, epoch: number): void {
  if (!isObject(value) || typeof value.update !== "string" || !role(value.role)
    || (value.epoch !== undefined && value.epoch !== epoch)
    || (value.protocol !== undefined && value.protocol !== 1)) throw new Error("INVALID_SYNC_RESPONSE");
}
/** Validate the whole response before removing any durable outbox entry. */
export function validateAcknowledgements(value: unknown, operationIds: string[]): void {
  if (!isObject(value) || !Array.isArray(value.acks) || value.acks.length !== operationIds.length)
    throw new Error("INVALID_ACK");
  for (let index = 0; index < operationIds.length; index++) {
    const ack = value.acks[index];
    if (!isObject(ack) || ack.operationId !== operationIds[index] || !integer(ack.seq, 1)) throw new Error("INVALID_ACK");
  }
}
export function validateApproval(value: unknown, operationId: string): void {
  if (!isObject(value) || typeof value.update !== "string" || value.operationId !== operationId || !integer(value.seq, 1)) throw new Error("INVALID_ACK");
}
export function validBackup(value: unknown): value is SharedBackup {
  return isObject(value)
    && typeof value.id === "string" && /^[a-f0-9-]{36}$/i.test(value.id)
    && integer(value.epoch, 1)
    && typeof value.created_at === "string" && Number.isFinite(Date.parse(value.created_at))
    && (value.kind === undefined || value.kind === "auto" || value.kind === "manual" || value.kind === "restore")
    && (value.protectedFromAgent === undefined || typeof value.protectedFromAgent === "boolean");
}
export function validateCatalogDelta(value: unknown): void {
  if (!isObject(value) || !integer(value.revision) || !Array.isArray(value.nodes) || !Array.isArray(value.tombstones))
    throw new Error("INVALID_CATALOG_RESPONSE");
  for (const node of value.nodes) {
    if (!isObject(node) || !isRemoteId(node.id) || !isRemoteId(node.ownerId) || !isRemoteId(node.createdBy)
      || (node.parentId !== null && !isRemoteId(node.parentId))
      || (node.sharedDocumentId !== null && !isRemoteId(node.sharedDocumentId))
      || typeof node.kind !== "string" || !["workspace", "folder", "document"].includes(node.kind)
      || typeof node.state !== "string" || !["initializing", "active", "stopped", "deleted"].includes(node.state)
      || !role(node.role) || !integer(node.revision) || !integer(node.titleVersion)
      || typeof node.isShareRoot !== "boolean" || typeof node.name !== "string" || Array.from(node.name).length > 240
      || (node.createdAt !== undefined && typeof node.createdAt !== "string")
      || (node.updatedAt !== undefined && typeof node.updatedAt !== "string")
      || !validCapabilities(node.capabilities))
      throw new Error("INVALID_CATALOG_RESPONSE");
    if (node.kind === "document" && node.sharedDocumentId === null) throw new Error("INVALID_CATALOG_RESPONSE");
  }
  for (const item of value.tombstones)
    if (!isObject(item) || !isRemoteId(item.id) || item.deleted !== true || !integer(item.revision)) throw new Error("INVALID_CATALOG_RESPONSE");
}

const agentTokenId = z.string().refine(isRemoteId);
const agentTokenTimestamp = z.iso.datetime({ offset: true });
/**
 * One token as the server returns it. Its name is taken as the server kept it: the server keeps names the issue
 * form refuses (`isAgentTokenLabel`; spaces only, Internal #40), and such a token must stay manageable. A name
 * that is no string is empty, and one longer than the server allows is cut to that length.
 */
const agentToken = z.object({
  id: agentTokenId,
  label: z.string().catch("").transform(label => Array.from(label).slice(0, AGENT_TOKEN_LABEL_MAX_LENGTH).join("")),
  access: z.enum(["read", "write"]),
  canCreate: z.boolean().optional(),
  nodeIds: z.array(agentTokenId).nullable(),
  createdAt: agentTokenTimestamp,
  expiresAt: agentTokenTimestamp,
  lastUsedAt: agentTokenTimestamp.nullable(),
  revokedAt: agentTokenTimestamp.nullable(),
});
// Each token is read on its own (`readAgentTokens`): one this app cannot read must not hide the others.
const agentTokenListResponse = z.object({ tokens: z.array(z.unknown()) });
const agentTokenRevokeResponse = z.object({ token: agentToken });
const agentTokenCreateResponse = agentTokenRevokeResponse.extend({
  // A 32-byte base64url value has 43 symbols and two zero padding bits in its last symbol.
  secret: z.string().regex(/^sga_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
});

function parseAgentTokenResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  // Validation errors must never echo an issuance response to IPC or logs.
  if (!parsed.success) throw new Error("INVALID_AGENT_TOKEN_RESPONSE");
  return parsed.data;
}

/**
 * The listed tokens this app can manage. A token whose id, access, scope or dates it cannot read is left out and
 * counted, so the others can still be revoked one by one, and revoking all still covers it.
 */
export function readAgentTokenList(value: unknown): AgentTokenList {
  const tokens: AgentToken[] = [];
  const ids = new Set<string>();
  let unreadable = 0;
  for (const entry of parseAgentTokenResponse(agentTokenListResponse, value).tokens) {
    const parsed = agentToken.safeParse(entry);
    if (!parsed.success) unreadable += 1;
    else if (!ids.has(parsed.data.id)) {
      ids.add(parsed.data.id);
      tokens.push(parsed.data);
    }
  }
  return { tokens, unreadable };
}

export function readAgentTokenCreation(value: unknown) {
  const created = parseAgentTokenResponse(agentTokenCreateResponse, value);
  if (created.token.revokedAt !== null) throw new Error("INVALID_AGENT_TOKEN_RESPONSE");
  return created;
}

export function readAgentTokenRevocation(value: unknown, id: string) {
  const { token } = parseAgentTokenResponse(agentTokenRevokeResponse, value);
  if (token.id !== id || token.revokedAt === null) throw new Error("INVALID_AGENT_TOKEN_RESPONSE");
  return token;
}

export function readAgentTokenRevocations(value: unknown): AgentTokenList {
  const list = readAgentTokenList(value);
  if (list.tokens.some(token => token.revokedAt === null)) throw new Error("INVALID_AGENT_TOKEN_RESPONSE");
  return list;
}
