"use client";
import { renderModelMark } from "@/components/branding/provider-logos";
import {
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@/components/ui/Menu";
import { Shimmer } from "@/components/ui/Shimmer";
import { formatReasoningEffortLabel } from "@/lib/ai/ai-model-catalog";
import type { AiProvider } from "@/lib/ai/ai-providers";
import type { Translate } from "@/lib/i18n";
import type { DesktopAiModelOption } from "@/types/desktop";
import { Gauge } from "lucide-react";
interface Props {
  t: Translate<"ai">;
  provider: AiProvider;
  selectedProviderLabel: string;
  selectedModel: string;
  selectedModelLabel: string;
  reasoningEffort: string;
  selectedReasoningEffortLabel: string;
  reasoningEffortSupported: boolean;
  reasoningEfforts: string[];
  modelOptions: DesktopAiModelOption[];
  modelCatalogLoading: boolean;
  modelCatalogError: string | null | undefined;
  onSelectModel: (item: DesktopAiModelOption) => void;
  onSelectEffort: (effort: string) => void;
}

/**
 * モデル選択メニューの「モデル」「エフォート」の2つのサブメニュー。チャット入力欄・フレームのチャット・
 * 実行カードの追加指示が同じものを `Menu` の中に置く。サブメニューの開閉 (ホバー、→ キー、Esc / ← で
 * 戻る) と、選んだら全体を閉じて開いた元のボタンへ焦点を戻すことは Radix DropdownMenu が持つ。
 */
export function AiModelMenuContents({ t, provider, selectedProviderLabel, selectedModel,
  selectedModelLabel, reasoningEffort, selectedReasoningEffortLabel, reasoningEffortSupported,
  reasoningEfforts, modelOptions, modelCatalogLoading, modelCatalogError,
  onSelectModel, onSelectEffort }: Props) {
  return <>
    <MenuSub>
      <MenuSubTrigger className="ai-chat-model-menu-item ai-chat-model-submenu-trigger" data-kind="model">
        {renderModelMark(selectedModel, provider, { size: 13 })}
        <span className="ai-chat-model-submenu-copy"><span>{t("composer.model")}</span><small>{selectedModelLabel}</small></span>
      </MenuSubTrigger>
      <MenuSubContent className="ai-chat-model-submenu" data-kind="model" aria-label={t("composer.selectModel")}>
        <MenuLabel className="ai-chat-menu-title">{t("composer.providerModels", { replace: { provider: selectedProviderLabel } })}</MenuLabel>
        {modelCatalogLoading ? (
          <div className="ai-chat-model-menu-note"><Shimmer>{t("composer.loadingModels")}</Shimmer></div>
        ) : (
          <MenuRadioGroup
            value={selectedModel}
            onValueChange={(id) => {
              const item = modelOptions.find((option) => option.id === id);
              if (item) onSelectModel(item);
            }}
          >
            {modelOptions.map((item) => (
              <MenuRadioItem key={item.id} value={item.id} title={item.description} className="ai-chat-model-menu-item">
                {renderModelMark(item.id, provider, { size: 13 })}
                <span className="ai-chat-model-submenu-copy">
                  <span>{item.label}</span>
                  <small>{selectedProviderLabel}</small>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        )}
        {modelCatalogError && (
          <div className="ai-chat-model-menu-note" title={modelCatalogError}>{t("composer.showingBuiltIns")}</div>
        )}
      </MenuSubContent>
    </MenuSub>
    <MenuSub>
      <MenuSubTrigger
        className="ai-chat-model-menu-item ai-chat-model-submenu-trigger"
        data-kind="effort"
        disabled={!reasoningEffortSupported}
      >
        <Gauge size={13} />
        <span className="ai-chat-model-submenu-copy">
          <span>{t("composer.effort")}</span>
          <small>{reasoningEffortSupported
            ? t("composer.effortWithId", { replace: { label: selectedReasoningEffortLabel, id: reasoningEffort } })
            : t("composer.effortUnsupportedForModel")}</small>
        </span>
      </MenuSubTrigger>
      {reasoningEffortSupported && (
        <MenuSubContent className="ai-chat-model-submenu" data-kind="effort" aria-label={t("composer.selectEffort")}>
          <MenuLabel className="ai-chat-menu-title">{t("composer.effort")}</MenuLabel>
          <MenuRadioGroup value={reasoningEffort} onValueChange={onSelectEffort}>
            {reasoningEfforts.map((item) => (
              <MenuRadioItem key={item} value={item} className="ai-chat-model-menu-item">
                <Gauge size={13} />
                <span className="ai-chat-model-submenu-copy">
                  <span>{formatReasoningEffortLabel(item, t)}</span>
                  <small>{item || t("model.effortUnset")}</small>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuSubContent>
      )}
    </MenuSub>
  </>;
}
