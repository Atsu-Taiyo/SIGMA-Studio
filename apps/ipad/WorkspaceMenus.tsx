import { Button } from "@/components/ui/Button";
import { Icon, useIconName } from "@/components/ui/Icon";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/Menu";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { WorkspaceSortKey } from "@/lib/workspace-view-preferences";
import { KINDS } from "./CreateDialog";
import type { NewKind } from "./new-note";

export function CreateMenu({ create, folder, paste, destination, chosen, openChosen }: { chosen?: string; openChosen(): void; destination?: string; create(kind: NewKind): void; folder(): void; paste(): void }) {
  const nameOf = useIconName();
  return <Menu>
    <MenuTrigger asChild><Button tone="primary" aria-label="新しく作る"><Icon name="plus" size={18}/><span>新しく作る</span></Button></MenuTrigger>
    <MenuContent align="end" className="tablet-menu">
      {destination && <MenuLabel>{destination}</MenuLabel>}
      {KINDS.map(({value,label,icon}) => <MenuItem key={value} icon={<Icon name={icon}/>} onSelect={()=>create(value)}>{label}</MenuItem>)}
      <MenuItem icon={<Icon name="newFolder"/>} onSelect={folder}>{nameOf("newFolder")}</MenuItem>
      <MenuSeparator/>
      <MenuItem icon={<Icon name="import"/>} onSelect={()=>sendToTablet({action:"open"})}>読み込む</MenuItem>
      <MenuItem icon={<Icon name="importText"/>} onSelect={paste}>{nameOf("importText")}</MenuItem>
      {chosen && <MenuItem icon={<Icon name="folder"/>} onSelect={openChosen}>{chosen}を開く</MenuItem>}
      <MenuItem icon={<Icon name="location"/>} onSelect={()=>sendToTablet({action:"folder"})}>保存先を選ぶ</MenuItem>
    </MenuContent>
  </Menu>;
}

export function SortMenu({ value, change }: { value: WorkspaceSortKey; change(key: WorkspaceSortKey): void }) {
  return <Menu>
    <MenuTrigger asChild><Button tone="ghost"><Icon name="sort" size={14}/>{value==="name" ? "名前順" : "新しい順"}</Button></MenuTrigger>
    <MenuContent align="end" className="tablet-menu">
      <MenuRadioGroup value={value} onValueChange={key=>change(key as WorkspaceSortKey)}>
        <MenuRadioItem value="updatedAt">新しい順</MenuRadioItem>
        <MenuRadioItem value="name">名前順</MenuRadioItem>
      </MenuRadioGroup>
    </MenuContent>
  </Menu>;
}
