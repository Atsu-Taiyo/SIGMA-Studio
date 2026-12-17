import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CollaborationHttpError } from "@/features/collaboration/client/transport";
import { MAX_DOCUMENT_BYTES } from "@/features/collaboration/model/protocol";
import { isRepeatedIdError } from "@/features/collaboration/model/repeated-references";
import { repairIdsForSharing } from "@/features/collaboration/model/shareable-ids";
import { APPARATUS_UNSUPPORTED, hasUnsupportedFigures } from "@/features/collaboration/model/unsupported-figures";
import { SharedDocument } from "@/features/collaboration/model/shared-document";
import { isObject, stableValue, type ObjectValue, type Value } from "@/features/collaboration/model/value";
import { createBlankDocument } from "@/lib/blank-document";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { getDocumentIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { durableWrite } from "../electron/collaboration/journal";
import { type parseSharedImage, prepareSharedAssets, storageAssetIds } from "../electron/collaboration/shared-assets";
import { acquireFileLock } from "../electron/file-lock";
import { toolFailure, withToolErrorHandling } from "../mcp/sigma-doc-mcp-response";
import { AgentCliError, type AgentClient, type AgentIdentity } from "./agent-client";
import { hasUnknownFigures } from "@/lib/figure-compatibility";
import { createTranslator } from "@/lib/i18n";
import { assertNothingLost } from "./document-loss";
import { describeFailure } from "./server-failure";
import { guardStorageWrite, probeStorageWrite, StorageWriteError, storageWriteFailure } from "./storage";

const title = z.string().trim().min(1).refine(value => Array.from(value).length <= 240);
const common = { title, parentId: z.uuid().nullish(), operationId: z.uuid().optional() };
const material = z.object({ ...common, document: z.record(z.string(), z.unknown()).optional() }).strict();
const folder = z.object({ ...common, parentId: z.uuid() }).strict();
const receipt = z.object({ nodeId: z.uuid(), sharedDocumentId: z.uuid(), state: z.enum(["initializing", "active"]) });
const journal = z.object({ request: z.string(), operationId: z.uuid(), blank: z.unknown().optional() });
const again = "同じトークン、引数、状態ディレクトリで再実行してください。";
const invalid = (message: string) => new AgentCliError("INVALID_INPUT", message, "help create で題名、共有先、入力ファイルを確認してください。");

// Only walk for locations when the shared model still refuses the repaired document.
function duplicateIdError(document: ObjectValue, source: ObjectValue): AgentCliError {
  const seen = new Map<string, string>();
  const visit = (value: Value, original: Value, path: string): AgentCliError | undefined => {
    if (isObject(value) && typeof value.id === "string") {
      const first = seen.get(value.id);
      // Both curves in a later graph may already carry that graph's prefix.
      const id = isObject(original) && typeof original.id === "string" ? original.id : value.id;
      if (first) return new AgentCliError("INVALID_INPUT",
        `ID「${id}」が ${first}.id と ${path}.id で重複しています。`,
        "参照先を確認し、重複した ID とその参照を修正してください。");
      seen.set(value.id, path);
    }
    if (Array.isArray(value) && Array.isArray(original)) {
      for (const [index, child] of value.entries()) {
        const error = visit(child, original[index], `${path}[${index}]`);
        if (error) return error;
      }
    } else if (isObject(value) && isObject(original)) {
      for (const [key, child] of Object.entries(value)) {
        const error = visit(child, original[key], `${path}.${key}`);
        if (error) return error;
      }
    }
  };
  return visit(document, source, "document") ?? invalid("教材の ID が重複しています。");
}

export function assertCreationAllowed(identity: AgentIdentity) {
  if (identity.canCreate === undefined) throw new AgentCliError("AGENT_CREATION_UNSUPPORTED",
    "接続先のサーバーは共有教材の作成にまだ対応していません。", "サーバーの更新を待つか、local create で手元に作ってください。");
  if (identity.access !== "write" || !identity.canCreate) throw new AgentCliError("AGENT_CREATION_FORBIDDEN",
    "このトークンでは共有教材を作れません。", "アプリで「読み取りと編集」と「新しい教材とフォルダの作成を許可する」を選び、トークンを発行し直してください。");
}

export async function createShared(client: AgentClient, identity: AgentIdentity, profile: string, kind: "document" | "folder", input: unknown) {
  assertCreationAllowed(identity);
  const parsed = (kind === "folder" ? folder : material).safeParse(input);
  if (!parsed.success) throw invalid("題名は1〜240文字で指定してください。フォルダには共有先の ID が必要です。");
  const { title, parentId = null, operationId } = parsed.data;
  if (!parentId && identity.nodeIds !== null) throw invalid("アクセス範囲内の共有フォルダかワークスペースの ID を指定してください。");
  const source = "document" in parsed.data ? parsed.data.document : undefined;
  const doc = source === undefined ? undefined : (() => {
    if (hasUnknownFigures(source)) throw new AgentCliError("UNSUPPORTED_FIGURES", createTranslator("ja", "error")("unsupportedFigures"));
    try { return parseSigmaDocument(source); }
    catch { throw invalid("教材を読み込めません。local check で形式を確認してください。"); }
  })();
  if (doc) {
    if (hasUnsupportedFigures(doc)) throw new AgentCliError(APPARATUS_UNSUPPORTED,
      createTranslator("ja", "chrome")("collaboration.apparatusUnsupported"));
    assertNothingLost(source, doc);
    doc.metadata.title = title;
    const issues = getDocumentIssues(doc);
    if (issues.length) throw invalid(issues.join("\n"));
    if (storageAssetIds(doc).length) throw invalid("画像を埋め込んだ .sigma を指定してください。");
  }
  const request = createHash("sha256").update(stableValue({ kind, title, parentId, source: doc ? sigmaDocumentContentFingerprint(doc) : null })).digest("hex");
  const directory = path.join(profile, "creation");
  await guardStorageWrite({ phase: "local-prepare", remoteOutcome: "not-attempted" }, () =>
    mkdir(directory, { recursive: true, mode: 0o700 }));
  const file = path.join(directory, (operationId ?? request) + ".json");
  // Waiting for the lock, for a reply and for the images to be sent takes time, in which the server can be
  // deployed again or the grant withdrawn. So this runs right before each reservation, and again before the material.
  const confirm = async () => assertCreationAllowed(await client.whoami());
  const lock = await acquireFileLock(file + ".lock", { op: "agent-create" });
  try {
    const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    // Persist the generated blank document too. Its IDs and timestamps must survive interrupted initialization.
    const intent = raw === null ? {
      request, operationId: operationId ?? randomUUID(), blank: kind === "document" && !doc ? createBlankDocument(title) : undefined,
    } : journal.parse(JSON.parse(raw));
    if (intent.request !== request) throw invalid("この操作 ID は別の作成に使われています。前回の内容を確認してください。");
    if (raw === null) {
      await guardStorageWrite({ phase: "local-write", remoteOutcome: "not-attempted" }, () =>
        durableWrite(file, JSON.stringify(intent)));
    }
    // A real same-volume durable write before every remote creation; retries rewrite the same operation's probe.
    const probe = () => probeStorageWrite(directory, intent.operationId, {
      phase: "local-prepare",
      remoteOutcome: "not-attempted",
    });
    if (kind === "folder") {
      await confirm();
      await probe();
      const value = await client.json("/catalog/nodes", 65536, { operationId: intent.operationId, parentId, kind, name: title });
      const result = receipt.extend({ sharedDocumentId: z.null(), state: z.literal("active") }).parse(value);
      return { ...result, operationId: intent.operationId };
    }

    const images = new Map<string, ReturnType<typeof parseSharedImage>>();
    const prepared = await prepareSharedAssets(doc ?? parseSigmaDocument(intent.blank), async (id, image) => { images.set(id, image); })
      .catch(() => { throw invalid("教材に埋め込んだ画像の形式と容量を確認してください。"); });
    // As on desktop, repair figure IDs and references deterministically for every retry.
    const original = prepared as unknown as ObjectValue;
    const { document } = repairIdsForSharing(original);
    const json = JSON.stringify(document);
    if (Buffer.byteLength(json) > MAX_DOCUMENT_BYTES) throw invalid("教材が 16 MiB を超えています。");
    const replica = new SharedDocument();
    try {
      replica.initialize(JSON.parse(json) as ObjectValue, { sharedDocumentId: intent.operationId, epoch: 1 });
      if (replica.snapshot().byteLength > MAX_DOCUMENT_BYTES) throw invalid("同期データが 16 MiB を超えています。");
    } catch (error) {
      if (isRepeatedIdError(error)) throw duplicateIdError(document, original);
      throw error;
    } finally { replica.destroy(); }

    for (let attempt = 0; ; attempt++) {
      try {
        const id = intent.operationId;
        await confirm();
        await probe();
        const reserved = receipt.parse(await client.json("/documents", 65536, { operationId: id, title, parentId }));
        const fileId = reserved.sharedDocumentId;
        if (reserved.state === "initializing") {
          const route = `/documents/${fileId}`;
          for (const [assetId, image] of images) await client.uploadAsset(fileId, assetId, image);
          await confirm();
          await probe();
          z.object({ seq: z.literal(0) }).parse(await client.json(`${route}/initialize`, 65536, { operationId: id, document }));
        }
        return { nodeId: reserved.nodeId, fileId, sharedDocumentId: fileId, state: "active", operationId: id };
      } catch (error) {
        // Only the server can establish that no material could have been committed with the previous ID.
        if (attempt || !(error instanceof CollaborationHttpError && error.status === 410 && error.message === "CREATION_EXPIRED")) throw error;
        intent.operationId = randomUUID();
        await guardStorageWrite({ phase: "local-record-after-remote", remoteOutcome: "not-applied" }, () =>
          durableWrite(file, JSON.stringify(intent)));
      }
    }
  } catch (error) {
    if (error instanceof AgentCliError || error instanceof CollaborationHttpError || error instanceof StorageWriteError) throw error;
    const storageFailure = storageWriteFailure(error);
    if (storageFailure) throw new StorageWriteError(storageFailure);
    throw new AgentCliError("CREATION_UNCONFIRMED", "共有先の作成結果を確認できませんでした。", again);
  } finally { await lock.release(); }
}

export function registerCreationTools(server: McpServer, client: AgentClient, identity: AgentIdentity, profile: string) {
  if (identity.access !== "write" || !identity.canCreate) return;
  const run = async (kind: "document" | "folder", input: unknown) => {
    try {
      const result = await createShared(client, identity, profile, kind, input);
      return withToolErrorHandling(async () => ({ ok: true, message: "共有先に作成しました。", ...result }));
    } catch (error) { return toolFailure(describeFailure(error)); }
  };
  server.registerTool("create_shared_document", {
    description: "共有教材を新しく作ります。document は画像を埋め込んだ SigmaDoc JSON です。省くと空の教材になります。再試行は同じ引数で、同じ内容をもう一つ作るときだけ別の operationId を指定します。",
    inputSchema: material,
  }, input => run("document", input));
  server.registerTool("create_shared_folder", {
    description: "parentId で指定した共有フォルダまたはワークスペースにフォルダを作ります。再試行には同じ引数を使います。",
    inputSchema: folder,
  }, input => run("folder", input));
}
