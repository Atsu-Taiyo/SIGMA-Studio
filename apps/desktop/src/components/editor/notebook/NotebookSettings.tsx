import { useId } from "react";
import { Select } from "@/components/ui/Select";
import { SettingsRow, SettingsSection, Switch } from "@/components/ui/settings";
import { useT } from "@/lib/i18n/react";
import type { EraserMode, InkPreferences, PencilChoice } from "./ink-preferences";

/** What is changed most often comes first. They are kept on this device, for all notes. */
export function NotebookSettings({ preferences, change, board, pencil }: {
  preferences: InkPreferences; change(next: Partial<InkPreferences>): void;
  board: boolean;
  /** The app reports the gestures on the side of an Apple Pencil. */
  pencil: boolean;
}) {
  const t = useT("editor");
  const id = useId();
  const toggle = (key: "finger" | "scratchOut" | "paperOnly", label: string) =>
    <SettingsRow label={<label htmlFor={id + key}>{label}</label>}
      control={<Switch id={id + key} label={label} checked={preferences[key]} onCheckedChange={value => change({ [key]: value })}/>}/>;
  const choose = <T extends string>(label: string, value: T, options: readonly (readonly [T, string])[], pick: (value: T) => void) =>
    <SettingsRow label={label} control={<Select variant="field" aria-label={label} value={value}
      options={options.map(([value, label]) => ({ value, label }))} onChange={value => pick(value as T)}/>}/>;
  const gestures: [PencilChoice, string][] = [["palette", t("notebook.pencilPalette")], ["system", t("notebook.pencilSystem")], ["eraser", t("notebook.pencilEraser")],
    ["previous", t("notebook.pencilPrevious")], ["options", t("notebook.pencilOptions")], ["nothing", t("notebook.pencilNothing")]];
  return <SettingsSection className="notebook-settings" title={t("notebook.settings")}>
    {toggle("finger", t("notebook.finger"))}
    {toggle("scratchOut", t("notebook.scratchOut"))}
    {choose<EraserMode>(t("notebook.eraser"), preferences.eraser,
      [["stroke", t("notebook.stroke")], ["partial", t("notebook.partial")], ["highlight", t("notebook.lightOnly")]], eraser => change({ eraser }))}
    {!board && toggle("paperOnly", t("notebook.pinAlways"))}
    {pencil && choose<PencilChoice>(t("notebook.pencilTap"), preferences.tap, gestures, tap => change({ tap }))}
    {pencil && choose<PencilChoice>(t("notebook.pencilSqueeze"), preferences.squeeze, gestures, squeeze => change({ squeeze }))}
  </SettingsSection>;
}
