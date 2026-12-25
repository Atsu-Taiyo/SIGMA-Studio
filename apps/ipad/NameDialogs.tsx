import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useIconName } from "@/components/ui/Icon";
import { Inline, Stack } from "@/components/ui/layout";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { TextField } from "@/components/ui/TextField";

export function NewFolderDialog({ submit, close }: { submit(name: string): void; close(): void }) {
  const [name, setName] = useState("新しいフォルダ");
  return <ModalFrame open size="sm" onDismiss={close}>
    <ModalHeader title="新しいフォルダ" onClose={close}/>
    <ModalBody><form onSubmit={event => { event.preventDefault(); if (name.trim()) { submit(name.trim()); close(); } }}>
      <Stack gap="lg">
        <TextField data-modal-initial-focus aria-label="名前" enterKeyHint="done" value={name} onFocus={event => event.target.select()} onChange={event => setName(event.target.value)}/>
        <Inline justify="end"><Button type="submit" tone="primary" disabled={!name.trim()}>作成</Button></Inline>
      </Stack>
    </form></ModalBody>
  </ModalFrame>;
}

/**
 * 名前の変更。保存のボタンは無く、閉じたときに決まる（×・外側・Esc・キーボードの完了のどれでも）。空なら元のまま。
 * 打ちかけの名前は `keep` が1文字ごとに端末へ控え、途中でアプリが落ちても残る。閉じたら控えを捨てる。
 */
export function RenameDialog({ name: initial, typed, keep, submit, close }: {
  name: string;
  /** 前に途中で落ちたときの打ちかけ。 */
  typed?: string;
  keep(name?: string): void; submit(name: string): void; close(): void;
}) {
  const [name, setName] = useState(typed ?? initial), nameOf = useIconName();
  const finish = () => {
    const next = name.trim();
    if (next && next !== initial) submit(next);
    keep();
    close();
  };
  return <ModalFrame open size="sm" onDismiss={finish}>
    <ModalHeader title={nameOf("rename")} onClose={finish}/>
    <ModalBody><form onSubmit={event => { event.preventDefault(); finish(); }}>
      <TextField data-modal-initial-focus aria-label="名前" enterKeyHint="done" value={name} onFocus={event => event.target.select()}
        onChange={event => { setName(event.target.value); keep(event.target.value); }}/>
    </form></ModalBody>
  </ModalFrame>;
}

/**
 * 開いているノートの打ちかけの名前。画面だけが落ちたときも残るように、画面の側に控える。共有の教材でも、
 * 打っている間はこの端末にだけ置き、サーバーへは閉じたときの1回しか送らない。
 */
const TYPED = "sigma-note-typed-name";
export function keepTypedName(doc: string, name?: string) {
  try {
    if (name === undefined) localStorage.removeItem(TYPED);
    else localStorage.setItem(TYPED, JSON.stringify({ doc, name }));
  } catch { /* 控えられないだけで、名前は変えられる。 */ }
}
export function typedName(doc: string): string | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(TYPED) ?? "null") as { doc: string; name: string } | null;
    return kept?.doc === doc ? kept.name : undefined;
  } catch { return undefined; }
}
