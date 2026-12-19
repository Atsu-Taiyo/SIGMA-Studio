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

  async renameTemplate(id: string, name: string): Promise<TemplateItem> {
    return this.file.update((templates) => {
      const index = templates.findIndex((template) => template.id === id);
      if (index < 0) {
        throw new Error(te("electron.template.notFound"));
      }

      const template: TemplateItem = {
        ...templates[index],
        name: normalizeTemplateName(name),
        updatedAt: new Date().toISOString(),
      };
      return { items: templates.with(index, template), result: template };
    });
  }

  async deleteTemplate(id: string): Promise<{ ok: boolean; error?: string }> {
    return this.file.update<{ ok: boolean; error?: string }>((templates) => {
      const remaining = templates.filter((template) => template.id !== id);
      return remaining.length === templates.length
        ? { result: { ok: false, error: te("electron.template.notFound") } }
        : { items: remaining, result: { ok: true } };
    });
  }
}
