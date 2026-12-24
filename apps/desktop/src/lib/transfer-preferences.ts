/** 出力と取り込みで、前に使った形式。次に開いたとき、それを選んだ状態にする。 */
export type TransferDirection = "output" | "import";

const STORAGE_KEYS = {
  output: "sigma-studio:last-output-format",
  import: "sigma-studio:last-import-kind",
} as const satisfies Record<TransferDirection, string>;

/** 前に使った形式の id。まだ使っていない、または記録を読めないときは null。 */
export function readLastTransfer(direction: TransferDirection): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEYS[direction]);
  } catch {
    return null;
  }
}

/** 使った形式を覚える。覚えられなくても、出力や取り込みは止めない。 */
export function rememberTransfer(direction: TransferDirection, id: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS[direction], id);
  } catch {
    // 記録できない環境では、次も最初の形式から始まる。
  }
}
