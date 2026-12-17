import { createTranslator } from "@/lib/i18n";

/**
 * What the tools tell the person, in the language of their ChatGPT session (`ai.chatgptApp` in the
 * dictionaries). Refusals are keyed by a stable code (`SigmaToolError.code`); none names a price, a plan
 * or an upgrade, which the ChatGPT app guidelines forbid, so a reached limit is stated only as a limit.
 */

export type AppLocale = "ja" | "en";

export const REFUSAL_CODES = [
  "SERVER_UNAVAILABLE", "INVALID_SERVER_RESPONSE", "DOCUMENT_UNSUPPORTED", "NOT_FOUND", "FREE_DOCUMENT_LIMIT",
  "AGENT_CREATION_LIMIT", "AGENT_APPROVAL_LIMIT", "PROPOSAL_CONFLICT", "EPOCH_CHANGED", "DOCUMENT_LIMIT", "PAYLOAD_LIMIT",
  "EDITOR_REQUIRED", "CREATION_EXPIRED", "AUTH_REQUIRED", "FORBIDDEN", "RATE_LIMITED", "REFUSED", "UNEXPECTED",
  "CREATION_FORBIDDEN", "READ_ONLY", "FOLDER_REQUIRED", "FOLDER_FORBIDDEN", "NOTHING_TO_ADD", "NO_BODY", "INVALID_CONTENT",
  "BLOCK_OUT_OF_RANGE", "INVALID_INPUT",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

export function refusalMessage(code: RefusalCode, locale: AppLocale): string {
  return createTranslator(locale, "ai")(`chatgptApp.refusal.${code}`);
}

/** The text part of a successful result. ChatGPT reads `structuredContent`; this is the short human summary. */
export function summaries(locale: AppLocale) {
  const t = createTranslator(locale, "ai");
  return {
    listed: (total: number, shown: number) => total > shown ? t("chatgptApp.listedNewest", { total, shown }) : t("chatgptApp.listed", { total }),
    found: (count: number) => count ? t("chatgptApp.found", { count }) : t("chatgptApp.notFound"),
    read: (title: string, from: number, to: number, total: number) => t("chatgptApp.read", { title, from, to, total }),
    created: (title: string, url: string) => t("chatgptApp.created", { title, url }),
    added: (title: string, count: number, url: string) => t("chatgptApp.added", { title, count, url }),
    profile: (name: string | null, count: number) => name ? t("chatgptApp.profileNamed", { name, count }) : t("chatgptApp.profile", { count }),
    sharedWithMe: t("chatgptApp.sharedWithMe"),
  };
}
