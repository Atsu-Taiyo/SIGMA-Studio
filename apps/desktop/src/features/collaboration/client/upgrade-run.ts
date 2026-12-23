import { afterUpgrade, prepareUpgrade, type UpgradeRequest } from "../model/upgrade";
import { isServerRejection, syncFailureStatus } from "./transport";

/** `GET /contract`: 共有サーバーが受け付ける教材の版。 */
export type SharingContract = { sigmaDocVersions?: string[] };
/** 2.1 の教材 (手書き・ページの区間) を受け付けるサーバーか。無いのは古いサーバーで、2.0 だけ。 */
export const takesNotebooks = ({ sigmaDocVersions }: SharingContract) => Boolean(sigmaDocVersions?.includes("2.1"));

export interface UpgradeHost {
  /** 送信待ちの編集をすべて送ってから、今の内容と本文の確定版を読む。 */
  current(): Promise<Omit<Parameters<typeof prepareUpgrade>[0], "sigmaDocVersions" | "operationId">>;
  contract(): Promise<SharingContract>;
  post(request: UpgradeRequest): Promise<{ epoch: number }>;
}

const ATTEMPTS = 3;

/**
 * 共有の 2.0 の教材を 2.1 に移す手順 (docs/sigmadoc-21-server-changes.md「5」)。終わったら、サーバーには新しい世代がある
 * (この端末の移行か、先に通ったほかの端末の移行)。呼び出し側は、それをサーバーから開く。移せなければ理由を投げる。
 * 途中でアプリが落ちても二重には移らない: 新しい世代は 1 度だけで、2 度目の要求は `EPOCH_CHANGED` で断られる。
 */
export async function runUpgrade(host: UpgradeHost): Promise<void> {
  const { sigmaDocVersions } = await host.contract();
  for (let attempt = 1; ; attempt++) {
    const current = await host.current();
    if (current.document.version === "2.1") return;
    const request = prepareUpgrade({ ...current, sigmaDocVersions });
    const answer = await send(host, request);
    const next = afterUpgrade(request, answer.response);
    if (next === "use-sent" || next === "confirm" || next === "reload") return;
    if (next === "retry" && attempt < ATTEMPTS) continue;
    throw answer.error;
  }
}

/** 応答が届かなければ、同じ要求を送り直す。受け付け済みなら同じ答えが返る。 */
async function send(host: UpgradeHost, request: UpgradeRequest) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { epoch } = await host.post(request);
      return { response: { status: "ok" as const, epoch, resent: attempt > 1 }, error: undefined };
    } catch (error) {
      if (isServerRejection(error) || syncFailureStatus(error) === "permission-error")
        return { response: { status: "refused" as const, error: (error as Error).message }, error };
      if (attempt === ATTEMPTS) return { response: { status: "lost" as const }, error };
    }
  }
}
