import { useId } from "react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { SettingsRow, SettingsSection, Switch } from "@/components/ui/settings";
import { useT } from "@/lib/i18n/react";
import type { EraserMode, InkPreferences, PencilChoice } from "./ink-preferences";
import { RECORD_SIZE } from "./ink-record";

/** What is changed most often comes first. They are kept on this device, for all notes. */
export function NotebookSettings({ preferences, change, board, pencil, exportRecord, group }: {
  preferences: InkPreferences; change(next: Partial<InkPreferences>): void;
  /** Hands the record of strokes to the share sheet. */
  exportRecord(): void;
  board: boolean;
  /** The app reports the gestures on the side of an Apple Pencil. */
  pencil: boolean;
  /** The notebook settings page groups these same controls under separate headings. */
  group?: "quick" | "writing" | "pencil" | "eraser" | "record";
}) {
  const t = useT("editor");
  const id = useId();
  const toggle = (key: "finger" | "scratchOut" | "paperOnly" | "recordInk", label: string, description?: string) =>
    <SettingsRow label={<label htmlFor={id + key}>{label}</label>} description={description}
      control={<Switch id={id + key} label={label} checked={preferences[key]} onCheckedChange={value => change({ [key]: value })}/>}/>;
  const choose = <T extends string>(label: string, value: T, options: readonly (readonly [T, string])[], pick: (value: T) => void) =>
    <SettingsRow label={label} control={<Select variant="field" aria-label={label} value={value}
      options={options.map(([value, label]) => ({ value, label }))} onChange={value => pick(value as T)}/>}/>;
  const gestures: [PencilChoice, string][] = [["palette", t("notebook.pencilPalette")], ["system", t("notebook.pencilSystem")], ["eraser", t("notebook.pencilEraser")],
    ["previous", t("notebook.pencilPrevious")], ["options", t("notebook.pencilOptions")], ["nothing", t("notebook.pencilNothing")]];
  const eraserMode = choose<EraserMode>(t(group ? "notebook.eraserMode" : "notebook.eraser"), preferences.eraser,
    [["stroke", t("notebook.stroke")], ["partial", t("notebook.partial")]], eraser => change({ eraser }));
  const pencilActions = pencil && <>
    {choose<PencilChoice>(t(group ? "notebook.doubleTap" : "notebook.pencilTap"), preferences.tap, gestures, tap => change({ tap }))}
    {choose<PencilChoice>(t(group ? "notebook.squeeze" : "notebook.pencilSqueeze"), preferences.squeeze, gestures, squeeze => change({ squeeze }))}
  </>;
  const recording = <>
    {toggle("recordInk", t("notebook.recordInk"), t("notebook.recordInkHint", { count: RECORD_SIZE }))}
    {preferences.recordInk && <SettingsRow label="" control={<Button size="sm" onClick={exportRecord}>{t("notebook.recordInkExport")}</Button>}/>}
  </>;
  if (group === "quick") return toggle("finger", t("notebook.finger"));
  if (group === "record") return recording;
  if (group === "eraser") return eraserMode;
  if (group === "pencil") return pencilActions;
  return <SettingsSection className="notebook-settings" title={group ? undefined : t("notebook.settings")}>
    {toggle("finger", t("notebook.finger"))}
    {toggle("scratchOut", t("notebook.scratchOut"))}
    {!group && eraserMode}
    {!board && toggle("paperOnly", t("notebook.pinAlways"))}
    {!group && pencilActions}
    {!group && recording}
  </SettingsSection>;
}
