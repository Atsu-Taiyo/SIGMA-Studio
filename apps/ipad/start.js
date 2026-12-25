// notebook.js keeps the page busy for about a second. It waits until the splash has been drawn once, with the pen and what it
// is going to write; from then on they move by themselves.
addEventListener("load", () => requestAnimationFrame(() => setTimeout(() => {
  const script = document.createElement("script");
  script.src = "notebook.js";
  document.body.append(script);
})));

// Who touches the splash does not want to wait: it goes as soon as the app is ready (`notebook.tsx`). That touch does nothing
// else, also when the splash is gone before the finger or the pencil is lifted. This is the first script of the page, so that
// nothing else hears of it, and iPadOS makes no press, drag or selection of a touch whose start is prevented.
const splash = document.getElementById("splash"), touching = new Set();
splash.addEventListener("touchstart", event => event.preventDefault(), { passive: false });
for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) addEventListener(type, event => {
  if (type === "pointerdown" && splash.contains(event.target)) {
    touching.add(event.pointerId);
    splash.dataset.touched = "";
  }
  if (touching.has(event.pointerId)) event.stopImmediatePropagation();
  if (type === "pointerup" || type === "pointercancel") touching.delete(event.pointerId);
}, true);
