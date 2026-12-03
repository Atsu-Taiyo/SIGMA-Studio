import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";

/** Neither the document, the selection nor the stored marks: nothing a person did to the text. */
function isMetadataOnly(transaction: Transaction): boolean {
  return !transaction.docChanged && !transaction.selectionSet && !transaction.storedMarksSet;
}

/** The attribute is a PM projection of an existing empty SigmaDoc text run, not a new save field. */
export const EmptyTextStyle = Extension.create({
  name: "emptyTextStyle",
  addGlobalAttributes() {
    return [{ types: ["paragraph", "heading"], attributes: {
      emptyTextStyle: { default: null, renderHTML: () => ({}), parseHTML: () => null },
    } }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey("emptyTextStyle"),
      appendTransaction(transactions, previous, next) {
        if (transactions.some(tr => tr.getMeta("preventUpdate") || isHistoryTransaction(tr))) return null;
        // Focus/default-font seeding only arms the caret. Persist Enter and explicit toolbar edits.
        if (transactions.every(tr => !tr.docChanged && tr.getMeta("addToHistory") === false)) return null;
        // Seeding that arrives with a transaction that changes nothing is still only seeding. A
        // decoration refresh carries only metadata, and the seeding it triggered used to be taken for
        // an explicit edit: the remembered style was written into a blank line the moment its editor
        // mounted, unfocused, so opening a document changed it (MISS R26).
        const edits = transactions.filter(tr => !isMetadataOnly(tr));
        if (edits.length > 0 && edits.every(tr => !tr.docChanged && tr.getMeta("addToHistory") === false)) return null;
        const { $from, empty } = next.selection;
        const node = $from.parent;
        const type = next.schema.marks.styledText;
        if (!empty || !["paragraph", "heading"].includes(node.type.name) || !type) return null;
        // Caret seeding (remembered/preferred style) is addToHistory:false and may ride along
        // with a click's selection transaction; it must not rewrite the blank line's size.
        const explicit = transactions.some(tr => tr.docChanged || (tr.storedMarksSet && tr.getMeta("addToHistory") !== false));
        if (node.content.size !== 0) return null;
        if (!explicit && node.attrs.emptyTextStyle && !next.storedMarks) {
          return next.tr.setStoredMarks([type.create(node.attrs.emptyTextStyle)]).setMeta("addToHistory", false);
        }
        if (!explicit) return null;
        // A selection-only move never rewrites a blank line. Enter and toolbar changes do.
        const mark = (next.storedMarks ?? $from.marks()).find(mark => mark.type === type);
        const style = mark && (mark.attrs.fontSize || mark.attrs.fontFamily) ? {
          ...(mark.attrs.fontSize ? { fontSize: mark.attrs.fontSize } : {}),
          ...(mark.attrs.fontFamily ? { fontFamily: mark.attrs.fontFamily } : {}),
        } : null;
        if (JSON.stringify(style) === JSON.stringify(node.attrs.emptyTextStyle)) return null;
        // Restoring a document or undo must preserve the stored run, not reuse a previous caret.
        if (transactions.every(tr => !tr.storedMarksSet) && previous.doc === next.doc) return null;
        return next.tr.setNodeAttribute($from.before(), "emptyTextStyle", style).setStoredMarks(next.storedMarks);
      },
    })];
  },
});
