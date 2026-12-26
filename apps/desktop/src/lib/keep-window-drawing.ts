import { getDesktopBridge } from "@/lib/desktop-bridge";

/** 紙面は「できた」のあとに装飾で作り直されることがあり、使う側も少し待ってから読む。その間も描かせておく。 */
const LINGER_MS = 1_000;

let holders = 0;

/**
 * デスクトップ版のウィンドウを、隠れていても描かせ続ける。返した関数で終わりを知らせる。
 *
 * 最小化・⌘H・ほかのウィンドウの下では、描画のコマ (`requestAnimationFrame`) が来ない。コマを待って組む紙面はそこで
 * 止まり、書き出しはウィンドウを戻すまで終わらない。ブラウザ版・埋め込み・iPad には頼む相手がいないので、何もしない。
 */
export function keepWindowDrawing(): () => void {
  const keepDrawing = getDesktopBridge()?.app?.keepDrawing;
  if (!keepDrawing) return () => undefined;
  // 断られても、ウィンドウが見えたときに組み終わる。
  const ask = (keep: boolean) => { void keepDrawing(keep).catch(() => undefined); };
  holders += 1;
  if (holders === 1) ask(true);
  return () => {
    window.setTimeout(() => {
      holders -= 1;
      if (holders === 0) ask(false);
    }, LINGER_MS);
  };
}
