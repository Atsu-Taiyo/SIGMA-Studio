import type { AnswerDefinition, SigmaDocument } from "@/features/document";
import { createCurrentLocaleTranslator } from "@/lib/i18n";
import { createMathMacroSet, type MathMacroSet } from "@/lib/math-macros";
import { validateMathTex } from "@/lib/math-tex";

/**
 * 文書の中の式 (画面が MathLive / KaTeX で描く TeX) を集めて、描けない式を見つける。
 *
 * AI の書き込みの式の検査は、すべて {@link getWrittenFormulaIssues} を通る (エージェントの書き込みの確定と、
 * ローカル MCP の提案作成)。ツールごとには検査しない。ツールごとに検査すると、検査を呼ばないツール
 * (表のセルの更新など) から描けない式が入り込む。
 */

const te = createCurrentLocaleTranslator("error");

type Leaf = string | number | boolean | bigint | symbol | null | undefined;

/**
 * 文書の型にある、TeX を文字列で持つ欄の名前 (`tex` と `〜Tex`)。型をたどって集めるので、式の欄を足すと
 * ここに現れ、{@link TEX_FIELD_ROLES} に載せるまで型検査が通らない。
 */
type TexFieldName<T, Depth extends readonly unknown[] = []> =
  Depth["length"] extends 12 ? never
    : T extends Leaf ? never
    : T extends readonly (infer Item)[] ? TexFieldName<Item, Depth>
    : {
        [Key in keyof T & string]-?:
          | (Key extends "tex" | `${string}Tex` ? (NonNullable<T[Key]> extends string | readonly string[] ? Key : never) : never)
          | TexFieldName<NonNullable<T[Key]>, [...Depth, unknown]>
      }[keyof T & string];

/**
 * - `mathInline`: 式のノード (`mathInline`) の TeX。式は本文・問題・枠・段組・ヘッダーとフッター・表のセルと
 *   見出し・文字と吹き出しの図形・グラフのラベル図形・コメントのどこにあっても同じノードなので、置き場所を
 *   並べずに文書全体をたどって拾う。
 * - `drawn`: mathInline の外で、画面が式として描く欄。持ち主の `id` を式の ID にする (問題の答えの式も同じ。
 *   {@link MATH_TYPED_FORMULA})。
 * - `notDrawn`: 画面が式として描かない欄。
 */
type TexFieldRole = "mathInline" | "drawn" | "notDrawn";

/** TeX を文字列で持つ欄と、画面がそれを式として描くか。式の置き場所の一覧はここだけに置く。 */
const TEX_FIELD_ROLES = {
  /** mathInline の TeX。コメントのアンカーにある同じ名前の欄は、範囲内の式を見つけ直すための写しで描かない。 */
  tex: "mathInline",
  /** コメントのアンカーが範囲内の式を覚えておく写し。 */
  mathTex: "notDrawn",
  /** グラフの曲線の入力欄 (設定パネル)。紙面の曲線は `expr` から描き、式のラベルはラベル図形の mathInline が持つ。 */
  exprTex: "notDrawn",
  yExprTex: "notDrawn",
  /** グラフの点の座標の入力欄 (設定パネル)。点のラベルはラベル図形の mathInline が持つ。 */
  xTex: "notDrawn",
  yTex: "notDrawn",
  /** 立体グラフの注記。紙面に式として描く。 */
  labelTex: "drawn",
} as const satisfies Record<TexFieldName<SigmaDocument>, TexFieldRole>;

/**
 * 欄の名前では見分けられない式。`type:"math"` を持つ形は、問題の答え (`AnswerDefinition`) だけで、その
 * `expected` を答えを載せる出力 (解答) に式として描く。`type:"math"` の形を文書に足すと
 * {@link MathTypedShape} がこれと食い違い、型検査が通らなくなる。
 */
const MATH_TYPED_FORMULA = { type: "math", field: "expected" } as const satisfies {
  type: AnswerDefinition["type"];
  field: keyof AnswerDefinition;
} & (IsExactly<MathTypedShape<SigmaDocument>, AnswerDefinition> extends true ? unknown : never);

/** 文書の型にある、`type` に `"math"` を取る形。 */
type MathTypedShape<T, Depth extends readonly unknown[] = []> =
  Depth["length"] extends 12 ? never
    : T extends Leaf ? never
    : T extends readonly (infer Item)[] ? MathTypedShape<Item, Depth>
    : | (T extends { type: infer Kind } ? ("math" extends Kind ? T : never) : never)
      | { [Key in keyof T & string]-?: MathTypedShape<NonNullable<T[Key]>, [...Depth, unknown]> }[keyof T & string];

type IsExactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const DRAWN_TEX_FIELDS: ReadonlySet<string> = new Set(
  Object.entries(TEX_FIELD_ROLES).filter(([, role]) => role === "drawn").map(([name]) => name),
);

/** 文書の中の式 1 つ。`id` は mathInline の ID、mathInline の外の式は持ち主の ID。 */
export interface DocumentFormula {
  id: string;
  tex: string;
}

/** 文書のすべての式を、文書の中の順に集める。 */
export function collectDocumentFormulas(document: SigmaDocument): DocumentFormula[] {
  const found: DocumentFormula[] = [];
  visitFormulas(document, "", found);
  return found;
}

function visitFormulas(value: unknown, ownerId: string, found: DocumentFormula[]): void {
  if (Array.isArray(value)) {
    for (const item of value) visitFormulas(item, ownerId, found);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id : ownerId;
  if (record.type === "mathInline" && typeof record.tex === "string") {
    found.push({ id, tex: record.tex });
    return;
  }
  if (record.type === MATH_TYPED_FORMULA.type && typeof record[MATH_TYPED_FORMULA.field] === "string") {
    found.push({ id, tex: record[MATH_TYPED_FORMULA.field] as string });
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    if (typeof child === "string") {
      if (DRAWN_TEX_FIELDS.has(key)) found.push({ id, tex: child });
    } else {
      visitFormulas(child, id, found);
    }
  }
}

/**
 * 文書の式を画面と同じマクロで検査するためのマクロ集合。画面は既定のマクロに文書の前文
 * (`metadata.texPreamble`) を重ねて描くので、検査も前文を含めないと、画面で描ける独自コマンドを拒否する。
 */
export function getDocumentMathMacroSet(document: Pick<SigmaDocument, "metadata">): MathMacroSet {
  return createMathMacroSet(document.metadata.texPreamble);
}

/** `macroSet` は省略させない。省略できると、前文マクロを使う式を検査だけが拒否する取りこぼしが入り込む。 */
export function getTexIssues(tex: string, nodeId: string, macroSet: MathMacroSet): string[] {
  return messagesFor(validateTex(tex, macroSet), nodeId);
}

type TexValidation = ReturnType<typeof validateMathTex>;

// 書き込みのたびに前後の文書の式を全部調べるので、同じ前文で調べた TeX の結果を覚えておく。
// マクロ集合は前文ごとに同じものが返る (createMathMacroSet のキャッシュ)。
const validationCache = new WeakMap<MathMacroSet, Map<string, TexValidation>>();
const MAX_CACHED_TEX_PER_MACRO_SET = 5000;

function validateTex(tex: string, macroSet: MathMacroSet): TexValidation {
  let cache = validationCache.get(macroSet);
  if (!cache) {
    cache = new Map();
    validationCache.set(macroSet, cache);
  }
  const cached = cache.get(tex);
  if (cached) return cached;
  const result = validateMathTex(tex, macroSet);
  if (cache.size >= MAX_CACHED_TEX_PER_MACRO_SET) cache.clear();
  cache.set(tex, result);
  return result;
}

function messagesFor(validation: TexValidation, nodeId: string): string[] {
  return validation.map((issue) => {
    if (issue.code === "unknown-command" && issue.arg) {
      return te("schemaRecovery.validation.unknownTexCommand", { nodeId, command: issue.arg });
    }
    return te("schemaRecovery.validation.texError", { nodeId, code: issue.code });
  });
}

interface UndrawableFormula extends DocumentFormula {
  issues: string[];
}

/** 文書の描けない式。文書の前文マクロを重ねて、画面と同じ判定で調べる。 */
export function findUndrawableFormulas(document: SigmaDocument): UndrawableFormula[] {
  const macroSet = getDocumentMathMacroSet(document);
  return collectDocumentFormulas(document).flatMap((formula) => {
    const validation = validateTex(formula.tex, macroSet);
    return validation.length > 0 ? [{ ...formula, issues: messagesFor(validation, formula.id) }] : [];
  });
}

/** 文書のすべての描けない式の問題。保存済みの教材の検査 (validate_local_document) に使う。 */
export function getUndrawableFormulaIssues(document: SigmaDocument): string[] {
  return findUndrawableFormulas(document).flatMap((formula) => formula.issues);
}

export interface WrittenFormulaReport {
  /** 書き込みを止める問題。書き込みで増えた描けない式。 */
  issues: string[];
  /** 書き込み前からあった描けない式。書き込みは止めず、検査結果に載せて知らせる。 */
  existingTexIssues: string[];
}

/**
 * 書き込みの式の検査。書き込み後の文書の描けない式を TeX ごとに数え、書き込み前より増えた TeX を断る。
 *
 * 数で比べるので、前からある描けない式を残したまま地の文を直す書き込み、同じ式の ID を付け直す書き込み、
 * 前からある式を描ける式に直す書き込みは通る。描けない式を新しく書く書き込みと、前からある描けない式を
 * 写して増やす書き込みは断る。書き込み前の文書は、それぞれの文書の前文マクロで調べる (前文を変えて
 * 前からある式を描けなくする書き込みも、描けない式が増えるので断る)。
 *
 * `before` が複数あるとき (保存済みの文書と、同じ会話の作業中の案) は、TeX ごとに多い方を前からある数とする。
 */
export function getWrittenFormulaIssues(after: SigmaDocument, before: readonly SigmaDocument[]): WrittenFormulaReport {
  const allowedCount = new Map<string, number>();
  const existingKeys = new Set<string>();
  for (const document of before) {
    const counts = new Map<string, number>();
    for (const formula of findUndrawableFormulas(document)) {
      counts.set(formula.tex, (counts.get(formula.tex) ?? 0) + 1);
      existingKeys.add(formulaKey(formula));
    }
    for (const [tex, count] of counts) allowedCount.set(tex, Math.max(allowedCount.get(tex) ?? 0, count));
  }

  const byTex = new Map<string, UndrawableFormula[]>();
  for (const formula of findUndrawableFormulas(after)) {
    byTex.set(formula.tex, [...(byTex.get(formula.tex) ?? []), formula]);
  }
  const issues: string[] = [];
  const existingTexIssues: string[] = [];
  for (const [tex, formulas] of byTex) {
    const excess = formulas.length - (allowedCount.get(tex) ?? 0);
    // 増えた分として断るのは、書き込み前に同じ ID・同じ TeX で無かった式から。足りなければ残りから選ぶ。
    const ordered = [
      ...formulas.filter((formula) => !existingKeys.has(formulaKey(formula))),
      ...formulas.filter((formula) => existingKeys.has(formulaKey(formula))),
    ];
    ordered.forEach((formula, index) => (index < excess ? issues : existingTexIssues).push(...formula.issues));
  }
  return { issues, existingTexIssues };
}

function formulaKey(formula: DocumentFormula): string {
  return `${formula.id}\u0000${formula.tex}`;
}
