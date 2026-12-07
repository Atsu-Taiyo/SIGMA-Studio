"use client";

import { Select } from "@/components/ui/Select";
import { setAiPermissionMode, useAiPermissionMode } from "@/features/ai-edit/application/ai-permission-mode-store";
import { AI_PERMISSION_COPY } from "@/features/ai-edit/view/ai-permission-copy";
import { AI_PERMISSION_MODES, parseAiPermissionMode } from "@/lib/ai/ai-permission-mode";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useT } from "@/lib/i18n/react";

export function AiPermissionSetting() {
  const t = useT("settings");
  const tAi = useT("ai");
  const permissionMode = useAiPermissionMode();
  const bridge = getDesktopBridge();
  return (
    <Select
      variant="field"
      aria-label={t("provider.permission.label")}
      data-testid="desktop-settings-ai-permission"
      value={permissionMode}
      disabled={!bridge?.settings?.setAiPermissionMode}
      onChange={(next) => {
        const mode = parseAiPermissionMode(next);
        if (mode) void setAiPermissionMode(mode);
      }}
      options={AI_PERMISSION_MODES.map((mode) => ({
        value: mode,
        label: tAi(AI_PERMISSION_COPY[mode].label),
        content: (
          <span className="desktop-settings-permission-option">
            <span>{tAi(AI_PERMISSION_COPY[mode].label)}</span>
            <small>{tAi(AI_PERMISSION_COPY[mode].description)}</small>
          </span>
        ),
      }))}
    />
  );
}
