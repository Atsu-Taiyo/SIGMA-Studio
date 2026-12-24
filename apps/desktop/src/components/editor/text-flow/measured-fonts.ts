/**
 * 計測したときの字体の様子。字体が載る前に測った行は、載ると数 px 動く。その位置を教材へ書くと、図形がずれたまま残る。
 */
export interface MeasuredFonts {
  /** `FontFaceSet.ready` は、字体の読み込みが始まるたびに別の promise になる。同じなら、その間に何も載っていない。 */
  ready: unknown;
  /** 読み込み中の字体が無いか。読めなかった字体も、読み込みが終わったとみなす (代わりの字体のまま使われる)。 */
  loaded: boolean;
}

/** 紙面を組み終えてから読む。組んだことで字体の読み込みが始まることがある (`ready` を読むと、その場で組まれる)。 */
export function readMeasuredFonts(): MeasuredFonts {
  const fonts = typeof window === "undefined" ? undefined : window.document.fonts;
  return { ready: fonts?.ready, loaded: fonts?.status !== "loading" };
}

/**
 * 計測した行が、いまもその位置にあるか。完了の通知 (`loadingdone`) には頼らない: 通知の前に状態だけが変わって
 * いることがあり、WebKit は通知を送らないことがある。
 */
export function measuredFontsHold(measured: MeasuredFonts, now: MeasuredFonts = readMeasuredFonts()): boolean {
  return measured.loaded && now.loaded && measured.ready === now.ready;
}

/** いま描いている文字の字体がまだ載っていないとき、載り終えてから一度だけ呼ぶ。載っているなら呼ばない。 */
export function onceFontsAreLoaded(then: () => void): void {
  const fonts = typeof window === "undefined" ? undefined : window.document.fonts;
  // 先に `ready` を読む。読むとその場で組まれ、要る字体の読み込みが始まる (`readMeasuredFonts`)。
  const ready = fonts?.ready;
  if (fonts?.status === "loading") {
    void ready?.then(then);
  }
}
