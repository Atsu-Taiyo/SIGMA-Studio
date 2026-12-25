import path from "node:path";

import { createId } from "@/lib/id";
import { normalizeTemplateName, parseTemplateDocument, parseTemplateItem } from "@/lib/templates";
import type { SigmaDocument } from "@/features/document";
import type { TemplateItem } from "@/types/template";
import { createCurrentLocaleTranslator } from "@/lib/i18n";

import { UserListFile } from "./user-list-file";

const te = createCurrentLocaleTranslator("error");

const DATA_DIR_NAME = "data";
const TEMPLATES_FILE_NAME = "templates.json";

export class DuplicateTemplateIdError extends Error {
  constructor(readonly templateId: string, readonly matchCount: number) {
    super(`Duplicate template ID: ${templateId} (${matchCount})`);
    this.name = "DuplicateTemplateIdError";
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countUnreadMatchingId(unreadRows: readonly unknown[], id: string): number {
  let count = 0;
  for (const row of unreadRows) {
    if (isPlainRecord(row) && row.id === id) count += 1;
  }
  return count;
}

export class LocalTemplateStore {
  private readonly file: UserListFile<TemplateItem>;

  constructor(userDataPath: string) {
    this.file = new UserListFile({
      filePath: path.join(userDataPath, DATA_DIR_NAME, TEMPLATES_FILE_NAME),
      listKey: "templates",
      parseItem: parseTemplateItem,
    });
  }

  async listTemplates(workspaceId?: string | null): Promise<TemplateItem[]> {
    const all = await this.file.list();
    const templates = workspaceId ? all.filter((template) => template.workspaceId === workspaceId) : all;
    return templates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createTemplate(input: {
    workspaceId: string;
    name: string;
    document: SigmaDocument;
  }): Promise<TemplateItem> {
    if (typeof input.workspaceId !== "string" || !input.workspaceId) {
      throw new Error(te("electron.template.invalidWorkspace"));
    }

    const document = parseTemplateDocument(input.document);
    if (!document) {
      throw new Error(te("electron.template.invalidContent"));
    }

    const now = new Date().toISOString();
    const template: TemplateItem = {
      version: 1,
      id: createId("template"),
      workspaceId: input.workspaceId,
      name: normalizeTemplateName(input.name),
      document,
      createdAt: now,
      updatedAt: now,
    };
    return this.file.update((templates) => ({ items: [template, ...templates], result: template }));
  }

  async updateTemplate(
    id: string,
    input: { name?: string; document?: SigmaDocument },
  ): Promise<TemplateItem> {
    let document: SigmaDocument | undefined;
    if (input.document !== undefined) {
      const parsed = parseTemplateDocument(input.document);
      if (!parsed) {
        throw new Error(te("electron.template.invalidContent"));
      }
      document = parsed;
    }

    return this.file.update((templates, context) => {
      const matchedIndices: number[] = [];
      for (let i = 0; i < templates.length; i += 1) {
        if (templates[i]!.id === id) matchedIndices.push(i);
      }
      const unreadMatches = countUnreadMatchingId(context.unreadRows, id);
      const totalMatches = matchedIndices.length + unreadMatches;
      if (totalMatches > 1) {
        throw new DuplicateTemplateIdError(id, totalMatches);
      }
      if (matchedIndices.length !== 1) {
        throw new Error(te("electron.template.notFound"));
      }

      const index = matchedIndices[0]!;
      const existing = templates[index]!;
      const nextName = input.name === undefined ? existing.name : normalizeTemplateName(input.name);
      const updatedAt = new Date().toISOString();
      const template: TemplateItem = {
        ...existing,
        name: nextName,
        ...(document === undefined ? {} : { document }),
        updatedAt,
      };
      if (document === undefined) {
        const rawExisting = context.rawRowOf(existing);
        if (isPlainRecord(rawExisting)) {
          context.preserveRaw(template, {
            ...rawExisting,
            name: nextName,
            updatedAt,
          });
        }
      }
      return { items: templates.with(index, template), result: template };
    });
  }

  async renameTemplate(id: string, name: string): Promise<TemplateItem> {
    return this.updateTemplate(id, { name });
  }

  async deleteTemplate(id: string): Promise<{ ok: boolean; error?: string }> {
    return this.file.update<{ ok: boolean; error?: string }>((templates, context) => {
      const matchedCount = templates.filter((template) => template.id === id).length;
      const unreadMatches = countUnreadMatchingId(context.unreadRows, id);
      const totalMatches = matchedCount + unreadMatches;
      if (totalMatches > 1) {
        throw new DuplicateTemplateIdError(id, totalMatches);
      }
      if (matchedCount === 0) {
        return { result: { ok: false, error: te("electron.template.notFound") } };
      }
      const remaining = templates.filter((template) => template.id !== id);
      return { items: remaining, result: { ok: true } };
    });
  }
}
