// 直前の操作がキーか、ポインターか。プログラムが動かした焦点を、キーで動いた焦点と見分けるために使う。
let lastInputWasKey = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", () => { lastInputWasKey = true; }, true);
  for (const type of ["pointerdown", "pointermove"]) window.addEventListener(type, () => { lastInputWasKey = false; }, true);
}

export function wasLastInputKey(): boolean {
  return lastInputWasKey;
}
