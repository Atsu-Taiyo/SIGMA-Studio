import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SigmaDocument } from "@/features/document";
import { AiEditSessionDraftSchema, createAiEditSessionDocumentDraft, type AiEditSessionDraft } from "@/lib/ai/sigma-doc-edit-schema";
import { AgentCliError } from "./agent-client";

export const SIGMA_CLI_DRAFT_FORMAT = "sigma-cli-draft/v1";

export const CliDraftFileSchema = z.object({
  format: z.literal(SIGMA_CLI_DRAFT_FORMAT),
  fileId: z.string().min(1),
  baseRevision: z.number().int().positive(),
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  draft: AiEditSessionDraftSchema,
  createdAt: z.string().min(1),
});

export type CliDraftFile = z.infer<typeof CliDraftFileSchema>;

export async function saveCliDraftFile(filePath: string, record: CliDraftFile): Promise<string> {
  const resolved = path.resolve(filePath);
  const existing = await stat(resolved).catch(() => null);
  if (existing && !existing.isFile()) {
    throw new AgentCliError("INVALID_OUTPUT", `下書きの保存先がファイルではありません: ${resolved}`);
  }
  await mkdir(path.dirname(resolved), { recursive: true });
  const temporary = `${resolved}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, resolved);
  } catch (error) {
    await rm(temporary, { force: true });
    throw new AgentCliError("INVALID_OUTPUT", `下書きを保存できませんでした: ${resolved}（${(error as NodeJS.ErrnoException).code ?? "UNKNOWN"}）`);
  }
  return resolved;
}

export async function loadCliDraftFile(filePath: string): Promise<CliDraftFile> {
  const resolved = path.resolve(filePath);
  let raw: string;
  try {
    raw = await readFile(resolved, "utf8");
  } catch (error) {
    throw new AgentCliError("INVALID_DRAFT", `下書きファイルを読めません: ${resolved}（${(error as NodeJS.ErrnoException).code ?? "UNKNOWN"}）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AgentCliError("INVALID_DRAFT", `下書きファイルが JSON ではありません: ${resolved}`);
  }
  const validated = CliDraftFileSchema.safeParse(parsed);
  if (!validated.success) {
    throw new AgentCliError("INVALID_DRAFT", `下書きファイルの形式が不正です（${SIGMA_CLI_DRAFT_FORMAT} が必要です）: ${resolved}`);
  }
  return validated.data;
}

export function applyCliDraftToDocument(document: SigmaDocument, draft: AiEditSessionDraft): SigmaDocument {
  return createAiEditSessionDocumentDraft(document, null, draft).nextDocument;
}
