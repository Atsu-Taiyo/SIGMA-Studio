import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { durableWrite } from "../electron/collaboration/journal";
import { AgentCliError } from "./agent-client";
import type { SharedLibrary, SharedSnapshot } from "./shared-library";

/**
 * The watermark is relative to the authenticated account, not the device or the token.
 * It covers the whole epoch, including peer changes followed by another edit of our own.
 * No watermark (including an old server or incomplete history) is not the same as null.
 */
const attribution = z.object({
  actorId: z.string().min(1).max(180),
  lastOtherSeq: z.number().int().nonnegative().nullable(),
});
const receipt = z.object({
  epoch: z.number().int().positive(),
  revision: z.number().int().positive(),
  scope: z.string().regex(/^[a-f0-9]{64}$/u),
  confirmation: z.string().regex(/^[1-9][0-9]*\.[0-9a-f]{32}$/u),
  lastOtherSeq: attribution.shape.lastOtherSeq.optional(),
});
type Receipt = z.infer<typeof receipt>;

function digest(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function version(scope: string, actorId: string, snapshot: SharedSnapshot): Receipt {
  const { epoch, revision, stateHash } = snapshot;
  const parsed = attribution.safeParse(snapshot.pdfRevision);
  if (parsed.success && parsed.data.actorId !== actorId) {
    throw new AgentCliError("PDF_ACCOUNT_CHANGED", "版の確認先と接続中のアカウントが一致しません。",
      "status でアカウントを確かめ、接続し直してください。");
  }
  const lastOtherSeq = parsed.success ? parsed.data.lastOtherSeq : undefined;
  // The visible revision is the familiar 52-bit number from 'read'. Bind the explicit
  // confirmation to the full state, account, material, epoch and attribution as well.
  const tag = digest([scope, epoch, stateHash, lastOtherSeq === undefined ? "unknown" : lastOtherSeq]);
  return { scope, epoch, revision, lastOtherSeq, confirmation: `${revision}.${tag.slice(0, 32)}` };
}

async function previousExport(file: string, scope: string): Promise<Receipt | undefined> {
  try {
    const record = receipt.parse(JSON.parse(await readFile(file, "utf8")));
    return record.scope === scope && record.confirmation.startsWith(`${record.revision}.`) ? record : undefined;
  } catch {
    // A missing or unreadable local record cannot establish that a peer change was checked.
    return undefined;
  }
}

function knownSafe(current: Receipt, previous?: Receipt): boolean {
  if (!previous) return current.epoch === 1 && current.lastOtherSeq === null;
  if (current.epoch !== previous.epoch) return false;
  if (current.confirmation === previous.confirmation) return true;
  return current.lastOtherSeq !== undefined && current.lastOtherSeq === previous.lastOtherSeq;
}

const reasons = {
  other_account: "別のアカウントによる変更が含まれています。",
  history_unavailable: "この版までの変更が自分のアカウントだけか確認できません。",
  epoch_changed: "共有教材が復元されています。",
  stale_confirmation: "確認した版と現在の共有教材が一致しません。",
  changed_during_export: "PDF の作成中に共有教材の版または変更履歴が変わりました。",
};

/** Only a successful PDF may advance this local, per-account and per-file checkpoint. */
export async function checkSharedPdfRevision(
  library: SharedLibrary, actorId: string, fileId: string, snapshot: SharedSnapshot, confirmation?: string,
) {
  // SharedLibrary.profile is already namespaced by server, user and token (sigma.ts).
  const scope = digest(["shared-pdf/v1", path.basename(library.profile), actorId, fileId]);
  const directory = path.join(library.profile, "pdf-revisions");
  const file = path.join(directory, scope + ".json");
  const previous = await previousExport(file, scope);
  const current = version(scope, actorId, snapshot);
  function stop(reason: keyof typeof reasons, candidate = current): never {
    const changed = reason === "changed_during_export" || reason === "stale_confirmation";
    throw new AgentCliError(
      changed ? "PDF_REVISION_CHANGED" : "PDF_REVISION_CONFIRMATION_REQUIRED",
      `${reasons[reason]} revision ${candidate.revision} を確認するまで PDF は保存しません。`,
      "read <fileId> --full で内容と revision を利用者に確認してもらってください。承認された版に限り、error.details.confirmation を --confirm-revision（export_pdf は confirmRevision）に指定してください。自動で再試行しないでください。",
      {
        reason, fileId, currentRevision: candidate.revision, epoch: candidate.epoch, confirmation: candidate.confirmation,
        ...(previous && { previousRevision: previous.revision, previousEpoch: previous.epoch }),
        ...(changed && candidate !== current && { renderingRevision: current.revision }),
      },
    );
  }
  if (confirmation !== undefined) {
    // Never silently discard a stale pin, even for a self-only material.
    if (confirmation !== current.confirmation) stop("stale_confirmation");
  } else if (!knownSafe(current, previous)) {
    if (current.epoch !== (previous?.epoch ?? 1)) stop("epoch_changed");
    if (current.lastOtherSeq === undefined || current.lastOtherSeq === null ||
      (previous?.lastOtherSeq != null && previous.lastOtherSeq > current.lastOtherSeq)) stop("history_unavailable");
    stop("other_account");
  }
  return {
    revision: snapshot.revision,
    async beforeCommit() {
      // Bypass the per-tool snapshot cache. The renderer always uses the first snapshot;
      // this second read is only a fence, never a switch to unreviewed newer content.
      const latest = version(scope, actorId, await library.freshSnapshot(fileId));
      if (latest.confirmation !== current.confirmation) stop("changed_during_export", latest);
    },
    async remember(): Promise<{ revisionCheckpointSaved: boolean }> {
      if (previous?.confirmation === current.confirmation) return { revisionCheckpointSaved: true };
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await durableWrite(file, JSON.stringify(current));
        return { revisionCheckpointSaved: true };
      } catch {
        // The PDF is already published. Do not report its export as failed or retry it.
        return { revisionCheckpointSaved: false };
      }
    },
  };
}
