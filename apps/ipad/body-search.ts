import type { OpenWorkspaceBodySearch } from "@/components/workspace/use-workspace-body-search";
import { documentSearchText, type SigmaDocument } from "@/features/document";
import { createMemoryBodyTextStore, WorkspaceBodySearchSession, WorkspaceBodyTextIndex, type BodySearchFile } from "@/lib/workspace-body-search";
import { callNative } from "./shared/native";

/** What is looked through: the notes which are on this iPad, and the shared materials of the account. */
export interface SearchedLibrary {
  files: SearchedFile[];
  /** Whose materials they are. Their words go when someone else signs in. */
  account: string | null;
  /** A shared material, as it is on the screen or as the service has it. */
  material(id: string): Promise<SigmaDocument>;
}
/** `documentPath`: the handle of the note in the listing. `open`: it is on a screen here, and may say more than its file. */
export interface SearchedFile extends BodySearchFile { open: boolean }

/** A result which was pressed, for the note which it is in: what is looked for there. */
export interface FoundIn { docId: string; query: string }

/** The words of a note as the app hands them over: the identifier of the note, and in the lines after it its words (`note-text.ts`). */
interface KeptText { body: string; modified: number; text: string }
const AT_ONCE = 200;

/**
 * The search in the notes, with the index and the rules of the desktop app. The app around the page reads the notes and keeps their
 * words on this iPad (`NoteTexts.swift`); the page has them for as long as it is there.
 */
export function createBodySearch(native: typeof callNative = callNative) {
  const docIds = new Map<string, string>();
  const take = (file: string, read: string) => {
    const end = read.indexOf("\n");
    docIds.set(file, read.slice(0, end));
    return read.slice(end + 1);
  };
  const store = createMemoryBodyTextStore();
  // What was kept from earlier is asked for once. From then on the words come from the notes which have changed.
  const asked = new Set<string>();
  let loaded = Promise.resolve();
  const load = (names: Iterable<string>) => {
    const fresh = [...names].filter(name => !asked.has(name));
    for (const name of fresh) asked.add(name);
    if (fresh.length) loaded = loaded.then(async () => {
      for (let from = 0; from < fresh.length; from += AT_ONCE) {
        const kept = await native<KeptText[]>("libraryTexts", { bodies: fresh.slice(from, from + AT_ONCE) }).catch(() => []);
        for (const { body, modified, text } of kept) await store.save({ fileId: body, stamp: String(modified), text: take(body, text) });
      }
    });
    return loaded;
  };
  const index = new WorkspaceBodyTextIndex({ store: {
    save: store.save,
    async scan(visit, options = {}) {
      await load(options.keep ?? []);
      return store.scan(visit, options);
    },
  } });
  let lists = 0;
  return {
    /** The note a result is of. */
    docId: (file: string) => docIds.get(file),
    open: ({ files, account, material }: SearchedLibrary): OpenWorkspaceBodySearch => onUpdate => {
      const session = new WorkspaceBodySearchSession(index, {
        async list() {
          // The field was only touched: the words are on their way before the first letter.
          void load(files.flatMap(file => file.shared ? [] : [file.fileId]));
          lists += 1;
          return files.map(file => file.open ? { ...file, stamp: `${file.stamp} ${lists}` } : file);
        },
        async readText({ fileId, documentPath, shared }) {
          if (shared) {
            const document = await material(fileId);
            docIds.set(fileId, document.docId);
            return documentSearchText(document);
          }
          const read = await native<string | null>("libraryText", { id: documentPath });
          return read && take(fileId, read);
        },
        sharedScope: () => account,
      }, onUpdate, { sharedConcurrency: 2 });
      return { setQuery: (id, query) => { void session.setQuery(id, query); }, close: () => session.close() };
    },
  };
}
export const bodySearch = createBodySearch();
