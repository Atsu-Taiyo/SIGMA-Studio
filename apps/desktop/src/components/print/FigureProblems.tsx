"use client";

import { AlertTriangle, X } from "lucide-react";
import { useState } from "react";

import { IconButton } from "@/components/ui/Button";
import { useT } from "@/lib/i18n/react";

import styles from "./FigureProblems.module.css";

/** A material of broken figures must not push the pages, or the dialog's close button, off the screen. */
const MAX_LISTED = 3;

function FigureProblemList({ problems }: { problems: readonly string[] }) {
  const t = useT("print");
  return (
    <div className={styles.message}>
      <p className={styles.title}>{t("figureProblems.title")}</p>
      <ul className={styles.list}>
        {problems.slice(0, MAX_LISTED).map((problem) => <li key={problem}>{problem}</li>)}
        {problems.length > MAX_LISTED && <li>{t("figureProblems.more", { count: problems.length - MAX_LISTED })}</li>}
      </ul>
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
      <FigureProblemList problems={problems} />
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
