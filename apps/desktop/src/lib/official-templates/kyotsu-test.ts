import type { BoxBlockNode, BoxFrameSpec, InlineNode, ParagraphNode } from "@/features/document";
import { wrapMathWithFont } from "@/lib/math-font-style";
import { BOOK_MATH_FONT_FAMILY, kyotsuChoicesFrame } from "@/lib/reference-book-box-styles";

import { GOTHIC, LATIN_SERIF, MINCHO, mathDigits, TemplateBuilder, type OfficialTemplateBuild, runningRegion, templateDocument } from "./build";

/**
 * 共通テスト型 (数学I，数学A) の問題冊子。大学入試センターが公開している令和8年度本試験の問題冊子 PDF
 * から寸法を測った (https://www.dnc.ac.jp/kyotsu/kakomondai/r8/r8_honshiken_mondai.html)。写したのは
 * 組み方だけで、問題・図・表は自作。
 *
 * 紙は B5 (182×257mm)、本文は明朝 10pt・行送り 7.05mm。〔1〕の下の本文は左から 34.6mm に揃え、別行の式は
 * 前後を 1 行ずつ空ける。解答欄のマスは幅 12mm・高さ 6mm で、数値は太い一重、選択肢は外が太い二重、
 * 解答群の見出しは細い二重。解答群・会話は細い罫と破線の枠で、本物にある囲みだけを使う。
 */

const LINE = "2";
/** 1 行ぶんの空き。 */
const ROW_PX = 26.7;
/** 大問の見出し (左から 23.3mm) から、〔1〕の下の本文 (34.6mm) までの字下げ。 */
const BODY_INDENT_PX = 42.7;

type Prompt = Parameters<TemplateBuilder["problem"]>[0]["prompt"];

/** 会話文の枠 (細い破線)。 */
function dialogueFrame(): BoxFrameSpec {
  return { ...kyotsuChoicesFrame(), borderStyle: "dashed", paddingPx: { top: 4, right: 12, bottom: 4, left: 12 } };
}

export function createKyotsuTestTemplate(): OfficialTemplateBuild {
  const b = new TemplateBuilder("tpl_kyotsu", { font: MINCHO, size: 10 }, kyotsuMath);
  const gothic = (text: string, style: { bold?: boolean; size?: number } = {}) => b.text(text, { font: GOTHIC, ...style });

  const rich = (source: string) => b.rich(mathDigits(source));
  const line = (source: string | InlineNode[], spaceAfterPx = 0) => b.p(typeof source === "string" ? rich(source) : source, { lineHeight: LINE, spaceAfterPx });
  /** 段落のはじまり (1 字下げ)。 */
  const start = (source: string, spaceAfterPx = 0) => line(`　${source}`, spaceAfterPx);
  const display = (source: string, spaceAfterPx = ROW_PX) => line(`　　　　${source}`, spaceAfterPx);
  /** (1) (2) の設問。間に解答群が入るので、1 問ずつのリストにして番号を続ける。 */
  const item = (number: number, source: string, spaceAfterPx = 0) =>
    b.list([rich(source)], { markerStyle: "paren", start: number, spaceAfterPx });

  /** 科目名。「数学」はゴシック、ⅠとAは欧文の太いセリフ。 */
  const subjectName = (size: number) => [
    gothic("数学", { bold: true, size }),
    b.text(" I", { font: LATIN_SERIF, bold: true, size }),
    gothic("，数学", { bold: true, size }),
    b.text("A", { font: LATIN_SERIF, bold: true, size }),
  ];
  const continued = (problem: string) => b.p([gothic(`（数学Ⅰ，数学A${problem}は次ページに続く。）`, { bold: true, size: 8 })], { align: "right", lineHeight: "1.2" });

  const answerGroupTitle = (letters: string[], repeat = false) =>
    line(`${letters.map((letter) => `$${answerLabel(letter)}$`).join("，")} の解答群${repeat ? "（同じものを繰り返し選んでもよい。）" : ""}`, 2);
  /** 組み込みの「解答群（共通テスト型）」と同じ枠。選択肢は横に並べ、番号は左から右へ進む。 */
  const answerGroup = (choices: string[], columnCount: number, spaceAfterPx = ROW_PX) => b.box(kyotsuChoicesFrame(), columnCount === 1
    ? choices.map((choice, index) => choiceLine(choice, index))
    : [b.columns(
      Array.from({ length: columnCount }, (_, column) => choices.flatMap((choice, index) => index % columnCount === column ? [choiceLine(choice, index)] : [])),
      { gapMm: 4 },
    )], { styleId: "kyotsu-choices", spaceAfterPx });
  const choiceLine = (choice: string, index: number): ParagraphNode =>
    b.p([gothic(circled(index), { bold: true, size: 10 }), ...rich(`　${choice}`)], { lineHeight: LINE });
  const dialogue = (lines: Array<[speaker: string, words: string]>, spaceAfterPx = ROW_PX) => b.box(dialogueFrame(),
    lines.map(([speaker, words]) => b.columns([[line(`${speaker}：`)], [line(words)]], { widths: [0.13, 0.87], gapMm: 0 })),
    { styleId: "fancybox", spaceAfterPx });

  const problem = (options: { lead?: ParagraphNode[]; part?: string; prompt: Prompt; breakBefore?: boolean }) => b.problem({
    breakBefore: options.breakBefore,
    lead: [...(options.lead ?? []), ...(options.part ? [line(options.part)] : [])],
    prompt: options.prompt,
    layout: { prompt: { marginTopPx: 0, paddingPx: { top: options.part ? ROW_PX : 0, right: 0, bottom: 0, left: BODY_INDENT_PX } } },
  });
  const heading = (number: string) => b.p([gothic(`第${number}問`, { bold: true, size: 14 }), ...rich("　（配点　30）")], { spaceAfterPx: 14 });

  const title = b.p(subjectName(22), { align: "center", lineHeight: "1.4" });
  const subtitle = b.p([gothic("（全　問　必　答）", { bold: true, size: 12 })], { align: "center", spaceAfterPx: 22 });

  // ---------------------------------------------------------------- 第１問
  const choiceGroup: BoxBlockNode = answerGroup(["$a-4$", "$a-3$", "$5-a$", "$6-a$", "$a-1$", "$8-a$"], 3, 0);
  const problem1 = problem({
    lead: [heading("１")],
    part: "〔１〕　実数 $a$ を",
    prompt: [
      display("$a=\\dfrac{4}{\\sqrt{7}-\\sqrt{3}}$"),
      line("とする。", ROW_PX),
      item(1, "右辺の分母を有理化すると", ROW_PX * 0.6),
      display(`$a=\\sqrt{${numberBlank("ア")}}+\\sqrt{${numberBlank("イ")}}$`, ROW_PX * 0.6),
      line(`となる。ただし，$${numberBlank("ア")}>${numberBlank("イ")}$ とする。`),
      start("また", ROW_PX * 0.6),
      display(`$a+\\dfrac{4}{a}=${numberBlank("ウ")}\\sqrt{${numberBlank("エ")}}\\ ,\\qquad a^2+\\dfrac{16}{a^2}=${numberBlank("オカ")}$`, ROW_PX * 0.6),
      line("である。", 4),
      continued("第１問"),
    ],
  });
  const problem1Rest = problem({
    breakBefore: true,
    prompt: [
      item(2, `$a$ の整数部分は $${numberBlank("キ")}$ である。したがって，不等式`, ROW_PX * 0.6),
      display("$|x-a|<2$", ROW_PX * 0.6),
      line(`を満たす整数 $x$ は全部で $${numberBlank("ク")}$ 個ある。`, ROW_PX),
      item(3, "$k$ を正の実数とする。不等式", ROW_PX * 0.6),
      display("$|x-a|<k$", ROW_PX * 0.6),
      line("を満たす整数 $x$ がちょうど1個だけあるような $k$ の値の範囲は", ROW_PX * 0.6),
      display(`$${choiceBlank("ケ")}<k\\leqq ${choiceBlank("コ")}$`, ROW_PX * 0.6),
      line("である。", ROW_PX * 0.7),
      answerGroupTitle(["ケ", "コ"]),
      choiceGroup,
      continued("第１問"),
    ],
  });

  const figureLine = start("ここで，四角形 $\\mathrm{ABDC}$ は円 $\\mathrm{O}$ に内接している。");
  const figureCaption = b.p("参考図", { align: "center", lineHeight: LINE });
  b.figure(figureLine, "三角形ABCと外接円，弧BC上の点D", circumcircleFigure(), { leftPx: 125, topPx: 30, paragraphPx: ROW_PX, gapPx: 0 });
  const problem1Geometry = problem({
    breakBefore: true,
    part: "〔２〕　$\\triangle\\mathrm{ABC}$ において，$\\mathrm{AB}=8$，$\\mathrm{AC}=5$，$\\angle\\mathrm{BAC}=60^\\circ$ とする。",
    prompt: [
      item(1, `$\\mathrm{BC}=${numberBlank("サ")}$ であり，$\\triangle\\mathrm{ABC}$ の外接円 $\\mathrm{O}$ の半径は`, 10),
      line(`$\\dfrac{${numberBlank("シ")}\\sqrt{${numberBlank("ス")}}}{${numberBlank("セ")}}$ である。`, 4),
      start(`また，$\\triangle\\mathrm{ABC}$ の面積は $${numberBlank("ソタ")}\\sqrt{${numberBlank("チ")}}$，内接円の半径は $\\sqrt{${numberBlank("ツ")}}$ である。`, ROW_PX * 0.6),
      item(2, "円 $\\mathrm{O}$ の，点 $\\mathrm{A}$ を含まない弧 $\\mathrm{BC}$ 上に点 $\\mathrm{D}$ をとる。ただし，$\\mathrm{D}$ は $\\mathrm{B}$，$\\mathrm{C}$ と異なる点とする。"),
      figureLine,
      figureCaption,
      start(`このとき，$\\angle\\mathrm{BDC}=${numberBlank("テトナ")}^\\circ$ である。`),
      start("点 $\\mathrm{D}$ が動くとき，四角形 $\\mathrm{ABDC}$ の面積が最大になるのは，点 $\\mathrm{D}$ と直線 $\\mathrm{BC}$ の距離が最大になるときである。よって，その最大値は", ROW_PX * 0.6),
      display(`$\\dfrac{${numberBlank("ニヌネ")}\\sqrt{${numberBlank("ノ")}}}{${numberBlank("ハヒ")}}$`, ROW_PX * 0.6),
      line("である。"),
    ],
  });

  // ---------------------------------------------------------------- 第２問
  const salesLine = start("次の表は，価格を変えて試しに売った3日間の結果である。", 4);
  b.table(salesLine, [
    ["価格（円）", "$120$", "$150$", "$180$"],
    ["売れた数（個）", "$180$", "$150$", "$120$"],
  ], { leftPx: 40, topPx: 36, paragraphPx: ROW_PX, gapPx: 14, columnWidthsPx: [120, 70, 70, 70], rowHeightPx: 28 });
  const problem2 = problem({
    breakBefore: true,
    lead: [heading("２")],
    part: "〔１〕　文化祭で，手作りの焼き菓子を売ることになった。",
    prompt: [
      salesLine,
      start("あおいさんとはるとさんは，この表を見ながら価格について話している。", ROW_PX * 0.5),
      dialogue([
        ["あおい", "価格を30円上げるごとに，売れる数は30個ずつ減っているね。"],
        ["はると", "価格と売れる数の関係は，1次関数とみなしてよさそうだよ。"],
        ["あおい", "材料費は1個につき80円，ほかに会場費が1000円かかるから，利益は価格の2次関数で表せるね。"],
      ], ROW_PX * 0.5),
      start("価格を $x$ 円，売れる数を $y$ 個とし，$y$ は $x$ の1次関数であるとみなす。ただし，$100\\leqq x\\leqq 300$ とし，売れる数だけ作るものとする。", 2),
      continued("第２問"),
    ],
  });
  const problem2Rest = problem({
    breakBefore: true,
    prompt: [
      item(1, `$y=-x+${numberBlank("アイウ")}$ である。売り上げから材料費と会場費を引いた金額を利益といい，利益を $z$ 円とすると`, ROW_PX * 0.6),
      display(`$z=-x^2+${numberBlank("エオカ")}\\,x-25000$`, ROW_PX * 0.6),
      line(`となる。よって，$z$ は $x=${numberBlank("キクケ")}$ のとき最大値 $${numberBlank("コサシスセ")}$ をとる。`, ROW_PX * 0.7),
      item(2, `利益が7500円以上となるのは，価格が $${numberBlank("ソタチ")}$ 円以上 $${numberBlank("ツテト")}$ 円以下のときである。`, ROW_PX * 0.7),
      item(3, `材料費が1個につき20円上がり，ほかの条件は変わらないとする。このとき，利益が最大となる価格は，材料費が上がる前と比べて $${choiceBlank("ナ")}$。`, ROW_PX * 0.7),
      answerGroupTitle(["ナ"]),
      answerGroup(["変わらない", "10円上がる", "20円上がる", "10円下がる"], 2, 4),
      continued("第２問"),
    ],
  });

  const statsLine = start("次の表は，2回の小テストの得点の平均値，分散および共分散をまとめたものである。1回目の得点を $x$，2回目の得点を $y$ とする。", 4);
  b.table(statsLine, [
    ["", "平均値", "分散", "共分散"],
    ["$x$", "$6.0$", "$4.00$", "$2.40$"],
    ["$y$", "$5.0$", "$2.25$", ""],
  ], { leftPx: 60, topPx: 62, paragraphPx: ROW_PX * 2, gapPx: 16, columnWidthsPx: [60, 80, 80, 80], rowHeightPx: 28, mergeDown: { row: 1, column: 3 } });
  const truthLine = answerGroupTitle(["ノ"]);
  b.table(truthLine, [
    ["", ...[0, 1, 2, 3].map((index) => [gothic(circled(index), { bold: true, size: 10 })])],
    ["(a)", "正", "正", "誤", "誤"],
    ["(b)", "正", "誤", "正", "誤"],
  ], { leftPx: 4, topPx: 32, paragraphPx: ROW_PX, gapPx: 0, columnWidthsPx: [66, 66, 66, 66, 66], rowHeightPx: 27 });
  const problem2Data = problem({
    breakBefore: true,
    part: "〔２〕　あるクラスの生徒20人が，10点満点の小テストを2回受けた。",
    prompt: [
      statsLine,
      item(1, `$x$ と $y$ の相関係数は $${choiceBlank("ニ")}$ である。`, ROW_PX * 0.6),
      answerGroupTitle(["ニ"]),
      answerGroup(["$0.27$", "$0.53$", "$0.60$", "$0.80$"], 4, 4),
      continued("第２問"),
    ],
  });
  const problem2DataRest = problem({
    breakBefore: true,
    prompt: [
      item(2, `2回目の得点を $w=2y+10$ により20点満点に近い得点へ直す。$w$ の平均値は $${numberBlank("ヌネ")}$ である。`, ROW_PX * 0.7),
      item(3, "次の(a)，(b)は，得点の変換についての記述である。", ROW_PX * 0.5),
      b.list([
        rich("全員の $x$ を2倍にすると，$x$ と $y$ の相関係数も2倍になる。"),
        rich("全員の $x$ に3を加えても，$x$ の分散は変わらない。"),
      ], { markerStyle: "parenLowerAlpha", spaceAfterPx: ROW_PX * 0.5 }),
      start(`(a)，(b)の正誤の組合せとして正しいものは $${choiceBlank("ノ")}$ である。`, ROW_PX * 0.5),
      truthLine,
    ],
  });

  const tags = ["共通テスト", "入試", "マーク"];
  b.part("problem", { name: "共通テスト型 大問", description: "第１問の見出しと，解答欄のマスを並べた設問", tags }, problem1);
  b.part("choices", { name: "共通テスト型 解答群", description: "細い罫の枠に ⓪①… を横に並べた解答群", tags }, choiceGroup);

  const pageHead = (align: "left" | "right") => b.p(subjectName(12), { align });
  return {
    parts: b.parts,
    document: templateDocument({
      docId: "official_template_kyotsu_test",
      title: "共通テスト型 数学Ⅰ，数学A",
      pageLayout: {
        preset: "B5",
        pageSize: { widthMm: 182, heightMm: 257 },
        marginsMm: { top: 25.5, right: 24, bottom: 22, left: 23.3 },
        overlay: b.overlay(),
        header: {
          ...runningRegion([pageHead("right")], { heightMm: 8, offsetMm: 15.5, showOnFirstPage: false }),
          // 見開きの外側に科目名が来るように、奇数ページは左に置く。
          pageContents: [3, 5, 7].map((page) => ({ page, blocks: [pageHead("left")] })),
        },
        footer: runningRegion([b.p([b.text("— {page} —", { size: 10 })], { align: "center" })], { heightMm: 8, offsetMm: 11 }),
      },
      content: [title, subtitle, problem1, problem1Rest, problem1Geometry, problem2, problem2Rest, problem2Data, problem2DataRest],
    }),
  };
}

/** 数式は Times 系、解答欄のカナだけゴシックの太字で組む。 */
function kyotsuMath(tex: string): string {
  const gothic = GOTHIC.replace(/"/gu, "'");
  // マスの前の等号・符号は、マスとの間が詰まるので空きを足す。
  return wrapMathWithFont(tex.replace(/([=+<>]|\\leqq ?)\\,(?=\\(?:outer)?thick)/gu, "$1\\;\\;"), BOOK_MATH_FONT_FAMILY)
    .replace(/\\textbf\{([ァ-ヶ]+)\}/gu, (_, kana: string) => `\\htmlStyle{font-family:${gothic};font-weight:bold;}{\\text{${kana}}}`);
}

/** 解答欄のマスの中身。1〜3 字のどれでも、マスの幅は 12mm ほどに揃う。 */
function blankContent(letters: string, command: "textbf" | "text"): string {
  const side = { 1: "1.02", 2: "0.52", 3: "0.2" }[letters.length] ?? "0.2";
  return `\\mathstrut\\hspace{${side}em}\\${command}{${letters}}\\hspace{${side}em}`;
}

/** 数値の解答欄 (太い一重のマス)。 */
function numberBlank(letters: string): string {
  return `\\,\\thickboxed{${blankContent(letters, "textbf")}}\\,`;
}

/** 解答群から選ぶ解答欄 (外が太い二重のマス)。 */
function choiceBlank(letters: string): string {
  return `\\,\\outerthickdoubleboxed{${blankContent(letters, "textbf")}}\\,`;
}

/** 解答群の見出しのマス (細い二重)。 */
function answerLabel(letters: string): string {
  return `\\doubleboxed{${blankContent(letters, "text")}}`;
}

/** 解答群の番号。⓪ から ⑨ まで。 */
function circled(index: number): string {
  return index === 0 ? "⓪" : String.fromCodePoint(0x2460 + index - 1);
}

/** 〔２〕の参考図。AB=8, AC=5, ∠BAC=60° の三角形と外接円を、辺の長さどおりに描く。 */
function circumcircleFigure(): string {
  const scale = 15;
  const c = [5 * Math.cos(Math.PI / 3), 5 * Math.sin(Math.PI / 3)] as const;
  const radius = 7 / Math.sqrt(3);
  const center = [4, Math.sqrt(radius ** 2 - 16)] as const;
  // 外接円の中心から見て、弧 BC の A と反対側の中ほどより少し C 寄りに D を置く。
  const angle = Math.atan2(c[1] / 2 - center[1], (8 + c[0]) / 2 - center[0]) + 0.22;
  const d = [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)] as const;
  const at = ([x, y]: readonly [number, number]) => [(x + 1.6) * scale, 150 - (y + 3.7) * scale].map((value) => Number(value.toFixed(1))) as [number, number];
  const [A, B, C, D, O] = [at([0, 0]), at([8, 0]), at(c), at(d), at(center)];
  const label = (text: string, [x, y]: [number, number], dx: number, dy: number) =>
    `<text x="${x + dx}" y="${y + dy}" font-family="Times New Roman, Times, serif" font-size="11" text-anchor="middle">${text}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 170 150" width="204" height="180">`
    + `<circle cx="${O[0]}" cy="${O[1]}" r="${(radius * scale).toFixed(1)}" fill="none" stroke="#222" stroke-width="0.8"/>`
    + `<polygon points="${[A, B, D, C].map((point) => point.join(",")).join(" ")}" fill="none" stroke="#222" stroke-width="0.8"/>`
    + `<line x1="${B[0]}" y1="${B[1]}" x2="${C[0]}" y2="${C[1]}" stroke="#222" stroke-width="0.8"/>`
    + `<circle cx="${O[0]}" cy="${O[1]}" r="1.5" fill="#222"/>`
    + label("A", A, -9, 8) + label("B", B, 9, 8) + label("C", C, -4, -7) + label("D", D, 10, 0) + label("O", O, 8, 4)
    + `</svg>`;
}
