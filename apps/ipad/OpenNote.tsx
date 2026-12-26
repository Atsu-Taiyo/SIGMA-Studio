import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { peopleInNotebook } from "@/components/editor/notebook/comments";
import { notebookHost, sendToTablet } from "@/components/editor/notebook/host";
import { closeJournal } from "@/components/editor/notebook/ink-journal";
import type { SigmaDocument } from "@/features/document";
import { requiredSigmaDocVersion } from "@/features/document/model/version";
import { useFormulaReader } from "./ai/useFormulaReader";
import { useGrader } from "./ai/useGrader";
import type { FoundIn } from "./body-search";
import { NoteMark } from "./NoteMark";
import { ScreenGuard } from "./ScreenGuard";
import { materials } from "./materials";
import { copyText } from "./shared/native";
import { newDocument, NEW_NOTE } from "./new-note";
import { anchoredOnly, for20, opened as openedNote, printsTitle } from "./sections";
import { imports } from "./imports";
import { exportPdf } from "./pdf-output";
import { handwritingReader } from "./read-handwriting";
import { exportTex } from "./tex-output";
import { fromTrial } from "./trial-notes";
import { losesEdit, withUnsavedFigures } from "./unsaved";

// Loading the library does not need the editor.
const EditorShell = lazy(async () => ({ default: (await import("@/components/editor/EditorShell")).EditorShell }));

/** What the app sends when it opens a note, or reads it again. */
export interface Opened {
  session: string;
  json: string;
  name?: string;
  ink?: string[];
  /** Its file changed elsewhere while it was open. */
  again?: boolean;
  /** The screen of the same note which this one takes the place of, when it is read again. */
  replaces?: string;
  /** The note which stays open behind this one, in another tab. */
  keep?: string;
}

/** What the app around an open note shows of it: its name, and the count of its comments. */
export type NoteFacts = Pick<SigmaDocument, "docId" | "metadata" | "comments">;
const sameFacts = (a: NoteFacts, b: NoteFacts) => a.docId === b.docId && a.metadata.title === b.metadata.title && a.comments === b.comments;

/** What one open note tells the app around it. */
export interface NoteEvents {
  status(message: string): void;
  warn(message: string): void;
  apart(names: { from: string; to: string } | undefined): void;
  error(message: string): void;
  /** It has other facts now. It is not told of each letter: the whole app would be drawn again. */
  changed(note: NoteFacts | undefined): void;
}

/**
 * One note which is open in a tab. Only the one in front is shown and takes input; the one behind keeps its pages,
 * place, zoom and history of changes as they were, and goes on saving to its own file under its own session.
 */
export function OpenNote({ opened, front, covered, found, events, share }: { opened: Opened; front: boolean; covered: boolean; events: NoteEvents;
  /** The result of the search for which a note came to the front. */
  found?: FoundIn;
  /** For a note of the library, where the app can share. */
  share?(name: string): void }) {
  /** The note as it was opened. What is written since then is in its editor, and here in `screen`: a letter does not draw this again. */
  const [read, setRead] = useState<SigmaDocument>();
  const [name, setName] = useState<string>();
  const [session, setSession] = useState("");
  /** The file is a material of version 2.0, which the desktop app opens as well. */
  const shared = useRef(false);
  const touched = useRef(false);
  /** Something in it was changed by hand. Opening a note alone never writes to its file. */
  const edited = useRef(false);
  /** The note on the screen, and what its file has of it. */
  const screen = useRef<SigmaDocument>(undefined);
  const filed = useRef<SigmaDocument>(undefined);
  const eventsRef = useRef(events);
  eventsRef.current = events;

  /** A material of the desktop app stays readable there: 2.0 for as long as its content allows. */
  const filing = useCallback((next: SigmaDocument) => {
    const plain = shared.current ? for20(next) : undefined;
    // Pen strokes and some papers need a later version. They go into a note next to the material, which stays as it is.
    const separate = shared.current && !plain;
    return { json: JSON.stringify(plain ?? (separate ? { ...next, version: requiredSigmaDocVersion(next) } : next)), separate };
  }, []);
  const contents = useCallback((next: SigmaDocument) => filing(next).json, [filing]);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const save = useCallback((next: SigmaDocument) => {
    if (!edited.current) return;
    const { json, separate } = filing(next);
    if (notebookHost()) sendToTablet({ action: "save", session: sessionRef.current, json, ...(separate && { separate }) });
    else localStorage.setItem("sigma-ipad", json);
  }, [filing]);

  // Opened, or read again because its file changed elsewhere.
  useLayoutEffect(() => {
    // Its strokes kept by the app were handed to `ink-journal.ts` as soon as the app sent it (`notebook.tsx`).
    const { json, session, name, again } = opened;
    try {
      const file = json ? JSON.parse(json) : undefined;
      const read = file ? openedNote(parseSigmaDocument(fromTrial(file))) : newDocument(NEW_NOTE);
      shared.current = file?.version === "2.0";
      touched.current = edited.current = false;
      if (front) eventsRef.current.apart(undefined);
      // The library shows the name of the file, so the note has the same one. What is printed on the paper stays.
      const next = name && name !== read.metadata.title && !printsTitle(read) ? { ...read, metadata: { ...read.metadata, title: name } } : read;
      setName(name || undefined);
      setSession(session);
      const before = again && screen.current && filed.current ? { screen: screen.current, filed: filed.current } : undefined;
      const whole = before ? withUnsavedFigures(next, before.screen, before.filed) : next;
      if (before && losesEdit(before.screen, before.filed)) eventsRef.current.warn("ほかの端末での変更を読み込みました。同時に直した所が残っているか確かめてください。");
      filed.current = next;
      screen.current = whole;
      setRead(whole);
      if (whole !== next) {
        touched.current = edited.current = true;
        sendToTablet({ action: "save", session, json: contents(whole) });
      }
    } catch {
      // An older or damaged file is neither changed nor deleted.
      eventsRef.current.error("このノートは、この版では開けません。元のファイルはそのまま残っています。");
    }
    // Reading it again is a new screen of the same note: the strokes of the old one are with the app.
    return () => closeJournal(session);
    // `front` is read when the note opens, not followed.
  }, [opened, contents]);

  // Only the note in front takes touches, messages about its file and the name it is saved under.
  useEffect(() => {
    if (!front) return;
    const touch = () => { touched.current = true; };
    const touches = ["pointerdown", "keydown", "beforeinput", "paste", "drop", "sigma-undo", "sigma-redo"];
    const saved = (e: Event) => {
      // With words, the file has everything the page sent.
      if ((e as CustomEvent<string>).detail) filed.current = screen.current;
    };
    // The writing has a file of its own from now on.
    const separated = (e: Event) => {
      const names = (e as CustomEvent<{ from: string; to: string }>).detail;
      shared.current = false;
      eventsRef.current.apart(names);
      setName(names.to);
    };
    for (const name of touches) window.addEventListener(name, touch, true);
    window.addEventListener("sigma-saved", saved);
    window.addEventListener("sigma-separated", separated);
    return () => {
      for (const name of touches) window.removeEventListener(name, touch, true);
      window.removeEventListener("sigma-saved", saved);
      window.removeEventListener("sigma-separated", separated);
    };
  }, [front]);
  useEffect(() => { if (front) eventsRef.current.changed(screen.current); }, [front, read]);

  const loadMembers = useCallback(async () => peopleInNotebook(screen.current?.comments), []);
  const reader = useMemo(() => handwritingReader(session), [session]);
  const { formulas, dialog } = useFormulaReader(), { grader, panel } = useGrader(front && !covered);
  if (!read) return null;
  return <div inert={covered || !front} hidden={!front} className="tablet-editor" data-note-session={session}>
    <ScreenGuard key={session + read.docId} library><Suspense>
      <EditorShell loadCommentMentionCandidates={loadMembers} embeddedHost={{
        notebook: true, mark: <NoteMark size={32}/>, document: read, name, inkSession: session, background: !front,
        found: front && !covered && found?.docId === read.docId ? found : undefined, handwriting: reader, formulas, grader,
        rename(name) {
          setName(name);
          sendToTablet({ action: "workspace", operation: "rename", name });
        },
        // A file from elsewhere has no name here, and stays where it is.
        share: name ? share : undefined,
        onChange(next) {
          const before = screen.current ?? read;
          if (next === before) return;
          screen.current = next;
          if (touched.current || !anchoredOnly(next, before)) edited.current = true;
          save(next);
          if (front && !sameFacts(next, before)) eventsRef.current.changed(next);
        },
        onSave: save,
        contents,
        copyText,
        exportPdf,
        exportTex,
        imports,
        materials: materials(),
      }}/>
    </Suspense></ScreenGuard>
    {dialog}
    {panel}
  </div>;
}
