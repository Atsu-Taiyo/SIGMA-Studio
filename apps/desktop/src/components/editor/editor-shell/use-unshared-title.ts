"use client";

import { useEffect, useState } from "react";

import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { SharedCatalogStatus, UnsharedTitle } from "@/lib/runtime/shared-catalog";

/**
 * The latest title of a shared material that the shared catalog does not have. Main keeps them
 * (`electron/collaboration/shared-titles.ts`): a window asks once when it opens and then follows the changes.
 */
export function useUnsharedTitle(): UnsharedTitle | null {
  const [title, setTitle] = useState<UnsharedTitle | null>(null);
  useEffect(() => {
    const catalog = getDesktopBridge()?.sharedCatalog;
    if (!catalog) return undefined;
    const show = (status: SharedCatalogStatus) => setTitle(status.unsharedTitles?.at(-1) ?? null);
    // A change that arrives before the first answer is newer than it.
    let changed = false;
    const unsubscribe = catalog.onChange((status) => {
      changed = true;
      show(status);
    });
    catalog.status().then((status) => { if (!changed) show(status); }, () => {});
    return () => {
      changed = true;
      unsubscribe();
    };
  }, []);
  return title;
}
