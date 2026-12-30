import type { InlineNode } from "../model";

/**
 * DOM を使わない、行内の文字と数式の大きさの見積もり。`estimateBlockRects` が折り返しの行数と行の高さを
 * 決めるためのもので、字形は測らない。値は本文の書体で組んだときの平均的な幅 (単位は em)。
 */

/** 本文の文字の大きさ (`BASE_EDITOR_FONT_SIZE` = 12pt)。`fontSize` は pt で保存される。 */
export const BODY_FONT_SIZE_PX = 16;
const PX_PER_PT = 4 / 3;

const FULL_WIDTH_EM = 1;
const HALF_WIDTH_EM = 0.55;
const MATH_GLYPH_EM = 0.55;
const MATH_OPERATOR_EM = 1.2;
/** 添字・指数・行内の分数の、分子と分母の縮み。 */
const MATH_SCRIPT_SCALE = 0.7;

interface MathExtent {
  width: number;
  height: number;
}

/** 折り返しの前の 1 かたまり: 文字は 1 字、数式は 1 つ。 */
interface InlinePiece {
  widthPx: number;
  heightPx: number;
}

export interface EstimatedLine {
  heightPx: number;
}

/** 幅 `widthPx` で折り返した各行。行の高さは、いちばん大きい文字の行送りと、いちばん背の高い数式の大きいほう。 */
export function estimateInlineLines(
  children: readonly InlineNode[],
  widthPx: number,
  { lineHeight, baseFontSizePx = BODY_FONT_SIZE_PX }: { lineHeight: number; baseFontSizePx?: number },
): EstimatedLine[] {
  const fontSizes = children.map((child) => child.fontSize ? child.fontSize * PX_PER_PT : baseFontSizePx);
  const leadingPx = lineHeight * (fontSizes.length > 0 ? Math.max(...fontSizes) : baseFontSizePx);
  const lines: EstimatedLine[] = [{ heightPx: leadingPx }];
  let usedPx = 0;
  const newLine = () => {
    lines.push({ heightPx: leadingPx });
    usedPx = 0;
  };
  children.forEach((child, index) => {
    for (const piece of inlinePieces(child, fontSizes[index])) {
      if (piece === "break") {
        newLine();
        continue;
      }
      if (usedPx > 0 && usedPx + piece.widthPx > widthPx) newLine();
      usedPx += piece.widthPx;
      const line = lines[lines.length - 1];
      line.heightPx = Math.max(line.heightPx, piece.heightPx);
    }
  });
  return lines;
}

function* inlinePieces(child: InlineNode, fontSizePx: number): Generator<InlinePiece | "break"> {
  if (child.type !== "text") {
    const { width, height } = estimateMathExtent(child.tex);
    yield { widthPx: width * fontSizePx + 4, heightPx: height * fontSizePx };
    return;
  }
  const spacingPx = child.letterSpacingPx ?? 0;
  for (const character of child.text) {
    if (character === "\n") yield "break";
    else yield { widthPx: characterEm(character) * fontSizePx + spacingPx, heightPx: 0 };
  }
}

function characterEm(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  // 半角の英数字・記号と半角カナ。それ以外 (かな・漢字・全角記号) は 1em。
  return code < 0x2e80 && !(code >= 0x2000) || (code >= 0xff61 && code <= 0xff9f) ? HALF_WIDTH_EM : FULL_WIDTH_EM;
}

const LARGE_OPERATORS = new Set(["sum", "prod", "lim", "max", "min", "bigcup", "bigcap"]);
const TEXT_COMMANDS = new Set(["text", "mathrm", "mathbf", "mathit", "boldsymbol", "bm", "textbf", "operatorname", "overline", "underline", "vec", "overrightarrow", "hat", "bar", "dot", "ce"]);
const FUNCTION_NAMES = new Set(["sin", "cos", "tan", "log", "ln", "exp", "sec", "csc", "cot", "det", "gcd", "deg", "arg"]);
const RELATIONS = new Set(["leq", "geq", "le", "ge", "neq", "ne", "equiv", "approx", "sim", "to", "rightarrow", "Rightarrow", "Leftrightarrow", "iff", "times", "div", "pm", "mp", "cdot", "in", "subset", "cup", "cap", "leqq", "geqq", "fallingdotseq", "parallel", "perp"]);
const ZERO_WIDTH = new Set(["displaystyle", "textstyle", "scriptstyle", "limits", "nolimits", "left", "right", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "rm", "bf", "it", "hline", "!"]);
const SPACES: Record<string, number> = { quad: 1, qquad: 2, ",": 0.17, ":": 0.22, ";": 0.28, " ": 0.25 };

/** 数式 1 つの幅と高さ (em)。命令名の長さは数えず、描かれる字だけを数える。 */
export function estimateMathExtent(tex: string): MathExtent {
  const { width, height } = new MathReader(tex).read(tex.includes("displaystyle") || tex.includes("dfrac"));
  return { width: Math.max(MATH_GLYPH_EM, width), height };
}

/** TeX を左から 1 度だけ読む。壊れた式でも必ず終わり、読めない命令は 1 字として数える。 */
class MathReader {
  private at = 0;
  constructor(private readonly tex: string) {}

  read(display: boolean, stop?: "}" | "]" | "end"): MathExtent {
    let rowWidth = 0;
    let rowHeight = 1;
    let width = 0;
    let height = 0;
    let rows = 1;
    const add = (part: MathExtent) => {
      rowWidth += part.width;
      rowHeight = Math.max(rowHeight, part.height);
    };
    while (this.at < this.tex.length) {
      const character = this.tex[this.at];
      if (character === stop) {
        this.at += 1;
        break;
      }
      this.at += 1;
      if (character === "\\") {
        const name = this.commandName();
        if (name === "end") {
          this.argument(false);
          if (stop === "end") break;
        } else if (name === "\\") {
          width = Math.max(width, rowWidth);
          height += rowHeight;
          rows += 1;
          rowWidth = 0;
          rowHeight = 1;
        } else {
          add(this.command(name, display));
        }
      } else if (character === "{") {
        add(this.read(display, "}"));
      } else if (character === "^" || character === "_") {
        const script = this.argument(false);
        // 上下の両方に付く添字は同じ幅を分け合うが、どちらか広いほうだけを数えるほどの差ではない。
        rowWidth += script.width * MATH_SCRIPT_SCALE;
        rowHeight += (script.height * MATH_SCRIPT_SCALE) / 5;
      } else if (character === "&") {
        rowWidth += 1;
      } else if (/[=<>+\-*]/.test(character)) {
        add({ width: MATH_OPERATOR_EM, height: 1 });
      } else if (!/\s|~/.test(character)) {
        add({ width: characterEm(character) === FULL_WIDTH_EM ? FULL_WIDTH_EM : MATH_GLYPH_EM, height: 1 });
      }
    }
    // 複数行 (cases・行列・aligned) は行の間が空く。
    return { width: Math.max(width, rowWidth), height: rows === 1 ? rowHeight : (height + rowHeight) * 1.5 };
  }

  private commandName(): string {
    const letters = /^[A-Za-z]+/.exec(this.tex.slice(this.at, this.at + 40))?.[0];
    const name = letters ?? this.tex[this.at] ?? "";
    this.at += name.length;
    return name;
  }

  /** `{…}` か、次の 1 字か、次の命令 1 つ。 */
  private argument(display: boolean): MathExtent {
    while (this.tex[this.at] === " ") this.at += 1;
    const character = this.tex[this.at];
    if (character === undefined) return { width: 0, height: 1 };
    this.at += 1;
    if (character === "{") return this.read(display, "}");
    if (character === "\\") return this.command(this.commandName(), display);
    return { width: MATH_GLYPH_EM, height: 1 };
  }

  private command(name: string, display: boolean): MathExtent {
    if (/^[dtc]?frac$|^binom$/.test(name)) {
      const large = display || name === "dfrac";
      const scale = large ? 1 : MATH_SCRIPT_SCALE;
      const top = this.argument(false);
      const bottom = this.argument(false);
      return {
        width: Math.max(top.width, bottom.width) * scale + 0.24,
        height: (top.height + bottom.height) * scale + (large ? 0.4 : 0.54),
      };
    }
    if (name === "sqrt") {
      if (this.tex[this.at] === "[") {
        this.at += 1;
        this.read(false, "]");
      }
      const inner = this.argument(display);
      return { width: inner.width + 0.85, height: inner.height + 0.2 };
    }
    if (name === "begin") {
      const isArray = this.tex.slice(this.at, this.at + 7) === "{array}";
      this.argument(false);
      if (isArray) this.argument(false);
      const body = this.read(false, "end");
      return { width: body.width + 1, height: body.height };
    }
    if (TEXT_COMMANDS.has(name)) return this.argument(display);
    if (ZERO_WIDTH.has(name)) return { width: 0, height: 1 };
    if (name in SPACES) return { width: SPACES[name], height: 1 };
    if (LARGE_OPERATORS.has(name)) return { width: 1.6, height: /^\s*[_^]/.test(this.tex.slice(this.at)) ? 2.7 : 1.4 };
    if (name === "int" || name === "oint" || name === "iint") return { width: 0.9, height: display ? 2.3 : 1.5 };
    if (RELATIONS.has(name)) return { width: MATH_OPERATOR_EM, height: 1 };
    if (FUNCTION_NAMES.has(name)) return { width: name.length * 0.5 + 0.17, height: 1 };
    return { width: MATH_GLYPH_EM, height: 1 };
  }
}
