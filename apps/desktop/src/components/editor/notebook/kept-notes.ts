const KEPT_NOTES = 200;

/** Something that this device keeps of each note, of those which were opened last. */
export function keptNotes<T extends object>(key: string) {
  const all = (): Record<string, T & { at: number }> => { try { return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}; } catch { return {}; } };
  return {
    get: (docId: string): T & { at: number } | undefined => all()[docId],
    set(docId: string, value: T) {
      const notes = Object.entries({ ...all(), [docId]: { ...value, at: Date.now() } }).sort((a, b) => b[1].at - a[1].at).slice(0, KEPT_NOTES);
      try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(notes))); } catch { /* Only this is lost, and not the note. */ }
    },
  };
}
