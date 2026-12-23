import type { SharedDocument } from "./shared-document";

/** Reads a shared document, and gives the same value again until the document changes. Nobody may write to that value. */
export function untilChanged<Value>(read: (document: SharedDocument) => Value): (document: SharedDocument) => Value {
  const values = new WeakMap<SharedDocument, { value: Value }>();
  return (document) => {
    const known = values.get(document);
    if (known) return known.value;
    const value = read(document);
    values.set(document, { value });
    // Yjs tells an update only when it brought something.
    document.doc.once("update", () => values.delete(document));
    return value;
  };
}
