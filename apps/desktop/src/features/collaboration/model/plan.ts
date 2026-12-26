import { ipcFailureReason } from "@/lib/ipc-failure-reason";
import type { ServerCollaborationCapabilities } from "./catalog";

/**
 * Hosted plan terms shown by the paywall. Prices are presented in USD
 * only; there is intentionally no local-currency conversion. Checkout is not
 * implemented yet, so these values never decide server authorization.
 */
export const FREE_PLAN = {
  priceUsd: 0,
} as const;

export const PRO_PLAN = {
  priceUsd: 9,
  collaboratorLimit: 15,
} as const;

/** What the free plan already allows; Pro lists only what it adds. */
export const FREE_PLAN_FEATURES = [
  "editing",
  "documentSharing",
  "joining",
  "basicRoles",
] as const;
export type FreePlanFeature = (typeof FREE_PLAN_FEATURES)[number];

export const PRO_PLAN_FEATURES = [
  "collaborators",
  "unlimitedDocuments",
  "workspaceSharing",
  "roles",
  // 内蔵AI (SIGMA AI) の利用枠。枠の大きさは中継の表が決める (docs/sigma-ai.md の「利用枠」)。
  "sigmaAi",
] as const;
export type ProPlanFeature = (typeof PRO_PLAN_FEATURES)[number];

/** `unavailable` means this server does not offer hierarchy sharing at all. */
export type CollaborationPlanState = "unavailable" | "free" | "trial" | "pro";

export function collaborationPlanState(
  capabilities: ServerCollaborationCapabilities | undefined,
): CollaborationPlanState {
  if (!capabilities?.hierarchySharingEnabled) return "unavailable";
  if (capabilities.hierarchyShareSource === "entitlement") return "pro";
  if (capabilities.hierarchyShareSource === "trial") return "trial";
  return "free";
}

/**
 * Folder and workspace sharing is the plan boundary. Individual documents stay
 * free, and a server that disables hierarchy sharing is not an upgrade case.
 */
export function hierarchyShareNeedsUpgrade(
  capabilities: ServerCollaborationCapabilities | undefined,
): boolean {
  return capabilities?.hierarchySharingEnabled === true && !capabilities.canStartHierarchyShare;
}

export function formatUsd(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Why the paywall opened. The paywall states this reason first, so a blocked
 * action always explains itself where the upgrade is offered.
 */
export type PlanPaywallReason = "hierarchyShare" | "documentLimit" | "participantLimit" | "adminRole";

/**
 * Maps a failed owner-side sharing action to the paywall reason, or `null` when
 * the failure is not about the plan. The whole code decides: `DOCUMENT_LIMIT`,
 * a part of `FREE_DOCUMENT_LIMIT`, says that one material is too large
 * (`unshareable.ts`). `PRO_REQUIRED` is ambiguous on the server (hierarchy share
 * or admin role), so the caller says what it attempted.
 */
export function planPaywallReasonFromError(
  error: unknown,
  attempted: "hierarchyShare" | "documentShare" | "adminRole" | "invite",
): PlanPaywallReason | null {
  const code = ipcFailureReason(error);
  if (code === "FREE_DOCUMENT_LIMIT") return "documentLimit";
  if (code === "PARTICIPANT_LIMIT") return "participantLimit";
  if (code === "PRO_REQUIRED" && (attempted === "adminRole" || attempted === "hierarchyShare")) return attempted;
  return null;
}

/**
 * Free owners have one participant seat; seats are counted when an invitation is
 * accepted. Creating another invitation once the seat is taken cannot succeed, so
 * the paywall opens at the attempt instead of failing later for the invitee.
 */
export function freeParticipantSeatTaken(
  capabilities: ServerCollaborationCapabilities | undefined,
  participants: readonly { role: string }[],
): boolean {
  if (collaborationPlanState(capabilities) !== "free") return false;
  const limit = capabilities?.participantLimit;
  if (typeof limit !== "number") return false;
  return participants.filter((participant) => participant.role !== "owner").length >= limit;
}
