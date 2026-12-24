import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { readProblemFontFamily, resolveBoxFontContext } from "./text-format-controller";

type TypingStyle = { fontFamily: string | null; fontSize: number | null };
// Editors belonging to one window share the last typed style. The document model
// remains authoritative for existing text; this only seeds an empty insertion point.
const preferences = new WeakMap<Document, TypingStyle>();

/**
 * A note which was opened, until something is typed in it or a size is chosen. A box begins with `size` until then
 * (`null`: the size of the document), whatever was typed in another note before.
 */
const untouched = new WeakMap<Document, { size: number | null }>();
export const noteOpened = (ownerDocument: Document) => { untouched.set(ownerDocument, { size: null }); };
/** The size of the text by which the next box is put. It only arms the caret: the note is not changed. */
export function beginBoxesWith(ownerDocument: Document, size: () => number | null): void {
  if (untouched.has(ownerDocument)) untouched.set(ownerDocument, { size: size() });
}
/** What a box of an untouched note begins with. */
const boxStart = (ownerDocument: Document, dom: Element | null) => dom?.closest("[data-overlay-shape-id]") ? untouched.get(ownerDocument) : undefined;
function rememberedFor(ownerDocument: Document, dom: Element | null): TypingStyle | undefined {
  const remembered = preferences.get(ownerDocument), start = boxStart(ownerDocument, dom);
  return start ? { fontFamily: remembered?.fontFamily ?? null, fontSize: start.size } : remembered;
}

/** The next empty line follows the default font again instead of the last typed one; the size is kept. */
export function forgetRememberedFontFamily(ownerDocument: Document): void {
  const remembered = preferences.get(ownerDocument);
  if (remembered) preferences.set(ownerDocument, { ...remembered, fontFamily: null });
}

function styleAt(state: EditorState): TypingStyle {
  const mark = (state.storedMarks ?? state.selection.$from.marks()).find(mark => mark.type.name === "styledText");
  return { fontFamily: mark?.attrs.fontFamily ?? null, fontSize: mark?.attrs.fontSize ?? null };
}

function seedTransaction(state: EditorState, remembered: TypingStyle | undefined, containerFontFamily?: () => string | undefined) {
  const { $from, empty } = state.selection;
  const type = state.schema.marks.styledText;
  if ($from.parent.attrs.emptyTextStyle && !state.storedMarks) return null;
  if (!remembered || !type || !empty || !$from.parent.isTextblock || !$from.parent.type.allowsMarkType(type) || $from.parent.content.size > 0) return null;
  const marks = state.storedMarks ?? $from.marks();
  const current = marks.find(mark => mark.type === type);
  const frame = resolveBoxFontContext(state);
  const frameFont = (frame.inBoxTitle ? frame.titleFontFamily : frame.bodyFontFamily) ?? containerFontFamily?.();
  const frameSize = frame.inBoxTitle ? frame.titleFontSizePx : frame.bodyFontSizePx;
  // A toolbar choice at this insertion point always wins over the remembered style.
  // Frame typography is inherited; do not persist another editor's style over it.
  const attrs = { ...remembered, ...(frameFont ? { fontFamily: null } : {}), ...(frameSize ? { fontSize: null } : {}), ...Object.fromEntries(Object.entries(current?.attrs ?? {}).filter(([, value]) => value !== null)) };
  if (!current && Object.values(attrs).every(value => value === null)) return null;
  const mark = type.create(attrs);
  if (current?.eq(mark)) return null;
  return state.tr.setStoredMarks(mark.addToSet(marks)).setMeta("addToHistory", false);
}

function seed(view: EditorView) {
  const transaction = seedTransaction(view.state, rememberedFor(view.dom.ownerDocument, view.dom), () => readProblemFontFamily(view.dom));
  if (transaction) view.dispatch(transaction);
}

export const RememberedTypingStyle = Extension.create({
  name: "rememberedTypingStyle",
  addProseMirrorPlugins() {
    let ownerDocument: Document | null = null;
    let editorDom: Element | null = null;
    return [new Plugin({
      key: new PluginKey("rememberedTypingStyle"),
      state: {
        init: () => null,
        apply: (transaction, value, previous, next) => {
          if (!ownerDocument || transaction.getMeta("preventUpdate") || !next.selection.$from.parent.type.allowsMarkType(next.schema.marks.styledText)) return value;
          // What only arms the caret is no choice of the person.
          const seeding = !transaction.docChanged && transaction.getMeta("addToHistory") === false;
          if (seeding && boxStart(ownerDocument, editorDom)) return value;
          if (!seeding && (transaction.docChanged || transaction.storedMarksSet) && editorDom?.contains(ownerDocument.activeElement)) untouched.delete(ownerDocument);
          if (transaction.docChanged && next.selection.$from.parent.content.size > 0) {
            preferences.set(ownerDocument, styleAt(next));
          } else if (transaction.storedMarksSet && next.storedMarks && transaction.doc === previous.doc) {
            preferences.set(ownerDocument, styleAt(next));
          }
          return value;
        },
      },
      view: view => { ownerDocument = view.dom.ownerDocument; editorDom = view.dom; return {}; },
      appendTransaction: (transactions, _previous, next) => {
        if (!ownerDocument || transactions.some(transaction => transaction.getMeta("preventUpdate"))) return null;
        return seedTransaction(next, rememberedFor(ownerDocument, editorDom), () => readProblemFontFamily(editorDom));
      },
      props: {
        handleDOMEvents: {
          beforeinput: view => { seed(view); return false; },
          focus: view => { seed(view); return false; },
        },
      },
    })];
  },
});
