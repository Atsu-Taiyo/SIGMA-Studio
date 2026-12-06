import type { SharedTargetKind } from "./catalog";

export const AGENT_TOKEN_LABEL_MAX_LENGTH = 64;
export const AGENT_TOKEN_DEFAULT_DAYS = 90;
export const AGENT_TOKEN_MAX_DAYS = 365;
export const AGENT_TOKEN_MAX_NODES = 100;

export type AgentTokenAccess = "read" | "write";

export interface AgentToken {
  id: string;
  label: string;
  access: AgentTokenAccess;
  nodeIds: string[] | null;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateAgentToken {
  label: string;
  access: AgentTokenAccess;
  nodeIds?: string[] | null;
  expiresInDays?: number;
}

export interface CreatedAgentToken {
  token: AgentToken;
  secret: string;
}

export interface AgentTokenTarget {
  id: string;
  name: string;
  kind: SharedTargetKind;
  parentId: string | null;
}

export interface AgentTokenBridge {
  list(actorId: string): Promise<AgentToken[]>;
  create(actorId: string, input: CreateAgentToken): Promise<CreatedAgentToken>;
  revoke(actorId: string, id: string): Promise<AgentToken>;
  revokeAll(actorId: string): Promise<AgentToken[]>;
  targets(actorId: string): Promise<AgentTokenTarget[]>;
}

export function isAgentTokenLabel(value: string): boolean {
  return value.trim().length > 0 && Array.from(value).length <= AGENT_TOKEN_LABEL_MAX_LENGTH;
}

export function isAgentTokenLifetime(days: number): boolean {
  return Number.isInteger(days) && days >= 1 && days <= AGENT_TOKEN_MAX_DAYS;
}
