import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { pruneUnusedDocumentOverlayAssets, type SigmaDocument } from "@/features/document";
import { createBlankDocument } from "@/lib/blank-document";
import { sigmaDocumentContentFingerprint } from "@/lib/document-equivalence";
import { AiEditSessionDraftSchema } from "@/lib/ai/sigma-doc-edit-schema";
import { describeSigmaDocumentSchemaFailures, getDocumentIssues, getWriteIssues, parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { isWriteCapableMcpToolName } from "../electron/ai-edit-shared";
import { LocalSigmaDocStore, type LocalDocumentMetadata } from "../electron/local-sigma-doc-store";
import { PortableDocumentConflict, publishPortableDocument } from "../electron/portable-document";
import { PortableAttributeError } from "../electron/portable-attributes";
import { buildSigmaStudioMcpContextEnv, SIGMA_STUDIO_EXTERNAL_AGENT_ENV } from "../electron/sigma-studio-mcp-launch";
import { createSigmaDocMcpServer } from "../mcp/sigma-doc-mcp-server-core";
import { toolFailure, withToolErrorHandling } from "../mcp/sigma-doc-mcp-response";
import { AgentCliError } from "./agent-client";
import { applyCliDraftToDocument } from "./draft";
import { interruptible } from "./interruption";
import { renderSvgPng } from "./render-svg";
import { exportPdf, renderDocumentPreview, type PrintOutputProfile } from "./pdf-export";
import { describeFailure } from "./server-failure";
import { isPublicDocumentTool } from "./shared-tools";

export const localHelp = {
  usage: "local create|read|call|check|pdf|preview <file.sigma> | local tools [name]",
  summary: "手元の .sigma を開きます。ログインは不要です。編集には read の revision を expectedRevision に指定します。",
  examples: [
    "node sigma.cjs local create a.sigma --title 二次関数",
    "node sigma.cjs local create b.sigma --input-file document.json",
    "node sigma.cjs local read a.sigma --full",
    "node sigma.cjs local tools insert_content",
    "node sigma.cjs local call a.sigma insert_content --input-file input.json --dry-run",
    "node sigma.cjs local check a.sigma",
    "node sigma.cjs local pdf a.sigma a.pdf",
    "node sigma.cjs local preview a.sigma --png-dir pages --output-profile student",
  ],
};

interface Options {
  input?: string;
  "input-file"?: string;
  title?: string;
  yes?: boolean;
  "dry-run"?: boolean;
  "draft-out"?: string;
  pdf?: string;
  "png-dir"?: string;
}
type Result = { output: unknown; exitCode?: number };
type RunClient = (server: ReturnType<typeof createSigmaDocMcpServer>, verb: string, args: string[], fileId?: string) => Promise<Result>;

const help = "node sigma.cjs help local で使い方を確認してください。";
const reread = "教材を開いたウィンドウを閉じ、local read で最新の revision と本文を読み直してください。";
const issueResult = (issues: unknown[]): Result => ({
  exitCode: 1, output: { ok: false, error: describeFailure(new AgentCliError("DOCUMENT_INVALID",
    "教材に問題があります。", "data.issues を直し、local check で確かめてください。")), data: { issueCount: issues.length, issues } },
});

function metadata(file: string, document: SigmaDocument): LocalDocumentMetadata {
  const time = document.updatedAt ?? new Date(0).toISOString();
  // MCP accepts positive safe integers. Include the path to reject inputs prepared for a different copy.
  const key = createHash("sha256").update(file).digest("hex");
  const hash = createHash("sha256").update(key).update(sigmaDocumentContentFingerprint(document)).digest();
  return {
    fileId: `file_${key.slice(0, 32)}`, workspaceId: "local", folderId: null, title: document.metadata.title,
    docId: document.docId, revision: hash.readUIntBE(0, 6) + 1, createdAt: time, updatedAt: time,
  };
}

async function save(file: string, document: SigmaDocument, signal: AbortSignal, previous?: Buffer) {
  try {
    await publishPortableDocument(file, JSON.stringify(document, null, 2) + "\n", previous, false, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof PortableAttributeError) {
      throw new AgentCliError("INVALID_OUTPUT", "元の所有者、アクセス権、拡張属性を引き継げないため、保存を中止しました。", "元のファイルの権限と保存先の属性の対応状況を確認してください。");
    }
    if (error instanceof PortableDocumentConflict) {
      const message = error.message === "busy" ? "アプリまたは別の処理が教材を開いています。"
        : error.message === "linked" ? "通常のファイルを指定してください。リンクは編集できません。" : "読み取った後で教材が変わりました。";
      throw new AgentCliError("LOCAL_CONFLICT", message, error.message === "busy"
        ? reread + " 異常終了後も使用中と表示される場合は、別名の .sigma にコピーして編集し、元の教材は残してください。"
        : reread);
    }
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new AgentCliError("ALREADY_EXISTS", "同名のファイルがあります。", "別のファイル名を指定してください。");
    throw new AgentCliError("INVALID_OUTPUT", "教材を保存できませんでした。", "保存先と書き込み権限を確認してください。");
  }
  return metadata(file, document);
}

export async function runLocal([verb, name, detail, ...rest]: string[], options: Options, profile: PrintOutputProfile, runClient: RunClient): Promise<Result> {
  const invalid = () => { throw new AgentCliError("INVALID_INPUT", localHelp.usage, help); };
  if (rest.length || options["draft-out"] !== undefined || (verb !== "call" && options["dry-run"]) ||
      (verb !== "create" && options.title !== undefined) ||
      (!["call", "create"].includes(verb) && (options.input !== undefined || options["input-file"] !== undefined))) return invalid();
  if (verb === "tools" && !detail) return withLocalServer(runClient, options, verb, name ? [name] : []);
  if (!name || !/\.sigma$/i.test(name) || !["read", "call", "create", "pdf", "preview", "check"].includes(verb)
      || Boolean(detail) !== ["call", "pdf"].includes(verb)) return invalid();
  const file = path.resolve(name);
  const create = verb === "create";
  let bytes: Buffer | undefined;
  let candidate: unknown;
  let document: SigmaDocument;
  try {
    if (create) {
      if (options.input !== undefined || (options.title !== undefined && options["input-file"] !== undefined)) return invalid();
      candidate = options["input-file"] === undefined ? createBlankDocument(options.title ?? path.basename(name, path.extname(name)))
        : JSON.parse(await readFile(options["input-file"], "utf8"));
    } else {
      if (!(await lstat(file)).isFile()) throw new AgentCliError("INVALID_INPUT", "通常の .sigma ファイルを指定してください。", help);
      bytes = await readFile(file);
      candidate = JSON.parse(bytes.toString("utf8"));
    }
    document = parseSigmaDocument(candidate);
  } catch (error) {
    if (error instanceof z.ZodError) return issueResult(describeSigmaDocumentSchemaFailures(error.issues, candidate));
    if (error instanceof SyntaxError) return issueResult([{ code: "INVALID_JSON", message: error.message }]);
    if (error instanceof AgentCliError) throw error;
    throw new AgentCliError("INVALID_INPUT", "教材を読み込めませんでした。", "ファイル名と読み取り権限を確認してください。");
  }
  const info = metadata(file, document);
  if (create || verb === "check") {
    const issues = getDocumentIssues(document);
    if (issues.length) return issueResult(issues);
    const saved = create ? await interruptible(signal => save(file, document, signal)).catch((error: unknown) => {
      if (!(error instanceof AgentCliError && error.code === "INTERRUPTED")) throw error;
      throw new AgentCliError("INTERRUPTED", `作成を中断しました。${file} に作成途中のファイルが残っていることがあります。開いて内容を確かめてから、不要な場合だけ削除してください。`,
        "保存先のファイルを開いて内容を確認してください。別の教材なら残し、別のファイル名で作成してください。");
    }) : info;
    return { output: { ok: true, data: { file: saved, issues } } };
  }
  if (verb === "pdf" || verb === "preview") {
    const pdfPath = verb === "pdf" ? detail : options.pdf;
    const pngDir = options["png-dir"];
    if (!pdfPath && !pngDir) return invalid();
    const result = await renderDocumentPreview({ pdfPath, pngDir, locale: "ja", profile, load: async () => localMaterial(document) });
    return { output: { ok: true, data: { file: info, outputProfile: profile, ...result } } };
  }
  return withLocalServer(runClient, options, verb, [detail ?? info.fileId], { file, info, document, bytes: bytes! });
}

const localMaterial = (document: SigmaDocument) => ({ document, readImage: async () => undefined });

async function withLocalServer(runClient: RunClient, options: Options, verb: string, args: string[],
  snapshot?: { file: string; info: LocalDocumentMetadata; document: SigmaDocument; bytes: Buffer }): Promise<Result> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sigma-local-"));
  const env: Record<string, string | undefined> = {
    ...buildSigmaStudioMcpContextEnv({ userDataDir: directory, provider: "external", uiLocale: "ja", renderBridgeFile: "", runContextFile: "" }),
    SIGMA_STUDIO_DATA_DIR: undefined, [SIGMA_STUDIO_EXTERNAL_AGENT_ENV]: undefined,
  };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  function assign(values: typeof env) {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  try {
    assign(env);
    const store = new LocalSigmaDocStore(directory);
    const files = snapshot ? [snapshot.info] : [];
    const current = (id: string) => {
      if (!snapshot || id !== snapshot.info.fileId) throw new AgentCliError("NOT_FOUND", "fileId が指定した教材と一致しません。", reread);
      return snapshot;
    };
    store.setLibraryAuthority({
      listFiles: async () => files,
      getWorkspaceOverview: async () => ({ state: "ready", overview: {
        activeWorkspaceId: "local", folders: [], files,
        workspaces: [{ id: "local", name: "手元の教材", createdAt: files[0]?.createdAt ?? "", updatedAt: files[0]?.updatedAt ?? "" }],
      } }),
    });
    store.setDocumentAuthority({
      read: async id => current(id).document,
      readWithMetadata: async id => ({ file: current(id).info, document: current(id).document }),
      save: async () => ({ ok: false, error: "LOCAL_DRAFT_REQUIRED" }),
    });
    // This server handles exactly one local command. MCP returns a draft in both cases.
    let saving = false;
    const server = createSigmaDocMcpServer({
      store, warmProposalIndex: false,
      savedDraftRenderer: () => saving ? renderSvgPng : undefined,
      confirmDestructiveTools: () => options.yes === true || options["dry-run"] === true,
      exportPdf: async ({ fileId, outputPath }) => {
        const { document, info } = current(fileId);
        const result = await exportPdf({ output: outputPath, locale: "ja", load: async () => localMaterial(document) });
        return withToolErrorHandling(async () => ({ ok: true, message: "PDF を書き出しました。", fileId, revision: info.revision, ...result }));
      },
      tools: {
        isToolAvailable: name => isPublicDocumentTool(name, true),
        runTool: async (name, input, execute) => {
          try {
            if (typeof input.fileId === "string") current(input.fileId);
            if (!isWriteCapableMcpToolName(name)) return await execute();
            const { file, info, document, bytes } = current(String(input.fileId));
            if (input.expectedRevision !== info.revision) throw new AgentCliError("REVISION_MISMATCH", "教材の revision が一致しません。", reread);
            return await interruptible(async signal => {
              saving = input.writeMode !== "dryRun";
              const result = await execute({ ...input, runId: undefined, writeMode: "dryRun" });
              signal.throwIfAborted();
              if (result.isError || !saving) return result;
              if (name === "organize_blocks" && (input.edit as { action?: string })?.action === "delete" && !options.yes) {
                throw new AgentCliError("INVALID_INPUT", "本文の削除には利用者の許可と --yes が必要です。", "許可を確認して --yes を付けてください。");
              }
              const data = result.structuredContent?.data as { draft?: unknown; documentSummary?: { changedIds?: string[] }; verification?: { preview3d?: { warnings: string[] } } };
              const draft = AiEditSessionDraftSchema.parse(data.draft);
              const next = parseSigmaDocument({ ...pruneUnusedDocumentOverlayAssets(applyCliDraftToDocument(document, draft)), updatedAt: new Date().toISOString() });
              const { issues } = getWriteIssues(next, [document]);
              if (issues.length) throw new AgentCliError("DOCUMENT_INVALID", issues.join("\n"), "入力を直し、--dry-run で確かめてください。");
              const saved = await save(file, next, signal, bytes);
              return withToolErrorHandling(async () => ({
                ok: true, message: "教材を保存しました。", file: saved, revision: saved.revision, changedIds: data.documentSummary?.changedIds,
                ...(data.verification?.preview3d?.warnings.length ? { warnings: data.verification.preview3d.warnings } : {}),
              }));
            });
          } catch (error) {
            if (error instanceof AgentCliError) return toolFailure(describeFailure(error));
            return withToolErrorHandling(async () => { throw error; });
          }
        },
      },
    });
    return await runClient(server, verb, args, snapshot?.info.fileId);
  } finally {
    assign(before);
    await rm(directory, { recursive: true, force: true });
  }
}
