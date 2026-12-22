// Simulator QA bundle only, never in a release: a note, handwriting, the lasso, then SIGMA AI, as a user would.
// `step.js` beside it sets window.SIGMA_STEP: answer (ask, follow up, paste), insert (a part made with the tools), cut, blocked (whatever the gateway
// stand-in `ai-gateway-mock.mjs` refuses), offline (the runner stops the stand-in before the question), slow (stays
// mid-answer), signedout (signs out first).
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const named = name => document.querySelector(`button[aria-label="${name}"]`) ??
  [...document.querySelectorAll('button,[role="menuitem"]')].find(b => b.textContent.trim() === name);
async function until(test, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const value = test(); if (value) return value; }
  throw Error("timeout");
}
function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
    element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true }));
  element.click();
}
async function tap(name, ms = 600) { press(await until(() => named(name))); await sleep(ms); }
function report(text) {
  document.querySelector("[data-exercise]")?.remove();
  const box = document.createElement("div");
  box.setAttribute("data-exercise", "");
  box.style.cssText = "position:fixed;left:8px;top:60px;z-index:99999;background:#111;color:#fff;font:13px sans-serif;padding:4px 8px;border-radius:6px";
  box.textContent = "QA " + window.SIGMA_STEP + ": " + text;
  document.body.append(box);
}
/** The same stroke the native PencilKit layer hands over. */
function write(points) {
  window.dispatchEvent(new CustomEvent("sigma-pencil", { detail: { points: points.map(([x, y], i) => ({ x, y, time: i * 12, pressure: .56, altitude: 1.24, azimuth: 1.9 })) } }));
}
function pen(points) {
  const target = document.elementFromPoint(...points[0]);
  Element.prototype.setPointerCapture = () => {};
  const send = (name, [clientX, clientY]) => target.dispatchEvent(new PointerEvent(name,
    { pointerId: 21, pointerType: "pen", clientX, clientY, bubbles: true, cancelable: true, composed: true, isPrimary: true, button: 0, buttons: 1, pressure: .5 }));
  send("pointerdown", points[0]);
  for (const p of points.slice(1)) send("pointermove", p);
  send("pointerup", points.at(-1));
}
const line = (a, b, c, d, n = 10) => Array.from({ length: n + 1 }, (_, i) => [a + (c - a) * i / n, b + (d - b) * i / n]);
const panel = () => document.querySelector(".tablet-ask");
const answered = () => [...document.querySelectorAll('.tablet-ask-answer[aria-busy="false"]')].length;

async function run() {
  const canvas = () => document.querySelector(".editor-canvas .page-canvas");
  await until(() => named("新しく作る") || canvas(), 40000);
  await sleep(2500);
  if (window.SIGMA_STEP === "signedout") {
    if (canvas()) await tap("ワークスペース", 2000);
    if (!named("SIGMAにログイン")) {
      press(await until(() => [...document.querySelectorAll("aside button")].find(b => b.getAttribute("aria-label")?.endsWith("のアカウント"))));
      await sleep(600);
      await tap("ログアウト", 1500);
    }
    await tap("編集に戻る", 2500);
  }
  // The note of the last run opens again by itself: its strokes are where this run writes them.
  if (!canvas()) {
    await tap("新しく作る", 1200);
    press(await until(() => document.querySelector('[role="menuitem"]')));
    await tap("作成", 2500);
  }
  await until(() => document.querySelector(".editor-canvas .page-canvas"));
  await sleep(1500);
  await tap("ペン", 800);
  const page = document.querySelector(".editor-canvas .page-canvas").getBoundingClientRect();
  const x = page.left + 90, y = page.top + 170;
  // x² − 5x + 6 = 0, roughly.
  for (const stroke of [line(x, y, x + 24, y + 30), line(x + 24, y, x, y + 30), line(x + 30, y - 8, x + 38, y - 14, 3), line(x + 38, y - 14, x + 32, y, 3),
    line(x + 56, y + 15, x + 76, y + 15), line(x + 100, y, x + 86, y, 3), line(x + 86, y, x + 86, y + 14, 3), line(x + 86, y + 14, x + 100, y + 22, 4),
    line(x + 100, y + 22, x + 86, y + 30, 3), line(x + 110, y, x + 134, y + 30), line(x + 134, y, x + 110, y + 30), line(x + 150, y + 15, x + 170, y + 15),
    line(x + 160, y + 5, x + 160, y + 25), line(x + 196, y, x + 184, y + 20, 4), line(x + 184, y + 20, x + 198, y + 28, 4), line(x + 214, y + 10, x + 234, y + 10),
    line(x + 214, y + 20, x + 234, y + 20), line(x + 254, y, x + 254, y + 30, 6), line(x + 254, y + 30, x + 270, y + 30, 3), line(x + 270, y + 30, x + 270, y, 6), line(x + 270, y, x + 254, y, 3)]) {
    write(stroke); await sleep(120);
  }
  await sleep(800);
  await tap("なげなわ", 800);
  pen([[x - 30, y - 30], [x + 300, y - 30], [x + 300, y + 60], [x - 30, y + 60], [x - 30, y - 28]]);
  await until(() => document.querySelector(".notebook-selection"));
  await sleep(600);
  await tap("AIに質問", 400);
  await until(panel, 15000);
  await sleep(2500);
  const step = window.SIGMA_STEP;
  if (step === "panel" || step === "slow") {
    if (step === "slow") { press(await until(() => panel().querySelector(".tablet-ask-prompts button:not([disabled])"))); await sleep(4000); }
    report("open"); return;
  }
  if (step === "offline") await sleep(8000); // the runner stops the stand-in now
  const prompt = await until(() => [...panel().querySelectorAll(".tablet-ask-prompts button")].find(b => !b.disabled), 10000).catch(() => null);
  if (!prompt) { report("no prompts: " + (panel().querySelector(".tablet-ask-problem,.tablet-ask-body")?.textContent ?? "").slice(-60)); return; }
  press(prompt);
  if (step === "answer") {
    await sleep(1300);
    report("streaming");
    await until(() => answered() >= 1, 30000);
    report("answered");
    await sleep(2500);
    const box = panel().querySelector("textarea");
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    set.call(box, "なぜ因数分解するの？");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(400);
    await tap("送る", 300);
    await until(() => answered() >= 2, 30000);
    await sleep(2500);
    report("follow-up answered");
    await sleep(2500);
    press([...panel().querySelectorAll(".tablet-ask-actions button")].find(b => b.textContent.includes("ノートに貼る")));
    await sleep(1500);
    report("pasted: " + ([...document.querySelectorAll(".ProseMirror p")].some(p => p.textContent.includes("因数分解")) ? "in the body" : "NOT FOUND"));
    return;
  }
  if (step === "insert") {
    // A part for the note (the stand-in's scenario says which): its preview, then 「ノートに入れる」.
    const add = await until(() => [...panel().querySelectorAll(".tablet-ask-part button")].find(b => b.textContent.includes("ノートに入れる")), 30000)
      .catch(() => null);
    if (!add) { report("no part: " + (panel().querySelector(".tablet-ask-body")?.textContent ?? "").slice(-80)); return; }
    report("preview: " + (panel().querySelector(".tablet-ask-part figcaption")?.textContent ?? "").slice(0, 60));
    await sleep(4000);
    press(add);
    await sleep(1500);
    const figures = document.querySelectorAll(".editor-canvas [data-overlay-shape-id^='ai_']").length;
    report(`inserted: ${figures} figure(s), ${document.querySelectorAll(".ProseMirror .ML__latex").length} formula(s)`);
    return;
  }
  await sleep(step === "cut" ? 4000 : 3000);
  report((panel().querySelector(".tablet-ask-problem")?.textContent || panel().querySelector(".tablet-ask-answer")?.textContent || "nothing").slice(0, 70));
}
run().catch(error => report("FAILED " + error.message));
