"use client";

import { useMemo, useState } from "react";

import type { SelectItem, SelectOptionGroup } from "@/components/ui/Select";
import { SettingsRow, SettingsStatus } from "@/components/ui/settings";
import { saveDefaultFontFamily } from "@/lib/default-font-preference";
import { useT } from "@/lib/i18n/react";

import styles from "./DefaultFontSetting.module.css";
import { FontFamilySelect } from "./FontFamilySelect";

/** 編集画面が持っている、いまの既定の書体と選べる書体 (ツールバーの書体メニューと同じ並び)。 */
export interface DefaultFontSettingModel {
  fontFamily: string | null;
  groups: readonly SelectOptionGroup[];
}

/** 設定の「既定のフォント」。`id` は設定パレットから飛ぶ先の目印で、置き場所の設定画面が渡す。 */
export function DefaultFontSetting({ id, model }: { id: string; model: DefaultFontSettingModel }) {
  const t = useT("settings");
  const [saveFailed, setSaveFailed] = useState(false);
  const items = useMemo<SelectItem[]>(() => model.groups.map((group) => ({
    label: group.label,
    options: group.options.map((option) => ({ ...option, style: { fontFamily: option.value } })),
  })), [model.groups]);

  const change = async (fontFamily: string | undefined) => {
    setSaveFailed(false);
    try {
      await saveDefaultFontFamily(fontFamily ?? null);
    } catch {
      setSaveFailed(true);
    }
  };

  return (
    <>
      <SettingsRow
        id={id}
        label={t("defaultFont.label")}
        description={t("defaultFont.description")}
        control={(
          <FontFamilySelect
            testId="desktop-settings-default-font-select"
            ariaLabel={t("defaultFont.label")}
            className={styles.select}
            items={items}
            value={model.fontFamily ?? undefined}
            emptyLabel={t("defaultFont.lastUsed")}
            onChange={(fontFamily) => void change(fontFamily)}
          />
        )}
      />
      {saveFailed && <SettingsStatus tone="error">{t("defaultFont.saveFailed")}</SettingsStatus>}
    </>
  );
}
