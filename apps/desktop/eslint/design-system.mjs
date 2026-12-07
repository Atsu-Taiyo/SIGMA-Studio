/**
 * Sigma Studio のデザインの決まり (リポジトリ直下の DESIGN.md) を機械的に守る ESLint ルール。
 *
 * - CSS (`@eslint/css`) と JSX の `style={{…}}` の両方で、色・余白・角丸・文字の大きさ・影・重なり順の
 *   直書きを止める。値はトークン (`var(--…)`) か、DESIGN.md の段階から選ぶ。
 * - JSX では、共通部品 (`components/ui/`) が受け持つUI (ダイアログ、メニュー、ボタン、検索欄、選択欄)
 *   を画面ごとに組み直していないかを見る。
 *
 * すでにある違反は `eslint-suppressions.json` (ESLint の bulk suppressions) に記録してあり、
 * 新しく増えたものだけが落ちる。直したら `pnpm design:prune` で記録を減らす。
 * 1か所だけ決まりの外の値が要るときは、理由を添えて
 * `eslint-disable-next-line design-system/<rule> -- 理由` と書く (`explained-exception` が理由を求める)。
 */

import { ident, parse as parseCss, toPlainObject, tokenize, tokenNames } from "@eslint/css-tree";
import { ConfigCommentParser } from "@eslint/plugin-kit";

const DESIGN_DOC = "DESIGN.md";

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** CSS の色名 (CSS Color Module Level 4 の named colors)。`transparent` と `currentColor` は含めない。 */
const NAMED_COLORS = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown " +
    "burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
    "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid " +
    "darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
    "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro " +
    "ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow " +
    "lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
    "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine " +
    "mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise " +
    "mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab " +
    "orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru " +
    "pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan " +
    "teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
  ).split(" "),
);

const COLOR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color"]);

/** 色を取るプロパティ。色名 (`white` など) はこれらの値の中でだけ色として扱う (アニメーション名などと取り違えない)。 */
const COLOR_PROPERTY = /color|background|border|outline|fill|stroke|shadow|caret|accent|column-rule|text-decoration|scrollbar|filter/;

/** マスクの色は不透明度だけを表し、画面に色として出ない (Overflow Fade の `mask-image` など)。 */
const MASK_PROPERTY = /^mask/;

const SPACING_PROPERTY = /^(margin|padding)(-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?$|^(gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)$/;
const RADIUS_PROPERTY = /^border(-(top|bottom)-(left|right)|-(start|end)-(start|end))?-radius$/;

/** 余白で直書きしてよい長さ。1px は境界線、2px はアイコンや文字の光学補正 (DESIGN.md > Layout > Spacing Scale)。 */
const SPACING_HAIRLINE_PX = 2;
/** レイアウトに相対的な単位。固定の値ではないので余白のトークンの対象にしない。 */
const LAYOUT_RELATIVE_UNITS = new Set(["%", "fr", "vw", "vh", "vmin", "vmax", "dvh", "svh", "lvh", "dvw", "svw", "lvw", "cqw", "cqh", "cqi", "cqb"]);

/** DESIGN.md > Typography の段階 (UIの文字) と、その文書に名前の出てくる見出しの大きさ。 */
const DEFAULT_FONT_SIZE_SCALE = [10, 11, 12, 13, 14, 16, 18, 20, 22];
/** 部品の中の重なり (兄弟どうしの前後) は直書きでよい。それより上の層は `--z-*` を使う。 */
const DEFAULT_MAX_LOCAL_Z_INDEX = 10;

const CSS_WIDE_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);

// ---------------------------------------------------------------------------
// CSS value helpers (csstree plain nodes)
// ---------------------------------------------------------------------------

/** CSS のエスケープを解いた名前 (`col\or` → `color`、`\72 ed` → `red`)。ブラウザはエスケープを解いてから読む。 */
function decodeName(name) {
  try {
    return ident.decode(name ?? "");
  } catch {
    return name ?? "";
  }
}

/** 識別子・関数・at-rule・メディア特性の名前を、比べる形 (エスケープを解いた小文字) にする。 */
function nameOf(node) {
  return decodeName(node.name).toLowerCase();
}

/** プロパティ名を比べる形にする。エスケープを解いて小文字にし、ベンダー接頭辞 (`-webkit-` など) を外す。 */
function normalizeProperty(name) {
  const decoded = decodeName(name);
  if (decoded.startsWith("--")) return decoded;
  return decoded.toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, "");
}

function isVarFunction(node) {
  return node.type === "Function" && nameOf(node) === "var";
}

/** 値の文字列を csstree の木にする。var() の代替値とカスタムプロパティの値も値として読む。読めない値は字句の並びにする。 */
function parseValueText(text, property) {
  try {
    return toPlainObject(parseCss(text, { context: "value", property, parseCustomProperty: true, positions: false }));
  } catch {
    return tokenValue(text);
  }
}

const NUMBER_PREFIX = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?/i;

/** 木にできない値を、字句ごとの平らな並びにする。関数の中身も同じ並びに出るので、検査は厳しい側に倒れる。 */
function tokenValue(text) {
  const children = [];
  tokenize(text, (type, start, end) => {
    const token = text.slice(start, end);
    switch (tokenNames[type]) {
      case "hash-token":
        children.push({ type: "Hash", value: token.slice(1) });
        break;
      case "function-token":
        children.push({ type: "Function", name: token.slice(0, -1), children: [] });
        break;
      case "ident-token":
        children.push({ type: "Identifier", name: token });
        break;
      case "dimension-token": {
        const [amount] = NUMBER_PREFIX.exec(token);
        children.push({ type: "Dimension", value: amount, unit: token.slice(amount.length) });
        break;
      }
      case "percentage-token":
        children.push({ type: "Percentage", value: token.slice(0, -1) });
        break;
      case "number-token":
        children.push({ type: "Number", value: token });
        break;
      case "comma-token":
        children.push({ type: "Operator", value: "," });
        break;
      default:
        break;
    }
  });
  return { type: "Value", children };
}

/**
 * 値の木を前順にたどる。url() と文字列の中は値ではないので入らない。
 * var() の中にも入らない。代替値は varFallbacks が別の値として取り出し、同じ検査にかける。
 */
function walkValue(node, visit) {
  if (!node || node.type === "Url" || node.type === "String") return;
  if (node.type === "Raw") {
    walkValue(tokenValue(node.value), visit);
    return;
  }
  if (visit(node) === false || isVarFunction(node)) return;
  for (const child of node.children ?? []) walkValue(child, visit);
}

/** 値の中にある var() の代替値 (`var(--x, 13px)` の `13px`。入れ子の var() の代替値も) を、それぞれ値の木として返す。 */
function varFallbacks(node, found = []) {
  if (!node || node.type === "Url" || node.type === "String") return found;
  if (node.type === "Raw") return varFallbacks(tokenValue(node.value), found);
  if (isVarFunction(node)) {
    const comma = node.children.findIndex((child) => child.type === "Operator" && child.value === ",");
    const rest = comma === -1 ? [] : node.children.slice(comma + 1);
    const fallback = rest.length === 1 && rest[0].type === "Value" ? rest[0] : { type: "Value", children: rest };
    if (fallback.children.length > 0) found.push(fallback);
  }
  for (const child of node.children ?? []) varFallbacks(child, found);
  return found;
}

/** 宣言の値が `inherit` などの CSS 全体のキーワードだけか。 */
function isWideKeyword(value) {
  const children = value?.children ?? [];
  return children.length === 1 && children[0].type === "Identifier" && CSS_WIDE_KEYWORDS.has(nameOf(children[0]));
}

function rawText(sourceCode, node) {
  return sourceCode.text.slice(node.loc.start.offset, node.loc.end.offset);
}

/** 宣言の値の木。@eslint/css の木は var() の代替値とカスタムプロパティの値を Raw のまま残すので、原文から読み直す。 */
function declarationValue(sourceCode, node) {
  if (!node.value?.loc) return node.value;
  return parseValueText(rawText(sourceCode, node.value), node.property);
}

/** 宣言を囲む規則 (Rule) と at-rule をたどる。 */
function enclosingNodes(sourceCode, node) {
  const nodes = [];
  for (let current = sourceCode.getParent(node); current; current = sourceCode.getParent(current)) {
    nodes.push(current);
  }
  return nodes;
}

/** 宣言が、強制カラーモードのときだけ当たる @media の中にあるか。 */
function isInsideForcedColors(sourceCode, node) {
  return enclosingNodes(sourceCode, node).some((parent) => parent.type === "Atrule" && nameOf(parent) === "media" && mediaRequiresForcedColors(parent.prelude));
}

/**
 * @media の条件を読み、どのメディアクエリも forced-colors: active (か `(forced-colors)`) を満たすときだけ成り立つかを返す。
 * 原文の文字では判断しない。コメントは木に残らず、`not`・`or` の外側にある条件や `forced-colors: none` は例外にしない。
 */
function mediaRequiresForcedColors(prelude) {
  const list = prelude?.children?.find((child) => child.type === "MediaQueryList");
  if (!list || list.children.length === 0) return false;
  return list.children.every(
    (query) => query.type === "MediaQuery" && (query.modifier ?? "").toLowerCase() !== "not" && conditionRequiresForcedColors(query.condition),
  );
}

function conditionRequiresForcedColors(condition) {
  if (condition?.type !== "Condition") return false;
  const keywords = condition.children.filter((child) => child.type === "Identifier").map(nameOf);
  const terms = condition.children.filter((child) => child.type !== "Identifier");
  if (keywords.includes("not")) return false;
  if (keywords.includes("or")) return terms.every(termRequiresForcedColors);
  return terms.some(termRequiresForcedColors);
}

function termRequiresForcedColors(term) {
  if (term.type === "Condition") return conditionRequiresForcedColors(term);
  if (term.type !== "Feature" || nameOf(term) !== "forced-colors") return false;
  return term.value === null || (term.value.type === "Identifier" && nameOf(term.value) === "active");
}

/** 宣言が、ほかの規則の中に入っていない `:root { … }` にあるか。セレクタは木で比べる。 */
function isRootTokenDefinition(sourceCode, node) {
  const rules = enclosingNodes(sourceCode, node).filter((parent) => parent.type === "Rule");
  if (rules.length !== 1 || rules[0].prelude?.type !== "SelectorList") return false;
  const selectors = rules[0].prelude.children;
  const parts = selectors.length === 1 ? (selectors[0].children ?? []) : [];
  return parts.length === 1 && parts[0].type === "PseudoClassSelector" && nameOf(parts[0]) === "root";
}

function valueHasColor(property, value) {
  // 色名 (`white` など) は色を取るプロパティとカスタムプロパティでだけ色として扱う (アニメーション名などと取り違えない)。
  const allowNamed = property.startsWith("--") || COLOR_PROPERTY.test(property);
  let found = false;
  walkValue(value, (node) => {
    if (found) return false;
    if (node.type === "Hash") found = true;
    else if (node.type === "Function" && COLOR_FUNCTIONS.has(nameOf(node))) found = true;
    else if (allowNamed && node.type === "Identifier" && NAMED_COLORS.has(nameOf(node))) found = true;
    return !found;
  });
  return found;
}

function unitOf(node) {
  return decodeName(node.unit).toLowerCase();
}

// ---------------------------------------------------------------------------
// Inline style helpers (JSX `style={{…}}`)
// ---------------------------------------------------------------------------

/** 型の注釈 (`as const`・`satisfies`・`!`) と括弧を外した式。値はそのまま変わらない。 */
function unwrapExpression(node) {
  let current = node;
  while (current && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(current.type)) {
    current = current.expression;
  }
  return current;
}

function* inlineStyleEntries(attribute) {
  if (attribute.name?.name !== "style") return;
  const expression = attribute.value?.type === "JSXExpressionContainer" ? unwrapExpression(attribute.value.expression) : undefined;
  if (expression?.type !== "ObjectExpression") return;
  for (const property of expression.properties) {
    if (property.type !== "Property") continue;
    const key = !property.computed && property.key.type === "Identifier" ? property.key.name : staticValue(property.key);
    if (typeof key !== "string" || !key) continue;
    const literal = staticValue(property.value);
    if (literal === undefined) continue;
    yield { key, value: literal, node: property };
  }
}

function staticValue(node) {
  const value = unwrapExpression(node);
  if (value.type === "Literal" && (typeof value.value === "string" || typeof value.value === "number")) return value.value;
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) return value.quasis[0].value.cooked;
  if (value.type === "UnaryExpression" && value.operator === "-") {
    const argument = unwrapExpression(value.argument);
    if (argument.type === "Literal" && typeof argument.value === "number") return -argument.value;
  }
  return undefined;
}

/** camelCase の style キーを CSS のプロパティ名へ (`borderTopLeftRadius` → `border-top-left-radius`)。 */
function cssPropertyName(key) {
  return key.startsWith("--") ? key : key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** 数値に単位を付けない style のプロパティ (React の unitless のうち、ここで見るもの)。 */
const UNITLESS_INLINE_PROPERTIES = new Set(["z-index"]);

/** style の値を CSS の値の文字列にする。数値には React と同じく px を付ける (0・カスタムプロパティ・単位の無いプロパティには付けない)。 */
function inlineValueText(property, value) {
  if (typeof value === "string") return value;
  if (value === 0 || property.startsWith("--") || UNITLESS_INLINE_PROPERTIES.has(property)) return String(value);
  return `${value}px`;
}

// ---------------------------------------------------------------------------
// Rule factory for value rules shared by CSS and inline styles
// ---------------------------------------------------------------------------

/**
 * 値の規則。CSS の宣言と JSX の `style={{…}}` を同じ木にして、同じ `check` にかける。
 * 値そのものに加えて、var() の代替値 (入れ子も) も1つずつ `check` にかける。トークンが無いときに出る値も直書きの値だから。
 */
function valueRule({ description, message, schema = [], defaultOptions, appliesTo, skipDeclaration, check }) {
  return {
    meta: {
      type: "suggestion",
      languages: ["js/js", "css/css"],
      docs: { description, url: DESIGN_DOC },
      schema,
      ...(defaultOptions ? { defaultOptions } : {}),
      messages: { value: message },
    },
    create(context) {
      const options = context.options[0] ?? defaultOptions?.[0] ?? {};
      const { sourceCode } = context;
      const fails = (property, value) => [value, ...varFallbacks(value)].some((part) => check(property, part, options));
      return {
        Declaration(node) {
          const property = normalizeProperty(node.property);
          if (!appliesTo(property) || skipDeclaration?.(node, { property, sourceCode, options })) return;
          const value = declarationValue(sourceCode, node);
          if (value && fails(property, value)) context.report({ node, messageId: "value" });
        },
        JSXAttribute(node) {
          for (const entry of inlineStyleEntries(node)) {
            const property = normalizeProperty(cssPropertyName(entry.key));
            if (!appliesTo(property)) continue;
            if (fails(property, parseValueText(inlineValueText(property, entry.value), property))) context.report({ node: entry.node, messageId: "value" });
          }
        },
      };
    },
  };
}

const colorToken = valueRule({
  description: "色はトークン (var(--…)) を使い、16進・rgb()・色名を直書きしない",
  message:
    "色を直書きしない。controls.css / palette.css のトークン (var(--text-primary) など) を使う。合う色が無ければトークンを足す (DESIGN.md > Colors)",
  schema: [
    {
      type: "object",
      properties: { allowRootTokens: { type: "boolean" } },
      additionalProperties: false,
    },
  ],
  defaultOptions: [{ allowRootTokens: false }],
  appliesTo: (property) => !MASK_PROPERTY.test(property),
  skipDeclaration(node, { property, sourceCode, options }) {
    if (property.startsWith("--")) return options.allowRootTokens && isRootTokenDefinition(sourceCode, node);
    return isInsideForcedColors(sourceCode, node);
  },
  check: valueHasColor,
});

const spacingToken = valueRule({
  description: "margin・padding・gap は --space-* を使う",
  message:
    "余白を直書きしない。var(--space-xs|sm|md|lg|xl|2xl…) か layout の Stack / Inline / Inset を使う。1px・2px の補正だけは直書きでよい (DESIGN.md > Layout > Spacing Scale)",
  appliesTo: (property) => SPACING_PROPERTY.test(property),
  check(property, value) {
    let found = false;
    walkValue(value, (child) => {
      if (found) return false;
      if (child.type !== "Dimension") return true;
      const unit = unitOf(child);
      if (LAYOUT_RELATIVE_UNITS.has(unit)) return true;
      found = unit === "px" ? Math.abs(Number(child.value)) > SPACING_HAIRLINE_PX : Number(child.value) !== 0;
      return !found;
    });
    return found;
  },
});

/** `calc(<var()> ± <小さなずれ>)`・`calc(<var()> ± <var()>)`・`calc(<小さなずれ> + <var()>)` の形か。トークンから求めた値の、決まった小さなずれだけを許すのに使う。 */
function isTokenAdjustment(node, isSmall) {
  if (node.type !== "Function" || nameOf(node) !== "calc") return false;
  const terms = (node.children ?? []).filter((child) => child.type !== "WhiteSpace");
  if (terms.length !== 3) return false;
  const [left, operator, right] = terms;
  const sign = operator.type === "Operator" ? operator.value.trim() : "";
  if (sign !== "+" && sign !== "-") return false;
  if (isVarFunction(left)) return isVarFunction(right) || isSmall(right);
  return sign === "+" && isSmall(left) && isVarFunction(right);
}

/** 余白でも直書きしてよい 2px までの長さ (DESIGN.md > Layout > Spacing Scale)。 */
function isHairlineLength(node) {
  if (node.type === "Number") return Number(node.value) === 0;
  return node.type === "Dimension" && unitOf(node) === "px" && Math.abs(Number(node.value)) <= SPACING_HAIRLINE_PX;
}

const radiusToken = valueRule({
  description: "角丸は --radius-* を使う",
  message:
    "角丸を直書きしない。var(--radius-control|panel|dialog|round) か、ツールボタンなど小さな面の var(--radius-tool|tool-sm|inner) を使う (DESIGN.md > Shapes)",
  appliesTo: (property) => RADIUS_PROPERTY.test(property),
  check(property, value) {
    let found = false;
    walkValue(value, (child) => {
      if (found) return false;
      // 入れ子の角丸を外側に合わせる calc(var(--radius-control) - 2px) と calc(var(--radius-control) - var(--space-xs)) の形だけ許す。
      if (isTokenAdjustment(child, isHairlineLength)) return false;
      // 関数の中の数も同じように見る。0 以外の数 (calc の中の倍率) はトークンを別の大きさに変えるので止める。
      if (["Dimension", "Percentage", "Number"].includes(child.type) && Number(child.value) !== 0) found = true;
      return !found;
    });
    return found;
  },
});

/** font の一括指定で、文字の大きさになりうるキーワードと関数。 */
const FONT_SIZE_KEYWORDS = new Set(["xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "xxx-large", "smaller", "larger", "math"]);
const MATH_FUNCTIONS = new Set(["calc", "min", "max", "clamp"]);
const ANGLE_UNITS = new Set(["deg", "grad", "rad", "turn"]);

/**
 * font の一括指定 (`[style・weight など] <size>[/<line-height>] <family>`) から文字の大きさの部分を取り出す。
 * `/` があればその前が大きさ (後ろは行の高さ)。無ければ最初に出る長さ・割合・大きさのキーワード・計算の関数が大きさ
 * (`oblique 10deg` の角度は除く)。`var()` しか無いときやシステムフォントのキーワードだけのときは取り出せない。
 */
function fontShorthandSize(value) {
  const children = (value.children ?? []).filter((child) => child.type !== "WhiteSpace");
  const slash = children.findIndex((child) => child.type === "Operator" && child.value.trim() === "/");
  if (slash > 0) return children[slash - 1];
  return children.find(
    (child) =>
      (child.type === "Dimension" && !ANGLE_UNITS.has(unitOf(child))) ||
      child.type === "Percentage" ||
      (child.type === "Identifier" && FONT_SIZE_KEYWORDS.has(nameOf(child))) ||
      (child.type === "Function" && MATH_FUNCTIONS.has(nameOf(child))),
  );
}

/** 文字の大きさの値が段階の中か (トークン、CSS 全体のキーワード、親と同じ 1em・100% も可)。 */
function isScaledFontSize(value, scale) {
  const children = value.children ?? [];
  if (children.length !== 1) return false;
  const [only] = children;
  if (isVarFunction(only) || isWideKeyword(value)) return true;
  if (only.type === "Dimension" && unitOf(only) === "em" && Number(only.value) === 1) return true;
  if (only.type === "Percentage" && Number(only.value) === 100) return true;
  return only.type === "Dimension" && unitOf(only) === "px" && scale.includes(Number(only.value));
}

const fontSizeScale = valueRule({
  description: "文字の大きさは DESIGN.md の段階から選ぶ",
  message:
    "文字の大きさは DESIGN.md > Typography の段階 (10・11・12・13・14px、見出しの 16・18・20・22px) から選ぶ。em・rem・pt や中間の値 (11.5px など) は使わない",
  schema: [
    {
      type: "object",
      properties: { scale: { type: "array", items: { type: "number" } } },
      additionalProperties: false,
    },
  ],
  defaultOptions: [{ scale: DEFAULT_FONT_SIZE_SCALE }],
  // font の一括指定 (`font: 15px system-ui`) の中の文字の大きさも同じ段階で見る。
  appliesTo: (property) => property === "font-size" || property === "font",
  check(property, value, options) {
    if (property !== "font") return !isScaledFontSize(value, options.scale);
    const size = fontShorthandSize(value);
    return size !== undefined && !isScaledFontSize({ type: "Value", children: [size] }, options.scale);
  },
});

const shadowToken = valueRule({
  description: "影は --shadow-* を使う",
  message:
    "影を直書きしない。浮かぶ面は var(--shadow-floating)、入力欄のフォーカスの輪は var(--shadow-focus-ring) を使う。カードやタイルには影を付けない (DESIGN.md > Elevation & Depth)",
  appliesTo: (property) => property === "box-shadow",
  check(property, value) {
    const children = value.children ?? [];
    if (isWideKeyword(value)) return false;
    if (children.length === 1 && children[0].type === "Identifier" && nameOf(children[0]) === "none") return false;
    return !children.every(
      (child) =>
        (child.type === "Operator" && child.value === ",") ||
        (isVarFunction(child) && child.children?.[0]?.type === "Identifier" && decodeName(child.children[0].name).startsWith("--shadow-")),
    );
  },
});

const zIndexToken = valueRule({
  description: "重なり順の層は --z-* を使う",
  message:
    "大きな z-index を直書きしない。ダイアログ・入れ子のダイアログ・Tooltip の層は var(--z-modal|modal-nested|tooltip) を使う。部品の中の前後 (0〜10) だけは直書きでよい (DESIGN.md > Elevation & Depth)",
  schema: [
    {
      type: "object",
      properties: { maxLocal: { type: "integer" } },
      additionalProperties: false,
    },
  ],
  defaultOptions: [{ maxLocal: DEFAULT_MAX_LOCAL_Z_INDEX }],
  appliesTo: (property) => property === "z-index",
  check(property, value, options) {
    const isLocalStep = (node) => node.type === "Number" && Number.isInteger(Number(node.value)) && Math.abs(Number(node.value)) <= options.maxLocal;
    let found = false;
    walkValue(value, (child) => {
      if (found) return false;
      // 層のすぐ上下に置く calc(var(--z-modal) + 1) の形 (ずらすのは部品の中の前後と同じ 0〜10) だけ許す。
      if (isTokenAdjustment(child, isLocalStep)) return false;
      if (child.type === "Number") found = Number(child.value) > options.maxLocal || Number(child.value) < -1;
      // 層を掛けたり割ったりすると、トークンに無い層ができる。
      if (child.type === "Operator" && ["*", "/"].includes(child.value.trim())) found = true;
      return !found;
    });
    return found;
  },
});

// ---------------------------------------------------------------------------
// Shared component rules (JSX)
// ---------------------------------------------------------------------------

function jsxName(node) {
  if (node.type === "JSXIdentifier") return node.name;
  if (node.type === "JSXMemberExpression") return `${jsxName(node.object)}.${jsxName(node.property)}`;
  return undefined;
}

function attribute(opening, name) {
  return opening.attributes.find((item) => item.type === "JSXAttribute" && item.name.name === name);
}

/** 属性の静的な文字列値。`{"x"}` と `{`x`}` も読む。 */
function attributeString(item) {
  if (!item) return undefined;
  if (item.value === null) return true;
  if (item.value.type === "Literal") return item.value.value;
  if (item.value.type === "JSXExpressionContainer") {
    const value = staticValue(item.value.expression);
    if (value !== undefined) return value;
    if (item.value.expression.type === "Literal") return item.value.expression.value;
  }
  return undefined;
}

/** 空白で区切った語を小文字で並べた属性の値 (`role` のように、大文字小文字を区別せず複数の語を取る属性)。 */
function attributeTokens(item) {
  const value = attributeString(item);
  return typeof value === "string" ? value.trim().toLowerCase().split(/\s+/) : [];
}

/** 大文字小文字を区別しない列挙の属性 (`<input type>`) の値。 */
function attributeKeyword(item) {
  const value = attributeString(item);
  return typeof value === "string" ? value.toLowerCase() : value;
}

/** className の式に現れる文字列片 (三項演算子や clsx の引数も含む)。違反を探すときに使う。 */
function classNameFragments(item) {
  if (!item?.value) return [];
  const fragments = [];
  const visit = (current) => {
    const node = unwrapExpression(current);
    if (!node) return;
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string") fragments.push(node.value);
        break;
      case "TemplateLiteral":
        for (const quasi of node.quasis) fragments.push(quasi.value.cooked ?? "");
        for (const expression of node.expressions) visit(expression);
        break;
      case "JSXExpressionContainer":
        visit(node.expression);
        break;
      case "ConditionalExpression":
        visit(node.consequent);
        visit(node.alternate);
        break;
      case "LogicalExpression":
        visit(node.left);
        visit(node.right);
        break;
      case "CallExpression":
        for (const argument of node.arguments) visit(argument);
        break;
      case "ArrayExpression":
        for (const element of node.elements) visit(element);
        break;
      case "BinaryExpression":
        visit(node.left);
        visit(node.right);
        break;
      default:
        break;
    }
  };
  visit(item.value);
  return fragments;
}

function hasClass(item, className) {
  return classNameFragments(item).some((fragment) => fragment.split(/\s+/).includes(className));
}

/**
 * className に必ず付くクラス。条件の枝 (`a && "x"`・片方の枝だけの三項演算子) や、式と文字がつながる片は数えない。
 * 例外 (付いていれば検査しない) の判断に使う。
 */
function guaranteedClasses(current) {
  const node = unwrapExpression(current);
  const words = (text) => new Set(text.split(/\s+/).filter((word) => word && !word.includes("\u0000")));
  switch (node?.type) {
    case "Literal":
      return typeof node.value === "string" ? words(node.value) : new Set();
    case "TemplateLiteral":
      // 式の前後にくっついた片 (`icon-${x}`) は別のクラス名になるので、区切りの文字を挟んで語から外す。
      return words(node.quasis.map((quasi) => quasi.value.cooked ?? "").join("\u0000"));
    case "JSXExpressionContainer":
      return guaranteedClasses(node.expression);
    case "ConditionalExpression": {
      const alternate = guaranteedClasses(node.alternate);
      return new Set([...guaranteedClasses(node.consequent)].filter((word) => alternate.has(word)));
    }
    case "CallExpression":
      return new Set(node.arguments.flatMap((argument) => [...guaranteedClasses(argument)]));
    case "ArrayExpression":
      return new Set(node.elements.flatMap((element) => [...guaranteedClasses(element)]));
    default:
      return new Set();
  }
}

function componentRule({ description, message, create }) {
  return {
    meta: {
      type: "suggestion",
      languages: ["js/js"],
      docs: { description, url: DESIGN_DOC },
      schema: [],
      messages: { component: message },
    },
    create,
  };
}

const OS_PICKER_INPUT_TYPES = new Set(["color", "date", "time", "datetime-local", "month", "week"]);

const noOsPicker = componentRule({
  description: "OSが描く選択欄・カラーパネル・日付ピッカーを使わない",
  message:
    "OSが描く選択UIは使わない。選択欄は @/components/ui/Select、色は ColorPalette、日付や時刻はアプリ内のUIで選ばせる (DESIGN.md > Selects And Pickers)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = jsxName(node.name);
        if (name === "select") context.report({ node, messageId: "component" });
        if (name === "input" && OS_PICKER_INPUT_TYPES.has(attributeKeyword(attribute(node, "type")))) {
          context.report({ node, messageId: "component" });
        }
      },
    };
  },
});

const useModalFrame = componentRule({
  description: "背面を隔離するダイアログは ModalFrame で組む",
  message:
    "ダイアログを自前で組まない。@/components/ui/Modal の ModalFrame・ModalHeader・ModalBody を使う。背面の隔離・Esc・焦点の循環と戻しは ModalFrame が持つ (DESIGN.md > Dialogs)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = jsxName(node.name);
        const modal = attributeString(attribute(node, "aria-modal"));
        if (name === "dialog" || attributeTokens(attribute(node, "role")).includes("alertdialog") || (attribute(node, "aria-modal") && modal !== "false" && modal !== false)) {
          context.report({ node, messageId: "component" });
        }
      },
    };
  },
});

const useMenu = componentRule({
  description: "メニューは Menu で組む",
  message:
    "メニューを自前で組まない。@/components/ui/Menu を使う。矢印キー・文字での移動・サブメニュー・Esc で閉じて焦点を戻す動きは Menu が持つ (DESIGN.md > Menus And Popovers)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (attributeTokens(attribute(node, "role")).includes("menu")) context.report({ node, messageId: "component" });
      },
    };
  },
});

const useButton = componentRule({
  description: "旧来の .button クラスではなく Button を使う",
  message:
    "旧来の .button クラスで文字のボタンを作らない。@/components/ui/Button の Button を tone (primary / secondary / ghost / danger / danger-solid) と size で使う (DESIGN.md > Buttons)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (hasClass(attribute(node, "className"), "button")) context.report({ node, messageId: "component" });
      },
    };
  },
});

/** ツールバーのツールボタン (34px 四方・角丸 7px) は IconButton と形が違う別の部品 (DESIGN.md > Buttons)。 */
const TOOL_BUTTON_CLASSES = ["icon-button"];

const useIconButton = componentRule({
  description: "アイコンだけのボタンは IconButton を使う",
  message:
    "アイコンだけのボタンを素の <button> で作らない。@/components/ui/Button の IconButton に label を渡して使う。ツールバーのツールボタンは .icon-button クラスを付ける (DESIGN.md > Buttons)",
  create(context) {
    const iconNames = new Set();
    return {
      ImportDeclaration(node) {
        if (typeof node.source.value !== "string" || !/^lucide-react(\/|$)/.test(node.source.value)) return;
        for (const specifier of node.specifiers) iconNames.add(specifier.local.name);
      },
      JSXElement(node) {
        if (jsxName(node.openingElement.name) !== "button") return;
        const classes = guaranteedClasses(attribute(node.openingElement, "className")?.value);
        if (TOOL_BUTTON_CLASSES.some((name) => classes.has(name))) return;
        const children = node.children.filter((child) => !(child.type === "JSXText" && child.value.trim() === ""));
        if (children.length !== 1 || children[0].type !== "JSXElement") return;
        const name = jsxName(children[0].openingElement.name);
        if (name && iconNames.has(name.split(".")[0])) context.report({ node: node.openingElement, messageId: "component" });
      },
    };
  },
});

const useSearchField = componentRule({
  description: "検索欄は SearchField を使う",
  message:
    "検索欄を素の <input> で作らない。@/components/ui/SearchField を置き場所に合う size で使う (DESIGN.md > Search Fields)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (jsxName(node.name) === "input" && attributeKeyword(attribute(node, "type")) === "search") {
          context.report({ node, messageId: "component" });
        }
      },
    };
  },
});

// ---------------------------------------------------------------------------
// Exceptions
// ---------------------------------------------------------------------------

const LINE_DIRECTIVES = new Set(["disable-next-line", "disable-line"]);
const EXPLAINED_EXCEPTION = "design-system/explained-exception";
const commentParser = new ConfigCommentParser();

/** 理由から先に取り除く参照。URL・チケット番号・規則名は、なぜ例外なのかを説明しない。 */
const REASON_REFERENCES = [
  /\b[a-z][a-z0-9+.-]*:\/\/\S*/gu, // https://…
  /\bwww\.\S*/gu,
  /\b[\w-]+(?:\.[\w-]+)+\/\S*/gu, // github.com/… のようなスキームの無い URL
  /\b[\w.-]+\/[\w.-]+#\d+/gu, // owner/repo#123
  /\b[a-z][a-z0-9]*-\d+\b/gu, // ABC-123・gh-123
  /\bdesign-system\/[\w-]+/gu, // 規則名
];

/** 仮の言葉。理由が直すのを先送りした印だけになっていないかを見る。 */
const PLACEHOLDER_WORDS =
  /\b(?:todo|fixme|xxx|hack|tbd|wip|later|temp|tmp)\b|あとで|後で|仮|とりあえず|暫定|一時的|要修正|要確認|未定|そのうち|直します|直す|修正|対応|予定|します|する/gu;

/**
 * 例外の理由が仮の言葉 (TODO・FIXME・あとで など) だけか。URL・チケット番号・規則名を取り除き、仮の言葉・数字・記号を除いて何も残らなければ通さない。
 * 機械で見るのはここまでにする。理由の文の良し悪しは言い回しを変えればいくらでも抜けるので、CI が新しく足した例外を一覧にし
 * (scripts/design-baseline.mjs)、PR のレビューで人が読む。
 */
export function isPlaceholderReason(reason) {
  let rest = reason.normalize("NFKC").toLowerCase();
  for (const pattern of REASON_REFERENCES) rest = rest.replace(pattern, " ");
  return rest.replace(PLACEHOLDER_WORDS, " ").replace(/[\s\p{P}\p{S}\p{N}]/gu, "") === "";
}

/** 無効化のコメントに並んだ規則名。ESLint と同じく `parseListConfig` で読む (引用符を外す)。 */
export function directiveRuleIds(directive) {
  return Object.keys(commentParser.parseListConfig(directive.value ?? ""));
}

/** 設定コメント (`/* eslint 規則: 値 *\/`) が書き換える規則名。ESLint と同じく JSON のエスケープを解いてから読む。読めなければ null。 */
export function configCommentRuleIds(comment) {
  const directive = commentParser.parseDirective(comment.value);
  if (directive?.label !== "eslint") return [];
  const parsed = commentParser.parseJSONLikeConfig(directive.value);
  return parsed.ok ? Object.keys(parsed.config) : null;
}

/**
 * 例外の書き方を見る。ここで止めるコメントは、ふつうの lint ではそのコメント自身がこの規則の報告を消せてしまう
 * (規則名の無い eslint-disable、この規則を名指しした eslint-disable、`/* eslint 規則: off *\/`)。
 * そこで `eslint/inline-config-guard.mjs` が、コメントを読まない設定 (allowInlineConfig: false) でこの規則をもう一度走らせ、
 * 例外1つで止めている違反が1件だけかも数える。
 */
const explainedException = {
  meta: {
    type: "problem",
    languages: ["js/js", "css/css"],
    docs: { description: "デザインの決まりの例外には、行ごとに理由を書く", url: DESIGN_DOC },
    schema: [],
    messages: {
      scope: "design-system の規則はファイルや範囲ごと止めない。1行ずつ eslint-disable-next-line で止める。ファイルごとの例外は eslint.config.mjs に理由と一緒に書く",
      reason: "design-system の規則を止めるときは、理由を `-- ` の後に書く (例: eslint-disable-next-line design-system/color-token -- 色相の帯は色そのものを見せる)",
      placeholder: "例外の理由が TODO・FIXME・あとで のような仮の言葉だけになっている。なぜトークンや共通部品で表せないのかを書くか、決まりに沿って直す",
      blanket: "規則名の無い eslint-disable は使わない。design-system の規則と、例外を確かめるこの規則まで止めてしまう。止める規則の名前を書く",
      self: "design-system/explained-exception は止めない。例外を確かめる規則そのものなので、止めると理由の無い例外が通ってしまう",
      config: "design-system の規則を設定コメント (/* eslint 規則: … */) で変えない。1か所の例外は eslint-disable-next-line に理由を添えて書き、ファイルごとの例外は eslint.config.mjs に理由と一緒に書く",
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      [sourceCode.ast.type === "StyleSheet" ? "StyleSheet" : "Program"]() {
        const { directives } = sourceCode.getDisableDirectives?.() ?? { directives: [] };
        for (const directive of directives) {
          if (directive.type === "enable") continue;
          const rules = directiveRuleIds(directive);
          const loc = directive.node.loc;
          if (rules.length === 0) {
            context.report({ loc, messageId: "blanket" });
            continue;
          }
          if (rules.includes(EXPLAINED_EXCEPTION)) context.report({ loc, messageId: "self" });
          if (!rules.some((rule) => rule.startsWith("design-system/"))) continue;
          const justification = directive.justification?.trim() ?? "";
          if (!LINE_DIRECTIVES.has(directive.type)) context.report({ loc, messageId: "scope" });
          else if (!justification) context.report({ loc, messageId: "reason" });
          else if (isPlaceholderReason(justification)) context.report({ loc, messageId: "placeholder" });
        }
        // 規則の設定を書き換えるコメント (`/* eslint design-system/color-token: off */`)。読めない設定コメントは ESLint 自身が落とす。
        for (const comment of sourceCode.getInlineConfigNodes?.() ?? []) {
          const rules = configCommentRuleIds(comment);
          if (rules?.some((rule) => rule.startsWith("design-system/"))) context.report({ loc: comment.loc, messageId: "config" });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export const valueRules = {
  "color-token": colorToken,
  "spacing-token": spacingToken,
  "radius-token": radiusToken,
  "font-size-scale": fontSizeScale,
  "shadow-token": shadowToken,
  "z-index-token": zIndexToken,
};

export const componentRules = {
  "no-os-picker": noOsPicker,
  "use-modal-frame": useModalFrame,
  "use-menu": useMenu,
  "use-button": useButton,
  "use-icon-button": useIconButton,
  "use-search-field": useSearchField,
};

const designSystem = {
  meta: { name: "design-system" },
  rules: { ...valueRules, ...componentRules, "explained-exception": explainedException },
};

/** 規則を全部 error にした設定値。`eslint.config.mjs` から使う。 */
export function errorRules(rules) {
  return Object.fromEntries(Object.keys(rules).map((name) => [`design-system/${name}`, "error"]));
}

export default designSystem;
