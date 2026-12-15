import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createBlankDocument } from "@/lib/blank-document";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { fromBase64, MAX_UPDATE_BYTES, toBase64, type MemberRole } from "@/features/collaboration/model/protocol";
import type { SharedVersion } from "@/features/collaboration/model/bridge";
import type { ObjectValue } from "@/features/collaboration/model/value";
import { mergeOperationUpdates } from "../../electron/collaboration/asset-repair";

export const RULE = "規則にない部品";
export const REASON = "custom@content.#.children";

/** The local peer used by refused-edits and the two-session recovery probe. No real account or service. */
export class FixtureServer {
  remote = new SharedDocument();
  readonly receipts = new Map<string, { hash: string; seq: number }>();
  /** The saved versions, by their ids. */
  readonly versions = new Map<string, SharedVersion>();
  readonly requests: string[] = [];
  /** What `/health` names as the deployment (none: an older server, or none at all). */
  revision: string | undefined;
  /** Answers the next snapshot request with a server error (an interrupted call). */
  failNextSnapshot = false;
  /** The code and reason it gives for a refused edit. */
  code = "INVALID_REQUEST";
  reason = REASON;
  /** The role it gives this account. */
  role: MemberRole = "editor";
  /** The document's epoch: a restore starts the next one, and a request of another epoch is refused. */
  epoch = 1;
  /** Runs when a snapshot is asked for, before it is made. */
  beforeSnapshot?: () => void | Promise<void>;
  /** Runs once a snapshot was answered (what happens on the server right after). */
  afterSnapshot?: () => void;
  /** Checks a batch as one document first, and one by one when that is refused, as the deployed server does since. */
  checksTogether = false;
  /** Runs when a request with edits arrives, before they are read (what another device sent just before). */
  beforeUpdates?: () => void;
  /** Edits it says repeat an id, whatever they hold. */
  findsRepeat?: (operationId: string) => boolean;
  /** Drops the connection instead of answering, once it has taken the edits of this many requests and one more. */
  loseAnswerIn: number | undefined;
  seq = 0;
  private url?: string;
  /** Independent acceptance history; a retry is not another application. */
  readonly decisions: { operationId: string; epoch: number; kind: "applied" | "replayed" | "refused"; seq?: number }[] = [];
  readonly restores: { operationId: string; backupId: string; epoch: number }[] = [];
  constructor(readonly sharedId: string, private readonly cleanups: (() => Promise<void> | void)[]) {
    cleanups.push(() => this.remote.destroy());
  }
  updateCount(): number {
    return this.requests.filter((request) => request.endsWith("/updates")).length;
  }
  text(): string {
    return JSON.stringify(this.remote.project());
  }
  /** Another device restored a version: the document starts over, in the next epoch. */
  restore(text: string): void {
    const document = JSON.parse(JSON.stringify(createBlankDocument())) as ObjectValue;
    withParagraph(document, "p_shared", text);
    this.restoreVersion(document);
  }
  private restoreVersion(document: ObjectValue) {
    const restored = new SharedDocument();
    restored.initialize(document, { sharedDocumentId: this.sharedId, epoch: ++this.epoch });
    this.remote.destroy();
    this.remote = restored;
  }
  async listen(): Promise<string> {
    if (this.url) return this.url;
    const server = createServer(async (request, response) => {
      const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
      this.requests.push(`${request.method} ${request.url}`);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      if (request.url === "/health") return json({ protocol: 1, ...(this.revision ? { revision: this.revision } : {}) });
      const prefix = `/documents/${this.sharedId}`;
      if (!request.url?.startsWith(prefix)) return json({ error: "NOT_FOUND" }, 404);
      const action = request.url.slice(prefix.length + 1);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> : {};
      if ((action === "sync" || action === "updates") && body.epoch !== this.epoch) return json({ error: "EPOCH_CHANGED" }, 409);
      if (action === "sync")
        return json({ update: toBase64(this.remote.difference(fromBase64(String(body.vector)))), role: this.role, epoch: this.epoch, protocol: 1 });
      if (action === "restore" && request.method === "POST") {
        const { backupId, operationId } = body;
        if (typeof backupId !== "string" || typeof operationId !== "string") return json({ error: "INVALID_REQUEST" }, 400);
        const version = this.versions.get(backupId);
        if (!version) return json({ error: "NOT_FOUND" }, 404);
        this.restoreVersion(version.document as ObjectValue);
        this.restores.push({ operationId, backupId, epoch: this.epoch });
        return json({ epoch: this.epoch });
      }
      if (action.startsWith("backups/")) {
        const version = this.versions.get(action.slice("backups/".length));
        return version ? json(version) : json({ error: "NOT_FOUND" }, 404);
      }
      if (action === "snapshot") {
        if (this.failNextSnapshot) { this.failNextSnapshot = false; return json({ error: "UNAVAILABLE" }, 503); }
        await this.beforeSnapshot?.();
        json({ state: toBase64(this.remote.snapshot()), role: this.role, epoch: this.epoch, protocol: 1 });
        this.afterSnapshot?.();
        return;
      }
      if (action === "updates") {
        this.beforeUpdates?.();
        const acks: { operationId: string; seq: number }[] = [];
        const operations = (body.operations as { operationId: string; update: string }[]).map(({ operationId, update }) => {
          const bytes = fromBase64(update);
          return { operationId, update: bytes, hash: createHash("sha256").update(bytes).digest("hex") };
        });
        const validate = (document: ObjectValue) => {
          if (JSON.stringify(document).includes(RULE)) throw new Error("RULE");
        };
        let together = false;
        if (this.checksTogether && operations.length > 1) {
          // Applied in order, not merged: Yjs tidies the formats of a text after each update.
          const candidate = new SharedDocument(this.remote.snapshot());
          try {
            operations.forEach(({ update }) => candidate.applyUpdate(update));
            validate(candidate.project());
            together = mergeOperationUpdates(operations.map(({ update }) => update)).byteLength <= MAX_UPDATE_BYTES;
          } catch { /* One by one. */ } finally { candidate.destroy(); }
        }
        for (const { operationId, update, hash } of operations) {
          const receipt = this.receipts.get(operationId);
          if (receipt) {
            if (receipt.hash !== hash) return json({ error: "OPERATION_REUSED", operationId }, 409);
            this.decisions.push({ operationId, epoch: this.epoch, kind: "replayed", seq: receipt.seq });
            acks.push({ operationId, seq: receipt.seq });
            continue;
          }
          // The operations before a refused one stay applied, as on the deployed server.
          if (this.findsRepeat?.(operationId)) return json({ error: this.code, reason: "DUPLICATE_ID", operationId }, 400);
          try {
            if (!together) this.remote.prepareUpdate(update, validate).destroy();
          } catch (error) {
            this.decisions.push({ operationId, epoch: this.epoch, kind: "refused" });
            const { message } = error as Error;
            return json({ error: this.code, reason: message === "RULE" ? this.reason : message, operationId }, 400);
          }
          this.remote.applyUpdate(update);
          this.receipts.set(operationId, { hash, seq: ++this.seq });
          this.decisions.push({ operationId, epoch: this.epoch, kind: "applied", seq: this.seq });
          acks.push({ operationId, seq: this.seq });
        }
        if (this.loseAnswerIn !== undefined && this.loseAnswerIn-- === 0) {
          this.loseAnswerIn = undefined;
          return request.socket.destroy();
        }
        return json({ acks });
      }
      json({ error: "NOT_FOUND" }, 404);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    this.cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.url = `http://127.0.0.1:${address.port}`;
    return this.url;
  }
}

export function withParagraph(document: ObjectValue, id: string, text: string): void {
  const content = document.content as ObjectValue[];
  const paragraph = { type: "paragraph", id, children: [{ type: "text", text }] };
  const index = content.findIndex((block) => block.id === id);
  if (index >= 0) content.splice(index, 1, paragraph);
  else content.push(paragraph);
}
