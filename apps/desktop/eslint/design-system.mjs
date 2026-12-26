/**
 * Sigma Studio のデザインの決まり (リポジトリ直下の DESIGN.md) を機械的に守る ESLint ルール。
 *
 * - CSS (`@eslint/css`) と JSX の `style` の両方で、色・余白・角丸・文字の大きさ・影・重なり順の
 *   直書きを止める。値は許す形の一覧 (VALUE_FORMS。DESIGN.md > Checks > 許す形) に合うものだけを通す。
 * - JSX では、共通部品 (`components/ui/`) が受け持つUI (ダイアログ、メニュー、ボタン、検索欄、選択欄)
 *   を画面ごとに組み直していないかを見る。
 *
 * すでにある違反は `eslint-suppressions.json` (ESLint の bulk suppressions) に記録してあり、
 * 新しく増えたものだけが落ちる。直したら `pnpm design:prune` で記録を減らす。
 * 1か所だけ決まりの外の値が要るときは、理由を添えて
 * `eslint-disable-next-line design-system/<rule> -- 理由` と書く (`explained-exception` が理由を求める)。
 */

import { definitionSyntax, ident, lexer, parse as parseCss, toPlainObject, tokenize, tokenNames } from "@eslint/css-tree";
import { ConfigCommentParser } from "@eslint/plugin-kit";

const DESIGN_DOC = "DESIGN.md";

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** マスクの色は不透明度だけを表し、画面に色として出ない (Overflow Fade の `mask-image` など)。 */
const MASK_PROPERTY = /^mask/;

const SPACING_PROPERTY = /^(margin|padding)(-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?$|^(gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)$/;
const RADIUS_PROPERTY = /^border(-(top|bottom)-(left|right)|-(start|end)-(start|end))?-radius$/;

/** 余白で直書きしてよい長さ。1px は境界線、2px はアイコンや文字の光学補正 (DESIGN.md > Layout > Spacing Scale)。 */
const SPACING_HAIRLINE_PX = 2;
/** レイアウトに相対的な単位。固定の値ではないので余白のトークンの対象にしない。 */
const LAYOUT_RELATIVE_UNITS = new Set(["fr", "vw", "vh", "vmin", "vmax", "dvh", "svh", "lvh", "dvw", "svw", "lvw", "cqw", "cqh", "cqi", "cqb"]);
/** 入れ子の角丸を外側に合わせるときに、トークンから引いてよい長さの上限 (px)。 */
const RADIUS_INSET_MAX_PX = 2;
/** 木の字下げで、深さのトークンに足してよい数と、深さの代替値の上限。 */
const DEPTH_STEP_MAX = 10;

/** DESIGN.md > Typography の段階 (UIの文字) と、その文書に名前の出てくる見出しの大きさ。 */
const DEFAULT_FONT_SIZE_SCALE = [10, 11, 12, 13, 14, 16, 18, 20, 22];
/** 部品の中の重なり (兄弟どうしの前後) は直書きでよい。それより上の層は `--z-*` を使う。 */
const DEFAULT_MAX_LOCAL_Z_INDEX = 10;

/** DESIGN.md > Typography の太さ。教材名の 450 だけは、その場所に理由つきの例外で書く。 */
const FONT_WEIGHT_SCALE = [400, 650];
/** DESIGN.md > Icons の大きさ (小さい操作・ふつう・道具の行)。 */
const ICON_SIZE_SCALE = [14, 16, 18];
const ICON_STROKE_WIDTH = 2;

const CSS_WIDE_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const ANGLE_UNITS = new Set(["deg", "grad", "rad", "turn"]);

// ---------------------------------------------------------------------------
// Keywords and functions from the CSS grammar
// ---------------------------------------------------------------------------
// 色を取るプロパティ・色のキーワード・色の関数・関数の一覧・font の一括指定のキーワードは、手で並べずに
// css-tree の文法データ (MDN の mdn/data) から取る。仕様に足されたものも、css-tree を上げれば検査に入る。

/** 文法の型 (`<named-color>`) かプロパティ (`font-style`) が取るキーワードを、参照する型の中までたどって集める (小文字)。 */
function grammarKeywords(kind, name, found = new Set(), seen = new Set()) {
  if (seen.has(`${kind}:${name}`)) return found;
  seen.add(`${kind}:${name}`);
  const visit = (node) => {
    if (!node) return;
    if (node.type === "Keyword") found.add(node.name.toLowerCase());
    else if (node.type === "Type" && !node.name.endsWith("()")) grammarKeywords("types", node.name, found, seen);
    else if (node.type === "Property") grammarKeywords("properties", node.name, found, seen);
    for (const term of node.terms ?? []) visit(term);
    visit(node.term);
  };
  visit(lexer[kind][name]?.syntax);
  return found;
}

/** 文法の型が取る関数の名前を、参照する型の中までたどって集める (`<color>` → rgb・oklch・light-dark など)。 */
function grammarFunctions(name, found = new Set(), seen = new Set()) {
  if (seen.has(name)) return found;
  seen.add(name);
  const visit = (node) => {
    if (!node) return;
    if (node.type === "Function") found.add(node.name.toLowerCase());
    if (node.type === "Type") {
      if (node.name.endsWith("()")) found.add(node.name.slice(0, -2).toLowerCase());
      grammarFunctions(node.name, found, seen);
    }
    for (const term of node.terms ?? []) visit(term);
    visit(node.term);
  };
  visit(lexer.types[name]?.syntax);
  return found;
}

const union = (...sets) => new Set(sets.flatMap((set) => [...set]));

/** 文法データから取れなかったら (css-tree の版が変わって型の名前が変わったなど)、検査が黙って緩まないように読み込みで止める。 */
function requireGrammar(set, sample, label) {
  if (!set.has(sample)) throw new Error(`design-system: css-tree の文法データから ${label} を読めませんでした (${sample} がありません)`);
  return set;
}

/** 色のキーワードを持つ文法の型。色名、システムカラー (廃止されたものも)、ブラウザ独自の色。 */
const COLOR_KEYWORD_TYPES = ["named-color", "system-color", "deprecated-system-color", "-non-standard-color"];

/** 色になるキーワード。`transparent` と `currentColor` は含まない。 */
const COLOR_KEYWORDS = requireGrammar(
  union(...COLOR_KEYWORD_TYPES.map((name) => grammarKeywords("types", name))),
  "canvastext",
  "色のキーワード",
);

/**
 * 色のキーワードのうち、色以外のキーワードかプロパティの名前を兼ねるもの (`menu` は font の書体名、`background` はプロパティの名前)。
 * カスタムプロパティの値は何に使われるか分からないので、これらは色かどうか決められない。
 */
const AMBIGUOUS_COLOR_KEYWORDS = requireGrammar(
  (() => {
    const other = new Set(Object.keys(lexer.properties));
    const visit = (node) => {
      if (!node) return;
      if (node.type === "Keyword") other.add(node.name.toLowerCase());
      for (const term of node.terms ?? []) visit(term);
      visit(node.term);
    };
    for (const kind of ["types", "properties"]) {
      for (const [name, entry] of Object.entries(lexer[kind])) {
        if (kind !== "types" || !COLOR_KEYWORD_TYPES.includes(name)) visit(entry?.syntax);
      }
    }
    return new Set([...COLOR_KEYWORDS].filter((keyword) => other.has(keyword)));
  })(),
  "menu",
  "色以外と兼ねる色のキーワード",
);

/** カスタムプロパティの値で色とみなすキーワード。決められないもの (AMBIGUOUS_COLOR_KEYWORDS) は、誤って落とすより見ない方を選ぶ。 */
const CUSTOM_PROPERTY_COLOR_KEYWORDS = new Set([...COLOR_KEYWORDS].filter((keyword) => !AMBIGUOUS_COLOR_KEYWORDS.has(keyword)));

/** 色になる関数 (`<color>` の文法にある rgb()・hsl()・oklch()・light-dark() など)。トークンを混ぜる color-mix() は許す形として別に扱う。 */
const COLOR_FUNCTIONS = requireGrammar(
  new Set([...grammarFunctions("color")].filter((name) => name !== "color-mix")),
  "oklch",
  "色の関数",
);

/** 文法の型かプロパティの構文が、参照する型・プロパティ・関数の中までたどって型 target (`color` など) に届くか。 */
function grammarReaches(kind, name, target, seen = new Set()) {
  if (seen.has(`${kind}:${name}`)) return false;
  seen.add(`${kind}:${name}`);
  return syntaxReaches(lexer[kind][name]?.syntax, target, seen);
}

/** 文法の木 (`<color> | none` を読んだものなど) が、参照する型・プロパティ・関数の中までたどって型 target に届くか。 */
function syntaxReaches(node, target, seen = new Set()) {
  if (!node) return false;
  if (node.type === "Type" && (node.name === target || grammarReaches("types", node.name, target, seen))) return true;
  if (node.type === "Property" && grammarReaches("properties", node.name, target, seen)) return true;
  return (node.terms ?? []).some((term) => syntaxReaches(term, target, seen)) || syntaxReaches(node.term, target, seen);
}

/**
 * 構文のその位置に、型 target がそのまま来られるか。参照する型とプロパティの中まではたどるが、関数の中は別の位置なので入らない
 * (`<image>` の `linear-gradient(<color> …)` の色は、background-image の位置には来ない)。
 * 文法データでは関数は `{ type: "Function" }` の印と `)` の字句の間に引数が並ぶので、その間を飛ばす。
 */
function grammarTakesInPlace(node, target, seen = new Set()) {
  if (!node) return false;
  if (node.type === "Type") {
    if (node.name === target) return true;
    if (node.name.endsWith("()") || seen.has(`types:${node.name}`)) return false;
    seen.add(`types:${node.name}`);
    return grammarTakesInPlace(lexer.types[node.name]?.syntax, target, seen);
  }
  if (node.type === "Property") {
    if (seen.has(`properties:${node.name}`)) return false;
    seen.add(`properties:${node.name}`);
    return grammarTakesInPlace(lexer.properties[node.name]?.syntax, target, seen);
  }
  if (node.type === "Multiplier") return grammarTakesInPlace(node.term, target, seen);
  let depth = 0;
  for (const term of node.terms ?? []) {
    if (term.type === "Function") depth += 1;
    else if (term.type === "Token" && term.value === ")") depth -= 1;
    else if (depth === 0 && grammarTakesInPlace(term, target, seen)) return true;
  }
  return false;
}

/** 文法データにある関数ごとの引数の構文 (小文字の名前 → 引数の並び)。同じ名前の定義が複数あれば、そのどれか。 */
const FUNCTION_ARGUMENTS = (() => {
  const found = new Map();
  const visit = (node) => {
    if (!node) return;
    const terms = node.terms ?? [];
    terms.forEach((term, index) => {
      if (term.type !== "Function") return;
      const inside = [];
      for (let depth = 1, next = index + 1; next < terms.length; next += 1) {
        if (terms[next].type === "Function") depth += 1;
        else if (terms[next].type === "Token" && terms[next].value === ")" && (depth -= 1) === 0) break;
        inside.push(terms[next]);
      }
      const name = term.name.toLowerCase();
      found.set(name, [...(found.get(name) ?? []), { type: "Group", terms: inside }]);
    });
    for (const term of terms) visit(term);
    visit(node.term);
  };
  for (const kind of ["types", "properties"]) {
    for (const entry of Object.values(lexer[kind])) visit(entry?.syntax);
  }
  return found;
})();

/** 引数のどこかに型 target がそのまま来られる関数の名前。 */
function functionsTaking(...targets) {
  return new Set(
    [...FUNCTION_ARGUMENTS].filter(([, groups]) => groups.some((group) => targets.some((target) => grammarTakesInPlace(group, target)))).map(([name]) => name),
  );
}

/** 文法データにある関数の名前。値のどこかに色が来るプロパティでは、これに無い関数は何を返すか確かめられないので違反にする。 */
const KNOWN_FUNCTIONS = requireGrammar(new Set(FUNCTION_ARGUMENTS.keys()), "image-set", "関数の一覧");

/** 引数に色が来る関数 (グラデーション・drop-shadow()・color-mix() など)。この中では色のキーワードも色として扱う。 */
const FUNCTIONS_TAKING_COLOR = requireGrammar(functionsTaking("color"), "linear-gradient", "色を取る関数");

/** 引数に任意の値が来る関数 (var()・env()・attr() など)。最初の `,` より後ろは、関数が置かれた位置の値として見る。 */
const FUNCTIONS_TAKING_ANY_VALUE = requireGrammar(functionsTaking("declaration-value", "any-value"), "env", "任意の値を取る関数");

/**
 * 値のどこかに色が来るプロパティ: 構文が型・プロパティ・関数の中までたどって <color> に届くもの。一括指定
 * (`text-emphasis`・`border` など) と、<image> のグラデーションの中で色を取るもの (`background-image`・`list-style` など) を含む。
 * この中では、文法データに無い関数を違反にする。名前は接頭辞を外した形 (`-webkit-text-stroke` → `text-stroke`)。
 */
const COLOR_REACHING_PROPERTIES = requireGrammar(
  new Set(Object.keys(lexer.properties).filter((name) => grammarReaches("properties", name, "color")).map(normalizeProperty)),
  "background-image",
  "色が来るプロパティ",
);

/** 値の一番上の位置に <color> がそのまま来るプロパティ (`color`・`border`・`text-emphasis` など)。この位置では色のキーワードも色として扱う。 */
const COLOR_PROPERTIES = requireGrammar(
  new Set(Object.keys(lexer.properties).filter((name) => grammarTakesInPlace(lexer.properties[name].syntax, "color")).map(normalizeProperty)),
  "text-emphasis",
  "色を取るプロパティ",
);

/** 文法データにある関数の名前 (小文字)。接頭辞付きの関数 (`-webkit-image-set`) は、名前で見つからなければ外した名前で探す。 */
function knownFunctionName(node) {
  const name = nameOf(node);
  if (KNOWN_FUNCTIONS.has(name)) return name;
  const unprefixed = name.replace(/^-(?:webkit|moz|ms|o)-/, "");
  return KNOWN_FUNCTIONS.has(unprefixed) ? unprefixed : undefined;
}

/** font の一括指定で、大きさより前に置けるキーワード (font-style・font-variant-css2・font-weight・font-width-css3)。 */
const FONT_PREFIX_KEYWORDS = requireGrammar(
  union(
    grammarKeywords("properties", "font-style"),
    grammarKeywords("types", "font-variant-css2"),
    grammarKeywords("properties", "font-weight"),
    grammarKeywords("types", "font-width-css3"),
  ),
  "small-caps",
  "font の前置きのキーワード",
);
/** font-size のキーワード (`medium`・`larger`・`math` など)。 */
const FONT_SIZE_KEYWORDS = requireGrammar(grammarKeywords("properties", "font-size"), "xx-small", "font-size のキーワード");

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
  return node?.type === "Function" && nameOf(node) === "var";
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

/**
 * 木にできない値を、字句ごとの平らな並びにする。関数は中身を持たない形になるので、許す形には合わず違反になる。
 * 色の検査は、字句の並びの中の 16進・色の関数・色のキーワードを見る。
 */
function tokenValue(text) {
  // 関数の中の字句は、その関数の children に入れる。閉じ括弧はそのまま「読めなかった字句」として残す。
  const root = [];
  const open = [root];
  tokenize(text, (type, start, end) => {
    const token = text.slice(start, end);
    const children = open.at(-1);
    switch (tokenNames[type]) {
      case "hash-token":
        children.push({ type: "Hash", value: token.slice(1) });
        break;
      case "function-token": {
        const node = { type: "Function", name: token.slice(0, -1), children: [] };
        children.push(node);
        open.push(node.children);
        break;
      }
      case "(-token":
        children.push({ type: "Unknown", value: token });
        open.push(children);
        break;
      case ")-token":
        children.push({ type: "Unknown", value: token });
        if (open.length > 1) open.pop();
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
      case "whitespace-token":
      case "comment-token":
        break;
      default:
        // 括弧・演算子などは「読めなかった字句」として残す。許す形のどれにも合わないので、値は違反になる。
        children.push({ type: "Unknown", value: token });
        break;
    }
  });
  return { type: "Value", children: root };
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

/**
 * 値に色を直書きしているか。16進と色の関数 (rgb() など) はどこでも色とみなす。色のキーワード (`red` など) は、文法データで
 * <color> が来る位置 (COLOR_PROPERTIES の値の一番上と、FUNCTIONS_TAKING_COLOR の引数) とカスタムプロパティの値でだけ色とみなす
 * (アニメーション名の `tomato`、list-style の `red` という名前の番号の付け方などと取り違えない)。色が来ない関数 (url()・image-set()・
 * attr() など) は通し、中の値はその関数の位置として見る。値のどこかに色が来るプロパティ (COLOR_REACHING_PROPERTIES) では、文法データに
 * 無い関数は何を返すか確かめられないので違反にする。
 */
function valueHasColor(property, value, registration) {
  if (registration) return hasColorAt(value, registeredColorPosition(registration.syntax));
  const custom = property.startsWith("--");
  return hasColorAt(value, {
    keywords: custom ? CUSTOM_PROPERTY_COLOR_KEYWORDS : COLOR_PROPERTIES.has(property) ? COLOR_KEYWORDS : undefined,
    hash: true,
    strict: !custom && COLOR_REACHING_PROPERTIES.has(property),
  });
}

/**
 * 登録したカスタムプロパティの初期値 (`@property` の initial-value、`CSS.registerProperty` の initialValue) の位置。
 * 登録の syntax を文法として読み、ふつうのプロパティと同じく、一番上に <color> が来るなら色のキーワードも見て、どこかに
 * <color> が来るなら文法データに無い関数を違反にする。`*` や読めない syntax は、ふつうのカスタムプロパティの値と同じに見る。
 * 余白・角丸・文字の大きさの規則は置くプロパティで決まり、`<length>` などの型からは決められないので、色の規則だけが見る。
 */
function registeredColorPosition(syntax) {
  if (!syntax) return { keywords: CUSTOM_PROPERTY_COLOR_KEYWORDS, hash: true, strict: false };
  return { keywords: grammarTakesInPlace(syntax, "color") ? COLOR_KEYWORDS : undefined, hash: true, strict: syntaxReaches(syntax, "color") };
}

/** 登録の syntax の文字列 (`"<color> | none"`) を文法の木にする。`*` と読めないものは undefined。 */
function registeredSyntax(text) {
  if (typeof text !== "string") return undefined;
  try {
    return definitionSyntax.parse(text.trim());
  } catch {
    return undefined;
  }
}

/** `@property --x { syntax: …; initial-value: …; }` の initial-value なら、その登録 ({ syntax }) を返す。 */
function propertyRegistration(sourceCode, node) {
  if (normalizeProperty(node.property) !== "initial-value") return undefined;
  const block = sourceCode.getParent(node);
  const atrule = block && sourceCode.getParent(block);
  if (atrule?.type !== "Atrule" || nameOf(atrule) !== "property") return undefined;
  const syntax = (block.children ?? []).find((child) => child.type === "Declaration" && normalizeProperty(child.property) === "syntax");
  const text = syntax && partsOf(declarationValue(sourceCode, syntax)).find((part) => part.type === "String")?.value;
  return { syntax: registeredSyntax(text) };
}

/** `CSS.registerProperty({ syntax, initialValue })` の呼び出しか (`window.CSS`・`globalThis.CSS` も)。 */
function isRegisterPropertyCall(node) {
  const callee = unwrapExpression(node.callee);
  if (callee?.type !== "MemberExpression" || propertyKeyName(callee) !== "registerProperty") return false;
  const object = unwrapExpression(callee.object);
  return (object?.type === "Identifier" && object.name === "CSS") || (object?.type === "MemberExpression" && propertyKeyName(object) === "CSS");
}

/** メンバー式かオブジェクトのプロパティの、書いたとおりに決まる名前 (`a.b`・`a["b"]`・`{ b: … }`)。 */
function propertyKeyName(node) {
  const key = node.type === "MemberExpression" ? node.property : node.key;
  if (!node.computed && key?.type === "Identifier") return key.name;
  return key ? staticValue(key) : undefined;
}

/**
 * 値の木の中に色があるか。position は今の位置で、keywords はここで色とみなすキーワード (無ければ見ない)、hash は 16進を色とみなすか、
 * strict は文法データに無い関数を違反にするか。url() と文字列の中は値ではないので入らない。
 */
function hasColorAt(node, position) {
  if (!node || node.type === "Url" || node.type === "String") return false;
  if (node.type === "Raw") return hasColorAt(tokenValue(node.value), position);
  if (node.type === "Hash") return position.hash;
  if (node.type === "Identifier") return position.keywords?.has(nameOf(node)) ?? false;
  const children = node.children ?? [];
  if (node.type !== "Function") return children.some((child) => hasColorAt(child, position));
  if (COLOR_FUNCTIONS.has(nameOf(node))) return true;
  const name = knownFunctionName(node);
  if (name === undefined) return position.strict || children.some((child) => hasColorAt(child, position));
  if (FUNCTIONS_TAKING_ANY_VALUE.has(name)) {
    // var(--x, <代替値>) の代替値は、var() が置かれた位置の値になる。最初の `,` より前 (名前) は色ではない。
    const comma = children.findIndex((child) => operatorOf(child) === ",");
    return comma !== -1 && children.slice(comma + 1).some((child) => hasColorAt(child, position));
  }
  const inside = FUNCTIONS_TAKING_COLOR.has(name);
  return children.some((child) => hasColorAt(child, { keywords: inside ? COLOR_KEYWORDS : undefined, hash: inside, strict: position.strict }));
}

function unitOf(node) {
  return decodeName(node.unit).toLowerCase();
}

// ---------------------------------------------------------------------------
// Inline style helpers (JSX `style={…}`)
// ---------------------------------------------------------------------------

/** 型の注釈 (`as const`・`satisfies`・`!`) と括弧を外した式。値はそのまま変わらない。 */
function unwrapExpression(node) {
  let current = node;
  while (current && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(current.type)) {
    current = current.expression;
  }
  return current;
}

// JSX の各属性を7つの値の規則で共有する。同じオブジェクトを複数箇所で使っても、診断は定義のプロパティごとに1件。
const styleEntries = new WeakMap();
const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

/** 同名の別の変数を拾わないよう、ESLint が解決したスコープで、再代入のない単一の定義だけを見る。 */
function localDefinition(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (!variable) continue;
    if (variable.defs.length !== 1 || variable.references.some((ref) => ref.isWrite() && !ref.init)) return undefined;
    return variable.defs[0];
  }
}

/** 式本体か、この関数自身の return だけを拾う。入れ子の関数の return は別の呼び出しに属する。 */
function* returnedExpressions(sourceCode, fn) {
  if (fn.body.type !== "BlockStatement") {
    yield fn.body;
    return;
  }
  const pending = [fn.body];
  while (pending.length) {
    const node = pending.pop();
    if (!node || FUNCTION_TYPES.has(node.type)) continue;
    if (node.type === "ReturnStatement") {
      if (node.argument) yield node.argument;
      continue;
    }
    for (const key of sourceCode.visitorKeys[node.type] ?? []) {
      const child = node[key];
      if (Array.isArray(child)) pending.push(...child);
      else if (child) pending.push(child);
    }
  }
}

// 不明な部分単独は検査しない。連結した場合は CSS の構造を残す。例えば `${n}px` には
// 長さの単位が残り、`var(--space-${size})` はトークンのまま、`${ratio}%` は相対値のままになる。
const HOLE = "\0";
function partialCss(text) {
  return text.replaceAll(HOLE, (_, index) => {
    const unit = text.slice(index + 1).match(/^[a-z]+/iu)?.[0].toLowerCase();
    if (text[index + 1] === "%" || LAYOUT_RELATIVE_UNITS.has(unit)) return "1";
    if (index > 0 && /[\w#-]/u.test(text[index - 1])) return "dynamic";
    return "var(--dynamic)";
  });
}

function isUseMemo(sourceCode, callee) {
  if (callee.type === "Identifier") {
    const def = localDefinition(sourceCode, callee);
    if (!def) return callee.name === "useMemo";
    return def.type === "ImportBinding" && def.parent.source.value === "react" && def.node.imported?.name === "useMemo";
  }
  if (callee.type !== "MemberExpression" || propertyKeyName(callee) !== "useMemo" || callee.object.type !== "Identifier") return false;
  const def = localDefinition(sourceCode, callee.object);
  return def ? def.type === "ImportBinding" && def.parent.source.value === "react" : callee.object.name === "React";
}

/**
 * style に届く式だけをたどる。候補は文字列・数・プロパティの Map・関数ノード・不明 (undefined)。
 * コードの実行や型検査はせず、循環参照と枝の組み合わせの爆発には属性ごとに上限を置く。
 */
function inlineStyleEntries(sourceCode, attribute) {
  if (attribute.name?.name !== "style" || attribute.value?.type !== "JSXExpressionContainer") return [];
  if (styleEntries.has(attribute)) return styleEntries.get(attribute);

  const active = new Set();
  const limit = 32;
  let remaining = 2048;

  function resolve(expression, bindings) {
    const node = unwrapExpression(expression);
    if (!node) return [undefined];
    const literal = staticValue(node);
    if (literal !== undefined) return [literal];
    if (active.has(node) || active.size >= 64 || --remaining < 0) return [undefined];
    active.add(node);
    const values = evaluate(node, bindings);
    active.delete(node);
    return values.length ? [...new Set(values)].slice(0, limit) : [undefined];
  }

  function combine(left, right) {
    const result = [];
    const part = (v) => typeof v === "number" || typeof v === "string" ? v : HOLE;
    for (const a of left) {
      for (const b of right) {
        if (typeof a === "string" || typeof b === "string") {
          const text = part(a) + part(b);
          result.push(text.length <= 8192 ? text : undefined);
        } else {
          result.push(typeof a === "number" && typeof b === "number" ? a + b : undefined);
        }
        if (result.length >= limit) return result;
      }
    }
    return result;
  }

  function objects(node, bindings) {
    let variants = [new Map()];
    for (const property of node.properties) {
      if (property.type === "SpreadElement") {
        const spreads = resolve(property.argument, bindings);
        const next = [];
        for (const base of variants) {
          for (const spread of spreads) {
            next.push(spread instanceof Map ? new Map([...base, ...spread]) : new Map(base));
            if (next.length >= limit) break;
          }
          if (next.length >= limit) break;
        }
        variants = next;
      } else {
        const key = propertyKeyName(property);
        if (typeof key !== "string" || !key) continue;
        const entry = { node: property, values: resolve(property.value, bindings) };
        for (const variant of variants) variant.set(key, entry);
      }
    }
    return variants;
  }

  function call(node, bindings) {
    const callee = unwrapExpression(node.callee);
    const memo = isUseMemo(sourceCode, callee);
    const functions = resolve(memo ? node.arguments[0] : callee, bindings);
    return functions.flatMap((fn) => {
      if (!FUNCTION_TYPES.has(fn?.type) || fn.async || fn.generator || !fn.body) return [undefined];
      const args = new Map(bindings);
      fn.params.forEach((param, i) => {
        if (param.type === "Identifier") args.set(param, memo ? [undefined] : resolve(node.arguments[i], bindings));
      });
      const values = [];
      for (const returned of returnedExpressions(sourceCode, fn)) {
        values.push(...resolve(returned, args));
        if (values.length >= limit) break;
      }
      return values;
    });
  }

  function evaluate(node, bindings) {
    if (FUNCTION_TYPES.has(node.type)) return [node];
    switch (node.type) {
      case "Literal":
        if (node.value === null || typeof node.value === "boolean") return [node.value];
        break;
      case "Identifier": {
        const def = localDefinition(sourceCode, node);
        if (def?.type === "Parameter") return bindings.get(def.name) ?? [undefined];
        if (def?.type === "FunctionName") return [def.node];
        if (def?.type === "Variable" && def.node.id.type === "Identifier") return resolve(def.node.init, bindings);
        break;
      }
      case "ConditionalExpression":
        if (node.test.type === "Literal") return resolve(node.test.value ? node.consequent : node.alternate, bindings);
        return [...resolve(node.consequent, bindings), ...resolve(node.alternate, bindings)];
      case "LogicalExpression": {
        const left = resolve(node.left, bindings);
        const takesRight = (v) => node.operator === "&&" ? Boolean(v) : node.operator === "||" ? !v : v === null;
        const values = left.filter((v) => !takesRight(v));
        if (left.includes(undefined) || values.length < left.length) values.push(...resolve(node.right, bindings));
        return values;
      }
      case "BinaryExpression":
        if (node.operator === "+") return combine(resolve(node.left, bindings), resolve(node.right, bindings));
        break;
      case "TemplateLiteral": {
        let strings = [node.quasis[0].value.cooked];
        node.expressions.forEach((expression, index) => {
          strings = combine(combine(strings, resolve(expression, bindings)), [node.quasis[index + 1].value.cooked]);
        });
        return strings;
      }
      case "ObjectExpression":
        return objects(node, bindings);
      case "MemberExpression": {
        const key = propertyKeyName(node);
        return resolve(node.object, bindings).flatMap((obj) => obj instanceof Map ? obj.get(key)?.values ?? [undefined] : [undefined]);
      }
      case "CallExpression":
        return call(node, bindings);
    }
    return [undefined];
  }

  const entries = [];
  for (const object of resolve(attribute.value.expression, new Map())) {
    if (!(object instanceof Map)) continue;
    for (const [key, { node, values }] of object) {
      for (const value of values) {
        if (typeof value === "number") entries.push({ key, value, node });
        if (typeof value === "string" && value.trim() !== HOLE) entries.push({ key, value: partialCss(value), node });
      }
    }
  }
  styleEntries.set(attribute, entries);
  return entries;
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
const UNITLESS_INLINE_PROPERTIES = new Set(["z-index", "font-weight"]);

/** style の値を CSS の値の文字列にする。数値には React と同じく px を付ける (0・カスタムプロパティ・単位の無いプロパティには付けない)。 */
function inlineValueText(property, value) {
  if (typeof value === "string") return value;
  if (value === 0 || property.startsWith("--") || UNITLESS_INLINE_PROPERTIES.has(property)) return String(value);
  return `${value}px`;
}

// ---------------------------------------------------------------------------
// Allowed value forms
// ---------------------------------------------------------------------------
// 値の規則は「許す形の一覧に合うものだけ通す」。値を部分 (余白と角丸は成分ごと、影はカンマで区切った1つずつ、
// ほかは値まるごと) に分け、どの部分も一覧のどれかの形に丸ごと合うときだけ通す。一覧に無い関数 (calc・min・max・
// clamp・round など)、数の定数 (pi・e)、掛け算・割り算は、ひな形に書いたもの以外はすべて違反になる。
// var() の代替値は、その var() が置かれた位置の一覧で見る (`padding: var(--x, 13px)` の 13px は余白の一覧で見る)。

const partsOf = (node) => (node?.children ?? []).filter((child) => child.type !== "WhiteSpace");
const operatorOf = (node) => (node?.type === "Operator" ? node.value.trim() : undefined);
const numberOf = (node) => Number(node.value);
const isKeyword = (node, ...names) => node?.type === "Identifier" && names.includes(nameOf(node));
const isInteger = (node, min, max) => node?.type === "Number" && Number.isInteger(numberOf(node)) && numberOf(node) >= min && numberOf(node) <= max;
const isPx = (node, min, max) => node?.type === "Dimension" && unitOf(node) === "px" && numberOf(node) >= min && numberOf(node) <= max;
const isZero = (node) => ["Number", "Dimension", "Percentage"].includes(node?.type) && numberOf(node) === 0;

/** `var(--名前)`、または代替値が fallback に合う `var(--名前, <代替値>)`。空の代替値 (`var(--x,)`) は値を出さないので通す。 */
function isTokenVar(node, fallback) {
  if (!isVarFunction(node)) return false;
  const [name, comma, ...rest] = node.children ?? [];
  if (name?.type !== "Identifier" || !decodeName(name.name).startsWith("--")) return false;
  if (comma === undefined) return true;
  if (operatorOf(comma) !== ",") return false;
  const value = rest.length === 1 && rest[0].type === "Value" ? rest[0] : { type: "Value", children: rest };
  return partsOf(value).length === 0 || fallback(value);
}

/** `calc(<項> ± <項> …)` を、符号と因子の並びの項に分ける。calc() でなければ undefined。 */
function calcTerms(node) {
  if (node?.type !== "Function" || nameOf(node) !== "calc") return undefined;
  const terms = [{ sign: "+", factors: [] }];
  for (const part of partsOf(node)) {
    const operator = operatorOf(part);
    if (operator === "+" || operator === "-") terms.push({ sign: operator, factors: [] });
    else terms.at(-1).factors.push(part);
  }
  return terms;
}

/** 項が因子1つだけなら、その因子。 */
const singleFactor = ({ factors }) => (factors.length === 1 ? factors[0] : undefined);

/** 余白の calc() の項: `var(--…)`、2px までの長さ、`var(--…) * -1`・`-1 * var(--…)`、`<深さ> * var(--…)`。 */
function isSpacingTerm({ factors }, fallback) {
  const token = (node) => isTokenVar(node, fallback);
  if (factors.length === 1) return token(factors[0]) || isPx(factors[0], -SPACING_HAIRLINE_PX, SPACING_HAIRLINE_PX);
  if (factors.length !== 3 || operatorOf(factors[1]) !== "*") return false;
  const [left, , right] = factors;
  const scale = (node) => isInteger(node, -1, -1) || isDepth(node);
  return (token(left) && scale(right)) || (scale(left) && token(right));
}

/** 木の深さ: `var(--…)` (代替値は 0〜10 の整数) か `(var(--…) + n)` (n は 0〜10 の整数)。 */
function isDepth(node) {
  const count = (value) => partsOf(value).length === 1 && isInteger(partsOf(value)[0], 0, DEPTH_STEP_MAX);
  if (isTokenVar(node, count)) return true;
  if (node?.type !== "Parentheses") return false;
  const [token, plus, step, ...rest] = partsOf(node);
  return rest.length === 0 && isTokenVar(token, count) && operatorOf(plus) === "+" && isInteger(step, 0, DEPTH_STEP_MAX);
}

/**
 * 値の規則ごとの、許す形の一覧。DESIGN.md > Checks > 許す形 に同じ一覧を載せる。
 * - form: DESIGN.md に載せる書き方。テストが DESIGN.md にあることを確かめる
 * - examples: その形に合う宣言。テストがすべて通ることを確かめる
 * - match: 値の部分1つがその形に合うか。fallback は var() の代替値をこの一覧で見る関数、options は規則の設定
 * 色だけは値の中の位置を決めないので match を持たず、valueHasColor が同じ一覧と文法データで見る。
 */
export const VALUE_FORMS = {
  "color-token": [
    { form: "var(--…)", examples: ["color: var(--text-primary)", "color: var(--ink, var(--text-primary))"] },
    { form: "transparent", examples: ["background: transparent"] },
    { form: "currentColor", examples: ["border-color: currentColor"] },
    { form: "color-mix(in <色空間>, <色> <割合>, <色>)", examples: ["background: color-mix(in srgb, var(--accent) 12%, transparent)"] },
  ],
  "spacing-token": [
    { form: "var(--…)", examples: ["padding: var(--space-sm) var(--space-md)", "gap: var(--space-a, var(--space-b))"], match: (node, { fallback }) => isTokenVar(node, fallback) },
    { form: "0", examples: ["margin: 0"], match: isZero },
    { form: "auto", examples: ["margin: 0 auto"], match: (node) => isKeyword(node, "auto") },
    { form: "normal", examples: ["gap: normal"], match: (node) => isKeyword(node, "normal") },
    { form: "-2px〜2px", examples: ["gap: 1px", "margin-left: -1px", "padding: 2px var(--space-xs)"], match: (node) => isPx(node, -SPACING_HAIRLINE_PX, SPACING_HAIRLINE_PX) },
    {
      form: "%・fr・vw・vh",
      examples: ["padding: 0 4%", "margin-inline: 5vw"],
      match: (node) => node?.type === "Percentage" || (node?.type === "Dimension" && LAYOUT_RELATIVE_UNITS.has(unitOf(node))),
    },
    {
      form: "calc(<項> + <項> - <項> …)",
      examples: [
        "padding: calc(var(--space-sm) - 1px)",
        "margin-left: calc(var(--comment-body-indent) - var(--space-xs))",
        "margin: var(--space-xs) calc(var(--space-xs) * -1)",
        "margin-right: calc(-1 * var(--space-xs))",
        "padding-left: calc(var(--workspace-tree-depth) * var(--space-lg) + var(--space-sm))",
        "padding-left: calc((var(--workspace-tree-depth) + 1) * var(--space-lg) + var(--space-sm))",
        "padding-left: calc(var(--space-sm) + var(--depth, 0) * var(--space-lg))",
      ],
      match: (node, { fallback }) => calcTerms(node)?.every((term) => isSpacingTerm(term, fallback)) ?? false,
    },
  ],
  "radius-token": [
    { form: "var(--…)", examples: ["border-radius: var(--radius-control)", "border-top-left-radius: var(--radius-tool-sm)"], match: (node, { fallback }) => isTokenVar(node, fallback) },
    { form: "0", examples: ["border-radius: 0", "border-radius: var(--radius-panel) var(--radius-panel) 0 0"], match: isZero },
    {
      form: "calc(var(--…) - Npx)",
      examples: ["border-radius: calc(var(--radius-control) - 2px)"],
      match: (node, { fallback }) => {
        const terms = calcTerms(node);
        if (terms?.length !== 2 || terms[1].sign !== "-") return false;
        return isTokenVar(singleFactor(terms[0]), fallback) && isPx(singleFactor(terms[1]), 0, RADIUS_INSET_MAX_PX);
      },
    },
    {
      form: "calc(var(--…) - var(--…))",
      examples: ["border-radius: calc(var(--radius-control) - var(--space-xs))"],
      match: (node, { fallback }) => {
        const terms = calcTerms(node);
        if (terms?.length !== 2 || terms[1].sign !== "-") return false;
        return isTokenVar(singleFactor(terms[0]), fallback) && isTokenVar(singleFactor(terms[1]), fallback);
      },
    },
  ],
  "font-size-scale": [
    { form: "var(--…)", examples: ["font-size: var(--editor-body-font-size)", "font-size: var(--font-ui, 13px)"], match: (node, { fallback }) => isTokenVar(node, fallback) },
    { form: "<段階>px", examples: ["font-size: 12px", "font-size: 22px"], match: (node, { options }) => isPx(node, -Infinity, Infinity) && options.scale.includes(numberOf(node)) },
    { form: "1em", examples: ["font-size: 1em"], match: (node) => node?.type === "Dimension" && unitOf(node) === "em" && numberOf(node) === 1 },
    { form: "100%", examples: ["font-size: 100%"], match: (node) => node?.type === "Percentage" && numberOf(node) === 100 },
  ],
  "font-weight-scale": [
    { form: "var(--…)", examples: ["font-weight: var(--problem-number-font-weight)", "font-weight: var(--weight, 650)"], match: (node, { fallback }) => isTokenVar(node, fallback) },
    { form: "400・650", examples: ["font-weight: 400", "font-weight: 650"], match: (node) => node?.type === "Number" && FONT_WEIGHT_SCALE.includes(numberOf(node)) },
  ],
  "shadow-token": [
    { form: "none", examples: ["box-shadow: none"], match: (node) => isKeyword(node, "none") },
    {
      form: "var(--shadow-…)",
      examples: ["box-shadow: var(--shadow-floating)", "box-shadow: var(--shadow-floating), var(--shadow-focus-ring)", "box-shadow: var(--shadow-floating, none)"],
      match: (node, { fallback }) => isTokenVar(node, fallback) && decodeName(node.children[0].name).startsWith("--shadow-"),
    },
  ],
  "z-index-token": [
    { form: "auto", examples: ["z-index: auto"], match: (node) => isKeyword(node, "auto") },
    { form: "-1〜10", examples: ["z-index: 2", "z-index: -1"], match: (node, { options }) => isInteger(node, -1, options.maxLocal) },
    { form: "var(--…)", examples: ["z-index: var(--z-modal)"], match: (node, { fallback }) => isTokenVar(node, fallback) },
    {
      form: "calc(var(--…) ± n)",
      examples: ["z-index: calc(var(--z-modal-nested) + 1)", "z-index: calc(var(--z-modal) - 1)"],
      // 層のすぐ上下に置く形。ずらすのは部品の中の前後と同じ 0〜10 (calc(var(--z-modal) - 1) の下向きも)。
      match: (node, { fallback, options }) => {
        const terms = calcTerms(node);
        return terms?.length === 2 && isTokenVar(singleFactor(terms[0]), fallback) && isInteger(singleFactor(terms[1]), 0, options.maxLocal);
      },
    },
  ],
};

/** 値の部分が、規則の許す形のどれかに合うか。var() の代替値は同じ規則の値まるごとの検査 (allowed) にかける。 */
function matchesForm(rule, node, options, allowed) {
  const context = { options, fallback: (value) => allowed(value, options) };
  return VALUE_FORMS[rule].some(({ match }) => match(node, context));
}

/** 余白: 成分 (margin・padding は4つまで、gap は2つまで) がそれぞれ許す形に合うか。 */
function spacingAllowed(value, options) {
  const parts = partsOf(value);
  return isWideKeyword(value) || (parts.length > 0 && parts.every((part) => matchesForm("spacing-token", part, options, spacingAllowed)));
}

/** 角丸: 成分ごとに見る。`/` で横と縦の半径を分けてよい。 */
function radiusAllowed(value, options) {
  if (isWideKeyword(value)) return true;
  const parts = partsOf(value);
  const slash = parts.findIndex((part) => operatorOf(part) === "/");
  const groups = slash === -1 ? [parts] : [parts.slice(0, slash), parts.slice(slash + 1)];
  return groups.every((group) => group.length > 0 && group.every((part) => matchesForm("radius-token", part, options, radiusAllowed)));
}

/** 値まるごとが、許す形のどれか1つか。 */
function singleAllowed(rule) {
  const allowed = (value, options) => {
    const parts = partsOf(value);
    return isWideKeyword(value) || (parts.length === 1 && matchesForm(rule, parts[0], options, allowed));
  };
  return allowed;
}

const fontSizeAllowed = singleAllowed("font-size-scale");
const fontWeightAllowed = singleAllowed("font-weight-scale");
const zIndexAllowed = singleAllowed("z-index-token");

/** 影: カンマで並べた1つずつが許す形か。 */
function shadowAllowed(value, options) {
  if (isWideKeyword(value)) return true;
  const parts = partsOf(value);
  return (
    parts.length % 2 === 1 &&
    parts.every((part, index) => (index % 2 === 1 ? operatorOf(part) === "," : matchesForm("shadow-token", part, options, shadowAllowed)))
  );
}

// ---------------------------------------------------------------------------
// The font shorthand (CSS Fonts 4)
// ---------------------------------------------------------------------------
// font = [ [ <'font-style'> || <font-variant-css2> || <'font-weight'> || <font-width-css3> ]? <'font-size'> [ / <'line-height'> ]? <'font-family'># ]
//        | <system-family-name>
// 仕様の並びどおりに読み、大きさの位置にある値だけを font-size の一覧で見る。/ の後ろ (line-height)・前置き・書体名は見ない。
// var() は中身が分からないので、並びから大きさの位置が1つに決まるときだけ、その var() の代替値を大きさとして見る。
// var() が2つ以上並んで大きさの位置を決められないときは、誤って落とすより見ない方を選ぶ。

/** 大きさより前に置ける部分か: style・variant・weight・width のキーワード、weight の数 (1〜1000)、`oblique` の後の角度。 */
function isFontPrefix(node, previous) {
  if (node?.type === "Identifier") return FONT_PREFIX_KEYWORDS.has(nameOf(node));
  if (node?.type === "Number") return numberOf(node) >= 1 && numberOf(node) <= 1000;
  return node?.type === "Dimension" && ANGLE_UNITS.has(unitOf(node)) && isKeyword(previous, "oblique");
}

/** 大きさにしかなれない部分か: 長さ (単位の無い 0 も)・割合・font-size のキーワード・var() 以外の関数。 */
function isFontSizeCandidate(node) {
  if (node?.type === "Dimension") return !ANGLE_UNITS.has(unitOf(node));
  if (node?.type === "Number") return numberOf(node) === 0;
  if (node?.type === "Identifier") return FONT_SIZE_KEYWORDS.has(nameOf(node));
  return node?.type === "Percentage" || (node?.type === "Function" && !isVarFunction(node));
}

/**
 * font の一括指定 (か、大きさの位置にある var() の代替値) の部分の並びから、大きさの位置にある部分を返す。
 * 前置きと var() を飛ばした次が大きさの候補ならそれ、`/` ならその前。書体名か終わりに来たら、大きさは前の var() の中にあり、
 * var() が1つだけならその var()。var() が2つ以上で決められないときと、大きさが無いとき (`caption` など) は undefined。
 */
function fontSizePosition(parts) {
  const vars = [];
  let index = 0;
  for (; index < parts.length; index += 1) {
    if (isVarFunction(parts[index])) vars.push(parts[index]);
    else if (!isFontPrefix(parts[index], parts[index - 1])) break;
  }
  const next = parts[index];
  if (isFontSizeCandidate(next)) return next;
  if (operatorOf(next) === "/") return parts[index - 1];
  return vars.length === 1 ? vars[0] : undefined;
}

/** font の一括指定が許す形か。大きさの位置が決まるときだけ、その値を font-size の一覧で見る。 */
function fontShorthandAllowed(value, options) {
  if (isWideKeyword(value)) return true;
  const size = fontSizePosition(partsOf(value));
  if (size === undefined) return true;
  // 大きさの位置の var() は、代替値も一括指定の一部 ([前置き] 大きさ [/ 行の高さ] [書体名]) として読む。
  if (isVarFunction(size)) return isTokenVar(size, (fallback) => fontShorthandAllowed(fallback, options));
  return matchesForm("font-size-scale", size, options, fontSizeAllowed);
}

/** font の一括指定の前置きに書いた太さ (`font: 700 12px system-ui`)。数値の太さだけを見る。 */
function fontShorthandWeightAllowed(value) {
  const parts = partsOf(value);
  const size = parts.indexOf(fontSizePosition(parts));
  const prefix = size === -1 ? parts : parts.slice(0, size);
  return prefix.every((part) => part.type !== "Number" || numberOf(part) === 0 || FONT_WEIGHT_SCALE.includes(numberOf(part)))
    && !prefix.some((part) => isKeyword(part, "bold", "bolder", "lighter"));
}

// ---------------------------------------------------------------------------
// Rule factory for value rules shared by CSS and inline styles
// ---------------------------------------------------------------------------

/**
 * 値の規則。CSS の宣言と JSX の `style={{…}}` を同じ木にして、同じ `allows` にかける。
 * var() の代替値は allows の中で、その var() が置かれた位置の一覧にかける。トークンが無いときに出る値も直書きの値だから。
 */
function valueRule({ description, message, schema = [], defaultOptions, appliesTo, skipDeclaration, allows }) {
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
      const reported = new WeakSet();
      return {
        Declaration(node) {
          const property = normalizeProperty(node.property);
          if (!appliesTo(property) || skipDeclaration?.(node, { property, sourceCode, options })) return;
          const value = declarationValue(sourceCode, node);
          if (value && !allows(property, value, options, propertyRegistration(sourceCode, node))) context.report({ node, messageId: "value" });
        },
        // JS で登録するカスタムプロパティ (`CSS.registerProperty`) の初期値も、@property の initial-value と同じに見る。
        CallExpression(node) {
          if (!appliesTo("initial-value") || !isRegisterPropertyCall(node)) return;
          const definition = unwrapExpression(node.arguments[0]);
          if (definition?.type !== "ObjectExpression") return;
          const entries = definition.properties.filter((entry) => entry.type === "Property");
          const initial = entries.find((entry) => propertyKeyName(entry) === "initialValue");
          const text = initial && staticValue(initial.value);
          if (typeof text !== "string") return;
          const syntax = entries.find((entry) => propertyKeyName(entry) === "syntax");
          const registration = { syntax: registeredSyntax(syntax && staticValue(syntax.value)) };
          if (!allows("initial-value", parseValueText(text, "initial-value"), options, registration)) context.report({ node: initial, messageId: "value" });
        },
        JSXAttribute(node) {
          for (const entry of inlineStyleEntries(sourceCode, node)) {
            const property = normalizeProperty(cssPropertyName(entry.key));
            if (!appliesTo(property) || reported.has(entry.node)) continue;
            if (!allows(property, parseValueText(inlineValueText(property, entry.value), property), options)) {
              reported.add(entry.node);
              context.report({ node: entry.node, messageId: "value" });
            }
          }
        },
      };
    },
  };
}

const colorToken = valueRule({
  description: "色はトークン (var(--…)) を使い、16進・rgb()・色名を直書きしない",
  message:
    "色を直書きしない。controls.css / palette.css のトークン (var(--text-primary) など) を使う。合う色が無ければトークンを足す (DESIGN.md > Colors、許す形は DESIGN.md > Checks)",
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
  allows: (property, value, options, registration) => !valueHasColor(property, value, registration),
});

const spacingToken = valueRule({
  description: "margin・padding・gap は --space-* を使う",
  message:
    "余白を直書きしない。var(--space-xs|sm|md|lg|xl|2xl…) か layout の Stack / Inline / Inset を使う。1px・2px の補正だけは直書きでよい (DESIGN.md > Layout > Spacing Scale、許す形は DESIGN.md > Checks)",
  appliesTo: (property) => SPACING_PROPERTY.test(property),
  allows: (property, value, options) => spacingAllowed(value, options),
});

const radiusToken = valueRule({
  description: "角丸は --radius-* を使う",
  message:
    "角丸を直書きしない。var(--radius-control|panel|dialog|round) か、ツールボタンなど小さな面の var(--radius-tool|tool-sm|inner) を使う (DESIGN.md > Shapes、許す形は DESIGN.md > Checks)",
  appliesTo: (property) => RADIUS_PROPERTY.test(property),
  allows: (property, value, options) => radiusAllowed(value, options),
});

const fontSizeScale = valueRule({
  description: "文字の大きさは DESIGN.md の段階から選ぶ",
  message:
    "文字の大きさは DESIGN.md > Typography の段階 (10・11・12・13・14px、見出しの 16・18・20・22px) から選ぶ。em・rem・pt や中間の値 (11.5px など)、calc() などの関数は使わない (許す形は DESIGN.md > Checks)",
  schema: [
    {
      type: "object",
      properties: { scale: { type: "array", items: { type: "number" } } },
      additionalProperties: false,
    },
  ],
  defaultOptions: [{ scale: DEFAULT_FONT_SIZE_SCALE }],
  // font の一括指定 (`font: 15px system-ui`) は仕様の並びで読み、大きさの位置を同じ一覧で見る。
  appliesTo: (property) => property === "font-size" || property === "font",
  allows: (property, value, options) => (property === "font" ? fontShorthandAllowed(value, options) : fontSizeAllowed(value, options)),
});

const fontWeightScale = valueRule({
  description: "文字の太さは 400 と 650 から選ぶ",
  message:
    "文字の太さは 400 (本文) か 650 (見出し・ラベル・ボタン) にする。500・600・700 などの中間の値や bold は使わない (DESIGN.md > Typography、許す形は DESIGN.md > Checks)",
  appliesTo: (property) => property === "font-weight" || property === "font",
  allows: (property, value, options) => (property === "font" ? fontShorthandWeightAllowed(value) : fontWeightAllowed(value, options)),
});

const shadowToken = valueRule({
  description: "影は --shadow-* を使う",
  message:
    "影を直書きしない。浮かぶ面は var(--shadow-floating)、入力欄のフォーカスの輪は var(--shadow-focus-ring) を使う。カードやタイルには影を付けない (DESIGN.md > Elevation & Depth)",
  appliesTo: (property) => property === "box-shadow",
  allows: (property, value, options) => shadowAllowed(value, options),
});

const zIndexToken = valueRule({
  description: "重なり順の層は --z-* を使う",
  message:
    "大きな z-index を直書きしない。ダイアログ・入れ子のダイアログ・Tooltip の層は var(--z-modal|modal-nested|tooltip) を使う。部品の中の前後 (-1〜10) だけは直書きでよい (DESIGN.md > Elevation & Depth、許す形は DESIGN.md > Checks)",
  schema: [
    {
      type: "object",
      properties: { maxLocal: { type: "integer" } },
      additionalProperties: false,
    },
  ],
  defaultOptions: [{ maxLocal: DEFAULT_MAX_LOCAL_Z_INDEX }],
  appliesTo: (property) => property === "z-index",
  allows: (property, value, options) => zIndexAllowed(value, options),
});

/** 浮いた面 (--shadow-floating を持つルール) の角丸は、メニューと道具が control、ダイアログが dialog、丸い印が round。 */
const FLOATING_RADIUS = /^var\(--radius-(control|dialog|round)\)$/;

const floatingRadius = {
  meta: {
    type: "problem",
    languages: ["css/css"],
    docs: { description: "浮いた面の角丸をそろえる", url: DESIGN_DOC },
    schema: [],
    messages: {
      radius: "浮いた面 (--shadow-floating) の角丸は、メニュー・ポップオーバー・浮いた道具が var(--radius-control)、ダイアログが var(--radius-dialog)、丸い印が var(--radius-round) (DESIGN.md > Elevation & Depth)",
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Rule(node) {
        const declarations = node.block.children.filter((child) => child.type === "Declaration");
        const last = (name) => declarations.findLast((declaration) => normalizeProperty(declaration.property) === name);
        const shadow = last("box-shadow");
        const radius = last("border-radius");
        if (!shadow || !radius || !rawText(sourceCode, shadow.value).includes("--shadow-floating")) return;
        if (!FLOATING_RADIUS.test(rawText(sourceCode, radius.value).trim())) context.report({ node: radius, messageId: "radius" });
      },
    };
  },
};

const focusRing = {
  meta: {
    type: "problem",
    languages: ["css/css"],
    docs: { description: "焦点の輪を1つの濃さと太さにそろえる", url: DESIGN_DOC },
    schema: [],
    messages: {
      outline: "焦点の輪を直書きしない。ボタンや行は outline: var(--outline-focus)、入力欄は @/components/ui/TextField (枠を var(--accent)、輪を var(--shadow-focus-ring)) を使う (DESIGN.md > Focus)",
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Rule(node) {
        if (!/:focus(?:-visible|-within)?(?![\w-])/i.test(rawText(sourceCode, node.prelude))) return;
        for (const declaration of node.block.children) {
          if (declaration.type !== "Declaration" || normalizeProperty(declaration.property) !== "outline") continue;
          const value = rawText(sourceCode, declaration.value).trim();
          if (!/^(?:none|0|var\(--outline-focus\))$/i.test(value)) context.report({ node: declaration, messageId: "outline" });
        }
      },
    };
  },
};

// 閉じられるタブ。CSS Modules の .tab は設定のタブにもあるので右サイドバーだけを見る。
const TAB_CLASSES = new Set(["document-tab", "workspace-tab", "document-tab-main", "document-tab-title", "document-tab-close"]);
const DOCK_TAB_CLASSES = new Set(["tab", "tabMain", "tabTitle", "tabIcon", "tabClose"]);

function targetsClosableTab(part, dock) {
  if (part.type === "ClassSelector") {
    const name = decodeName(part.name);
    return TAB_CLASSES.has(name) || (dock && DOCK_TAB_CLASSES.has(name));
  }
  if (part.type === "AttributeSelector") {
    const name = nameOf(part.name);
    return name === "data-closable-tab" || (name === "data-tone" && (part.value?.value ?? part.value?.name) === "tab-close");
  }
  // :is()・:where() の中に書いたタブも含める。
  return part.children?.some((child) => targetsClosableTab(child, dock));
}

const closableTab = {
  meta: {
    type: "problem",
    languages: ["css/css"],
    docs: { description: "閉じられるタブは文字とアイコンの濃淡で選択を示す", url: DESIGN_DOC },
    schema: [],
    messages: {
      decoration: "タブと閉じるボタンに背景・線・影を付けない。選択とホバーは文字とアイコンの濃淡で示す (DESIGN.md > Selection)",
    },
  },
  create(context) {
    const dock = context.filename.endsWith("RightDock.module.css");
    return {
      Declaration(node) {
        const property = normalizeProperty(node.property);
        if (!/^(background|border|box-shadow|text-shadow|text-decoration|outline)(-|$)/.test(property)) return;
        if (RADIUS_PROPERTY.test(property) || property === "outline-offset") return;
        const selectors = enclosingNodes(context.sourceCode, node)
          .filter((parent) => parent.type === "Rule" && parent.prelude?.type === "SelectorList")
          .flatMap((parent) => parent.prelude.children);
        const protectedTab = selectors.some((selector) => {
          const parts = selector.children;
          // ドラッグの挿入位置とキーボードの焦点は選択表示と別。
          if (parts.some((part) => part.type === "AttributeSelector" && nameOf(part.name) === "data-drop-before")) return false;
          if (property.startsWith("outline") && parts.some((part) => part.type === "PseudoClassSelector" && nameOf(part) === "focus-visible")) return false;
          return targetsClosableTab(selector, dock);
        });
        if (!protectedTab || isInsideForcedColors(context.sourceCode, node)) return;
        const value = rawText(context.sourceCode, node.value).trim();
        if (/^(none|transparent|0(px)?)$/i.test(value)) return;
        context.report({ node, messageId: "decoration" });
      },
    };
  },
};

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
    "メニューを自前で組まない。@/components/ui/Menu を使い、右クリックなどで座標に出すメニューは @/components/ui/ContextMenu を使う。矢印キー・文字での移動・サブメニュー・Esc で閉じて焦点を戻す動きはこの2つが持つ (DESIGN.md > Menus And Popovers)",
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
    const icons = iconImports();
    return {
      ImportDeclaration: icons.ImportDeclaration,
      JSXElement(node) {
        if (jsxName(node.openingElement.name) !== "button") return;
        const classes = guaranteedClasses(attribute(node.openingElement, "className")?.value);
        if (TOOL_BUTTON_CLASSES.some((name) => classes.has(name))) return;
        const children = node.children.filter((child) => !(child.type === "JSXText" && child.value.trim() === ""));
        if (children.length !== 1 || children[0].type !== "JSXElement") return;
        if (icons.drawnBy(children[0].openingElement)) context.report({ node: node.openingElement, messageId: "component" });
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

/** 式の中の JSX を、条件の枝や配列までたどって集める。 */
function jsxElementsIn(root) {
  const found = [];
  const visit = (node) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "JSXElement") found.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent") continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(root);
  return found;
}

/** アイコンを描く部品を見分ける。lucide-react から直接読み込んだものと、共通の部品 `<Icon name="…" />` (components/ui/Icon)。 */
function iconImports() {
  /** lucide-react から読み込んだ名前 → 元の名前。 */
  const lucide = new Map();
  const shared = new Set();
  /** `name` に入りうる語。三項演算子は両方の枝を見る。 */
  const words = (current) => {
    const node = unwrapExpression(current);
    if (node?.type === "JSXExpressionContainer") return words(node.expression);
    if (node?.type === "ConditionalExpression") return [...words(node.consequent), ...words(node.alternate)];
    return node?.type === "Literal" && typeof node.value === "string" ? [node.value] : [];
  };
  return {
    ImportDeclaration(node) {
      const from = node.source.value;
      if (typeof from !== "string") return;
      if (/^lucide-react(\/|$)/.test(from)) for (const specifier of node.specifiers) lucide.set(specifier.local.name, specifier.imported?.name ?? specifier.local.name);
      if (/(^|\/)ui\/Icon$|^\.\/Icon$/.test(from)) for (const specifier of node.specifiers) if (specifier.imported?.name === "Icon") shared.add(specifier.local.name);
    },
    /** このタグが描く絵の名前。アイコンのタグでなければ undefined。名前を変数で渡していれば空。 */
    drawnBy(openingElement) {
      const tag = jsxName(openingElement.name);
      if (!tag) return undefined;
      if (shared.has(tag)) return words(attribute(openingElement, "name")?.value);
      const original = lucide.get(tag.split(".")[0]);
      return original && [original];
    },
  };
}

const plainModalTitle = componentRule({
  description: "ダイアログの題にアイコンを付けない",
  message: "ダイアログの題にアイコンを付けない。ModalHeader の title には文字だけを渡す (DESIGN.md > Dialogs)",
  create(context) {
    const icons = iconImports();
    return {
      ImportDeclaration: icons.ImportDeclaration,
      JSXOpeningElement(node) {
        if (jsxName(node.name) !== "ModalHeader") return;
        const title = attribute(node, "title")?.value;
        for (const element of jsxElementsIn(title)) {
          if (icons.drawnBy(element.openingElement)) context.report({ node: element, messageId: "component" });
        }
      },
    };
  },
});

const cancelTone = componentRule({
  description: "キャンセルのボタンは枠のある secondary にする",
  message: "キャンセルのボタンは tone=\"secondary\" (既定) にする。枠なしや黒い面にしない (DESIGN.md > Buttons)",
  create(context) {
    /** `t("….cancel")` のように、最後の語が cancel で始まる文言の鍵を描いているか。 */
    const isCancelLabel = (child) => {
      const call = child.type === "JSXExpressionContainer" ? unwrapExpression(child.expression) : undefined;
      const key = call?.type === "CallExpression" ? call.arguments[0] : undefined;
      return key?.type === "Literal" && typeof key.value === "string" && /(^|\.)cancel[^.]*$/i.test(key.value);
    };
    return {
      JSXElement(node) {
        if (jsxName(node.openingElement.name) !== "Button" || !node.children.some(isCancelLabel)) return;
        const tone = attribute(node.openingElement, "tone");
        if (tone && attributeString(tone) !== "secondary") context.report({ node: node.openingElement, messageId: "component" });
      },
    };
  },
});

/** lucide-react の名前と、`ui/icons.ts` の名前。 */
const DELETE_ICONS = new Set(["Trash", "Trash2", "delete"]);
const MENU_ITEMS = new Set(["MenuItem", "ContextMenuItem"]);
const DANGER_TONES = new Set(["danger", "danger-solid"]);

const deleteTone = componentRule({
  description: "削除の操作は danger にする",
  message:
    "ごみ箱のアイコンを付けた操作は赤で示す。メニューの項目には danger を、Button・IconButton には tone=\"danger\" (確かめるダイアログの実行ボタンは danger-solid) を渡す (DESIGN.md > Buttons)",
  create(context) {
    const icons = iconImports();
    const hasDeleteIcon = (nodes) => nodes.flatMap(jsxElementsIn).some((element) => icons.drawnBy(element.openingElement)?.some((name) => DELETE_ICONS.has(name)));
    return {
      ImportDeclaration: icons.ImportDeclaration,
      JSXElement(node) {
        const { openingElement } = node;
        const name = jsxName(openingElement.name);
        if (MENU_ITEMS.has(name)) {
          if (!attribute(openingElement, "danger") && hasDeleteIcon([attribute(openingElement, "icon"), ...node.children])) {
            context.report({ node: openingElement, messageId: "component" });
          }
          return;
        }
        if (name !== "Button" && name !== "IconButton") return;
        if (DANGER_TONES.has(attributeString(attribute(openingElement, "tone")))) return;
        if (hasDeleteIcon(node.children)) context.report({ node: openingElement, messageId: "component" });
      },
    };
  },
});

const useToast = componentRule({
  description: "浮かべるお知らせは Toast を使う",
  message: "お知らせを自前のクラスで組まない。@/components/ui/Toast に kind を渡して使う。失敗でも面は黒いまま (DESIGN.md > Status And Toasts)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        const classes = classNameFragments(attribute(node, "className")).flatMap((fragment) => fragment.split(/\s+/));
        if (classes.some((name) => /(^|-)toast(-|$)/.test(name))) context.report({ node, messageId: "component" });
      },
    };
  },
});

const FORM_CONTROLS = new Set(["checkbox", "radio", "range"]);

const useFormControl = componentRule({
  description: "チェックボックス・ラジオ・スライダーは共通部品を使う",
  message:
    "OS の形のチェック・ラジオ・スライダーを置かない。@/components/ui/Checkable の Checkbox・Radio、@/components/ui/Slider、すぐ効く1つだけの入り切りは @/components/ui/settings の SwitchField を使う (DESIGN.md > Checks And Sliders)",
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (jsxName(node.name) === "input" && FORM_CONTROLS.has(attributeKeyword(attribute(node, "type")))) {
          context.report({ node, messageId: "component" });
        }
      },
    };
  },
});

const iconScale = {
  meta: {
    type: "suggestion",
    languages: ["js/js"],
    docs: { description: "Lucide のアイコンは3段階の大きさと、線の太さ 2 で使う", url: DESIGN_DOC },
    schema: [],
    messages: {
      size: "アイコンの大きさは 14 (小さい操作)・16 (ふつう・メニューの項目)・18 (道具の行) から選ぶ。空の画面の大きな印は @/components/ui/EmptyState が持つ (DESIGN.md > Shapes)",
      stroke: "アイコンの線の太さは既定の 2 のままにし、strokeWidth を渡さない (DESIGN.md > Shapes)",
    },
  },
  create(context) {
    const icons = iconImports();
    /** size に入りうる数値。三項演算子は両方の枝を見る。変数は見ない。 */
    const numbers = (current) => {
      const node = unwrapExpression(current);
      if (node?.type === "JSXExpressionContainer") return numbers(node.expression);
      if (node?.type === "ConditionalExpression") return [...numbers(node.consequent), ...numbers(node.alternate)];
      return node?.type === "Literal" && Number.isFinite(Number(node.value)) ? [Number(node.value)] : [];
    };
    return {
      ImportDeclaration: icons.ImportDeclaration,
      JSXOpeningElement(node) {
        if (!icons.drawnBy(node)) return;
        if (numbers(attribute(node, "size")?.value).some((size) => !ICON_SIZE_SCALE.includes(size))) context.report({ node, messageId: "size" });
        if (numbers(attribute(node, "strokeWidth")?.value).some((width) => width !== ICON_STROKE_WIDTH)) context.report({ node, messageId: "stroke" });
      },
    };
  },
};

// ---------------------------------------------------------------------------
// Document values
// ---------------------------------------------------------------------------

/** 教材の紙面の値の名前。値の定義のファイルが `:root` に書き、共有の紙面の CSS (document-surface.css) が var() で読む。 */
export const DOCUMENT_VALUE_NAME = /^--(?:shadow-)?doc-/;

/** 記録と比べる値の書き方。前後の空白を落とし、続く空白を1つにする。 */
export function documentValueText(text) {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * 教材の紙面の値を定義するファイル (eslint.config.mjs の DOCUMENT_CONTENT_FILES の CSS) を見る。
 * このファイルには値の規則を掛けないので、ここに置いた値は検査を通らずに使える。そこで、
 * - `:root` に `--doc-*`・`--shadow-doc-*` を定義する以外のもの (セレクタの付いたルール、at-rule、ほかの宣言) を落とす
 * - 定義の名前と値が記録 (apps/desktop/document-values.json) にあるものだけかを見る。記録に無い定義と、記録と違う値は、
 *   直書きの値を1件足したのと同じに落とす。記録に足すと、scripts/design-baseline.mjs check が base と比べて落とす
 *   (design-baseline-increase ラベルで通す。違反の記録 eslint-suppressions.json と同じ扱い)
 * - 記録にあって定義が無い名前を落とす (`pnpm design:prune` で記録から消す)
 */
const documentValue = {
  meta: {
    type: "problem",
    languages: ["css/css"],
    docs: { description: "教材の紙面の値は記録したものだけを :root に定義する", url: DESIGN_DOC },
    schema: [
      {
        type: "object",
        properties: { recorded: { type: "object", additionalProperties: { type: "string" } } },
        additionalProperties: false,
      },
    ],
    messages: {
      definitionsOnly:
        "紙面の値のファイルには、:root に --doc-*・--shadow-doc-* を定義するだけにする ({{what}})。紙面の規則は document-surface.css に、編集画面だけの見た目はエディタの CSS にトークンで書く (DESIGN.md > Checks)",
      unrecorded:
        "記録に無い紙面の値 {{name}}: {{value}}。直書きの値を1件足すのと同じに扱う。アプリの画面の見た目はトークンで書く。教材の紙面に要る値だけ apps/desktop/document-values.json に足し、PR で理由を書く (DESIGN.md > Checks)",
      changed:
        "紙面の値 {{name}} が記録と違う ({{recorded}} → {{value}})。値を変えるのは直書きの値を書き換えるのと同じに扱う。教材の紙面の値を変えるときだけ apps/desktop/document-values.json も直し、PR で理由を書く (DESIGN.md > Checks)",
      stale: "記録にある紙面の値 {{name}} が定義されていない。pnpm design:prune で apps/desktop/document-values.json から消す",
    },
  },
  create(context) {
    const recorded = context.options[0]?.recorded ?? {};
    const { sourceCode } = context;
    const defined = new Set();
    // :root のルールの中か (at-rule の中の :root は定義に数えない。at-rule そのものを落とす)。
    const rules = [];
    let atrules = 0;
    return {
      Atrule(node) {
        atrules += 1;
        context.report({ node, messageId: "definitionsOnly", data: { what: `@${node.name}` } });
      },
      "Atrule:exit"() {
        atrules -= 1;
      },
      Rule(node) {
        const selector = sourceCode.getText(node.prelude).trim();
        const root = selector === ":root" && atrules === 0;
        rules.push(root);
        if (selector !== ":root") context.report({ node: node.prelude, messageId: "definitionsOnly", data: { what: `${selector} {…}` } });
      },
      "Rule:exit"() {
        rules.pop();
      },
      Declaration(node) {
        if (!rules.at(-1) || !DOCUMENT_VALUE_NAME.test(node.property)) {
          if (atrules === 0) context.report({ node, messageId: "definitionsOnly", data: { what: node.property } });
          return;
        }
        defined.add(node.property);
        const value = documentValueText(sourceCode.getText(node.value));
        const before = Object.hasOwn(recorded, node.property) ? recorded[node.property] : undefined;
        if (before === undefined) context.report({ node, messageId: "unrecorded", data: { name: node.property, value } });
        else if (before !== value) context.report({ node, messageId: "changed", data: { name: node.property, recorded: before, value } });
      },
      "StyleSheet:exit"() {
        for (const name of Object.keys(recorded)) {
          if (!defined.has(name)) context.report({ loc: { line: 1, column: 0 }, messageId: "stale", data: { name } });
        }
      },
    };
  },
};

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
  "font-weight-scale": fontWeightScale,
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
  "use-form-control": useFormControl,
  "use-toast": useToast,
  "plain-modal-title": plainModalTitle,
  "cancel-tone": cancelTone,
  "delete-tone": deleteTone,
};

const designSystem = {
  meta: { name: "design-system" },
  rules: { ...valueRules, ...componentRules, "closable-tab": closableTab, "floating-radius": floatingRadius, "focus-ring": focusRing, "icon-scale": iconScale, "document-value": documentValue, "explained-exception": explainedException },
};

/** 規則を全部 error にした設定値。`eslint.config.mjs` から使う。 */
export function errorRules(rules) {
  return Object.fromEntries(Object.keys(rules).map((name) => [`design-system/${name}`, "error"]));
}

export default designSystem;
