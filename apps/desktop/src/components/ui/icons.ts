import {
  ChartSpline, ClipboardCopy, ClipboardPaste, Copy, Download, FileCode, FilePen, FileQuestion, FileText, FolderInput, FolderOpen, Image as ImageIcon, Minus, MinusCircle, Pencil, Plus, PlusCircle,
  Presentation, Printer, Puzzle, RotateCcw, Rows3, SlidersHorizontal, Square,
  type LucideIcon,
} from "lucide-react";
import type { ParseKeys } from "i18next";
import type { AppNamespace } from "@/lib/i18n";

/** 辞書の名前と、その中の語。書き間違いは型で止まる。 */
type Word = { [Ns in AppNamespace]: readonly [namespace: Ns, key: ParseKeys<Ns>] }[AppNamespace];

/**
 * 操作や物 → 絵と名前。画面には `Icon` で出す。
 *
 * - 同じ意味の操作は、同じ名前の行を使う。別の絵を選ばない。場所によって違っていたものは、ツールバー・挿入のメニュー・
 *   右クリックの絵を正とした。
 * - `word` は画面での呼び名。`icons.test.ts` は、この言葉の付いた操作がどの画面でも同じ絵であることを確かめる。
 * - `word` の無い行は、向きや増減などの印と、「出力する」「取り込む」の一覧に並ぶ形式の絵。
 */
export const ICONS = {
  // 編集
  copy: { picture: ClipboardCopy, word: ["chrome", "chemistryEditor.copy"] },
  duplicate: { picture: Copy, word: ["shape", "menu.duplicate"] },
  edit: { picture: Pencil, word: ["common", "actions.edit"] },
  rename: { picture: Pencil, word: ["workspace", "action.rename"] },
  moveTo: { picture: FolderInput, word: ["workspace", "action.moveFolder"] },
  retry: { picture: RotateCcw, word: ["common", "actions.reload"] },

  // 挿入する物
  problem: { picture: FileQuestion, word: ["chrome", "appMenu.insert.problem"] },
  graph: { picture: ChartSpline, word: ["chrome", "appMenu.insert.graph"] },
  table: { picture: Rows3, word: ["ai", "quickAction.label.table"] },

  // 出力する・取り込む
  import: { picture: FolderOpen, word: ["chrome", "transfer.import.title"] },
  export: { picture: Download, word: ["chrome", "transfer.output.title"] },
  formatPdf: { picture: FileText },
  formatPrint: { picture: Printer },
  formatTex: { picture: FileCode },
  formatSigma: { picture: FilePen },
  formatPowerPoint: { picture: Presentation },
  formatImage: { picture: ImageIcon },
  formatText: { picture: ClipboardPaste },
  formatExtension: { picture: Puzzle },

  // 表示
  zoomOut: { picture: MinusCircle, word: ["chrome", "view.zoomOut"] },
  zoomIn: { picture: PlusCircle, word: ["chrome", "view.zoomIn"] },

  // AI
  aiSettings: { picture: SlidersHorizontal, word: ["chrome", "appMenu.ai.settings"] },
  stop: { picture: Square, filled: true, word: ["ai", "composer.stop"] },

  // 印
  less: { picture: Minus },
  plus: { picture: Plus },
} as const satisfies Record<string, { picture: LucideIcon; filled?: true; word?: Word }>;

export type IconName = keyof typeof ICONS;
