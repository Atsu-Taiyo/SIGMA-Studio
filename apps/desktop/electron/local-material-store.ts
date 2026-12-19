import path from "node:path";

import { createId } from "@/lib/id";
import { normalizeMaterialMetadata, normalizeMaterialName, parseMaterialContent, parseMaterialItem } from "@/lib/materials";
import type { MaterialContent, MaterialItem } from "@/types/material";
import { createCurrentLocaleTranslator } from "@/lib/i18n";

import { UserListFile } from "./user-list-file";

const te = createCurrentLocaleTranslator("error");

const DATA_DIR_NAME = "data";
const MATERIALS_FILE_NAME = "materials.json";

export class LocalMaterialStore {
  private readonly file: UserListFile<MaterialItem>;

  constructor(userDataPath: string) {
    this.file = new UserListFile({
      filePath: path.join(userDataPath, DATA_DIR_NAME, MATERIALS_FILE_NAME),
      listKey: "materials",
      // 利用者の一覧に公式素材は置かない。読んだものは必ず利用者のものとして扱う。
      parseItem: (row) => {
        const material = parseMaterialItem(row);
        return material ? { ...material, source: "user" } : null;
      },
    });
  }

  async listMaterials(): Promise<MaterialItem[]> {
    return (await this.file.list()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createMaterial(input: { name: string; content: MaterialContent } & Parameters<typeof normalizeMaterialMetadata>[0]): Promise<MaterialItem> {
    const content = parseMaterialContent(input.content);
    if (!content) {
      throw new Error(te("electron.material.invalidContent"));
    }

    const now = new Date().toISOString();
    const material: MaterialItem = {
      version: 1,
      id: createId("material"),
      name: normalizeMaterialName(input.name),
      source: "user",
      ...normalizeMaterialMetadata(input),
      content,
      createdAt: now,
      updatedAt: now,
    };
    return this.file.update((materials) => ({ items: [material, ...materials], result: material }));
  }

  async renameMaterial(id: string, name: string): Promise<MaterialItem> {
    return this.updateMaterialMetadata(id, { name });
  }

  async updateMaterialMetadata(
    id: string,
    input: { name?: string; content?: MaterialContent } & Parameters<typeof normalizeMaterialMetadata>[0],
  ): Promise<MaterialItem> {
    return this.file.update((materials) => {
      const index = materials.findIndex((material) => material.id === id);
      if (index < 0) {
        throw new Error(te("electron.material.notFound"));
      }

      let content: MaterialContent | undefined;
      if (input.content !== undefined) {
        const parsedContent = parseMaterialContent(input.content);
        if (!parsedContent) {
          throw new Error(te("electron.material.invalidContent"));
        }
        content = parsedContent;
      }

      const material: MaterialItem = {
        ...materials[index],
        ...(input.name === undefined ? {} : { name: normalizeMaterialName(input.name) }),
        ...(content === undefined ? {} : { content }),
        updatedAt: new Date().toISOString(),
      };
      for (const key of ["description", "tags", "usage", "visualConcepts", "transformPolicy", "ports"] as const) {
        if (key in input) {
          delete material[key];
        }
      }
      Object.assign(material, normalizeMaterialMetadata(input));
      return { items: materials.with(index, material), result: material };
    });
  }

  async deleteMaterial(id: string): Promise<{ ok: boolean; error?: string }> {
    return this.file.update<{ ok: boolean; error?: string }>((materials) => {
      const remaining = materials.filter((material) => material.id !== id);
      return remaining.length === materials.length
        ? { result: { ok: false, error: te("electron.material.notFound") } }
        : { items: remaining, result: { ok: true } };
    });
  }
}
