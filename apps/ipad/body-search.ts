import type { OpenWorkspaceBodySearch } from "@/components/workspace/use-workspace-body-search";
import { documentSearchText, type SigmaDocument } from "@/features/document";
import { BLOCK_SEPARATOR, createMemoryBodyTextStore, toIndexedText, WorkspaceBodySearchSession, WorkspaceBodyTextIndex, type BodySearchFile } from "@/lib/workspace-body-search";
import { handwriting, type Handwriting } from "./handwriting";
import { readSheets } from "./read-handwriting";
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

/**
 * The words of a note as the app hands them over: the identifier of the note, in the line after it its words (`note-text.ts`), and then a
 * line for each sheet which is written on by hand, with its page and a tab before what stands there (`NoteInk.swift`).
 */
interface KeptText { body: string; modified: number; text: string }
const AT_ONCE = 200;
interface WrittenLine { page?: number; text: string }
/** The app has read what is written by hand in these notes, and still has so many to read. */
interface ReadNotes { bodies: string[]; left: number }

/**
 * The search in the notes, with the index and the rules of the desktop app. The app around the page reads the notes and keeps their
 * words on this iPad (`NoteTexts.swift`); the page has them for as long as it is there. What is written by hand comes behind the words of
 * the text. Reading it takes longer: the notes are found by their text at once, and by their handwriting as soon as that has been read.
 */
export function createBodySearch(native: typeof callNative = callNative) {
  const docIds = new Map<string, string>();
  /** Where the sheets begin in the words of a note, behind those of its text. */
  const sheets = new Map<string, { from: number; page?: number }[]>();
  const join = (file: string, words: string, written: WrittenLine[]) => {
    const begin: { from: number; page?: number }[] = [];
    for (const { page, text } of written) if (text) {
      words += BLOCK_SEPARATOR;
      begin.push({ from: words.length, page });
      words += toIndexedText(text);
    }
    sheets.set(file, begin);
    return words;
  };
  const take = (file: string, read: string) => {
    const [docId, words, ...written] = read.split("\n");
    docIds.set(file, docId);
    return join(file, words, written.map(line => { const [page, text] = line.split("\t"); return { page: Number(page) || undefined, text }; }));
  };
  const store = createMemoryBodyTextStore();
  /** How often more of the handwriting was read since the words of a note were asked for. */
  const news = new Map<string, number>();
  // What was kept from earlier is asked for once. From then on the words come from the notes which have changed.
  const asked = new Set<string>();
  let loaded = Promise.resolve();
  const load = (names: Iterable<string>) => {
    const fresh = [...names].filter(name => !asked.has(name));
    for (const name of fresh) asked.add(name);
    if (fresh.length) loaded = loaded.then(async () => {
      for (let from = 0; from < fresh.length; from += AT_ONCE) {
        const kept = await native<KeptText[]>("libraryTexts", { bodies: fresh.slice(from, from + AT_ONCE) }).catch(() => []);
        // Of a note of which more was read meanwhile, these are not the last words.
        for (const { body, modified, text } of kept) if (!news.has(body)) await store.save({ fileId: body, stamp: String(modified), text: take(body, text) });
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
  const stamped = ({ open, ...file }: SearchedFile) =>
    ({ ...file, stamp: file.stamp + (open ? ` open ${lists}` : "") + (news.has(file.fileId) ? ` ink ${news.get(file.fileId)}` : "") });
  const watchers = new Set<() => void>();
  const tell = () => { for (const watch of watchers) watch(); };
  /** The searches which are open. They look at a note again, of which more was read. */
  const searches = new Set<(file: string) => Promise<void> | undefined>();
  /** How many notes are being looked at again: what was read in them is not among the results yet. */
  let looks = 0;
  const again = async (file: string) => {
    news.set(file, (news.get(file) ?? 0) + 1);
    looks += 1;
    await Promise.all([...searches].map(look => look(file)));
    looks -= 1;
    tell();
  };

  /** How many notes the app still has to read, once it has said so in this search. */
  let left: number | undefined;
  /** The shared materials of which the handwriting is still to be read, with the words of their text; and those of which it was read just now. */
  const unread = new Map<string, { words: string; writing: Handwriting[] }>(), ready = new Map<string, { words: string; written: WrittenLine[] }>();
  let owner: string | null = null, reading = false;
  const lines = (writing: Handwriting[], read: ({ text: string } | null)[]) => writing.map(({ page }, i) => ({ page, text: read[i]?.text ?? "" }));
  /** Nothing of the shared materials is kept, so that they are read each time the app runs: after the notes, and one after the other. */
  const readShared = async () => {
    if (reading) return;
    reading = true;
    while (searches.size && left === 0 && unread.size) {
      const [[file, { words, writing }]] = unread, read = await readSheets(writing, { waits: true }, native);
      // Someone else signed in, or it was looked at again meanwhile.
      if (unread.get(file)?.writing !== writing) continue;
      unread.delete(file);
      ready.set(file, { words, written: lines(writing, read) });
      void again(file);
    }
    reading = false;
  };
  const count = (notes: number | undefined) => {
    left = searches.size ? notes : undefined;
    tell();
    void readShared();
  };
  globalThis.addEventListener?.("sigma-handwriting", event => {
    const { bodies, left } = (event as CustomEvent<ReadNotes>).detail;
    // Those which were not asked for yet come with all their words.
    for (const name of bodies) if (asked.has(name)) void again(name);
    count(left);
  });

  return {
    /** The note a result is of. */
    docId: (file: string) => docIds.get(file),
    /** In how many of the notes and materials the handwriting is still to be read, once the app has said so, and who is told when that changes. */
    unread: () => left === undefined ? undefined : left + looks + unread.size,
    watch: (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; },
    open: ({ files, account, material }: SearchedLibrary): OpenWorkspaceBodySearch => onUpdate => {
      if (account !== owner) { unread.clear(); ready.clear(); owner = account; }
      const session = new WorkspaceBodySearchSession(index, {
        async list() {
          // The field was only touched: the words are on their way before the first letter.
          void load(files.flatMap(file => file.shared ? [] : [file.fileId]));
          lists += 1;
          return files.map(stamped);
        },
        async readText({ fileId, documentPath, shared }) {
          if (shared) {
            const known = ready.get(fileId);
            ready.delete(fileId);
            if (known) return join(fileId, known.words, known.written);
            const document = await material(fileId);
            docIds.set(fileId, document.docId);
            const words = toIndexedText(documentSearchText(document)), writing = handwriting(document), read = await readSheets(writing, { waits: false }, native);
            if (read.includes(null)) unread.set(fileId, { words, writing }); else unread.delete(fileId);
            tell();
            void readShared();
            return join(fileId, words, lines(writing, read));
          }
          const read = await native<string | null>("libraryText", { id: documentPath });
          return read && take(fileId, read);
        },
        sharedScope: () => account,
        written: ({ fileId }, index) => {
          const sheet = sheets.get(fileId)?.findLast(({ from }) => from <= index);
          return sheet && { page: sheet.page };
        },
      }, onUpdate, { sharedConcurrency: 2 });
      const look = (name: string) => { const file = files.find(({ fileId }) => fileId === name); return file && session.changed(stamped(file)); };
      searches.add(look);
      void native<number>("libraryInk", { search: true }).then(count, () => count(0));
      return { setQuery: (id, query) => { void session.setQuery(id, query); }, close: () => {
        session.close();
        searches.delete(look);
        void native("libraryInk", { search: false }).catch(() => {});
        // The next one asks anew. Only where it follows at once, as the listing has changed, it goes on from here.
        queueMicrotask(() => count(left));
      } };
    },
  };
}
export const bodySearch = createBodySearch();
