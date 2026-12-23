import { useCallback, useMemo, useSyncExternalStore } from "react";

/** The window is at most this wide, as in Split View. It follows when the width changes. */
export function useNarrow(width: number) {
  const media = useMemo(() => matchMedia(`(max-width:${width}px)`), [width]);
  return useSyncExternalStore(useCallback(changed => {
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [media]), () => media.matches);
}
