import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ChoiceGroup, type ChoiceGroupIcon } from "@/components/ui/ChoiceGroup";
import { ICONS, type IconName } from "@/components/ui/icons";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Segmented } from "@/components/ui/Segmented";
import { TextField } from "@/components/ui/TextField";
import { Inline } from "@/components/ui/layout";
import { PaperChoice } from "@/components/editor/notebook/PaperPicture";
import { sendToTablet } from "@/components/editor/notebook/host";
import { NEW_BOARD, NEW_NOTE, newDocument, NOTE_SIZES, storeChoices, storedChoices, type NewChoices, type NewKind, type PdfRoom } from "./new-note";

export const KINDS: { value: NewKind; label: string; icon: IconName; hint: string }[] = [
  { value: "note", label: "ノート", icon: "note", hint: "ページをめくって書きます。最後まで書くと次のページが増えます。" },
  { value: "board", label: "ホワイトボード", icon: "whiteboard", hint: "端のない1枚に、どの向きへも書き広げられます。" },
  { value: "pdf", label: "PDFに書き込む", icon: "document", hint: "選んだPDFが、同じ大きさの用紙でノートになります。元のPDFは変わりません。" },
];

const KIND_OPTIONS = KINDS.map(({ value, label, icon }) => ({ value, label, icon: ICONS[icon].picture }));

/** A small sheet: the printed page in grey, and the ruled room next to it. */
const room = (place: PdfRoom): ChoiceGroupIcon => function RoomPicture() {
  return <i className="notebook-paper tablet-room" data-room={place}><i/></i>;
};
const ROOMS: { value: PdfRoom; label: string; icon: ChoiceGroupIcon }[] = [
  { value: "none", label: "PDFだけ", icon: room("none") },
  { value: "below", label: "下に余白を足す", icon: room("below") },
  { value: "beside", label: "右に余白を足す", icon: room("beside") },
];

function Choice<T extends string>({ label, value, options, change }: { label: string; value: T; options: readonly (readonly [T, string])[]; change(value: T): void }) {
  return <div className="tablet-create-row">
    <span>{label}</span>
    <Segmented role="group" aria-label={label}>
      {options.map(([id, name]) => <button key={id} type="button" aria-pressed={id === value} onClick={() => change(id)}>{name}</button>)}
    </Segmented>
  </div>;
}

/** What to make, on which paper. Everything chosen last is chosen already, so "作成" is the only tap for the usual note. */
export function CreateDialog({ kind, close }: { kind?: NewKind; close(): void }) {
  const [choices, set] = useState<NewChoices>(() => ({ ...storedChoices(), ...(kind && { kind }) }));
  const [name, setName] = useState("");
  const change = (next: Partial<NewChoices>) => set(current => ({ ...current, ...next }));
  const usual = choices.kind === "board" ? NEW_BOARD : NEW_NOTE;
  const ratio = choices.orientation === "portrait" ? Math.SQRT2 : Math.SQRT1_2;
  const create = () => {
    storeChoices(choices);
    close();
    if (choices.kind === "pdf") { sendToTablet({ action: "pick", room: choices.room }); return; }
    const title = name.trim() || usual;
    sendToTablet({ action: "workspace", operation: "create", folder: false, name: title, json: JSON.stringify(newDocument(title, choices)) });
  };
  return <ModalFrame open size="md" surfaceClassName="tablet-create" onDismiss={close}>
    <ModalHeader title="新しく作る" onClose={close}/>
    <ModalBody>
      <form onSubmit={event => { event.preventDefault(); create(); }}>
        <ChoiceGroup aria-label="種類" columns={3} value={choices.kind} options={KIND_OPTIONS} onChange={kind => change({ kind })}/>
        <p>{KINDS.find(({ value }) => value === choices.kind)!.hint}</p>
        <div className="tablet-create-options" data-kind={choices.kind}>
          {choices.kind === "note" && <>
            <PaperChoice label="用紙" value={choices.paper} change={paper => change({ paper })} width={ratio > 1 ? 74 : 104} ratio={ratio}/>
            <Choice label="大きさ" value={choices.size} options={[...NOTE_SIZES.map(size => [size, size] as const), ...(choices.setup?.pageLayout.preset === "custom" ? [["custom", "指定"] as const] : [])]} change={size => change({ size })}/>
            <Choice label="向き" value={choices.orientation} options={[["portrait", "縦"], ["landscape", "横"]]} change={orientation => change({ orientation })}/>
          </>}
          {choices.kind === "board" && <PaperChoice label="背景" board value={choices.board} change={board => change({ board })} columns={2} width={196} ratio={.62}/>}
          {choices.kind === "pdf" && <ChoiceGroup aria-label="書き込む場所" columns={3} value={choices.room} options={ROOMS} onChange={room => change({ room })}/>}
          {choices.kind !== "pdf" && <label className="tablet-create-row"><span>名前</span>
            <TextField value={name} placeholder={usual} enterKeyHint="done" onChange={event => setName(event.target.value)}/></label>}
        </div>
        <Inline justify="end">
          <Button type="submit" tone="primary" data-modal-initial-focus>{choices.kind === "pdf" ? "PDFを選ぶ" : "作成"}</Button>
        </Inline>
      </form>
    </ModalBody>
  </ModalFrame>;
}
