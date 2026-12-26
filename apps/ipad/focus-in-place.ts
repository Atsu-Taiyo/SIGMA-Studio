export {};

/**
 * A text which gets the focus with `preventScroll` leaves the paper where it is. WebKit brings the caret into sight all the same when
 * the text has it by then (`Element::updateFocusAppearance`), and the editor puts its own caret there as soon as it hears of the focus:
 * the paper would jump to where was written last, when a dialog closes or when a finger taps the text far from there. What scrolls
 * around the text goes back before any of it is drawn.
 */
const native = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
  const around: [Element, number, number][] = [];
  if (options?.preventScroll && this.matches("[contenteditable=true]")) {
    for (let part = this.parentElement; part; part = part.parentElement) around.push([part, part.scrollLeft, part.scrollTop]);
  }
  native.call(this, options);
  for (const [part, left, top] of around) if (part.scrollLeft !== left || part.scrollTop !== top) part.scrollTo({ left, top, behavior: "instant" });
};
