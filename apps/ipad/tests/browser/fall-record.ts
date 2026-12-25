import { test } from "@playwright/test";

declare global { interface Window { whatWentOn?(): string } }

/**
 * For falls which nobody can bring about again (`unsteady.md`). A test of the file which calls this, and falls, leaves a record:
 * the boxes on the paper and which of them can still be written in, what has the focus, and the last presses, each with what was
 * open by then. `falls.mjs` shows it in the summary of the run, also when the test has passed at the second try.
 */
export function recordFalls() {
  test.beforeEach(({ page }) => page.addInitScript(watch));
  test.afterEach(async ({ page }, info) => {
    if (info.status === info.expectedStatus) return;
    const record = await page.evaluate(() => window.whatWentOn?.());
    if (record) await info.attach("落ちたときの画面", { body: record, contentType: "text/plain" });
  });
}

/** In the page, from before the app is there: each event is heard here first, and is noted before the app does anything with it. */
function watch() {
  const BOX = ".page-canvas [data-overlay-shape-id]", LINES = 50;
  /** What else may go on, and what tells so. */
  const ALSO = { 図形の編集面が開いている: ".page-canvas .page-overlay-layer.editing", ヘッダーかフッターを書いている: ".page-running-editor-band.editing",
    選択の枠がある: ".notebook-selection", 本文を書いている: "[data-body-writing]" };
  const lines: string[] = [];
  const now = () => Math.round(performance.now());
  const id = (box: Element) => "箱" + box.getAttribute("data-overlay-shape-id")!.slice(-4);
  const boxes = () => Array.from(document.querySelectorAll(BOX));
  const writable = (box: Element) => !!box.querySelector("[contenteditable=true]");
  const written = () => boxes().filter(writable).map(id).join("と") || "なし";
  const name = (at: EventTarget | null) => {
    if (!(at instanceof Element)) return "画面";
    const box = at.closest(BOX);
    return [at.localName, ...Array.from(at.classList).slice(0, 2)].join(".") + (box ? `(${id(box)})` : "");
  };
  const state = () => [`書ける箱: ${written()}`, `焦点: ${name(document.activeElement)}`,
    ...Object.entries(ALSO).filter(([, at]) => document.querySelector(at)).map(([what]) => what)].join("、");
  const note = (what: string) => { lines.push(`${now()} ${what} | ${state()}`); lines.splice(0, lines.length - LINES); };

  for (const type of ["pointerdown", "pointerup", "pointercancel", "mousedown", "click", "focusin", "focusout", "scroll"]) window.addEventListener(type, e => {
    // Of paper which goes on moving only the first and the last step stay.
    if (type === "scroll" && lines.length > 1 && lines.slice(-2).every(line => line.includes(" scroll "))) lines.pop();
    const by = e instanceof PointerEvent && e.pointerType ? ` ${e.pointerType}` : "", at = e instanceof MouseEvent ? ` ${Math.round(e.clientX)},${Math.round(e.clientY)}` : "";
    const late = Math.round(performance.now() - e.timeStamp);
    note(`${type}${by}${at} ${name(e.target)}${late > 15 ? ` (${late}ミリ秒遅れて届いた)` : ""}`);
  }, true);
  let before = written();
  new MutationObserver(() => {
    if (written() === before) return;
    before = written();
    note("書ける箱が変わった");
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["contenteditable"] });

  window.whatWentOn = () => [
    `${now()} ${state()}`,
    ...boxes().map(box => {
      const { left, top, width, height } = box.getBoundingClientRect();
      return [id(box), `${Math.round(left)},${Math.round(top)}`, `${Math.round(width)}×${Math.round(height)}`, ...writable(box) ? ["書ける"] : [],
        ...box.contains(document.activeElement) ? ["焦点"] : [], `「${box.textContent!.slice(0, 20)}」`, ...box.classList].join(" ");
    }),
    "", "それまでの操作 (開いてからのミリ秒、操作、そのときの画面):", ...lines,
  ].join("\n");
}
