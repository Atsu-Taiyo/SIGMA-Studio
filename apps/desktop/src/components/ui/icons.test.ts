import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as lucide from "lucide-react";
import ts from "typescript-compiler-api";
import { describe, expect, it } from "vitest";
import { AI_ACTION_PRESET_ICONS } from "@/features/ai-edit/view/ai-chat-presets";
import { ja } from "@/lib/i18n/dictionaries/ja";
import { ICONS, type IconName } from "./icons";

const SRC = fileURLToPath(new URL("../../", import.meta.url));
const FILES = (readdirSync(SRC, { recursive: true }) as string[]).filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"));
/** 言葉から絵を確かめる操作。ほかの行の言葉 (「閉じる」「追加」「表示」など) は広く、「フォルダを閉じる」のような別の操作にも当たる。 */
const NAMED = ["copy", "duplicate", "edit", "rename", "moveTo", "retry", "problem", "graph", "table", "zoomOut", "zoomIn", "aiSettings", "stop"] as const satisfies readonly IconName[];

/** 状態の印。終わった間に代わって出る絵と、待つ間その場で回る絵は、操作の絵として見ない。 */
const isState = (picture: unknown, tag: ts.JsxSelfClosingElement) =>
  picture === lucide.Check || picture === lucide.Loader2 || /\bclassName=[^>]*spin/.test(tag.getText());

const flat = (node: object, prefix = ""): [string, string][] => Object.entries(node).flatMap(([key, value]) =>
  typeof value === "string" ? [[prefix + key, value] as [string, string]] : value && typeof value === "object" ? flat(value, `${prefix}${key}.`) : []);
const DICTIONARY = new Map(Object.entries(ja).map(([namespace, words]) => [namespace, new Map(flat(words))]));

/** 「コピー」と「返答をコピー」は同じ操作。「画像としてコピー」のように「を」の無いものは、別の言葉として見ない。 */
const same = (word: string) => (said: string) => said === word || said.endsWith(word.includes("を") ? word : `を${word}`);
const OPERATIONS: { name: IconName; is: (said: string) => boolean }[] = [
  ...NAMED.map((name) => ({ name, is: same(DICTIONARY.get(ICONS[name].word[0])!.get(ICONS[name].word[1])!) })),
  // 「余白を1px増やす」のように、間に量が入る。
  { name: "less", is: (said) => said.endsWith("減らす") },
  { name: "plus", is: (said) => said.endsWith("増やす") },
];

/** 線だけの四角と、塗った四角は、違う絵。 */
type Drawing = { picture: unknown; filled: boolean };
const drawing = (name: IconName): Drawing => ({ picture: ICONS[name].picture, filled: "filled" in ICONS[name] });

/** 1つのファイルが描く絵と、その絵を包むボタンや項目の言葉。 */
function drawnIn(file: string): (Drawing & { at: string; words: string[] })[] {
  const text = readFileSync(SRC + file, "utf8");
  if (!/"lucide-react"|\/Icon"/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const pictures = new Map<string, unknown>(), translators = new Map<string, string[]>();
  let shared: string | undefined;
  const each = (node: ts.Node, visit: (node: ts.Node) => void) => { visit(node); ts.forEachChild(node, (child) => each(child, visit)); };

  each(source, (node) => {
    if (ts.isImportSpecifier(node)) {
      const from = (node.parent.parent.parent.moduleSpecifier as ts.StringLiteral).text, name = (node.propertyName ?? node.name).text;
      if (from === "lucide-react") pictures.set(node.name.text, lucide[name as keyof typeof lucide]);
      else if (/\/Icon$/.test(from) && name === "Icon") shared = node.name.text;
    }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === "useT") {
      translators.set(node.name.getText(), [...translators.get(node.name.getText()) ?? [], ...strings(node.initializer.arguments[0])]);
    }
  });

  /** `t("…")` が言う言葉。三項演算子は両方を見る。どの辞書か分からない `t` は、全部の辞書から引く。 */
  function said(node: ts.Node | undefined): string[] {
    if (!node) return [];
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return said(node.expression);
    if (ts.isConditionalExpression(node)) return [...said(node.whenTrue), ...said(node.whenFalse)];
    if (ts.isJsxElement(node) && /^[a-z]/.test(node.openingElement.tagName.getText())) return node.children.flatMap(said);
    if (!ts.isCallExpression(node)) return [];
    const from = translators.get(node.expression.getText()) ?? [...DICTIONARY.keys()];
    return strings(node.arguments[0]).flatMap((key) => from.flatMap((namespace) => DICTIONARY.get(namespace)?.get(key)?.replace(/…$/, "") ?? []));
  }

  /** 絵を包むいちばん近い言葉。ボタンや項目の外までは見ない。 */
  function around(icon: ts.Node): string[] {
    for (let node = icon.parent, tags = 0; node && tags < 2; node = node.parent) {
      if (ts.isObjectLiteralExpression(node)) return node.properties.flatMap((field) => ts.isPropertyAssignment(field) && field.name.getText() === "label" ? said(field.initializer) : []);
      if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) continue;
      const tag = ts.isJsxElement(node) ? node.openingElement : node;
      const words = [
        ...tag.attributes.properties.flatMap((field) => ts.isJsxAttribute(field) && /^(label|aria-label|title)$/.test(field.name.getText()) ? said(field.initializer) : []),
        ...(ts.isJsxElement(node) ? node.children.flatMap(said) : []),
      ];
      if (words.length) return words;
      tags += 1;
    }
    return [];
  }

  const drawn: ReturnType<typeof drawnIn> = [];
  each(source, (node) => {
    if (!ts.isJsxSelfClosingElement(node)) return;
    const tag = node.tagName.getText(), name = node.attributes.properties.find((field) => ts.isJsxAttribute(field) && field.name.getText() === "name");
    const found = tag === shared ? strings((name as ts.JsxAttribute | undefined)?.initializer).map((row) => drawing(row as IconName))
      : pictures.has(tag) ? [{ picture: pictures.get(tag), filled: /\bfill="currentColor"/.test(node.getText()) }] : [];
    const at = `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    for (const one of found) if (!isState(one.picture, node)) drawn.push({ ...one, at, words: around(node) });
  });
  return drawn;
}

/** 文字列。三項演算子は両方の枝を見る。 */
function strings(node: ts.Node | undefined): string[] {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return strings(node.expression);
  return ts.isConditionalExpression(node) ? [...strings(node.whenTrue), ...strings(node.whenFalse)] : [];
}

describe("操作のアイコン", () => {
  const places = FILES.flatMap(drawnIn).flatMap((place) => {
    const names = OPERATIONS.filter(({ is }) => place.words.some(is)).map(({ name }) => name);
    return names.length ? [{ ...place, names }] : [];
  });

  it("同じ言葉の操作は、どの画面でも同じ絵になる", () => {
    const other = places.filter(({ picture, filled, names }) => !names.map(drawing).some((right) => right.picture === picture && right.filled === filled));
    expect(other.map(({ at, words, names }) => `${at} 「${[...new Set(words)].join("・")}」は <Icon name="${names[0]}" /> で出す`)).toEqual([]);
  });

  it("AI へのおすすめは、挿入のメニューと同じ絵になる", () => {
    expect(AI_ACTION_PRESET_ICONS).toMatchObject({ createProblem: ICONS.problem.picture, table: ICONS.table.picture, graph: ICONS.graph.picture });
  });

  it("確かめる操作は、どれも画面のどこかで見つかっている", () => {
    const seen = new Set(places.flatMap(({ names }) => names));
    expect(OPERATIONS.map(({ name }) => name).filter((name) => !seen.has(name))).toEqual([]);
  });
});
