import { spawn } from "node:child_process";
import { googleAuthorization } from "../electron/collaboration/oauth";
import {
  ACCOUNT_DELETION_SUPPORT_CONTACT,
  ACCOUNT_DELETION_SUPPORT_URL,
  accountDeletionNeeds,
  deleteAccount,
  previewAccountDeletion,
  readAccountDeletionFetchResponse,
  type AccountDeletionFailure,
  type AccountDeletionPreview,
  type AccountDeletionTransport,
} from "@/features/collaboration/model/account-deletion";
import { agentServerOrigin } from "./agent-client";

declare const __SIGMA_CLI_SUPABASE_URL__: string | null | undefined;
declare const __SIGMA_CLI_SUPABASE_ANON_KEY__: string | null | undefined;

/**
 * `sigma account delete`: the same deletion as the app's account menu (`account-deletion.ts`).
 * The server refuses agent tokens here, so the account owner signs in with Google in the browser
 * (the app's loopback flow). The sign-in is used for this one command and never stored.
 */
export interface AccountDeleteOptions {
  yes: boolean;
  deleteSharedMaterials: boolean;
  cancelSubscription: boolean;
}

export type AccountCommandResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: string; message: string; nextAction: string; retryable: boolean; details?: Record<string, unknown> };

interface SignedIn {
  transport: AccountDeletionTransport;
  /** Ends this sign-in's session when the account still exists. */
  signOut(): Promise<void>;
}

function supabaseConfig(): { authUrl: string; publicKey: string } {
  const authUrl = process.env.SIGMA_SUPABASE_URL
    ?? (typeof __SIGMA_CLI_SUPABASE_URL__ === "string" ? __SIGMA_CLI_SUPABASE_URL__ : null);
  const publicKey = process.env.SIGMA_SUPABASE_ANON_KEY
    ?? (typeof __SIGMA_CLI_SUPABASE_ANON_KEY__ === "string" ? __SIGMA_CLI_SUPABASE_ANON_KEY__ : null);
  if (!authUrl || !publicKey) throw new AccountCommandError("AUTH_CONFIG_REQUIRED",
    "SIGMA_SUPABASE_URL と SIGMA_SUPABASE_ANON_KEY にサインインの接続先を指定してください。");
  try {
    const url = new URL(authUrl);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)))
      throw new Error();
    return { authUrl: url.origin, publicKey };
  } catch {
    throw new AccountCommandError("AUTH_CONFIG_INVALID", "SIGMA_SUPABASE_URL は HTTPS のオリジンで指定してください。");
  }
}

export class AccountCommandError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function openBrowser(url: string): Promise<void> {
  process.stderr.write(`ブラウザで Google にサインインしてください。開かないときは、このコンピューターのブラウザで次の URL を開いてください。\n${url}\n`);
  const [command, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  try {
    const child = spawn(command, args as string[], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch { /* The URL is printed above. */ }
  return Promise.resolve();
}

/** Signs in with Google in the browser and returns a transport carrying that sign-in. */
export async function signInForAccount(): Promise<SignedIn> {
  const apiUrl = agentServerOrigin();
  const { authUrl, publicKey } = supabaseConfig();
  const login = new AbortController();
  const cancel = () => login.abort();
  process.once("SIGINT", cancel);
  let code: string, verifier: string;
  try {
    ({ code, verifier } = await googleAuthorization(authUrl, openBrowser, login.signal));
  } finally {
    process.removeListener("SIGINT", cancel);
  }
  const response = await fetch(`${authUrl}/auth/v1/token?grant_type=pkce`, {
    method: "POST",
    headers: { apikey: publicKey, "Content-Type": "application/json" },
    body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const tokens = await response.json().catch(() => null) as { access_token?: unknown } | null;
  if (!response.ok || typeof tokens?.access_token !== "string") throw new AccountCommandError("AUTH_FAILED", "Google のサインインに失敗しました。");
  const access = tokens.access_token;
  return {
    transport: async ({ method, route, body }) => readAccountDeletionFetchResponse(await fetch(new URL(route, apiUrl), {
      method,
      headers: { Authorization: `Bearer ${access}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    })),
    signOut: async () => {
      await fetch(`${authUrl}/auth/v1/logout?scope=local`, {
        method: "POST", headers: { apikey: publicKey, Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(5000), redirect: "error",
      }).then(response => response.body?.cancel()).catch(() => {});
    },
  };
}

const SUPPORT = `解決しないときは ${ACCOUNT_DELETION_SUPPORT_CONTACT} へ連絡してください（${ACCOUNT_DELETION_SUPPORT_URL}）。`;

function failure(result: AccountDeletionFailure): AccountCommandResult {
  switch (result.state) {
    case "unavailable":
      return { ok: false, code: "ACCOUNT_DELETION_UNAVAILABLE", retryable: false,
        message: "接続先のサーバーでは、アカウントの削除をまだ使えません。何も削除していません。",
        nextAction: `削除を希望するときは、サインインに使ったメールアドレスから ${ACCOUNT_DELETION_SUPPORT_CONTACT} へ連絡してください（${ACCOUNT_DELETION_SUPPORT_URL}）。` };
    case "signed-out":
      return { ok: false, code: "AUTH_REQUIRED", retryable: true,
        message: "サインインの期限が切れました。何も削除していません。", nextAction: "同じコマンドをもう一度実行して、サインインし直してください。" };
    case "rejected":
      return { ok: false, code: result.code, retryable: false, message: "アカウントを削除できませんでした。何も削除していません。", nextAction: SUPPORT };
    case "interrupted":
      return { ok: false, code: "ACCOUNT_DELETION_INTERRUPTED", retryable: true,
        message: "削除が途中で止まったかもしれません。",
        nextAction: `同じコマンドをもう一度実行すると、続きから最後まで削除します。${SUPPORT}`,
        ...(result.retryAfterMs ? { details: { retryAfterSeconds: Math.ceil(result.retryAfterMs / 1000) } } : {}) };
  }
}

function describe(preview: AccountDeletionPreview) {
  return {
    ownedSharedMaterials: preview.ownedSharedMaterials,
    subscription: preview.subscription,
    deletes: [
      "あなたが持ち主の共有教材・フォルダ・ワークスペース（サーバーにある中身は30日後に消えます）",
      "ほかの人の共有教材のメンバーであること",
      "エージェント用のトークン（すぐに使えなくなります）",
      "プロフィール（名前とアイコン）と、Pro で同期したデータ",
      "Pro の購読（すぐに解約し、残りの期間は返金しません）",
    ],
    keeps: [
      "この端末の中だけにある教材（ファイルはそのまま残ります）",
      "ほかの人の教材に書いた本文やコメント（その教材の一部として残ります）",
    ],
  };
}

function missingConsent(preview: AccountDeletionPreview, options: AccountDeleteOptions): AccountCommandResult | null {
  const needs = accountDeletionNeeds(preview);
  const flags = [
    ...(needs.sharedMaterials && !options.deleteSharedMaterials ? ["--delete-shared-materials"] : []),
    ...(needs.subscription && !options.cancelSubscription ? ["--cancel-subscription"] : []),
  ];
  if (!flags.length) return null;
  return {
    ok: false, code: needs.sharedMaterials && !options.deleteSharedMaterials ? "OWNED_SHARED_MATERIALS" : "SUBSCRIPTION_ACTIVE",
    retryable: false,
    message: "ほかの人がいる共有教材か、支払い中の購読があります。何も削除していません。",
    nextAction: `details の一覧を利用者に見せて同意を得てから、${flags.join(" と ")} を付けて実行してください。`,
    details: { ...describe(preview), requiredFlags: flags },
  };
}

/**
 * Without `--yes`, only shows what deleting would take (nothing is deleted). With it, deletes the account,
 * when every agreement the preview asks for is given as a flag.
 */
export async function runAccountDelete(options: AccountDeleteOptions, signIn: () => Promise<SignedIn> = signInForAccount): Promise<AccountCommandResult> {
  const session = await signIn();
  let deleted = false;
  try {
    const preview = await previewAccountDeletion(session.transport);
    if (preview.state === "deleted") {
      deleted = true;
      return { ok: true, data: { deleted: true, alreadyDeleted: true } };
    }
    if (preview.state !== "ready") return failure(preview);
    if (!options.yes) {
      return { ok: true, data: { dryRun: true, ...describe(preview.preview), needs: accountDeletionNeeds(preview.preview),
        nextAction: "内容を利用者に見せて同意を得てから、--yes（必要なら --delete-shared-materials・--cancel-subscription）を付けて実行してください。" } };
    }
    const missing = missingConsent(preview.preview, options);
    if (missing) return missing;
    const result = await deleteAccount(session.transport, options);
    if (result.state === "deleted") {
      deleted = true;
      return { ok: true, data: { deleted: true, alreadyDeleted: result.alreadyDeleted } };
    }
    if (result.state === "confirm") return missingConsent(result.preview, { ...options, ...(result.reason === "OWNED_SHARED_MATERIALS"
      ? { deleteSharedMaterials: false } : { cancelSubscription: false }) }) ?? failure({ state: "rejected", code: result.reason });
    return failure(result);
  } finally {
    if (!deleted) await session.signOut();
  }
}
