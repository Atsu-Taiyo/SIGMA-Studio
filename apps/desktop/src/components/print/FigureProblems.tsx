"use client";

import { AlertTriangle, X } from "lucide-react";
import { useId, useState } from "react";

import { Button, IconButton } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";

import styles from "./FigureProblems.module.css";

/** Listed before the rest is asked for: a material of broken figures must not cover its own pages. */
const MAX_FOLDED = 3;

function FigureProblemList({ problems, className }: { problems: readonly string[]; className?: string }) {
  const t = useT("print");
  const listId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.message}>
      <p className={styles.title}>{t("figureProblems.title")}</p>
      <ul id={listId} className={[styles.list, className].filter(Boolean).join(" ")}>
        {(open ? problems : problems.slice(0, MAX_FOLDED)).map((problem) => <li key={problem}>{problem}</li>)}
      </ul>
      {problems.length > MAX_FOLDED && (
        <Button className={styles.toggle} size="sm" aria-controls={listId} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("figureProblems.showFewer") : t("figureProblems.showAll", { count: problems.length })}
        </Button>
      )}
    </div>
  );
}

/**
 * The figures that will not print as authored, over the preview: paper carries no notes, so without
 * this an old or incomplete figure would be saved looking like a finished one. Closing it lasts until
 * the problems change.
 */
export function FigureProblemsToast({ problems }: { problems: readonly string[] }) {
  const t = useT("print");
  const [closed, setClosed] = useState<string | null>(null);
  const shown = problems.join("\n");
  if (problems.length === 0 || closed === shown) return null;
  return (
    <div className="print-status-toast is-error" role="alert" data-testid="figure-problems">
      <AlertTriangle size={16} aria-hidden="true" />
      <FigureProblemList problems={problems} className={styles.scroll} />
      <IconButton
        className="print-status-toast-close"
        label={t("figureProblems.close")}
        tooltip={{ label: t("figureProblems.close") }}
        size="sm"
        tone="ghost"
        onClick={() => setClosed(shown)}
      >
        <X size={14} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/** The same list in the dialog that reports the saved file, for a toast closed or never seen. */
export function SavedFigureProblems({ problems }: { problems: readonly string[] }) {
  if (problems.length === 0) return null;
  return (
    <div className={styles.panel} data-testid="saved-figure-problems">
      <AlertTriangle className={styles.icon} size={16} aria-hidden="true" />
      <FigureProblemList problems={problems} />
    </div>
  );
}
