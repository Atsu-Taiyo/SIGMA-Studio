/**
 * How far from the bottom of the screen a control stays, in CSS pixels: `--bottom-room`, which the iPad sets so that
 * nothing is dragged from the place of the swipe that leaves the app. `.notebook-tools` carries it as a length.
 */
export function bottomRoom(): number {
  const tools = document.querySelector(".notebook-tools");
  return (tools && Number.parseFloat(getComputedStyle(tools).scrollMarginBottom)) || 8;
}

/** Where on the screen the paper is free for what lies beside a selection: below the bar, and below the islands which lie under it. */
export function topRoom(): number {
  return Math.max(0, ...Array.from(document.querySelectorAll(".notebook-tools, .notebook-island:not([data-moved])"), el => el.getBoundingClientRect().bottom));
}
