import { mathFieldDefaultMode } from "@/features/rendering/core";
import type { MathRenderEnvironment } from "@/lib/math-environment";
import { installVvEditorSupport } from "@/lib/mathlive-vv";
import {
  isBuiltInVvMacro,
  SIGMA_MATHLIVE_EDITOR_MACROS,
  SIGMA_MATHLIVE_EDITOR_VECTOR_MACRO,
  SIGMA_MATHLIVE_MACRO_STYLES,
} from "@/lib/math-macros";
import { MATHLIVE_BOX_LAYOUT_CLASS, normalizeMathLiveBoxStyle } from "@/lib/mathlive-box-layout";
import { installMathLiveCompositionAnchor } from "@/lib/mathlive-composition-anchor";
import { installMathLiveCompositionSelection } from "@/lib/mathlive-composition-selection";
import { installMathLiveHalfWidthInput } from "@/lib/mathlive-half-width-input";
import { collidesWithMathKeyboardShortcut } from "@/lib/math-keyboard-shortcuts";
import { installMathLivePhysics } from "@/lib/mathlive-physics";
import { installMathLiveOpenFenceLatex } from "@/lib/mathlive-open-fence";

export const MATHLIVE_MATH_MODE_SPACE = "\\ ";

export function configureMathLiveSpace(mathField: { mathModeSpace?: string }) {
  mathField.mathModeSpace = MATHLIVE_MATH_MODE_SPACE;
}

export type InlineMathLiveFieldElement = HTMLElement & {
  defaultMode?: "inline-math" | "math" | "text";
  environmentPopoverPolicy?: "auto" | "off" | "on";
  executeCommand?: (command: string | [string, unknown]) => void;
  keybindings?: readonly { key: string }[];
  insert?: (text: string, options?: {
    focus?: boolean;
    format?: "latex";
    mode?: "math" | "text";
    selectionMode?: "after" | "placeholder";
  }) => void;
  mathModeSpace?: string;
  macros?: Readonly<Record<string, unknown>>;
  mathVirtualKeyboardPolicy?: "auto" | "manual" | "sandboxed";
  menuItems?: readonly unknown[];
  onScrollIntoView?: (() => void) | null;
  popoverPolicy?: "auto" | "off";
  smartFence?: boolean;
};

const SIGMA_MATHLIVE_MACRO_STYLE_ATTRIBUTE = "data-sigma-math-macro-styles";
const observedBoxRoots = new WeakSet<ShadowRoot>();

function installMathLiveBoxLayout(root: ShadowRoot) {
  if (observedBoxRoots.has(root)) return;
  observedBoxRoots.add(root);
  const normalize = () => {
    root.querySelectorAll<HTMLElement>(".ML__box").forEach((frame) => {
      const box = frame.parentElement;
      if (!frame.style.border || !box || box.classList.contains(MATHLIVE_BOX_LAYOUT_CLASS)) return;
      const style = normalizeMathLiveBoxStyle(box.getAttribute("style") ?? "");
      if (style) {
        box.setAttribute("style", style);
        box.classList.add(MATHLIVE_BOX_LAYOUT_CLASS);
      }
    });
  };
  // MathLive replaces its output on input and selection changes. Observe only
  // child lists so our style/class updates cannot retrigger this observer.
  new MutationObserver(normalize).observe(root, { childList: true, subtree: true });
  normalize();
}

function installSigmaMathLiveMacroStyles(mathField: InlineMathLiveFieldElement) {
  const shadowRoot = mathField.shadowRoot;
  if (!shadowRoot || shadowRoot.querySelector(`style[${SIGMA_MATHLIVE_MACRO_STYLE_ATTRIBUTE}]`)) {
    return;
  }
  const style = document.createElement("style");
  style.setAttribute(SIGMA_MATHLIVE_MACRO_STYLE_ATTRIBUTE, "");
  style.textContent = SIGMA_MATHLIVE_MACRO_STYLES;
  shadowRoot.append(style);
  installMathLiveBoxLayout(shadowRoot);
}

/**
 * 編集中の `math-field` を文書の描画環境に合わせる。組版スタイルは `defaultMode` 経由でしか
 * 効かせられない (静的側は TeX 前置) が、値の出典は静的側と同じ `mathFieldDefaultMode` 1 つ。
 * これを直値に戻すと「編集中だけ組版が違う」が再発する。
 */
export function configureInlineMathLiveField(
  mathField: InlineMathLiveFieldElement,
  environment: MathRenderEnvironment,
) {
  installMathLivePhysics(mathField, environment.macroSet.physicsOverrides);
  installSigmaMathLiveMacroStyles(mathField);
  if (mathField.shadowRoot) {
    installMathLiveCompositionAnchor(mathField.shadowRoot);
    installMathLiveCompositionSelection(mathField, mathField.shadowRoot);
    installMathLiveHalfWidthInput(mathField.shadowRoot);
    // MathLive は自前の数式キーボードを使う前提で、受け口に `inputmode=none` を付ける。こちらはそれを出さないので、
    // そのままだと iPad などで画面のキーボードが出ず、数式を打てない。
    const sink = mathField.shadowRoot.querySelector<HTMLElement>(".ML__keyboard-sink");
    sink?.setAttribute("inputmode", "text");
    // カーソルは MathLive が描く。iPad は受け口のカーソルも画面に出すので消す。
    sink?.style.setProperty("caret-color", "transparent");
  }
  mathField.defaultMode = mathFieldDefaultMode(environment.typesetStyle);
  mathField.environmentPopoverPolicy = "off";
  configureMathLiveSpace(mathField);
  mathField.mathVirtualKeyboardPolicy = "manual";
  const macros: Record<string, unknown> = {
    ...(mathField.macros ?? {}),
    ...SIGMA_MATHLIVE_EDITOR_MACROS,
    ...environment.macroSet.mathLiveMacros,
  };
  // The built-in \vv keeps its operand editable; a document's own \vv wins.
  const builtInVv = isBuiltInVvMacro(macros.vv);
  if (builtInVv) {
    macros.vv = SIGMA_MATHLIVE_EDITOR_VECTOR_MACRO;
  }
  mathField.macros = macros;
  installVvEditorSupport(mathField, builtInVv);
  mathField.popoverPolicy = "auto";
  // 開き括弧を打った時点で閉じ括弧も入る MathLive 標準の挙動 (`\left(\right)` を作る)。
  // 既定値に頼らず明示しておく。閉じ括弧が薄く出ないようにする CSS は
  // `.inline-math-field { --smart-fence-opacity: 1 }` 側にある。
  mathField.smartFence = true;
  // その括弧の閉じ側を消したとき `(x.` と書き出さないようにする (`mathlive-open-fence.ts`)。
  installMathLiveOpenFenceLatex(mathField);
  // 数式のショートカット (⌃H の sin・⌃D の行列・⌃B の枠…) と同じキーの MathLive 既定動作を外す。
  // MathLive はショートカットより先にキーを受けるので、残すと挿入の前に文字が消える・動く。
  const keybindings = mathField.keybindings;
  if (keybindings?.some((binding) => collidesWithMathKeyboardShortcut(binding.key))) {
    mathField.keybindings = keybindings.filter((binding) => !collidesWithMathKeyboardShortcut(binding.key));
  }
  const canvas = mathField.closest?.<HTMLElement>(".editor-canvas");
  if (canvas) {
    // MathLive's focus() ignores FocusOptions and scrolls every ancestor by
    // default. Only reveal an offscreen field inside its own document pane.
    mathField.onScrollIntoView = () => {
      const viewport = canvas.getBoundingClientRect();
      const field = mathField.getBoundingClientRect();
      const top = field.top < viewport.top ? field.top - viewport.top
        : field.bottom > viewport.bottom ? field.bottom - viewport.bottom : 0;
      const left = field.left < viewport.left ? field.left - viewport.left
        : field.right > viewport.right ? field.right - viewport.right : 0;
      if (top || left) canvas.scrollBy({ top, left, behavior: "instant" });
    };
  }
  try {
    mathField.menuItems = [];
    mathField.executeCommand?.("hideVirtualKeyboard");
  } catch {
    // MathLive may throw before the custom element finishes mounting.
  }
}
