/**
 * How far from the bottom of the screen a control stays, in CSS pixels: `--bottom-room`, which the iPad sets so that
 * nothing is dragged from the place of the swipe that leaves the app. `.notebook-tools` carries it as a length.
 */
export function bottomRoom(): number {
  const tools = document.querySelector(".notebook-tools");
  return (tools && Number.parseFloat(getComputedStyle(tools).scrollMarginBottom)) || 8;
}
