import { ArrowDownWideNarrow, ClipboardPaste, FileDown, Folder, FolderPlus, FolderSync, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/Menu";
import { sendToTablet } from "@/components/editor/notebook/host";
import type { WorkspaceSortKey } from "@/lib/workspace-view-preferences";
import { KINDS } from "./CreateDialog";
import type { NewKind } from "./new-note";

export function CreateMenu({ create, folder, paste, destination, chosen, openChosen }: { chosen?: string; openChosen(): void; destination?: string; create(kind: NewKind): void; folder(): void; paste(): void }) {
  return <Menu>
    <MenuTrigger asChild><Button tone="primary" aria-label="新しく作る"><Plus size={18}/><span>新しく作る</span></Button></MenuTrigger>
    <MenuContent align="end" className="tablet-menu">
      {destination && <MenuLabel>{destination}</MenuLabel>}
      {KINDS.map(({value,label,icon:Icon}) => <MenuItem key={value} icon={<Icon size={16}/>} onSelect={()=>create(value)}>{label}</MenuItem>)}
      <MenuItem icon={<FolderPlus size={16}/>} onSelect={folder}>新しいフォルダ</MenuItem>
      <MenuSeparator/>
      <MenuItem icon={<FileDown size={16}/>} onSelect={()=>sendToTablet({action:"open"})}>読み込む</MenuItem>
      <MenuItem icon={<ClipboardPaste size={16}/>} onSelect={paste}>テキストから取り込む</MenuItem>
      {chosen && <MenuItem icon={<Folder size={16}/>} onSelect={openChosen}>{chosen}を開く</MenuItem>}
      <MenuItem icon={<FolderSync size={16}/>} onSelect={()=>sendToTablet({action:"folder"})}>保存先を選ぶ</MenuItem>
    </MenuContent>
  </Menu>;
}

export function SortMenu({ value, change }: { value: WorkspaceSortKey; change(key: WorkspaceSortKey): void }) {
  return <Menu>
    <MenuTrigger asChild><Button tone="ghost"><ArrowDownWideNarrow size={16}/>{value==="name" ? "名前順" : "新しい順"}</Button></MenuTrigger>
    <MenuContent align="end" className="tablet-menu">
      <MenuRadioGroup value={value} onValueChange={key=>change(key as WorkspaceSortKey)}>
        <MenuRadioItem value="updatedAt">新しい順</MenuRadioItem>
        <MenuRadioItem value="name">名前順</MenuRadioItem>
      </MenuRadioGroup>
    </MenuContent>
  </Menu>;
}
