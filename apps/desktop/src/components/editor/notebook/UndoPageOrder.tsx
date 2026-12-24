import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import type { SigmaDocument } from "@/features/document";
import { useT } from "@/lib/i18n/react";
import { onReceived } from "./received";

const OFFERED_MS = 10_000;

/**
 * Offered at the foot of the list when pages went to another place, as long as this is the last change made here: an undo
 * takes back that one, and none of what others write in a shared note in the meantime.
 */
export function UndoPageOrder({ doc, undo }: { /** The note, with the new order from the first time on. */ doc: SigmaDocument; undo(): void }) {
  const t = useT("editor");
  const [moved, follow] = useState(doc), [over, end] = useState(false);
  if (!over && doc !== moved) end(true);
  useEffect(() => onReceived(({ before, after }) => follow(moved => moved === before ? after : moved)), []);
  useEffect(() => {
    const timer = window.setTimeout(() => end(true), OFFERED_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return !over && <Button className="notebook-undo-order" tone="secondary" onClick={undo}><Icon name="undo" size={14}/>{t("notebook.undoPageOrder")}</Button>;
}
