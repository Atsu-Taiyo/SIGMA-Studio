// Simulator QA bundle only, never in a release: drives the shared materials as a user would, one step per launch.
// `step.js` beside it sets window.SIGMA_STEP and SIGMA_TEXT. The runner stops and starts the local backend between
// steps and checks the material as the desktop app sees it (README, 共有の教材).
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const find = (name, root = document) => root.querySelector(`button[aria-label="${name}"]`) ??
  [...root.querySelectorAll('button,[role="menuitem"]')].find(b => b.textContent.trim() === name || b.getAttribute("aria-label")?.includes(name));
async function until(test, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) { const value = test(); if (value) return value; }
  throw Error("timeout");
}
/** Radix opens its menus on a pointer press, not on a click. */
function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
    element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true }));
  element.click();
}
async function tap(name, ms = 600) { press(await until(() => find(name))); await sleep(ms); }
function report(text) {
  const box = document.createElement("div");
  box.setAttribute("data-exercise", "");
  box.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:99999;background:#111;color:#fff;font:14px sans-serif;padding:6px 10px;border-radius:6px";
  box.textContent = "QA " + window.SIGMA_STEP + ": " + text;
  document.body.append(box);
}
async function openMaterial() {
  await tap("共有アイテム", 1500);
  const row = await until(() => [...document.querySelectorAll(".tablet-notes article > button:first-child")].find(b => b.textContent.includes("iPad 共有テスト")));
  press(row);
  await until(() => [...document.querySelectorAll(".ProseMirror p")].find(p => p.textContent.includes("最初の段落")));
  await sleep(2500);
}
async function type(text) {
  if (find("テキスト・数式")) { await tap("テキスト・数式", 1200); }
  const paragraph = await until(() => [...document.querySelectorAll(".ProseMirror p")].find(p => p.textContent.includes("最初の段落")));
  paragraph.closest(".ProseMirror").focus();
  const range = document.createRange();
  range.selectNodeContents(paragraph); range.collapse(false);
  getSelection().removeAllRanges(); getSelection().addRange(range);
  await sleep(300);
  document.execCommand("insertText", false, text);
  await sleep(2500);
}
async function account(item) {
  if (!find("共有アイテム")) await tap("ワークスペース", 1500);
  press(await until(() => [...document.querySelectorAll("aside button")].find(b => b.getAttribute("aria-label")?.endsWith("のアカウント"))));
  await sleep(600);
  await tap(item, 1500);
}
async function run() {
  const step = window.SIGMA_STEP, text = window.SIGMA_TEXT ?? "";
  await until(() => find("新しく作る") || find("共有アイテム") || find("SIGMAにログイン"), 40000);
  await sleep(4000);
  if (step === "edit") { await openMaterial(); await type(text); report("typed"); }
  // The runner stops the backend while this waits, as flight mode would.
  if (step === "edit-offline") { await openMaterial(); report("opened"); await sleep(30000); await type(text); report("typed offline"); }
  if (step === "ink") {
    await openMaterial();
    await tap("ペン", 1200);
    const page = document.querySelector(".editor-canvas .page-canvas").getBoundingClientRect();
    window.dispatchEvent(new CustomEvent("sigma-pencil", { detail: { points: Array.from({ length: 20 }, (_, i) => ({
      x: page.left + 120 + i * 12, y: page.top + 420 + Math.sin(i / 3) * 20, time: i * 12, pressure: .56, altitude: 1.24, azimuth: 1.9 })) } }));
    await sleep(3000);
    report(document.body.textContent.includes("まだ手書きを残せません") ? "refused and kept in the draft" : "NO NOTICE");
  }
  if (step === "offline-logout") {
    await openMaterial(); report("opened"); await sleep(30000); await type(text);
    await account("ログアウト");
    await until(() => find("SIGMAにログイン"));
    report("signed out");
  }
  if (step === "list") {
    await tap("共有アイテム", 6000);
    report(document.body.textContent.includes("iPad 共有テスト") ? "lists iPad 共有テスト" : "does not list iPad 共有テスト");
  }
  if (step === "delete") {
    await account("アカウントを削除");
    await until(() => document.querySelector('[role="dialog"] input[type="checkbox"]'), 20000);
    for (const box of document.querySelectorAll('[role="dialog"] input[type="checkbox"]')) if (!box.checked) box.click();
    await sleep(800);
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].filter(b => b.textContent.trim() === "アカウントを削除" && !b.disabled).at(-1);
    press(confirm);
    await until(() => find("SIGMAにログイン"), 30000);
    report("account deleted, signed out");
  }
  if (step === "idle") { await sleep(8000); report("idle"); }
}
run().catch(error => report("FAILED " + error.message));
