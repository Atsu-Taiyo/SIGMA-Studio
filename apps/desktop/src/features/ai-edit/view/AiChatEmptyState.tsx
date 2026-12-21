"use client";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Center, Stack } from "@/components/ui/layout";
import { useT } from "@/lib/i18n/react";
import { AI_ACTION_PRESET_ICONS, buildAiActionPresets } from "./ai-chat-presets";

/**
 * 会話を始める前の画面。ひとこと案内と、よく使う依頼の入口だけを置く。
 * 参照中の対象は入力欄のチップが示すので、ここでは繰り返さない。
 */
export function ChatEmptyState({
  onSelectPreset,
}: {
  onSelectPreset: (prompt: string) => void;
}) {
  const t = useT("ai");
  return (
    <Center className="ai-chat-empty" size="sm" gutter="none">
      <Stack className="ai-chat-empty-stack" gap="md">
        <EmptyState className="ai-chat-empty-intro" icon={Sparkles} message={t("panel.emptyTitle")} detail={t("panel.emptyBody")} />
        <div className="ai-chat-empty-presets" role="group" aria-label={t("panel.quickActions")}>
          {buildAiActionPresets(t).map((preset) => {
            const PresetIcon = AI_ACTION_PRESET_ICONS[preset.id];
            return (
              <Button
                key={preset.id}
                tone="ghost"
                size="sm"
                className="ai-chat-empty-preset"
                data-preset={preset.id}
                onClick={() => onSelectPreset(preset.prompt)}
              >
                <PresetIcon size={14} aria-hidden="true" />
                <span>{preset.label}</span>
              </Button>
            );
          })}
        </div>
      </Stack>
    </Center>
  );
}
