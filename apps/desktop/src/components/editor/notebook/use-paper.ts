import { useEffect, useState } from "react";

function paperIn(surface: HTMLElement | null) {
  return surface?.querySelector<HTMLElement>(".whiteboard-canvas") ?? surface?.querySelector<HTMLElement>(".page-canvas") ?? null;
}

/** The paper in `surface` (`.editor-canvas`). It is another element once another material was opened. */
export function usePaper(surface: HTMLElement | null) {
  const [paper, setPaper] = useState(() => paperIn(surface));
  useEffect(() => {
    const sync = () => setPaper(paperIn(surface));
    if (!surface) { sync(); return; }
    sync();
    const observer = new MutationObserver(() => {
      if (!paper?.isConnected) sync();
    });
    observer.observe(surface, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [surface, paper]);
  return paper;
}
