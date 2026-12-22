import { Button } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { SettingsRow, SettingsSection } from "@/components/ui/settings";
import { NotebookSettings } from "@/components/editor/notebook/NotebookSettings";
import type { NotebookPreferencesProps } from "@/components/editor/notebook/NotebookPreferences";
import { EraserSizes, Erases } from "@/components/editor/notebook/ToolRow";
import { SettingsNumberField } from "@/components/editor/SettingsNumberField";
import { MAX_ZOOM, MIN_ZOOM } from "@/components/editor/editor-shell/constants";
import { setAppLocale, useAppLocale, useT } from "@/lib/i18n/react";

export function Writing({ doc, preferences, change, exportRecord }: NotebookPreferencesProps) {
  const t = useT("editor");
  const controls = { exportRecord, preferences, change, pencil: true, board: doc.pageLayout?.preset === "whiteboard" };
  return <div className="note-writing">
    <NotebookSettings {...controls} group="writing"/>
    <SettingsSection title="図形にするまでの時間">
      <Segmented fill role="group" aria-label="図形にするまでの時間">
        {([["quick", "短い"], ["normal", "標準"], ["slow", "長い"], ["off", "オフ"]] as const).map(([shapeDelay, label]) =>
          <Button key={shapeDelay} tone="ghost" aria-pressed={preferences.shapeDelay === shapeDelay} onClick={() => change({ shapeDelay })}>{label}</Button>)}
      </Segmented>
    </SettingsSection>
    <SettingsSection title="Apple Pencil">
      <NotebookSettings {...controls} group="pencil"/>
    </SettingsSection>
    <SettingsSection title={t("notebook.eraser")}>
      <NotebookSettings {...controls} group="eraser"/>
      <SettingsRow label="大きさ" control={<EraserSizes preferences={preferences} change={change}/>}/>
      <SettingsRow label={t("notebook.whatToErase")} control={<Erases preferences={preferences} change={change} folded={false}/>}/>
    </SettingsSection>
    <SettingsSection>
      <NotebookSettings {...controls} group="record"/>
    </SettingsSection>
  </div>;
}

export function Reading({ doc, zoom, zoomTo, fit }: NotebookPreferencesProps) {
  const t = useT("editor");
  const locale = useAppLocale();
  return <div className="note-writing">
    <SettingsSection title="表示">
      <SettingsNumberField id="note-zoom" label="表示倍率" min={MIN_ZOOM} max={MAX_ZOOM}
        integer unit="%" step={10} value={Math.round(zoom)} onChange={zoomTo}/>
      <Button tone="secondary" onClick={fit}>{t(doc.pageLayout?.preset === "whiteboard" ? "notebook.fitBoard" : "notebook.fitWidth")}</Button>
    </SettingsSection>
    <SettingsSection title="エディタの言語">
      <Segmented fill role="group" aria-label="エディタの言語">
        <Button tone="ghost" aria-pressed={locale === "ja"} onClick={() => setAppLocale("ja")}>日本語</Button>
        <Button tone="ghost" aria-pressed={locale === "en"} onClick={() => setAppLocale("en")}>English</Button>
      </Segmented>
    </SettingsSection>
  </div>;
}
