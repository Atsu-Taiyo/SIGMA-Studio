/** Resolve once per event: a command must not move focus and then run again in a replica. */
export interface TextFormatCandidate<T> {
  editor: T;
  focused: boolean;
  /** 選択中のブロックにカーソルを置いたまま、ツールバーの欄へ焦点が移った面。 */
  holdsCaret: boolean;
  replica: boolean;
  ownsSelectedBlock: boolean;
}

const recipients = new WeakMap<Event, unknown>();

export function resolveTextFormatRecipient<T>(event: Event, candidates: readonly TextFormatCandidate<T>[], waitForFocusedCandidate = false): T | null {
  if (!recipients.has(event)) {
    const focused = candidates.find(candidate => candidate.focused);
    if (!focused && waitForFocusedCandidate) return null;
    const recipient = focused
      ?? candidates.find(candidate => candidate.holdsCaret)
      ?? candidates.find(candidate => !candidate.replica && candidate.ownsSelectedBlock);
    // A standalone running-region listener may be visited after the body listeners.
    if (recipient) recipients.set(event, recipient.editor);
  }
  return (recipients.get(event) ?? null) as T | null;
}

/**
 * 焦点が本文の外 (書体の検索欄・文字サイズの欄・色を作る欄) にある間、文字の書式が何に効くか。
 *
 * - `caret`: 範囲を選ばずに離れた面。書式は置いてあるカーソルに用意し、次に打つ字から効く。
 * - `block`: つまみで選んだブロック。書式はブロック全体に効く。
 *
 * どちらも、本文へ焦点が戻れば終わる。
 */
let target: { caret: WeakRef<object> } | { block: string } | null = null;

export function holdCaretForTextFormat(editor: object): void {
  target = { caret: new WeakRef(editor) };
}

export function chooseBlockForTextFormat(blockId: string): void {
  target = { block: blockId };
}

export function clearTextFormatTarget(): void {
  target = null;
}

export function holdsCaretForTextFormat(editor: object): boolean {
  return target !== null && "caret" in target && target.caret.deref() === editor;
}

export function isBlockChosenForTextFormat(blockId: string | null): boolean {
  return target !== null && "block" in target && target.block === blockId;
}
