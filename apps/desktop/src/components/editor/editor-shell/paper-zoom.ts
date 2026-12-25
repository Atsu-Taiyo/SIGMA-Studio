/**
 * 紙モードの拡大の中心。**指・カーソルの下にある紙の点を、拡大しても同じ場所に置く**。
 *
 * 紙は画面の中央に寄せられ、上には倍率で変わらない余白がある。スクロール量だけから計算すると
 * この 2 つの分だけずれるので、変える前と後に紙そのものの位置を測って合わせる。
 */

/** 画面のどこを動かさないか。`page` を渡すと、その紙の点をそこへ置く。 */
export interface ZoomAnchor {
  clientX: number;
  clientY: number;
  page?: { x: number; y: number };
}

/** 倍率を掛ける前の座標での、紙の置かれている場所。 */
export function paperOf(scroller: HTMLElement) {
  const page = scroller.querySelector<HTMLElement>(".page-canvas");
  const rect = page?.getBoundingClientRect();
  if (!page || !rect?.width) return null;
  const width = parseFloat(getComputedStyle(page).width) || page.offsetWidth;
  return width ? { rect, width, scale: rect.width / width } : null;
}

/**
 * 錨の指定が無いとき (±・％・キー) に動かさない所。見えている範囲の中央だが、教材の始まりでは紙の上の端。
 * 中央のままだと、始まりで大きくするたびに最初の行が上へ隠れ、小さくして戻しても始まりに戻らない。
 *
 * 間は、紙の上から q の点を、窓の上から q/2 (中央まで) の高さに置く。倍率に依らない決め方なので、
 * 次に変えるときも同じ点が錨になり、拡大して戻せば元の所に戻る (50% より大きい倍率の間)。
 */
export function viewAnchor(scroller: HTMLElement): ZoomAnchor {
  const rect = scroller.getBoundingClientRect(), { rect: { top }, scale } = paperOf(scroller) ?? { rect, scale: 1 };
  const down = (rect.top - top) / Math.max(scale - .5, .001) / 2;
  return { clientX: rect.left + scroller.clientWidth / 2, clientY: Math.max(top, rect.top + Math.min(down, scroller.clientHeight / 2)) };
}

export function holdPaper(scroller: HTMLElement, anchor = viewAnchor(scroller)): Required<ZoomAnchor> | null {
  if (anchor.page) return anchor as Required<ZoomAnchor>;
  const paper = paperOf(scroller);
  if (!paper) return null;
  return { ...anchor, page: { x: (anchor.clientX - paper.rect.left) / paper.scale, y: (anchor.clientY - paper.rect.top) / paper.scale } };
}

/** 倍率を変えたあとに呼ぶ。何度呼んでも結果は同じ。 */
export function releasePaper(scroller: HTMLElement, { clientX, clientY, page }: Required<ZoomAnchor>): void {
  const paper = paperOf(scroller);
  if (!paper) return;
  const left = paper.rect.left + page.x * paper.scale - clientX;
  const top = paper.rect.top + page.y * paper.scale - clientY;
  if (Math.abs(left) >= .5) scroller.scrollLeft += left;
  if (Math.abs(top) >= .5) scroller.scrollTop += top;
}
