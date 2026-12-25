/**
 * WebKit of iPadOS 26 does twice what `scrollBy` asks of an element which is to be there at once: it moves twice as far, and
 * who asks again in every frame never arrives (https://bugs.webkit.org/show_bug.cgi?id=307600). To the standard, `scrollBy`
 * is `scrollTo` from where the element is, and that is done once.
 */
Element.prototype.scrollBy = function (this: Element, x?: ScrollToOptions | number, y?: number) {
  const { left = 0, top = 0, behavior } = typeof x === "object" ? x : { left: x, top: y };
  this.scrollTo({ left: this.scrollLeft + left, top: this.scrollTop + top, behavior });
};
