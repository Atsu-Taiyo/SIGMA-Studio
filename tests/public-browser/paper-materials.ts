import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SigmaDocument } from "@sigma-studio/viewer";

/** 紙面のページ割りの検査 (`paper-pagination.spec.ts`・`paper-pdf-parity.spec.ts`) が共有する教材。 */
export type Block = Record<string, unknown>;
export const paragraph = (id: string, text: string): Block => ({ type: "paragraph", id, children: [{ type: "text", text }] });
export const heading = (id: string, text: string, level = 2): Block => ({ type: "heading", id, level, children: [{ type: "text", text }] });
export const list = (id: string, texts: string[]): Block => ({
  type: "list",
  id,
  listType: "ordered",
  items: texts.map((text, index) => ({ type: "listItem", id: `${id}_${index}`, children: [{ type: "text", text }] })),
});
export const box = (id: string, title: string, blocks: Block[]): Block => ({
  type: "boxBlock",
  id,
  styleId: "fancybox",
  title: [{ type: "text", text: title }],
  frame: {
    borderWidthPx: 1.4,
    borderColor: "#111111",
    borderStyle: "solid",
    backgroundColor: "#ffffff",
    cornerStyle: "sharp",
    paddingPx: { top: 12, right: 14, bottom: 12, left: 14 },
  },
  blocks,
});
export const section = (columns: Block[][]): Block => ({
  type: "layoutSection",
  id: "section",
  layout: { columnCount: columns.length, columnStartIds: columns.map((column) => column[0]!.id) },
  children: columns.flat(),
});
export const problem = (rest: Block): Block => ({ type: "problem", id: "problem", tags: [], lead: [], prompt: [], hints: [], solution: [], ...rest });

const mixedLines = (name: string, count: number) => Array.from({ length: count }, (_, index) => (
  index % 3 === 1 ? heading(`${name}_h${index}`, `${name} の見出し ${index}`, (index % 3) + 1) : paragraph(`${name}_p${index}`, `${name} の行 ${index}`)
));
const shortItems = (count: number) => Array.from({ length: count }, (_, index) => `項目 ${index}`);
/** 見出しで始まる解答。 */
const solution = Array.from({ length: 14 }, (_, index) => (
  index % 2 === 0 ? heading(`solution_h${index}`, `解答の見出し ${index}`) : paragraph(`solution_p${index}`, `解答の行 ${index}`)
));

/** 話し手と発言を左右に並べた段組みを、段落ではさんだもの。 */
const talkColumns = (name: string, count: number): Block[] => [
  paragraph(`${name}_first`, "会話の前の行"),
  ...Array.from({ length: count }, (_, index) => ({
    ...section([[paragraph(`${name}_who${index}`, "話し手")], [paragraph(`${name}_says${index}`, `発言 ${index}`)]]),
    id: `${name}_row${index}`,
  })),
  paragraph(`${name}_last`, "会話の後の行"),
];

export const MATERIALS: Record<string, Block[]> = {
  ...Object.fromEntries(["doublebox", "cornerbox"].map((styleId) => [
    `a framed problem (${styleId}) before a solution that starts with a heading`,
    [problem({ prompt: mixedLines("枠の中", 12), solution, frame: { enabled: true, styleId } })],
  ])),
  "a problem with a box and a list inside its frame": [
    problem({
      prompt: [
        paragraph("prompt", "枠の中の行"),
        box("box", "折り返して二行になる、とても長い囲み枠の見出しの文章を続けて書いておく", mixedLines("囲みの中", 8)),
        list("list", shortItems(6)),
      ],
      solution,
      frame: { enabled: true, styleId: "doublebox" },
    }),
  ],
  "a numbered problem whose lead runs onto the next pages": [
    problem({
      lead: [
        paragraph("lead", "ページをまたぐほど長い導入文をここに書いておく".repeat(24)),
        list("list", Array.from({ length: 12 }, (_, index) => `導入文の項目 ${index} はこのように折り返すほど長い文にしておく。`.repeat(3))),
      ],
      prompt: mixedLines("問題文", 4),
      numbering: { enabled: true, value: 12, fontSize: 20 },
    }),
  ],
  // 問題の書体は、見えない層で測るときも、またいだ片を描くときも同じに効かないと、行が途中で切れる。
  // 問題の中の段組みには、編集画面・PDF と同じく効かない。
  "a problem with its own font": [
    problem({
      fontFamily: '"Noto Serif JP", "Hiragino Mincho ProN", serif',
      prompt: [
        paragraph("serif", "書体を付けた問題の、ページをまたぐほど長い段落をここに書いておく".repeat(14)),
        list("serif_list", Array.from({ length: 12 }, (_, index) => `書体を付けた項目 ${index} は折り返すほど長い文にしておく`.repeat(2))),
        section([
          [list("serif_left", shortItems(14))],
          [paragraph("serif_right", "段組みの中の段落".repeat(16))],
        ]),
      ],
      solution: [...solution, { type: "quote", id: "serif_quote", blocks: mixedLines("引用", 9) }],
    }),
  ],
  // PDF は、そのページに出ない項目の中身を省いて写す。番号より小さい字が混ざる項目で、行の位置が変わらないことを見る。
  "a list whose items mix text sizes": [
    {
      type: "list",
      id: "sizes",
      listType: "ordered",
      items: Array.from({ length: 16 }, (_, index) => ({
        type: "listItem",
        id: `sizes_${index}`,
        children: [
          ...(index % 2 === 0 ? [{ type: "text", text: `見出し${index}`, fontSize: 18 }] : []),
          { type: "text", text: `折り返すほど長い項目の文 ${index}`.repeat(4) },
          { type: "text", text: "小さい注", fontSize: 8 },
        ],
      })),
    } as Block,
  ],
  // 囲みの中の段組みは、上下に余白を持つ (本文・問題に直に置いた段組みは持たない)。囲みの最初と最後では外側の余白が消える。
  "boxes with columns inside": [
    box("talk", "会話", talkColumns("talk", 4)),
    problem({ prompt: [box("problem_talk", "問題の中の会話", talkColumns("problem_talk", 5))] }),
    section([
      [box("column_talk", "段組みの中の会話", talkColumns("column_talk", 3).slice(1, -1))],
      [paragraph("column_right", "右の列")],
    ]),
  ],
  "a box and a list in a section with columns": [
    section([
      [paragraph("left", "左の列"), box("box", "折り返す囲み枠の見出し", mixedLines("囲みの中", 5))],
      [paragraph("right", "右の列"), heading("right_heading", "右の見出し"), list("list", shortItems(18))],
    ]),
    ...solution,
  ],
};

export function readMaterial(name: string) {
  return JSON.parse(readFileSync(join(__dirname, "materials", `${name}.sigma`), "utf8")) as SigmaDocument;
}

export function createDocument(
  content: Block[],
  { widthMm = 180, heightMm, columnCount }: { widthMm?: number; heightMm: number; columnCount: number },
): SigmaDocument {
  return {
    version: "2.0",
    docId: `doc_paper_pagination_${widthMm}_${heightMm}_${content.length}`,
    metadata: { title: "Paper pagination" },
    content,
    outputProfiles: {
      student: { showSolutions: false, showHints: false, includeAnswers: false },
      teacher: { showSolutions: true, showHints: true, includeAnswers: true },
      answerBook: { onlySolutions: true, showSolutions: true, showHints: false, includeAnswers: true },
    },
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      pageSize: { widthMm, heightMm },
      marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
      flow: { type: "columns", columnCount, columnGapMm: 8 },
    },
  } as unknown as SigmaDocument;
}

/** 句読点の無い全角の文。行頭や行末に置けない字で折り返しが動かない。 */
export function fillText(length: number, offset: number) {
  const characters = "漢字仮名交文章組版折返確認用例行幅段紙面測定描画同一値検査";
  return Array.from({ length }, (_, index) => characters[(index * 7 + length + offset) % characters.length]).join("");
}
