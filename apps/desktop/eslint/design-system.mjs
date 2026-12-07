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
const MASK_PROPERTY = /^(-webkit-)?mask/;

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
// CSS value helpers (csstree plain nodes from @eslint/css)
// ---------------------------------------------------------------------------

/** 値の木を前順にたどる。`url()` と文字列の中は値ではないので入らない。 */
function walkValue(node, visit, inVar = false) {
  if (!node || node.type === "Url" || node.type === "String") return;
  const isVar = node.type === "Function" && node.name.toLowerCase() === "var";
  if (visit(node, inVar) === false) return;
  for (const child of node.children ?? []) walkValue(child, visit, inVar || isVar);
}

function containsVar(node) {
  let found = false;
  walkValue(node, (child) => {
    if (child.type === "Function" && child.name.toLowerCase() === "var") found = true;
  });
  return found;
}

/** 宣言の値が `inherit` などの CSS 全体のキーワードだけか。 */
function isWideKeyword(value) {
  const children = value?.children ?? [];
  return children.length === 1 && children[0].type === "Identifier" && CSS_WIDE_KEYWORDS.has(children[0].name.toLowerCase());
}

function rawText(sourceCode, node) {
  return sourceCode.text.slice(node.loc.start.offset, node.loc.end.offset);
}

/** 宣言を囲む規則 (Rule) と at-rule をたどる。 */
function enclosingNodes(sourceCode, node) {
  const nodes = [];
  for (let current = sourceCode.getParent(node); current; current = sourceCode.getParent(current)) {
    nodes.push(current);
  }
  return nodes;
}

function isInsideForcedColors(sourceCode, node) {
  return enclosingNodes(sourceCode, node).some(
    (parent) => parent.type === "Atrule" && parent.name === "media" && parent.prelude && /forced-colors/.test(rawText(sourceCode, parent.prelude)),
  );
}

function isRootTokenDefinition(sourceCode, node) {
  if (!node.property.startsWith("--")) return false;
  const rule = enclosingNodes(sourceCode, node).find((parent) => parent.type === "Rule");
  return Boolean(rule?.prelude) && rawText(sourceCode, rule.prelude).trim() === ":root";
}

const HEX_IN_TEXT = /#[0-9a-f]{3,8}\b/i;
const COLOR_FUNCTION_IN_TEXT = /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;

/** カスタムプロパティの値や var() の代替値 (csstree では Raw のまま) に色の直書きがあるか。 */
function rawTextHasColor(text, allowNamed = true) {
  const withoutNames = text.replace(/--[\w-]+/g, "");
  if (HEX_IN_TEXT.test(withoutNames) || COLOR_FUNCTION_IN_TEXT.test(withoutNames)) return true;
  return allowNamed && withoutNames.split(/[^a-z]+/i).some((word) => NAMED_COLORS.has(word.toLowerCase()));
}

function cssValueHasColor(property, value) {
  const allowNamed = COLOR_PROPERTY.test(property);
  let found = false;
  walkValue(value, (node) => {
    if (found) return false;
    if (node.type === "Hash") found = true;
    else if (node.type === "Function" && COLOR_FUNCTIONS.has(node.name.toLowerCase())) found = true;
    else if (allowNamed && node.type === "Identifier" && NAMED_COLORS.has(node.name.toLowerCase())) found = true;
    // var(--x, #fff) の代替値。トークンが無いときに出る色も直書きの色になる。
    else if (node.type === "Raw" && rawTextHasColor(node.value, allowNamed)) found = true;
    return !found;
  });
  return found;
}

function dimensionPx(node) {
  if (node.type !== "Dimension") return undefined;
  return node.unit.toLowerCase() === "px" ? Math.abs(Number(node.value)) : undefined;
}

// ---------------------------------------------------------------------------
// Inline style helpers (JSX `style={{…}}`)
// ---------------------------------------------------------------------------

function* inlineStyleEntries(attribute) {
  if (attribute.name?.name !== "style") return;
  const expression = attribute.value?.type === "JSXExpressionContainer" ? attribute.value.expression : undefined;
  if (expression?.type !== "ObjectExpression") return;
  for (const property of expression.properties) {
    if (property.type !== "Property" || property.computed) continue;
    const key = property.key.type === "Identifier" ? property.key.name : typeof property.key.value === "string" ? property.key.value : undefined;
    if (!key) continue;
    const literal = staticValue(property.value);
    if (literal === undefined) continue;
    yield { key, value: literal, node: property };
  }
}

function staticValue(node) {
  if (node.type === "Literal" && (typeof node.value === "string" || typeof node.value === "number")) return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  if (node.type === "UnaryExpression" && node.operator === "-" && node.argument.type === "Literal" && typeof node.argument.value === "number") {
    return -node.argument.value;
  }
  return undefined;
}

/** camelCase の style キーを CSS のプロパティ名へ (`borderTopLeftRadius` → `border-top-left-radius`)。 */
function cssPropertyName(key) {
  return key.startsWith("--") ? key : key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** style の文字列値に含まれる長さを px と単位の組で返す。数値は React が px として扱う。 */
function inlineLengths(value) {
  if (typeof value === "number") return [{ amount: Math.abs(value), unit: "px" }];
  const withoutVars = value.replace(/var\([^)]*\)/g, "");
  return [...withoutVars.matchAll(/(-?\d*\.?\d+)([a-z%]*)/gi)].map((match) => ({ amount: Math.abs(Number(match[1])), unit: match[2].toLowerCase() }));
}

// ---------------------------------------------------------------------------
// Rule factory for value rules shared by CSS and inline styles
// ---------------------------------------------------------------------------

function valueRule({ description, message, schema = [], defaultOptions, css, inline }) {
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
      return {
        Declaration(node) {
          if (css(node, { sourceCode, options })) context.report({ node, messageId: "value" });
        },
        JSXAttribute(node) {
          for (const entry of inlineStyleEntries(node)) {
            if (inline(cssPropertyName(entry.key), entry.value, options)) context.report({ node: entry.node, messageId: "value" });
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
  css(node, { sourceCode, options }) {
    if (node.property.startsWith("--")) {
      if (options.allowRootTokens && isRootTokenDefinition(sourceCode, node)) return false;
      return node.value?.type === "Raw" && rawTextHasColor(node.value.value);
    }
    const property = node.property.toLowerCase();
    if (MASK_PROPERTY.test(property) || isInsideForcedColors(sourceCode, node)) return false;
    return cssValueHasColor(property, node.value);
  },
  inline(property, value) {
    if (typeof value !== "string" || MASK_PROPERTY.test(property)) return false;
    if (!COLOR_PROPERTY.test(property) && !property.startsWith("--")) return false;
    return rawTextHasColor(value);
  },
});

const spacingToken = valueRule({
  description: "margin・padding・gap は --space-* を使う",
  message:
    "余白を直書きしない。var(--space-xs|sm|md|lg|xl|2xl…) か layout の Stack / Inline / Inset を使う。1px・2px の補正だけは直書きでよい (DESIGN.md > Layout > Spacing Scale)",
  css(node) {
    if (!SPACING_PROPERTY.test(node.property.toLowerCase())) return false;
    let found = false;
    walkValue(node.value, (child) => {
      if (found) return false;
      if (child.type !== "Dimension") return true;
      const unit = child.unit.toLowerCase();
      if (LAYOUT_RELATIVE_UNITS.has(unit)) return true;
      const px = dimensionPx(child);
      found = px === undefined ? Number(child.value) !== 0 : px > SPACING_HAIRLINE_PX;
      return !found;
    });
    return found;
  },
  inline(property, value) {
    if (!SPACING_PROPERTY.test(property)) return false;
    return inlineLengths(value).some(({ amount, unit }) => {
      if (LAYOUT_RELATIVE_UNITS.has(unit)) return false;
      return unit === "px" || unit === "" ? amount > SPACING_HAIRLINE_PX : amount !== 0;
    });
  },
});

const radiusToken = valueRule({
  description: "角丸は --radius-* を使う",
  message:
    "角丸を直書きしない。var(--radius-control|panel|dialog|round) か、ツールボタンなど小さな面の var(--radius-tool|tool-sm|inner) を使う (DESIGN.md > Shapes)",
  css(node) {
    if (!RADIUS_PROPERTY.test(node.property.toLowerCase())) return false;
    let found = false;
    walkValue(node.value, (child) => {
      if (found) return false;
      // calc(var(--radius-control) - 2px) のように、トークンから求めた値は許す (入れ子の角丸を外側に合わせる)。
      if (child.type === "Function" && containsVar(child)) return false;
      if ((child.type === "Dimension" || child.type === "Percentage") && Number(child.value) !== 0) found = true;
      return !found;
    });
    return found;
  },
  inline(property, value) {
    if (!RADIUS_PROPERTY.test(property)) return false;
    if (typeof value === "string" && value.includes("var(")) return false;
    return inlineLengths(value).some(({ amount }) => amount !== 0);
  },
});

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
  css(node, { options }) {
    if (node.property.toLowerCase() !== "font-size") return false;
    const children = node.value?.children ?? [];
    if (children.length === 1) {
      const [only] = children;
      if (only.type === "Function" && only.name.toLowerCase() === "var") return false;
      if (only.type === "Identifier" && CSS_WIDE_KEYWORDS.has(only.name.toLowerCase())) return false;
      if (only.type === "Dimension" && only.unit.toLowerCase() === "em" && Number(only.value) === 1) return false;
      if (only.type === "Percentage" && Number(only.value) === 100) return false;
      if (only.type === "Dimension" && only.unit.toLowerCase() === "px") return !options.scale.includes(Number(only.value));
    }
    return true;
  },
  inline(property, value, options) {
    if (property !== "font-size") return false;
    if (typeof value === "number") return !options.scale.includes(value);
    if (value.startsWith("var(") || CSS_WIDE_KEYWORDS.has(value)) return false;
    const match = /^(\d*\.?\d+)px$/.exec(value.trim());
    return !match || !options.scale.includes(Number(match[1]));
  },
});

const shadowToken = valueRule({
  description: "影は --shadow-* を使う",
  message:
    "影を直書きしない。浮かぶ面は var(--shadow-floating)、入力欄のフォーカスの輪は var(--shadow-focus-ring) を使う。カードやタイルには影を付けない (DESIGN.md > Elevation & Depth)",
  css(node) {
    if (node.property.toLowerCase() !== "box-shadow") return false;
    const children = node.value?.children ?? [];
    if (isWideKeyword(node.value)) return false;
    if (children.length === 1 && children[0].type === "Identifier" && children[0].name.toLowerCase() === "none") return false;
    return !children.every((child) => child.type === "Operator" || (child.type === "Function" && child.name.toLowerCase() === "var" && /^--shadow-/.test(child.children?.[0]?.name ?? "")));
  },
  inline(property, value) {
    if (property !== "box-shadow" || typeof value !== "string") return false;
    const trimmed = value.trim();
    return !(trimmed === "none" || CSS_WIDE_KEYWORDS.has(trimmed) || /^var\(--shadow-[\w-]+\)(\s*,\s*var\(--shadow-[\w-]+\))*$/.test(trimmed));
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
  css(node, { options }) {
    if (node.property.toLowerCase() !== "z-index") return false;
    const children = node.value?.children ?? [];
    return children.some((child) => child.type === "Number" && (Number(child.value) > options.maxLocal || Number(child.value) < -1));
  },
  inline(property, value, options) {
    if (property !== "z-index") return false;
    const amount = typeof value === "number" ? value : Number(value);
    return Number.isFinite(amount) && (amount > options.maxLocal || amount < -1);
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

/** className の式に現れる文字列片 (三項演算子や clsx の引数も含む)。 */
function classNameFragments(item) {
  if (!item?.value) return [];
  const fragments = [];
  const visit = (node) => {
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
        if (name === "input" && OS_PICKER_INPUT_TYPES.has(attributeString(attribute(node, "type")))) {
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
        const role = attributeString(attribute(node, "role"));
        if (name === "dialog" || role === "alertdialog" || (attribute(node, "aria-modal") && modal !== "false" && modal !== false)) {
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
        if (attributeString(attribute(node, "role")) === "menu") context.report({ node, messageId: "component" });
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
        const className = attribute(node.openingElement, "className");
        if (TOOL_BUTTON_CLASSES.some((name) => hasClass(className, name))) return;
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
        if (jsxName(node.name) === "input" && attributeString(attribute(node, "type")) === "search") {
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

/**
 * 理由が仮の言葉 (TODO・FIXME・あとで など) と記号だけのもの。理由ではなく、直すのを先送りした印なので通さない。
 */
const PLACEHOLDER_REASON =
  /^(?:todo|fixme|xxx|hack|tbd|wip|later|temp|tmp|あとで|後で|仮|とりあえず|暫定|一時的|要修正|要確認|未定|そのうち|直す|直します|修正|対応|予定|する|します|[\s\p{P}\p{S}])+$/iu;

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
          else if (PLACEHOLDER_REASON.test(justification)) context.report({ loc, messageId: "placeholder" });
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
