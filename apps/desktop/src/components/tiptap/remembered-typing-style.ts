import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { readProblemFontFamily, resolveBoxFontContext } from "./text-format-controller";

type TypingStyle = { fontFamily: string | null; fontSize: number | null; color: string | null };
// Editors belonging to one window share the last typed style. The document model
// remains authoritative for existing text; this only seeds an empty insertion point.
const preferences = new WeakMap<Document, TypingStyle>();
/** The editors which go on in the last color as well (`goOnWithColor`). */
const colored = new WeakSet<Element>();
const key = new PluginKey("rememberedTypingStyle");

/** The next empty line follows the default font again instead of the last typed one; the size is kept. */
export function forgetRememberedFontFamily(ownerDocument: Document): void {
  const remembered = preferences.get(ownerDocument);
  if (remembered) preferences.set(ownerDocument, { ...remembered, fontFamily: null });
}

function styleAt(state: EditorState): TypingStyle {
  const mark = (state.storedMarks ?? state.selection.$from.marks()).find(mark => mark.type.name === "styledText");
  return { fontFamily: mark?.attrs.fontFamily ?? null, fontSize: mark?.attrs.fontSize ?? null, color: mark?.attrs.color ?? null };
}

function seedTransaction(state: EditorState, dom: Element, containerFontFamily?: () => string | undefined) {
  const remembered = preferences.get(dom.ownerDocument);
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
  const attrs = { ...remembered, ...(colored.has(dom) ? {} : { color: null }), ...(frameFont ? { fontFamily: null } : {}), ...(frameSize ? { fontSize: null } : {}), ...Object.fromEntries(Object.entries(current?.attrs ?? {}).filter(([, value]) => value !== null)) };
  if (!current && Object.values(attrs).every(value => value === null)) return null;
  const mark = type.create(attrs);
  if (current?.eq(mark)) return null;
  return state.tr.setStoredMarks(mark.addToSet(marks)).setMeta("addToHistory", false).setMeta(key, true);
}

function seed(view: EditorView) {
  const transaction = seedTransaction(view.state, view.dom, () => readProblemFontFamily(view.dom));
  if (transaction) view.dispatch(transaction);
}

/** The text of a box on the iPad begins in the color which was used last, too. Elsewhere only the font and the size go on. */
export function goOnWithColor(view: EditorView): void {
  colored.add(view.dom);
  seed(view);
}

export const RememberedTypingStyle = Extension.create({
  name: "rememberedTypingStyle",
  addProseMirrorPlugins() {
    let ownerDocument: Document | null = null;
    let editorDom: Element | null = null;
    return [new Plugin({
      key,
      state: {
        init: () => null,
        apply: (transaction, value, previous, next) => {
          if (!ownerDocument || transaction.getMeta("preventUpdate") || !next.selection.$from.parent.type.allowsMarkType(next.schema.marks.styledText)) return value;
          if (transaction.docChanged && next.selection.$from.parent.content.size > 0) {
            preferences.set(ownerDocument, styleAt(next));
          } else if (transaction.storedMarksSet && next.storedMarks && transaction.doc === previous.doc) {
            const style = styleAt(next);
            // What is seeded was not chosen. Without a color it does not take that from the next box.
            preferences.set(ownerDocument, transaction.getMeta(key) ? { ...style, color: preferences.get(ownerDocument)?.color ?? null } : style);
          }
          return value;
        },
      },
      view: view => { ownerDocument = view.dom.ownerDocument; editorDom = view.dom; return {}; },
      appendTransaction: (transactions, _previous, next) => {
        if (!editorDom || transactions.some(transaction => transaction.getMeta("preventUpdate"))) return null;
        return seedTransaction(next, editorDom, () => readProblemFontFamily(editorDom));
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
