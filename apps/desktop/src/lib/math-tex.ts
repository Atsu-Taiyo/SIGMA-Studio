import katex from "katex";
import "katex/contrib/mhchem";
import { convertLatexToMarkup, validateLatex } from "mathlive";
import { composeMathNegations } from "@/lib/math-negation";
import { normalizeVvMarkup } from "@/lib/vv-vector";
import { normalizeMathLiveBoxMarkup } from "@/lib/mathlive-box-layout";
import { withMathLiveDefaultMacros } from "@/lib/mathlive-default-macros";
import { normalizeKatexFontMarkup } from "@/lib/math-font-style";
import { readMathTextFormat } from "@/lib/math-text-format";
import { isPhysicsTexCommand, normalizePhysicsTex } from "@/lib/physics-tex";
import { seatVectorAbsoluteBars, type MathBoxEm } from "@/lib/vector-absolute-bars";

import { applyMathTypesetStyle } from "@/features/rendering/core";
import { mathRenderEnvironmentCacheKey, type MathRenderEnvironment } from "@/lib/math-environment";
import { DEFAULT_MATH_MACRO_SET, MATH_EMPTY_SLOT_CLASS, trustSigmaKatexPreview, type MathMacroSet } from "@/lib/math-macros";

const MULTILINE_ENVIRONMENT_BOUNDARY_PATTERN = /\\(begin|end)\{(aligned|alignedat|array|cases|dcases|rcases|displaylines|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix)\}/g;
const TEX_ROW_SEPARATOR = "\\\\";
const MATH_TEMPLATE_PLACEHOLDER_PATTERN = /#\?/g;
const MATH_TEMPLATE_PLACEHOLDER_TEX = "\\placeholder{}";
const TEXT_MODE_COMMANDS = new Set(["mbox", "text"]);
const JAPANESE_MATH_TEXT_CHARACTER_PATTERN = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\u3000-\u303f\uff01-\uff60\uffe0-\uffee]/u;
const KATEX_RENDER_OPTIONS = {
  macros: DEFAULT_MATH_MACRO_SET.katexMacros,
  maxExpand: 1000,
  maxSize: 100,
  output: "html" as const,
  strict: "ignore" as const,
  throwOnError: true,
  trust: trustSigmaKatexPreview,
};

export interface MathTemplateInsertion {
  cursor: number;
  tex: string;
}

// Converting TeX to HTML markup is expensive and is called once per inline-math
// node on every render. A large document can hold hundreds of math nodes (none of
// which change when body text is typed elsewhere), so re-converting all of them
// per keystroke dominates typing latency. Cache by the source TeX string so
// unchanged formulas are converted only once, regardless of the chosen renderer.
const markupCache = new Map<string, string>();
const commandSupportCache = new Map<string, boolean>();
const MARKUP_CACHE_LIMIT = 5000;

/**
 * MathLive が実際にその式を描けたかの判定。`validateLatex` は**公開 API 上マクロを受け取れない**
 * (`mathlive-ssr.d.ts`) ので、これを分岐に使い続ける限り、前文マクロや `\thickboxed` を含む式は
 * 「MathLive では描けない」と誤判定され、構造的に KaTeX (= 別の既定 mathstyle) へ倒れ続ける。
 * 描いてみてエラー markup が出たかで判定するのが根治。
 *
 * 部分一致 (`includes("ML__error")`) ではなくクラストークンとして照合するのは、本文テキストや
 * 将来のクラス名 (`ML__errorless` のような) を誤検出しないため。
 */
const MATHLIVE_ERROR_CLASS_PATTERN = /class="[^"]*\bML__error\b/;

export function convertLatexToMarkupCached(
  tex: string,
  environment: MathRenderEnvironment,
): string {
  const cacheKey = mathRenderEnvironmentCacheKey(environment, tex);
  const cached = markupCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const html = composeMathNegations(renderMathMarkup(tex, environment));
  if (markupCache.size >= MARKUP_CACHE_LIMIT) {
    const oldest = markupCache.keys().next().value;
    if (oldest !== undefined) {
      markupCache.delete(oldest);
    }
  }
  markupCache.set(cacheKey, html);
  return html;
}

/**
 * MathLive を第一候補、KaTeX をフォールバックとする 2 段構え。組版スタイルは**どちらの経路でも
 * 同じ TeX 前置**で与える (KaTeX の `displayMode: true` は使わない — `.katex-display` が付いて
 * 行内配置が壊れる)。MathLive の `defaultMode` は静的変換では mathstyle に効かないが、
 * text/math のどちらとして解釈するかには効くので従来どおり `"math"` を渡す。
 *
 * **MathLive が throw した場合は KaTeX へ落とさずそのまま投げる。** throw するのは
 * `\href{javascript:...}` や `\class{x" onmouseover=...}` のような、生成器自身が危険と判断した
 * 入力だけで、ここを KaTeX で描き直すと「危ないものは丸ごと生 TeX 表示へ倒す」不変条件
 * (`math-html.ts` のフォールバック、`math-html.security.test.ts`) が黙って外れる。
 */
function renderMathMarkup(source: string, environment: MathRenderEnvironment): string {
  const { macroSet, typesetStyle } = environment;
  const tex = toDrawnMathTex(source, environment);
  const mathLiveMarkup = convertLatexToMarkup(
    applyMathTypesetStyle(toMathLivePreviewTex(tex, macroSet) || "\\square", typesetStyle),
    {
      defaultMode: "math",
      // 標準のマクロ表 (`\iff` `\pmod` …) を落とさない。`macros` は標準の表を丸ごと置き換えるので、
      // 編集中の `math-field` と同じく標準の上へ重ねて渡す (`mathlive-default-macros.ts`)。
      macros: withMathLiveDefaultMacros(macroSet.mathLiveMacros),
    },
  );

  if (!MATHLIVE_ERROR_CLASS_PATTERN.test(mathLiveMarkup)) {
    // `\vv`: draw the arrow into the box its macro reserved (lib/vv-vector.ts).
    return normalizeVvMarkup(normalizeMathLiveBoxMarkup(mathLiveMarkup));
  }

  // MathLive が描けなかった式だけ KaTeX へ。どちらも駄目なら MathLive のエラー markup を見せる。
  return renderKatexIfValid(
    applyMathTypesetStyle(toKatexPreviewTex(tex, macroSet) || "\\square", typesetStyle),
    macroSet,
  ) ?? mathLiveMarkup;
}

const MATHLIVE_STRUT_TOP = /class="ML__strut" style="height:(-?[0-9.]+)em"/;
const MATHLIVE_STRUT_BOTTOM = /class="ML__strut--bottom" style="height:[0-9.]+em;vertical-align:-([0-9.]+)em"/;

/** The static MathLive box of `tex` (its struts), exactly as drawn: no safety factor. */
function mathLiveBoxEm(tex: string, environment: MathRenderEnvironment): MathBoxEm | undefined {
  let markup: string;
  try {
    markup = convertLatexToMarkupCached(tex, environment);
  } catch {
    return undefined;
  }
  const top = MATHLIVE_STRUT_TOP.exec(markup);
  if (!top) return undefined; // KaTeX fallback: no MathLive box
  const box = { height: Number(top[1]), depth: Number(MATHLIVE_STRUT_BOTTOM.exec(markup)?.[1] ?? 0) };
  return Number.isFinite(box.height) && Number.isFinite(box.depth) ? box : undefined;
}

/**
 * The TeX the static renderers (MathLive, the KaTeX fallback and the KaTeX
 * measurement) draw for `tex`. Only drawing changes: the saved TeX is kept.
 * Absolute-value bars around a vector sit on the baseline and reach the arrow
 * (lib/vector-absolute-bars.ts).
 */
export function toDrawnMathTex(tex: string, environment: MathRenderEnvironment): string {
  return seatVectorAbsoluteBars(tex, (part) => mathLiveBoxEm(part, environment));
}

/**
 * SigmaDocの数式として、MathLiveまたは静的表示のKaTeXで解釈できるTeXを受理する。
 * MathLive固有のプレースホルダーを保ちつつ、\\dots や配列内の\\hlineなど
 * KaTeX側で扱える標準的なコマンドも保存・表示できるようにする。
 */
export function validateMathTex(
  tex: string,
  macroSet: MathMacroSet = DEFAULT_MATH_MACRO_SET,
): ReturnType<typeof validateLatex> {
  let mathLiveIssues: ReturnType<typeof validateLatex>;
  try {
    mathLiveIssues = validateLatex(normalizePhysicsTex(tex, macroSet.physicsOverrides));
  } catch {
    // MathLive's mhchem parser throws for some incomplete or unknown bonds.
    return [{ code: "invalid-command", latex: tex }];
  }
  if (mathLiveIssues.length === 0) {
    return [];
  }

  // The syntax validator cannot receive macros. Confirm unknown commands by
  // rendering with the same macro environment as display/editing, so a valid
  // custom macro combined with MathLive-only syntax is not rejected merely
  // because the KaTeX fallback cannot parse that other syntax. Structural
  // syntax errors still retain their original diagnostics.
  if (mathLiveIssues.every((issue) => issue.code === "unknown-command")) {
    try {
      const markup = convertLatexToMarkup(toMathLivePreviewTex(tex, macroSet) || "\\square", {
        defaultMode: "math",
        macros: withMathLiveDefaultMacros(macroSet.mathLiveMacros),
      });
      if (!MATHLIVE_ERROR_CLASS_PATTERN.test(markup)) return [];
    } catch {
      // A generator rejection is not evidence of valid mathematical input.
      return mathLiveIssues;
    }
  }

  return renderKatexIfValid(toKatexPreviewTex(tex, macroSet) || "\\square", macroSet) === null
    ? mathLiveIssues
    : [];
}

/** TeX入力中のコマンド名がMathLiveまたはKaTeXで定義済みかを判定する。 */
export function isMathTexCommandSupported(command: string): boolean {
  if (isPhysicsTexCommand(command)) return true;
  const cached = commandSupportCache.get(command);
  if (cached !== undefined) {
    return cached;
  }

  const mathLiveRecognizesCommand = !validateLatex(command).some((issue) => (
    issue.code === "unknown-command" && issue.arg === command
  ));
  let supported = mathLiveRecognizesCommand;

  if (!supported) {
    try {
      katex.renderToString(command, KATEX_RENDER_OPTIONS);
      supported = true;
    } catch (error) {
      // 引数不足や「配列内のみ有効」はコマンド自体は既知。未定義だけを除外する。
      supported = !(error instanceof Error && error.message.includes("Undefined control sequence"));
    }
  }

  commandSupportCache.set(command, supported);
  return supported;
}

/**
 * MathLive は `\longrightarrow` `\not` などを「引数を取る命令」として読み (`\longrightarrow` は mhchem 流の
 * 矢印、`\not` は次の記号に斜線を重ねる)、引数が無いまま `}` `&` `\\` `\right` に当たると、それを引数として
 * 呑み込む。`\overset{\longrightarrow}{AB}+1` では `}` が呑まれて群が閉じず、式全体と後ろが何も描かれない。
 * TeX ではこれらは引数なしで書けるので、閉じる側の記号の直前なら空の引数を置き、呑ませない
 * (描く TeX だけ。保存する TeX は変えない)。`\not=` のように記号が続くときは従来どおり。
 */
const MATHLIVE_ARGUMENT_SWALLOWING_SYMBOL_PATTERN = /(?<=(?:^|[^\\])(?:\\\\)*)\\(not|longrightarrow|longleftarrow|longleftrightarrow|longrightleftharpoons|longleftrightarrows|longRightleftharpoons|longLeftrightharpoons)(?![a-zA-Z])(?=\s*(?:\}|&|\\\\|\\(?:right|middle|end|cr|tabularnewline)(?![a-zA-Z])|$))/g;

function closeMathLiveArgumentSwallowingSymbols(tex: string): string {
  return tex.replace(MATHLIVE_ARGUMENT_SWALLOWING_SYMBOL_PATTERN, "\\$1{}");
}

export function toMathLivePreviewTex(tex: string, macroSet: MathMacroSet = DEFAULT_MATH_MACRO_SET): string {
  tex = closeMathLiveArgumentSwallowingSymbols(normalizePhysicsTex(tex, macroSet.physicsOverrides));
  // Match the editor's whole-formula bold mark without MathLive's boldsymbol
  // switching italic variables to an upright face. Keep this preview-only:
  // overriding the command with a macro would make its contents atomic in the field.
  const format = readMathTextFormat(tex);
  if (format.bold) {
    const body = format.italic ? `\\mathit{${format.tex}}` : format.tex;
    tex = `\\htmlStyle{font-weight:bold}{${body}}`;
  }
  return normalizeMathTextRuns(normalizeMathLiveLineBreakTex(tex))
    .replace(/\\placeholder(?:\[([^\]]*)\])?\{\s*\}/g, (_match, id: string | undefined) => {
      // An anonymous slot is a MathLive PlaceholderAtom, not a framed PromptAtom.
      // SSR hides PlaceholderAtoms, so render its default symbol with the same
      // metrics. Adding a prompt frame here enlarges incomplete fractions and
      // moves their denominator when the live field is closed. Keep the class
      // used to locate the clicked slot without introducing that frame.
      if (!id) return `\\class{ML__prompt-atom ${MATH_EMPTY_SLOT_CLASS}}{▢}`;
      return `\\placeholder[${id || "?"}]{\\square}`;
    })
    .replace(/\\placeholder\{([^{}]+)\}/g, (_match, body: string) => {
      return `\\placeholder[?]{${body}}`;
    });
}

export function toKatexPreviewTex(tex: string, macroSet: MathMacroSet = DEFAULT_MATH_MACRO_SET): string {
  tex = normalizePhysicsTex(tex, macroSet.physicsOverrides);
  return normalizeMathTextRuns(normalizeMathLiveLineBreakTex(tex))
    .replace(/\\placeholder(?:\[([^\]]*)\])?\{([^{}]*)\}/g, (_match, id: string | undefined, body: string) => {
      if (body.trim()) return `{${body}}`;
      return id ? "\\square" : `\\htmlClass{${MATH_EMPTY_SLOT_CLASS}}{\\square}`;
    });
}

export function toEditableMathTemplateTex(templateTex: string): string {
  return templateTex.replace(MATH_TEMPLATE_PLACEHOLDER_PATTERN, MATH_TEMPLATE_PLACEHOLDER_TEX);
}

export function insertEditableMathTemplateTex(
  currentTex: string,
  cursor: number,
  templateTex: string,
): MathTemplateInsertion {
  const boundedCursor = clampMathTexCursor(cursor, currentTex);
  const insertedTex = toEditableMathTemplateTex(templateTex);
  const placeholderCursor = insertedTex.indexOf(MATH_TEMPLATE_PLACEHOLDER_TEX);
  const nextTex = `${currentTex.slice(0, boundedCursor)}${insertedTex}${currentTex.slice(boundedCursor)}`;

  return {
    cursor: boundedCursor + (placeholderCursor >= 0 ? placeholderCursor : insertedTex.length),
    tex: nextTex,
  };
}

export function normalizeMathLiveLineBreakTex(tex: string): string {
  if (!tex.includes(TEX_ROW_SEPARATOR)) {
    return tex;
  }
  if (/^\s*\\displaylines\{/.test(tex)) {
    return tex;
  }

  let result = "";
  let lastIndex = 0;
  for (const span of findMultilineEnvironmentSpans(tex)) {
    result += wrapBareLineBreaksInAligned(tex.slice(lastIndex, span.start));
    result += tex.slice(span.start, span.end);
    lastIndex = span.end;
  }

  result += wrapBareLineBreaksInAligned(tex.slice(lastIndex));
  return result;
}

/**
 * 外側の複数行環境の範囲。同じ名前の環境が中に入れ子になっていても (`\boxed{\begin{aligned}…\end{aligned}}`
 * を aligned の行に置くなど)、外側の `\begin` は外側の `\end` と組にする。最初の `\end{同じ名前}` で閉じると、
 * 外側の残りの行が「環境の外の改行」と見なされて aligned で包み直され、`\begin` と `\end` の組が崩れて
 * MathLive がその後ろを何も描かなくなる。閉じていない `\begin` は範囲にせず、その後ろから探し直す
 * (中にある閉じた環境は従来どおり範囲になる)。
 */
function findMultilineEnvironmentSpans(tex: string, from = 0): Array<{ end: number; start: number }> {
  const spans: Array<{ end: number; start: number }> = [];
  const open: string[] = [];
  let start = 0;
  let outerBeginEnd = 0;
  MULTILINE_ENVIRONMENT_BOUNDARY_PATTERN.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = MULTILINE_ENVIRONMENT_BOUNDARY_PATTERN.exec(tex)) !== null) {
    const [boundary, kind, name = ""] = match;
    if (kind === "begin") {
      if (open.length === 0) {
        start = match.index;
        outerBeginEnd = match.index + boundary.length;
      }
      open.push(name);
      continue;
    }
    const depth = open.lastIndexOf(name);
    if (depth < 0) continue;
    open.length = depth;
    if (open.length === 0) spans.push({ end: match.index + boundary.length, start });
  }
  return open.length > 0 ? [...spans, ...findMultilineEnvironmentSpans(tex, outerBeginEnd)] : spans;
}

export function normalizeMathTextRuns(tex: string): string {
  let result = "";
  let index = 0;

  while (index < tex.length) {
    if (tex[index] === "\\") {
      const command = readTexCommand(tex, index);
      const commandGroupEnd = command.name && TEXT_MODE_COMMANDS.has(command.name)
        ? findTexCommandGroupEnd(tex, command.end)
        : -1;
      if (commandGroupEnd >= 0) {
        result += tex.slice(index, commandGroupEnd + 1);
        index = commandGroupEnd + 1;
        continue;
      }

      result += tex.slice(index, command.end);
      index = command.end;
      continue;
    }

    if (isJapaneseMathTextCharacter(tex, index)) {
      const start = index;
      do {
        index += codePointLengthAt(tex, index);
      } while (index < tex.length && isJapaneseMathTextCharacter(tex, index));
      result += `\\text{${tex.slice(start, index)}}`;
      continue;
    }

    const length = codePointLengthAt(tex, index);
    result += tex.slice(index, index + length);
    index += length;
  }

  return result;
}

function wrapBareLineBreaksInAligned(value: string): string {
  const rows = splitByTexRowSeparator(value.trim())
    .map((row) => row.trim())
    .filter(Boolean);
  if (rows.length < 2) {
    return value;
  }

  const leadingWhitespace = value.match(/^\s*/)?.[0] ?? "";
  const trailingWhitespace = value.match(/\s*$/)?.[0] ?? "";
  return `${leadingWhitespace}\\begin{aligned}${rows.map(addAlignedRelationMarker).join(TEX_ROW_SEPARATOR)}\\end{aligned}${trailingWhitespace}`;
}

function splitByTexRowSeparator(value: string): string[] {
  const rows: string[] = [];
  let rowStart = 0;
  for (let index = 0; index < value.length - 1; index += 1) {
    if (isSimpleTexRowSeparator(value, index)) {
      rows.push(value.slice(rowStart, index));
      index += 1;
      rowStart = index + 1;
    }
  }
  rows.push(value.slice(rowStart));
  return rows;
}

function isSimpleTexRowSeparator(value: string, index: number): boolean {
  return (
    value[index] === "\\" &&
    value[index + 1] === "\\" &&
    value[index - 1] !== "\\" &&
    value[index + 2] !== "\\"
  );
}

function addAlignedRelationMarker(row: string): string {
  if (row.includes("&")) {
    return row;
  }

  return row.replace(
    /\s*(=|<|>|\\leq{0,2}\b|\\geq{0,2}\b|\\neq?\b|\\approx\b|\\equiv\b|\\iff\b|\\to\b|\\Rightarrow\b|\\Leftarrow\b)/,
    "&$1",
  );
}

function readTexCommand(tex: string, start: number): { end: number; name: string | null } {
  let index = start + 1;
  while (index < tex.length && /[a-zA-Z]/.test(tex[index] ?? "")) {
    index += 1;
  }

  if (index > start + 1) {
    return { end: index, name: tex.slice(start + 1, index) };
  }

  return { end: Math.min(start + 2, tex.length), name: null };
}

function findTexCommandGroupEnd(tex: string, start: number): number {
  let index = start;
  while (index < tex.length && /\s/.test(tex[index] ?? "")) {
    index += 1;
  }

  if (tex[index] !== "{") {
    return -1;
  }

  let depth = 0;
  for (; index < tex.length; index += 1) {
    const char = tex[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function isJapaneseMathTextCharacter(tex: string, index: number): boolean {
  const codePoint = tex.codePointAt(index);
  if (codePoint === undefined) {
    return false;
  }

  return JAPANESE_MATH_TEXT_CHARACTER_PATTERN.test(String.fromCodePoint(codePoint));
}

function codePointLengthAt(value: string, index: number): number {
  const codePoint = value.codePointAt(index);
  return codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
}

function clampMathTexCursor(cursor: number, tex: string): number {
  if (!Number.isFinite(cursor)) {
    return tex.length;
  }

  return Math.min(Math.max(Math.round(cursor), 0), tex.length);
}

function renderKatexIfValid(tex: string, macroSet: MathMacroSet = DEFAULT_MATH_MACRO_SET): string | null {
  try {
    const markup = katex.renderToString(tex, { ...KATEX_RENDER_OPTIONS, macros: macroSet.katexMacros });
    return normalizeVvMarkup(normalizeKatexFontMarkup(markup));
  } catch {
    return null;
  }
}
