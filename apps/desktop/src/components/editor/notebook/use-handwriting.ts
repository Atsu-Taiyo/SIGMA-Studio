import { useEffect, useRef, useState } from "react";
import type { SigmaDocument } from "@/features/document";
import type { ReadHandwriting, WrittenSheet } from "./handwriting";
import { isWriting } from "./pencil-down";

/** How long nothing has changed before what was written since then is read. */
const REST_MS = 1000;

interface Known { sheets: readonly WrittenSheet[]; reading: boolean }
const NOTHING: Known = { sheets: [], reading: false }, ON_ITS_WAY: Known = { sheets: [], reading: true };

/** What is written by hand in a note, in letters, while it is looked through (`on`). With the pencil on the glass nothing is looked at. */
export function useHandwriting({ canvas, doc, read, on }: { canvas: HTMLElement; doc: SigmaDocument; read?: ReadHandwriting; on: boolean }): Known {
  const [known, setKnown] = useState(ON_ITS_WAY), begun = useRef(false);
  useEffect(() => {
    if (!read || !on) { begun.current = false; return; }
    let timer = 0, stop: (() => void) | undefined;
    const look = () => {
      if (isWriting(canvas)) { timer = window.setTimeout(look, REST_MS); return; }
      begun.current = true;
      stop = read(doc, (sheets, reading) => setKnown({ sheets, reading }));
    };
    if (begun.current) timer = window.setTimeout(look, REST_MS); else look();
    return () => { window.clearTimeout(timer); stop?.(); };
  }, [canvas, doc, read, on]);
  return read && on ? known : NOTHING;
}
