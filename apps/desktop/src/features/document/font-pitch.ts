import { fontFamilyKey } from "./body-font";

/**
 * 英数字の幅が字ごとに違う (等幅でない) と分かっている書体。書体メニュー・枠の既定・同梱の書体と、その代わりに
 * 並べてある書体を入れる。
 *
 * 等幅の書体の一覧は持たない。「この PC の書体」や読み込んだ教材には知らない等幅がいくらでもあり、載せ忘れた書体を
 * 狭く数えると、番号が切れて `1.` が `.` に見える。広く数えた場合は、横に送れる箱が左へ広がるだけで済む。
 */
const PROPORTIONAL_FONTS: ReadonlySet<string> = new Set([
  "serif", "sans-serif", "cursive", "system-ui", "ui-serif", "ui-sans-serif", "-apple-system", "blinkmacsystemfont",
  // 同梱
  "m plus 1p", "noto serif jp", "noto sans symbols", "stix two math", "katex_main",
  // 和文
  "noto sans jp", "noto sans cjk jp", "yu gothic", "yugothic", "yu mincho", "yumincho", "meiryo",
  "biz udpgothic", "biz udpmincho", "ms pgothic", "ms pmincho",
  "hiragino sans", "hiragino kaku gothic pron", "hiragino mincho pron", "hiragino maru gothic pron",
  "tsukushi a round gothic", "tsukushi b round gothic", "tsukushi mincho", "klee", "osaka",
  // 欧文
  "sf pro text", "new york", "segoe ui", "helvetica neue", "helvetica", "arial", "avenir next", "avenir", "futura",
  "trebuchet ms", "gill sans", "optima", "candara", "palatino", "palatino linotype", "baskerville", "georgia", "didot",
  "bodoni 72", "hoefler text", "chalkboard se", "comic sans ms", "marker felt", "times new roman", "times",
]);

/**
 * この指定で描くと、どの字も同じ幅の書体になるかもしれないか。指定が無ければ教材の既定の書体なので `false`。
 *
 * 先頭の書体が無い端末では後ろの書体で描くので、並びの 1 つでも等幅かもしれなければ `true`。
 */
export function mayBeFixedPitchFont(fontFamily: string | undefined): boolean {
  return Boolean(fontFamily) && fontFamilyKey(fontFamily!).split(",").some((family) => !PROPORTIONAL_FONTS.has(family));
}
