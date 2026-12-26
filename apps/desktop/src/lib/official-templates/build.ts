import { type SigmaBodyBlock,
  CUSTOM_FRAME_STYLE_ID,
  ensurePageLayout,
  listItemBodyFields,
  normalizeFrameSvg,
  type BoxBlockNode,
  type BoxFrameSpec,
  type BoxedVariant,
  type ColumnRule,
  type CustomFrame,
  type DividerNode,
  type InlineNode,
  type LayoutSectionChildBlock,
  type LayoutSectionNode,
  type ListItemContinuationNode,
  type ListNode,
  type OrderedListMarkerStyle,
  type OverlayAsset,
  type OverlayShape,
  type PageOverlay,
  type PageLayout,
  type ParagraphNode,
  type ProblemAreaBlock,
  type ProblemAreaKind,
  type ProblemAreaLayout,
  type ProblemFrame,
  type ProblemNode,
  type ProblemNumbering,
  type RichBlock,
  type SigmaBlock,
  type SigmaDocument,
  type TextAlign,
} from "@/features/document";
import { encodeAiSvg } from "@/lib/ai/svg-image";
import { wrapMathWithFont } from "@/lib/math-font-style";
import {
  BOOK_GOTHIC_FONT_FAMILY,
  BOOK_LATIN_SERIF_FONT_FAMILY,
  BOOK_MINCHO_FONT_FAMILY,
  BOOK_NUMERAL_FONT_FAMILY,
} from "@/lib/reference-book-box-styles";

/**
 * 公式テンプレートを組む小さな部品。テンプレートは SigmaDoc の JSON そのもので、ここは
 * 手書きの JSON を読みやすく書くためだけの関数を持つ。描画は通常の文書と同じ経路を通る。
 */

/** 書体は紙面に近い OS の書体を先に、同梱の書体を最後に置いた並び (`reference-book-box-styles`)。 */
export const MINCHO = BOOK_MINCHO_FONT_FAMILY;
export const GOTHIC = BOOK_GOTHIC_FONT_FAMILY;
export const NUMERAL = BOOK_NUMERAL_FONT_FAMILY;
export const LATIN_SERIF = BOOK_LATIN_SERIF_FONT_FAMILY;
/** 英語の教材の本文。欧文は Times 系、和文は明朝で描く (並びの先頭に無い字だけ次の書体へ落ちる)。 */
export const ENGLISH_SERIF = `"Times New Roman", Times, ${BOOK_MINCHO_FONT_FAMILY}`;

export interface RunStyle {
  bold?: boolean;
  color?: string;
  background?: string;
  font?: string;
  /** pt */
  size?: number;
  boxed?: BoxedVariant;
  underline?: boolean;
}

/**
 * id は文書の中で一意なら良い。テンプレートは文書として複製されるか、素材の差し込み経路
 * (id を振り直す) を通るので、テンプレートごとの接頭辞つきの連番で決め打ちにする
 * (サムネイルのキャッシュと保存差分が実行ごとに揺れないように)。
 */
export interface OfficialTemplatePart {
  key: string;
  name: string;
  description: string;
  tags: string[];
  blocks: SigmaBlock[];
}

/** 1 行目の下に、途中式や場合分けのリストを続ける項目。 */
export interface TemplateListItem {
  text: InlineNode[] | string;
  body: Array<ListItemContinuationNode | ListNode>;
}

export interface OfficialTemplateBuild {
  document: SigmaDocument;
  /** テンプレートの中から、単体で挿せる部品 (公式素材になる)。 */
  parts: OfficialTemplatePart[];
}

/** 段落の下に置く図・表の位置。`paragraphPx` は段落そのものの高さ、`gapPx` は図の下の空き。 */
interface OverlayPlacement {
  leftPx: number;
  topPx: number;
  paragraphPx: number;
  gapPx: number;
}

function reserveBelow(anchor: ParagraphNode, at: OverlayPlacement, heightPx: number): void {
  anchor.spaceAfterPx = at.topPx - at.paragraphPx + heightPx + at.gapPx;
}

export class TemplateBuilder {
  private next = 0;
  readonly parts: OfficialTemplatePart[] = [];
  private readonly shapes: OverlayShape[] = [];
  private readonly assets: Record<string, OverlayAsset> = {};
  /**
   * `mathFont`: 数式の書体。例題ページ・共通テスト型は Times 系なので、数式を `\htmlStyle{font-family:…}` で包む
   * (数式の書体メニューと同じ書き方。利用者がそのまま変えられる)。省略すると TeX の既定 (Computer Modern)。
   * 式の一部だけ別の書体にするときは、式を受け取って包む関数を渡す。
   */
  constructor(private readonly prefix: string, private readonly base: RunStyle = {}, private readonly mathFont?: string | ((tex: string) => string)) {}

  /** 組んだブロックを、そのまま公式素材としても登録する。 */
  part<T extends SigmaBlock>(key: string, meta: Omit<OfficialTemplatePart, "key" | "blocks">, block: T): T {
    this.parts.push({ key: `${this.prefix}_${key}`, ...meta, blocks: [block] });
    return block;
  }

  id(kind: string): string {
    this.next += 1;
    return `${this.prefix}_${kind}_${this.next}`;
  }

  /** 文字の run。既定の書体・大きさはテンプレートの本文に合わせる。 */
  text(text: string, style: RunStyle = {}): InlineNode {
    const merged = { ...this.base, ...style };
    const marks = [
      ...(merged.bold ? ["bold" as const] : []),
      ...(merged.underline ? ["underline" as const] : []),
      ...(merged.boxed ? ["boxed" as const] : []),
    ];
    return {
      type: "text",
      text,
      ...(marks.length > 0 ? { marks } : {}),
      ...(merged.boxed ? { boxedVariant: merged.boxed } : {}),
      ...(merged.color ? { color: merged.color } : {}),
      ...(merged.background ? { backgroundColor: merged.background } : {}),
      ...(merged.font ? { fontFamily: merged.font } : {}),
      ...(merged.size ? { fontSize: merged.size } : {}),
    };
  }

  math(tex: string, style: Pick<RunStyle, "color" | "size" | "bold"> = {}): InlineNode {
    const size = style.size ?? this.base.size;
    const color = style.color ?? this.base.color;
    const wrapped = typeof this.mathFont === "function" ? this.mathFont(tex) : this.mathFont ? wrapMathWithFont(tex, this.mathFont) : tex;
    return {
      type: "mathInline",
      id: this.id("m"),
      // 太字は式のいちばん外に置く。書体の指定より内側だと、変数が立体になる (`readMathTextFormat`)。
      tex: style.bold ? `\\boldsymbol{${wrapped}}` : wrapped,
      display: "inline",
      ...(color ? { color } : {}),
      ...(size ? { fontSize: size } : {}),
    };
  }

  /**
   * 文字列の中の `$...$` を数式に分けて run にする。テンプレートの本文はほとんどこれで書ける。
   */
  rich(source: string, style: RunStyle = {}): InlineNode[] {
    const nodes: InlineNode[] = [];
    source.split(/(\$[^$]+\$)/u).forEach((part) => {
      if (!part) return;
      if (part.startsWith("$") && part.endsWith("$") && part.length > 2) {
        nodes.push(this.math(part.slice(1, -1), style));
      } else {
        nodes.push(this.text(part, style));
      }
    });
    return nodes;
  }

  p(children: InlineNode[] | string, options: { align?: TextAlign; lineHeight?: string; spaceAfterPx?: number; breakBefore?: boolean } = {}): ParagraphNode {
    return {
      type: "paragraph",
      id: this.id("p"),
      children: typeof children === "string" ? this.rich(children) : children,
      ...(options.align ? { align: options.align } : {}),
      ...(options.lineHeight ? { lineHeight: options.lineHeight } : {}),
      ...(options.spaceAfterPx ? { spaceAfterPx: options.spaceAfterPx } : {}),
      ...(options.breakBefore ? { pagination: { break: true } } : {}),
    };
  }

  list(
    items: Array<InlineNode[] | string | TemplateListItem>,
    options: { listType?: ListNode["listType"]; markerStyle?: OrderedListMarkerStyle; start?: number; indentEm?: number; spaceAfterPx?: number; itemSpaceAfterPx?: number } = {},
  ): ListNode {
    return {
      type: "list",
      id: this.id("list"),
      listType: options.listType ?? "ordered",
      ...(options.markerStyle ? { markerStyle: options.markerStyle } : {}),
      ...(options.start ? { start: options.start } : {}),
      ...(options.indentEm !== undefined ? { indentEm: options.indentEm } : {}),
      ...(options.spaceAfterPx ? { spaceAfterPx: options.spaceAfterPx } : {}),
      items: items.map((item) => {
        const { text, body } = typeof item === "string" || Array.isArray(item) ? { text: item, body: undefined } : item;
        return {
          type: "listItem" as const,
          id: this.id("li"),
          children: this.withMarkerFont(typeof text === "string" ? this.rich(text) : text),
          ...(body ? listItemBodyFields(body) : {}),
          // 項目の間隔は、項目の文と入れ子のリストの間に付く。文のすぐ後が入れ子なら付けない。
          ...(options.itemSpaceAfterPx && body?.[0]?.type !== "list" ? { spaceAfterPx: options.itemSpaceAfterPx } : {}),
        };
      }),
    };
  }

  /** 答えを書く罫線。区切り線のブロックを行の間隔で並べるので、行を足す・減らすのも本文と同じ操作でできる。 */
  writingLines(count: number, options: { pitchPx?: number; spaceAfterPx?: number } = {}): DividerNode[] {
    const pitch = options.pitchPx ?? 32;
    return Array.from({ length: count }, (_, index): DividerNode => ({
      type: "divider", id: this.id("rule"), spaceAfterPx: index === count - 1 ? options.spaceAfterPx ?? 6 : pitch,
    }));
  }

  /** 番号は項目の文字の書体で描かれる。式だけの項目は末尾に空白を足し、番号を本文の書体に揃える。 */
  private withMarkerFont(children: InlineNode[]): InlineNode[] {
    return children.some((node) => node.type === "text") ? children : [...children, this.text(" ")];
  }

  box(
    frame: BoxFrameSpec,
    blocks: SigmaBlock[],
    options: { styleId?: string; title?: InlineNode[]; subtitle?: InlineNode[]; spaceAfterPx?: number } = {},
  ): BoxBlockNode {
    return {
      type: "boxBlock",
      id: this.id("box"),
      styleId: options.styleId ?? (frame.custom ? "custom" : "fancybox"),
      ...(options.title ? { title: options.title } : {}),
      ...(options.subtitle ? { subtitle: options.subtitle } : {}),
      frame,
      blocks: blocks as SigmaBodyBlock[],
      ...(options.spaceAfterPx ? { spaceAfterPx: options.spaceAfterPx } : {}),
    };
  }

  /**
   * 図 (静的な SVG) を、段落のすぐ下に置く。図は本文と別の層で、本文は図をよけないので、図の高さの分だけ
   * 段落の後ろを空ける。`leftPx` は本文の左端から、`topPx` は段落の上端から。
   */
  figure(anchor: ParagraphNode, name: string, svg: string, at: OverlayPlacement): void {
    const { src, fileSize, width: w, height: h } = encodeAiSvg(svg);
    reserveBelow(anchor, at, h);
    const assetId = this.id("asset");
    this.assets[assetId] = { id: assetId, type: "image", props: { w, h, name, isAnimated: false, mimeType: "image/svg+xml", src, fileSize } };
    this.shapes.push({
      id: this.id("figure"), type: "image", x: at.leftPx, y: at.topPx,
      anchor: { type: "block", blockId: anchor.id, dx: at.leftPx, dy: at.topPx },
      props: { assetId, w, h },
    });
  }

  /** 罫線の表を、段落のすぐ下に置く。1 行目は見出し行。 */
  table(
    anchor: ParagraphNode,
    rows: Array<Array<InlineNode[] | string>>,
    at: OverlayPlacement & { columnWidthsPx: number[]; rowHeightPx: number; mergeDown?: { row: number; column: number } },
  ): void {
    const columns = at.columnWidthsPx.map((value) => ({ id: this.id("col"), width: { mode: "fixed" as const, value } }));
    const tableRows = rows.map((_, index) => ({
      id: this.id("row"), height: { mode: "fixed" as const, value: at.rowHeightPx }, role: index === 0 ? "header" as const : "body" as const,
    }));
    reserveBelow(anchor, at, rows.length * at.rowHeightPx);
    this.shapes.push({
      id: this.id("table"), type: "tableShape", x: at.leftPx, y: at.topPx,
      anchor: { type: "block", blockId: anchor.id, dx: at.leftPx, dy: at.topPx },
      props: {
        w: at.columnWidthsPx.reduce((sum, value) => sum + value, 0),
        h: rows.length * at.rowHeightPx,
        table: {
          version: 1, kind: "plain", columns, rows: tableRows,
          // `mergeDown` のセルは、下のセル 1 つと縦につなぐ。
          cells: rows.flatMap((row, r) => row.flatMap((cell, c) => at.mergeDown?.row === r - 1 && at.mergeDown.column === c ? [] : [{
            id: this.id("cell"), rowId: tableRows[r]!.id, columnId: columns[c]!.id,
            ...(at.mergeDown?.row === r && at.mergeDown.column === c ? { rowSpan: 2 } : {}),
            content: [{ type: "paragraph" as const, id: this.id("p"), children: typeof cell === "string" ? this.rich(cell) : cell }],
          }])),
          grid: { borderColor: "#333333", borderWidth: 1, borderStyle: "solid", showOuterBorder: true, showInnerBorders: true },
          defaultCellStyle: { align: "center", verticalAlign: "middle", paddingX: 4, paddingY: 2, ...(this.base.font ? { fontFamily: this.base.font } : {}) },
        },
      },
    });
  }

  overlay(): PageOverlay {
    return { overlaySnapshot: { version: 1, shapes: this.shapes, assets: this.assets } };
  }

  /** 列の幅の比と区切り線を決めた段組み。`columns` の要素ごとに 1 段。 */
  columns(
    columns: LayoutSectionChildBlock[][],
    options: { widths?: number[]; gapMm?: number; rule?: ColumnRule; spaceAfterPx?: number } = {},
  ): LayoutSectionNode {
    const children = columns.flat();
    return {
      type: "layoutSection",
      id: this.id("cols"),
      layout: {
        columnCount: columns.length,
        ...(options.gapMm !== undefined ? { columnGapMm: options.gapMm } : {}),
        ...(options.rule ? { columnRule: options.rule } : {}),
        columnStartIds: columns.map((column) => column[0]!.id),
        ...(options.widths ? { columnWidths: options.widths } : {}),
      },
      children,
      ...(options.spaceAfterPx ? { spaceAfterPx: options.spaceAfterPx } : {}),
    };
  }

  /**
   * 問題ブロック。問題文を囲うのは問題そのものの枠 (`frame`) で、囲み枠 (`box`) では包まない。番号を
   * 出すときは `numbering` を渡す (続き番号はアプリが付ける)。指針・解答は問題の「コメント」「解答」に
   * 入れ、生徒用の出力で隠せるようにする。
   */
  problem(parts: {
    lead?: ProblemAreaBlock[];
    prompt: ProblemAreaBlock[];
    hints?: ProblemAreaBlock[];
    solution?: ProblemAreaBlock[];
    frame?: CustomFrame;
    numbering?: ProblemNumbering;
    layout?: Partial<Record<ProblemAreaKind, ProblemAreaLayout>>;
    breakBefore?: boolean;
    tags?: string[];
  }): ProblemNode {
    const hasLead = (parts.lead?.length ?? 0) > 0;
    return {
      type: "problem",
      id: this.id("problem"),
      tags: parts.tags ?? [],
      lead: parts.lead ?? [],
      prompt: parts.prompt,
      solution: parts.solution ?? [],
      hints: parts.hints ?? [],
      numbering: parts.numbering ?? { enabled: false },
      ...(parts.frame ? { frame: { enabled: true, styleId: CUSTOM_FRAME_STYLE_ID, custom: parts.frame } satisfies ProblemFrame } : {}),
      ...(this.base.font ? { fontFamily: this.base.font } : {}),
      ...(!hasLead || parts.frame || parts.layout ? {
        areaLayout: {
          ...parts.layout,
          ...(hasLead ? {} : { lead: { hidden: true } }),
          // 枠のすぐ下に指針が付かないようにする。
          ...(parts.frame ? { hints: { marginTopPx: 10 } } : {}),
        },
      } : {}),
      ...(parts.breakBefore ? { pagination: { break: true } } : {}),
    };
  }
}

/** 地の文の半角数字も数式の書体で組む (入試の冊子は「2点」の 2 も数式と同じ字形)。`$…$` の中は触らない。 */
export function mathDigits(source: string): string {
  return source.split(/(\$[^$]+\$)/u).map((part) => part.startsWith("$") ? part : part.replace(/\d+/gu, (digits) => `$${digits}$`)).join("");
}

/** 例題の番号。続き番号はアプリが付け、見出しと同じゴシックの小さな四角に入れる。 */
export function exampleNumbering(): ProblemNumbering {
  return { enabled: true, fontSize: 11, fontFamily: NUMERAL, fontWeight: 700, gapPx: 8 };
}

/** 色を決めた細い罫の枠。組み込みの枠は黒だけなので、色が要るときに使う。 */
export function ruleFrame(color: string): CustomFrame {
  return customFrame(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect x="1.5" y="1.5" width="157" height="97" fill="none" stroke="${color}" stroke-width="3"/></svg>`,
    { slice: 24, borderPx: 8, paddingPx: 4 },
  );
}

/** 自作枠 (9分割の SVG) を、設定画面と同じ正規化を通して箱・問題の枠にする。 */
export function customFrame(svg: string, options: { slice: number; borderPx: number; paddingPx: number }): CustomFrame {
  const normalized = normalizeFrameSvg(svg);
  if (!normalized.ok) {
    throw new Error(`Official template frame is not a valid frame drawing: ${normalized.reason}`);
  }
  return {
    svg: normalized.svg,
    width: normalized.width,
    height: normalized.height,
    slice: options.slice,
    borderPx: options.borderPx,
    paddingPx: options.paddingPx,
  };
}

export interface TemplateDocumentInput {
  docId: string;
  title: string;
  pageLayout: Partial<PageLayout> & Pick<PageLayout, "pageSize" | "marginsMm">;
  content: SigmaBlock[];
}

export function templateDocument(input: TemplateDocumentInput): SigmaDocument {
  return ensurePageLayout({
    version: "2.0",
    docId: input.docId,
    metadata: { title: input.title, styleUnits: { fontSize: "pt" } },
    pageLayout: {
      preset: "custom",
      orientation: "portrait",
      flow: { type: "columns", columnCount: 1, columnGapMm: 8 },
      ...input.pageLayout,
    } as PageLayout,
    content: input.content,
    outputProfiles: {
      student: {},
      teacher: { showSolutions: true, showHints: true },
      answerBook: { includeAnswers: true, onlySolutions: true },
    },
    updatedAt: OFFICIAL_TEMPLATE_UPDATED_AT,
  });
}

/** 公式テンプレートの版。中身を変えたら進める (サムネイルのキャッシュのキーになる)。 */
export const OFFICIAL_TEMPLATE_UPDATED_AT = "2026-12-20T21:00:00.000Z";

export function runningRegion(blocks: RichBlock[], options: { heightMm?: number; offsetMm?: number; showOnFirstPage?: boolean } = {}) {
  return {
    enabled: true,
    heightMm: options.heightMm ?? 8,
    offsetMm: options.offsetMm ?? 6,
    showOnFirstPage: options.showOnFirstPage ?? true,
    blocks,
  };
}
