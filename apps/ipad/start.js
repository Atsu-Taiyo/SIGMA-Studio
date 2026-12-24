// notebook.js keeps the page busy for about a second. It waits until the splash and its brushes have been drawn once; from
// then on they move by themselves.
addEventListener("load", () => requestAnimationFrame(() => setTimeout(() => {
  const script = document.createElement("script");
  script.src = "notebook.js";
  document.body.append(script);
})));
