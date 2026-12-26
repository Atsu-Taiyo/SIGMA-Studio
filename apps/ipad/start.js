// notebook.js keeps the page busy for about a second. It waits until the splash has been drawn once, with the pen and what it
// is going to write; from then on they move by themselves.
addEventListener("load", () => requestAnimationFrame(() => setTimeout(() => {
  const script = document.createElement("script");
  script.src = "notebook.js";
  document.body.append(script);
})));

// Who touches the logo does not want to wait: the splash goes as soon as the app is ready (`notebook.tsx`), and the logo of a load as
// soon as that is over (`Loading.tsx`). That touch does nothing else, also when the logo is gone before the finger or the pencil is
// lifted. This is the first script of the page, so that nothing else hears of it, and iPadOS makes no press, drag or selection of a
// touch whose start is prevented. Only the buttons under the logo of a load hear of theirs.
const touching = new Set();
document.getElementById("splash").addEventListener("touchstart", event => event.preventDefault(), { passive: false });
for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) addEventListener(type, event => {
  const logo = type === "pointerdown" && event.target.closest?.("#splash, .note-loading");
  if (logo) {
    logo.dataset.touched = event.timeStamp;
    if (!event.target.closest("button")) touching.add(event.pointerId);
  }
  if (touching.has(event.pointerId)) event.stopImmediatePropagation();
  if (type === "pointerup" || type === "pointercancel") touching.delete(event.pointerId);
}, true);
