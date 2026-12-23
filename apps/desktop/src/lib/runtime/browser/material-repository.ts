import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { createId } from "@/lib/id";
import {
  normalizeMaterialMetadata,
  normalizeMaterialName,
  parseMaterialContent,
} from "@/lib/materials";
import type { MaterialContent, MaterialItem } from "@/types/material";

import type { MaterialRepository } from "../types";
import type { BrowserStoreBackend } from "./store-backend";

const tWorkspace = createCurrentLocaleTranslator("workspace");

/** 素材の棚。保存層は IndexedDB (ブラウザ版) か、アプリのファイル (iPad 版の `apps/ipad/materials.ts`)。 */
export function createMaterialRepository(backend: BrowserStoreBackend): MaterialRepository {
  const materials: MaterialRepository = {
    async listMaterials() {
      const items = await backend.read(["materials"], (tx) => tx.getAll<MaterialItem>("materials"));
      return items
        .map((material) => ({ ...material, source: "user" as const }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    async createMaterial(input) {
      const content = parseMaterialContent(input.content);
      if (!content) {
        throw new Error(tWorkspace("error.assetInvalidContent"));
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
      await backend.write(["materials"], (tx) => tx.put("materials", material.id, material));
      return material;
    },

    renameMaterial(id, name) {
      return materials.updateMaterialMetadata(id, { name });
    },

    async updateMaterialMetadata(id, input) {
      let content: MaterialContent | undefined;
      if (input.content !== undefined) {
        const parsed = parseMaterialContent(input.content);
        if (!parsed) {
          throw new Error(tWorkspace("error.assetInvalidContent"));
        }
        content = parsed;
      }

      return backend.write(["materials"], async (tx) => {
        const existing = await tx.get<MaterialItem>("materials", id);
        if (!existing) {
          throw new Error(tWorkspace("error.assetMissing"));
        }
        const next: MaterialItem = {
          ...existing,
          ...(input.name === undefined ? {} : { name: normalizeMaterialName(input.name) }),
          ...(content === undefined ? {} : { content }),
          updatedAt: new Date().toISOString(),
        };
        // 指定されたメタデータのキーは一度落としてから入れ直す。部分更新で
        // 「空配列を渡して消す」が効かなくなるのを避ける (デスクトップ版と同じ)。
        for (const key of ["description", "tags", "usage", "visualConcepts", "transformPolicy", "ports"] as const) {
          if (key in input) {
            delete next[key];
          }
        }
        Object.assign(next, normalizeMaterialMetadata(input));
        await tx.put("materials", id, next);
        return next;
      });
    },

    async deleteMaterial(id) {
      return backend.write(["materials"], async (tx) => {
        const existing = await tx.get<MaterialItem>("materials", id);
        if (!existing) {
          return { ok: false, error: tWorkspace("error.assetMissing") };
        }
        await tx.delete("materials", id);
        return { ok: true };
      });
    },
  };
  return materials;
}
