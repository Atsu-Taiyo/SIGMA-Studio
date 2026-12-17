import { isMathFontDeclaration } from "@/lib/math-font-style";
import { normalizePhysicsTex } from "@/lib/physics-tex";
import { parseTexPreamble, type TexPreambleIssue } from "@/lib/tex-preamble";
import {
  VV_ARROW_CLASS,
  VV_CLASS,
  VV_EDITOR_DEF,
  VV_KATEX_DEF,
  VV_MATHLIVE_DEF,
} from "@/lib/vv-vector";

export const KYOUTSUU_CHOICE_CLASS = "sigma-kyoutsuu-choice";

/**
 * `<math-field>` の Shadow DOM へ入れる、組み込みマクロ専用の最小スタイル。
 * 静的 MathLive / KaTeX / 印刷 / Viewer は document-surface.css の同じ規則を使う。
 * document-surface.test.ts が両者の宣言一致を固定する。
 */
export const SIGMA_MATHLIVE_MACRO_STYLES = String.raw`
/* A font chosen for part of a formula (lib/math-font-style.ts). Same rule as document-surface.css. */
/* The immediate overlap atom uses KaTeX_Main's private negation slash (U+E020).
   Keep its original font in the live field and for uncomposable overlays. */
.ML__latex [style*="font-family"] :is(.ML__text, .ML__cmr, .ML__mathit, .ML__mathbf, .ML__mathbfit):not(.ML__rlap > .ML__inner > .ML__cmr) {
  font-family: inherit !important;
}

.sigma-doubleboxed .fbox,
.sigma-doubleboxed .ML__box[style*="border:"] {
  border-width: 1px !important;
  outline: 1px solid currentColor;
  outline-offset: -3px;
}

.sigma-thickboxed .fbox,
.sigma-thickboxed .ML__box[style*="border:"] {
  border-width: 2px !important;
}

/* The box border is the outer rule; the negative outline becomes the inner rule.
   Pulling a 1px outline in by 4px preserves the same 1px inter-rule gap. */
.sigma-outerthick-doubleboxed .fbox,
.sigma-outerthick-doubleboxed .ML__box[style*="border:"] {
  border-width: 2px !important;
  outline: 1px solid currentColor;
  outline-offset: -4px;
}

.sigma-math-box-layout {
  contain: layout;
}

.${KYOUTSUU_CHOICE_CLASS} {
  align-items: center;
  block-size: 1.3em;
  border: 0;
  /* Inset stroke preserves fractional widths at small font sizes; CSS borders
     quantize them to whole device pixels and change the stroke/glyph ratio. */
  box-shadow: inset 0 0 0 0.105em currentColor;
  border-radius: 50%;
  box-sizing: border-box;
  display: inline-flex !important;
  font-family: Arial, "Helvetica Neue", sans-serif;
  font-style: normal;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  inline-size: 0.96em;
  justify-content: center;
  line-height: 1;
  vertical-align: middle;
  /* Printed choice markers sit above the lowercase x-height center.
     Lift the whole marker; keep its internal digit centering unchanged. */
  transform: translateY(-0.2em);
}

.${KYOUTSUU_CHOICE_CLASS} > .ML__text,
.${KYOUTSUU_CHOICE_CLASS} > .text {
  align-items: center;
  display: inline-flex;
  font-family: inherit !important;
  font-size: calc(1.067em - 1.5pt);
  font-style: inherit;
  font-variant-numeric: inherit;
  font-weight: inherit;
  justify-content: center;
  line-height: 1;
  /* Arial digits sit slightly above their line-box center. Use a font-relative
     optical correction, independent of the oval's paragraph baseline. */
  transform: translateY(calc(0.035em - 0.5pt));
  transform-origin: center;
}

.${KYOUTSUU_CHOICE_CLASS} > .text > .mord {
  font: inherit;
}`;

/** MathLive has no textcircled atom. Use its native enclosure while editing;
 * static output keeps KaTeX's actual textcircled glyph, thickness and baseline.
 */
export const SIGMA_MATHLIVE_EDITOR_MACROS = {
  textcircled: {
    // Enclose measures Roman glyphs with KaTeX metrics. Text mode would inherit
    // the document font (e.g. M PLUS 1p) whose digit widths move off that center.
    // Keep an inner group so Enclose also retains a leading \scriptsize.
    // MathLive's omitted border width becomes CSS medium (3px). A decimal em
    // width is misread by its borderDim parser, so use an explicit 1px rule.
    def: String.raw`\enclose{circle}[1px solid currentColor]{\mathrm{{#1}}}`,
    args: 1,
  },
} as const;

/** `\vv` while editing: the same box as static output with an editable
 * operand, drawn with the same arrow and written back as `\vv{…}` (lib/vv-vector.ts). */
export const SIGMA_MATHLIVE_EDITOR_VECTOR_MACRO = { def: VV_EDITOR_DEF, args: 1, captureSelection: false } as const;

/**
 * Whether a field's `\vv` is the built-in one. Compared by definition,
 * not identity: the macro tables reach an editor rebuilt or copied (for
 * example with a document preamble). A document's own different `\vv` is kept.
 */
export function isBuiltInVvMacro(macro: unknown): boolean {
  const candidate = macro as { def?: unknown; args?: unknown } | null | undefined;
  return candidate?.def === VV_MATHLIVE_DEF && (candidate.args ?? 0) === 1;
}

/** Sigma macros shared by MathLive editing and static rendering. */
export const SIGMA_MATHLIVE_MACROS = {
  kyoutsuuchoice: {
    def: String.raw`\class{${KYOUTSUU_CHOICE_CLASS}}{\textbf{#1}}`,
    args: 1,
  },
  doubleboxed: {
    def: String.raw`\class{sigma-doubleboxed}{\boxed{#1}}`,
    args: 1,
  },
  thickboxed: {
    def: String.raw`\class{sigma-thickboxed}{\boxed{#1}}`,
    args: 1,
  },
  outerthickdoubleboxed: {
    def: String.raw`\class{sigma-outerthick-doubleboxed}{\boxed{#1}}`,
    args: 1,
  },
  /** The vector command of LaTeX's esvect package, with Sigma's own arrow; see lib/vv-vector.ts. */
  vv: {
    def: VV_MATHLIVE_DEF,
    args: 1,
  },
} as const;

export const SIGMA_KATEX_MACROS = {
  [String.raw`\kyoutsuuchoice`]: String.raw`\htmlClass{${KYOUTSUU_CHOICE_CLASS}}{\textbf{#1}}`,
  [String.raw`\doubleboxed`]: String.raw`\htmlClass{sigma-doubleboxed}{\boxed{#1}}`,
  [String.raw`\thickboxed`]: String.raw`\htmlClass{sigma-thickboxed}{\boxed{#1}}`,
  [String.raw`\outerthickdoubleboxed`]: String.raw`\htmlClass{sigma-outerthick-doubleboxed}{\boxed{#1}}`,
  [String.raw`\vv`]: VV_KATEX_DEF,
} as const;

export interface MathMacroSet {
  issues: TexPreambleIssue[];
  /** Document definitions take precedence over the built-in physics delimiters. */
  physicsOverrides?: ReadonlySet<string>;
  katexMacros: Readonly<Record<string, string>>;
  mathLiveMacros: Readonly<Record<string, { args: number; def: string }>>;
  /**
   * このマクロ集合を一意に指す短い印。**前文そのものではなく通し番号**を使う —
   * この値は数式 markup / 採寸の LRU キャッシュキーの先頭に必ず載るので、前文 (スキーマ上限
   * 20,000 字) を直接入れると打鍵ごとに数式の数だけ 20KB の文字列を組み立てて比較することになる。
   * 同じ前文からは必ず同じインスタンス (= 同じ番号) が返るので、ハッシュ衝突の危険も無い。
   */
  signature: string;
}

// 同じ前文からは同じインスタンスを返す。番号を安定させるためだけでなく、前文の再パースも省ける。
// 前文は文書ごとに 1 つで滅多に変わらないので、上限はごく小さくてよい。
const macroSetsByPreamble = new Map<string, MathMacroSet>();
const MACRO_SET_CACHE_LIMIT = 32;
let macroSetSequence = 0;

/**
 * A document macro as KaTeX's macro table takes it. KaTeX counts the arguments by the `#1`, `#2`, … in the text, so
 * it left an argument the definition does not use (`\newcommand{\blankbox}[1]{\boxed{\quad}}`) after the call,
 * and drew it: the formulas KaTeX draws for MathLive showed the answer `\blankbox{\answer}` drops. Each unused
 * argument is read here, by `\@firstoftwo{}{#1}`, which expands to nothing.
 */
export function toKatexMacro({ args, def }: { args: number; def: string }): string {
  const used = def.replace(/##/g, "");
  return Array.from({ length: args }, (_, index) => `#${index + 1}`)
    .filter((parameter) => !used.includes(parameter))
    .map((parameter) => `\\@firstoftwo{}{${parameter}}`)
    .join("") + def;
}

export function createMathMacroSet(preamble = ""): MathMacroSet {
  const cached = macroSetsByPreamble.get(preamble);
  if (cached) {
    return cached;
  }

  const parsed = parseTexPreamble(preamble);
  const physicsOverrides = new Set(Object.keys(parsed.macros));
  const normalizedMacros = Object.fromEntries(
    Object.entries(parsed.macros).map(([name, definition]) => [name, {
      ...definition, def: normalizePhysicsTex(definition.def, physicsOverrides),
    }]),
  );
  const customMathLiveMacros = Object.fromEntries(
    Object.entries(normalizedMacros).map(([name, definition]) => [name, definition]),
  );
  const customKatexMacros = Object.fromEntries(
    Object.entries(normalizedMacros).map(([name, definition]) => [`\\${name}`, toKatexMacro(definition)]),
  );
  macroSetSequence += 1;
  const macroSet: MathMacroSet = {
    issues: parsed.issues,
    physicsOverrides,
    katexMacros: { ...SIGMA_KATEX_MACROS, ...customKatexMacros },
    mathLiveMacros: { ...SIGMA_MATHLIVE_MACROS, ...customMathLiveMacros },
    signature: `m${macroSetSequence}`,
  };
  if (macroSetsByPreamble.size >= MACRO_SET_CACHE_LIMIT) {
    const oldest = macroSetsByPreamble.keys().next().value;
    if (oldest !== undefined) {
      macroSetsByPreamble.delete(oldest);
    }
  }
  macroSetsByPreamble.set(preamble, macroSet);
  return macroSet;
}

export const DEFAULT_MATH_MACRO_SET = createMathMacroSet();

/**
 * 数式の雛形の、まだ何も入れていない欄 (`\placeholder{}`) の印。編集画面では □ を見せ、紙面
 * (`.paged-render`) では隠す。教材の中身である `\square` や `\boxed{}` には付けない。
 */
export const MATH_EMPTY_SLOT_CLASS = "sigma-math-empty-slot";

/**
 * Sigma 自前の装飾マクロと数式レイアウト補正だけが出すクラス。数式 markup の中にしか現れないので、
 * CSS 衝突の門番 (`math-class-collision.test.ts`) はこれを数式コンテナとして扱う。
 */
export const TRUSTED_SIGMA_MATH_CLASSES: ReadonlySet<string> = new Set([
  KYOUTSUU_CHOICE_CLASS,
  "sigma-math-box-layout",
  MATH_EMPTY_SLOT_CLASS,
  "sigma-doubleboxed",
  "sigma-thickboxed",
  "sigma-outerthick-doubleboxed",
  VV_CLASS,
  VV_ARROW_CLASS,
]);

/** Trust only fixed classes emitted by Sigma Studio's internal math macros. */
export function trustSigmaKatexMacro(context: { command: string; class?: string }): boolean {
  return context.command === String.raw`\htmlClass` && Boolean(context.class && TRUSTED_SIGMA_MATH_CLASSES.has(context.class));
}

/** Use the same font-aware operand for KaTeX measurement and static display. */
export function trustSigmaKatexPreview(context: { command: string; class?: string; style?: string }): boolean {
  return trustSigmaKatexMacro(context)
    || (context.command === "\\htmlStyle" && isMathFontDeclaration(context.style ?? ""));
}
