import type { SharedTargetKind } from "./catalog";

export const AGENT_TOKEN_LABEL_MAX_LENGTH = 64;
export const AGENT_TOKEN_DEFAULT_DAYS = 90;
export const AGENT_TOKEN_MAX_DAYS = 365;
export const AGENT_TOKEN_MAX_NODES = 100;

export type AgentTokenAccess = "read" | "write";

export interface AgentToken {
  canCreate?: boolean;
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
  canCreate?: boolean;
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

/** The account's tokens as the server lists them (`readAgentTokenList`). */
export interface AgentTokenList {
  tokens: AgentToken[];
  /**
   * Listed tokens left out because this app cannot read what manages them (their id, access, scope or dates).
   * Revoking all still revokes them: the server revokes every token of the account.
   */
  unreadable: number;
}

export interface AgentTokenBridge {
  list(actorId: string): Promise<AgentTokenList>;
  create(actorId: string, input: CreateAgentToken): Promise<CreatedAgentToken>;
  revoke(actorId: string, id: string): Promise<AgentToken>;
  revokeAll(actorId: string): Promise<AgentTokenList>;
  targets(actorId: string): Promise<AgentTokenTarget[]>;
}

/**
 * Whether a name typed into the issue form may be sent. Only for that form: the server keeps names it refuses
 * (spaces only, Internal #40), and a listed token is managed whatever its name (`hasVisibleAgentTokenName`).
 */
export function isAgentTokenLabel(value: string): boolean {
  return value.trim().length > 0 && Array.from(value).length <= AGENT_TOKEN_LABEL_MAX_LENGTH;
}

export function isAgentTokenLifetime(days: number): boolean {
  return Number.isInteger(days) && days >= 1 && days <= AGENT_TOKEN_MAX_DAYS;
}

/** Whether a listed token's name shows anything. A name of spaces, or of invisible characters, is shown as unnamed. */
export function hasVisibleAgentTokenName(label: string): boolean {
  return !/^[\p{White_Space}\p{Cc}\p{Cf}]*$/u.test(label);
}
