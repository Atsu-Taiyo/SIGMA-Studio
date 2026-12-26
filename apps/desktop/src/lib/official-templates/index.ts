import { apparatusMaterials } from "@/features/apparatus/catalog";
import { createEmptyOverlaySnapshot } from "@/features/document";
import type { MaterialItem } from "@/types/material";
import type { TemplateItem } from "@/types/template";

import { OFFICIAL_TEMPLATE_UPDATED_AT, type OfficialTemplateBuild } from "./build";
import { createEnglishGrammarTemplate, createEnglishReadingTemplate, createEnglishWritingTemplate } from "./english";
import { createGuidedExamplesTemplate } from "./guided-examples";
import { createKeypointExamplesTemplate } from "./keypoint-examples";
import { createKyodaiTemplate } from "./kyodai";
import { createKyotsuTestTemplate } from "./kyotsu-test";
import { createSteppedExamplesTemplate } from "./stepped-examples";
import { createTodaiTemplate } from "./todai";

/**
 * アプリに同梱するテンプレート。利用者のテンプレートと同じ `TemplateItem` の形で返し、
 * ギャラリーの「公式」タブに並べる。保存先は持たないので、名前の変更・削除はできない。
 * テンプレートの中の部品 (例題一式・要点・解答群など) は公式素材としても返す。
 */
export const OFFICIAL_TEMPLATE_WORKSPACE_ID = "official";

const OFFICIAL_TEMPLATE_ID_PREFIX = "official_template_";
/** `isOfficialMaterial` (`@/lib/official-materials`) はこの接頭辞と `source: "official"` で見分ける。 */
const OFFICIAL_MATERIAL_ID_PREFIX = "official_material_";

interface OfficialTemplateDefinition {
  key: string;
  name: string;
  create(): OfficialTemplateBuild;
}

const DEFINITIONS: readonly OfficialTemplateDefinition[] = [
  { key: "guided_examples", name: "例題ページ　指針と練習つき", create: createGuidedExamplesTemplate },
  { key: "stepped_examples", name: "例題ページ　例から例題へ", create: createSteppedExamplesTemplate },
  { key: "keypoint_examples", name: "例題ページ　考え方と要点つき", create: createKeypointExamplesTemplate },
  { key: "kyotsu_test", name: "共通テスト型 数学Ⅰ，数学A", create: createKyotsuTestTemplate },
  { key: "todai", name: "東大型 数学 問題冊子", create: createTodaiTemplate },
  { key: "kyodai", name: "京大型 数学 問題冊子", create: createKyodaiTemplate },
  { key: "english_reading", name: "英語長文　本文と設問", create: createEnglishReadingTemplate },
  { key: "english_grammar", name: "英文法　要点と演習", create: createEnglishGrammarTemplate },
  { key: "english_writing", name: "英作文　課題と書く欄", create: createEnglishWritingTemplate },
];

let cache: { templates: TemplateItem[]; materials: MaterialItem[] } | null = null;

function build() {
  cache ??= (() => {
    const built = DEFINITIONS.map((definition) => ({ definition, build: definition.create() }));
    return {
      templates: built.map(({ definition, build }) => ({
        version: 1 as const,
        id: `${OFFICIAL_TEMPLATE_ID_PREFIX}${definition.key}`,
        workspaceId: OFFICIAL_TEMPLATE_WORKSPACE_ID,
        name: definition.name,
        document: build.document,
        createdAt: OFFICIAL_TEMPLATE_UPDATED_AT,
        updatedAt: OFFICIAL_TEMPLATE_UPDATED_AT,
      })),
      materials: built.flatMap(({ build }) => build.parts.map((part): MaterialItem => ({
        version: 1,
        id: `${OFFICIAL_MATERIAL_ID_PREFIX}${part.key}`,
        name: part.name,
        source: "official",
        description: part.description,
        tags: part.tags,
        usage: { useCases: [part.description], aliases: part.tags },
        content: { blocks: part.blocks, overlaySnapshot: createEmptyOverlaySnapshot() },
        createdAt: OFFICIAL_TEMPLATE_UPDATED_AT,
        updatedAt: OFFICIAL_TEMPLATE_UPDATED_AT,
      }))),
    };
  })();
  return cache;
}

export function listOfficialTemplates(): TemplateItem[] {
  return build().templates;
}

export function listOfficialTemplateMaterials(): MaterialItem[] {
  return [...build().materials, ...apparatusMaterials()];
}

export function isOfficialTemplate(template: Pick<TemplateItem, "id">): boolean {
  return template.id.startsWith(OFFICIAL_TEMPLATE_ID_PREFIX);
}
